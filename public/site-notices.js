import { renderNotice } from './notice-content.js';
import { apiRequest } from './room-client.js';

const make=(tag, label, cls)=>{
  const el=document.createElement(tag);
  if (label) el.textContent=label;
  if (cls) el.className=cls;
  return el;
};
const stamp=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
function button(label,action,cls) {
  const el=make('button',label,cls);
  el.type='button'; el.onclick=action;
  return el;
}

export function mountNotices(username) {
  const controller=new AbortController();
  const {signal}=controller;
  const popup=make('section',null,'tp-alert');
  popup.setAttribute('role','status');
  const dialog=make('dialog',null,'tp-inbox');
  dialog.setAttribute('aria-label','同频公告');
  const header=make('header');
  const close=button('×',()=>dialog.close(),'tp-dismiss');
  close.setAttribute('aria-label','关闭公告');
  const title=make('h2','同频公告');
  header.append(title,close);
  const list=make('div',null,'tp-messages');
  dialog.append(header,list);
  document.body.append(dialog);
  const pending=new Set(), sent=new Set(), opened=new Set(), confirmed=new Set(), seen=new Set();
  let records=[], selected=null, current=null, offset=0, loading=false, failed=false, timer, timeout, expiry;
  const now=()=>Date.now()+offset;
  const live=n=>!n.expires || n.expires>now();
  const available=()=>!signal.aborted && !document.hidden;
  const otherDialog=()=>Array.from(document.querySelectorAll('dialog[open]')).some(d=>d!==dialog);

  function updateBadge() {
    const count=records.filter(n=>!n.opened).length;
    document.body.toggleAttribute('data-unread-notices',count>0);
  }

  // Fetches and hidden background tabs do not imply delivery.
  const observer=new IntersectionObserver(entries=>{
    for (const entry of entries) {
      const el=entry.target;
      if (!available() || entry.intersectionRatio<.55 || !el.isConnected) continue;
      const banner=el===popup;
      if (banner ? dialog.open || otherDialog() : !dialog.open) continue;
      const item=records.find(n=>n.id===Number(el.dataset.notice));
      if (item && live(item)) void acknowledge(item, !banner && selected===item.id ? 'open':'display');
    }
  },{threshold:[.55]});

  const deadline=ms=>typeof AbortSignal.any==='function' && typeof AbortSignal.timeout==='function'
    ? AbortSignal.any([signal,AbortSignal.timeout(ms)]) : signal;
  async function acknowledge(item,event) {
    const id=item.id;
    if (item.confirmed || (event!=='confirm' && (item.opened || (event==='display' && item.delivered)))) return;
    const action=id+':'+event;
    if(pending.has(action)) return;
    pending.add(action);
    try {
      const result=await apiRequest('/api/notices',{method:'POST',body:{id,event,username},signal:deadline(7000)});
      if(signal.aborted) return;
      sent.add(id);
      if(result.opened || event!=='display') opened.add(id);
      if(result.confirmed) confirmed.add(id);
      const record=records.find(n=>n.id===id);
      if(record){
        record.delivered=true;
        if(opened.has(id)) record.opened=true;
        if(confirmed.has(id)) record.confirmed=true;
      }
      updateBadge();
      if(selected===id && confirmed.has(id)) updateConfirm();
    } catch(error) {
      if(error.status===410) discard(id);
      // A lost response is retried while the corresponding surface is visible.
    } finally {pending.delete(action);}
  }

  function discard(id) {
    records=records.filter(n=>n.id!==id);
    if (current===id) hideBanner();
    if (selected===id) selected=null;
    updateBadge();
    if(dialog.open) draw();
  }
  function hideBanner(){
    clearTimeout(timeout);
    observer.unobserve(popup); popup.remove();current=null;
  }
  function show(item) {
    selected=item.id;
    hideBanner();
    if(!dialog.open) dialog.showModal();
    draw();
  }
  function updateConfirm(){
    const control=list.querySelector('.tp-confirm');
    if(!control || !confirmed.has(selected))return;
    control.textContent='✓ 已确认收到';
    control.disabled=true;
  }
  async function showDocument(item, container) {
    const article=container.closest('article');
    const confirm=article.querySelector('.tp-confirm');
    article.setAttribute('aria-busy','true');
    confirm.disabled=true;
    try {
      const data = await apiRequest('/api/notices?detail='+item.id, {signal:deadline(12000)});
      if (data.username !== username) return stop();
      if (signal.aborted || !container.isConnected || selected !== item.id || !dialog.open) return;
      renderNotice(container, data.document);
    } catch (error) {
      if (signal.aborted || !container.isConnected || selected !== item.id) return;
      if (error.status === 410) return discard(item.id);
      if (error.status === 401) return stop();
      container.replaceChildren(make('p',item.content,'notice-plain'), button('重试加载图文',()=>{
        container.replaceChildren(make('p','正在加载图文…'));
        void showDocument(item, container);
      },'tp-back'));
    } finally {
      if (container.isConnected && selected===item.id && dialog.open && !signal.aborted) {
        article.removeAttribute('aria-busy');
        confirm.disabled=confirmed.has(item.id) || Boolean(item.confirmed);
        observer.observe(article.querySelector('[data-notice]'));
      }
    }
  }
  function draw(){
    observer.disconnect();
    dialog.querySelector('.notice-viewer')?.close();
    list.replaceChildren();
    const item=records.find(n=>n.id===selected);
    title.textContent=item?'公告详情':'同频公告';
    if(item) {
      const article=make('article');
      const subject=make('h3',item.title);
      subject.dataset.notice=item.id;
      article.append(button('‹  全部公告',()=>{selected=null;draw();},'tp-back'),
        make('small',item.category+'  ·  '+stamp(item.published)),subject);
      const body = make('div');
      article.append(body);
      if (item.rich) {
        body.append(make('p','正在加载图文…'));
      } else renderNotice(body,item);
      if(item.expires) article.append(make('small','展示至 '+stamp(item.expires)));
      const confirm=button(item.confirmed?'✓ 已确认收到':'确认收到',async()=>{
        confirm.disabled=true;
        confirm.textContent='正在确认…';
        await acknowledge(item,'confirm');
        if(!signal.aborted && selected===item.id && !confirmed.has(item.id)){
          confirm.disabled=false;
          confirm.textContent='确认失败，点此重试';
        }
      },'tp-confirm');
      confirm.disabled=Boolean(item.confirmed);
      article.append(confirm);
      list.append(article);
      list.scrollTop=0;
      if (item.rich) void showDocument(item,body);
      else observer.observe(subject);
      return;
    }
    if (!records.length) list.append(make('p',failed?'暂时无法刷新公告。':loading?'正在获取公告…':'暂无公告','tp-empty'));
    for(const n of records){
      const row=button('',()=>show(n),'tp-row');
      row.dataset.notice=n.id;
      row.append(make('small',n.category+'  ·  '+stamp(n.published)),make('strong',n.title));
      if(!n.opened) row.setAttribute('data-new','');
      list.append(row);
      observer.observe(row);
    }
    if(failed) list.append(button('重新获取',refresh,'tp-back'));
  }
  function offer(){
    if(!available() || dialog.open || otherDialog() || failed || current) return;
    const next=records.find(n=>live(n)&&!n.delivered&&!n.opened&&!seen.has(n.id));
    if(!next)return;
    seen.add(next.id);current=next.id;
    popup.dataset.notice=next.id;
    const link=button('',()=>show(next),'tp-notice-open');
    link.append(make('small','同频公告  ·  '+next.category),make('strong',next.title),make('span','查看详情  →'));
    const dismiss=button('×',hideBanner,'tp-dismiss');
    dismiss.setAttribute('aria-label','稍后查看公告');
    popup.replaceChildren(link,dismiss);
    document.body.append(popup);
    observer.observe(popup);
    timeout=setTimeout(hideBanner,12000);
  }
  function schedule(){
    clearTimeout(timer);
    if(available())timer=setTimeout(refresh, dialog.open ? 10000 : 30000);
  }
  async function refresh(){
    if(!available()||loading)return;
    loading=true;
    try {
      const result=await apiRequest('/api/notices',{signal:deadline(9000)});
      if(signal.aborted)return;
      if(result.username!==username) return stop();
      const liveIds=new Set(result.items.map(n=>n.id));
      for(const cache of [sent,opened,confirmed,seen]) {
        for(const id of cache) if(!liveIds.has(id)) cache.delete(id);
      }
      failed=false;
      offset=result.serverTime-Date.now();
      const previous=records;
      records=result.items.filter(live).map(n=>({...n,confirmed:n.confirmed||confirmed.has(n.id),opened:n.opened||opened.has(n.id),delivered:n.delivered||sent.has(n.id)}));
      clearTimeout(expiry);
      const until=records.filter(n=>n.expires).map(n=>n.expires-now());
      if(until.length) expiry=setTimeout(()=>{
        for(const n of records)if(!live(n))discard(n.id);
        void refresh();
      },Math.min(2147483647,Math.max(1,Math.min(...until)+10)));
      if(current && !records.some(n=>n.id===current)) hideBanner();
      if(selected && !records.some(n=>n.id===selected)) selected=null;
      updateBadge();
      const itemStillOpen=selected && list.querySelector('article [data-notice]')?.dataset.notice===String(selected);
      if(dialog.open && (!list.childElementCount || list.querySelector('.tp-empty,.tp-back:only-child') ||
          (!itemStillOpen && previous.map(n=>[n.id,!!n.opened,!!n.confirmed]).join()!==records.map(n=>[n.id,!!n.opened,!!n.confirmed]).join()))) draw();
      if (itemStillOpen && records.find(n=>n.id===selected)?.confirmed) {
        confirmed.add(selected);
        updateConfirm();
      }
      if (dialog.open) {
        for (const row of list.querySelectorAll('[data-notice]')) {
          if (!row.closest('[aria-busy=true]')) {observer.unobserve(row);observer.observe(row);}
        }
      } else {
        offer();
        if(current){observer.unobserve(popup);observer.observe(popup);}
      }
    } catch(error) {
      if(signal.aborted)return;
      if(error.status===401) return stop();
      failed=true;
      if(dialog.open && !records.length)draw();
    } finally {loading=false;schedule();}
  }
  function stop(){
    controller.abort(); clearTimeout(timer); clearTimeout(expiry); hideBanner();
    observer.disconnect();
    if(dialog.open)dialog.close();
    dialog.onclose=null; dialog.remove();
    document.body.removeAttribute('data-unread-notices');
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){clearTimeout(timer);if(current)seen.delete(current);hideBanner();}
    else void refresh();
  },{signal});
  window.addEventListener('online',refresh,{signal});
  window.addEventListener('pageshow',refresh,{signal});
  document.addEventListener('close',()=>{if(available()&&!otherDialog())offer();},{capture:true,signal});
  dialog.onclose=()=>{selected=null;list.replaceChildren();schedule();};
  void refresh();
  return {
    username, stop,
    show(){
      if(signal.aborted)return;
      hideBanner();selected=null;
      if(!dialog.open)dialog.showModal();
      draw(); void refresh();
    },
  };
}
