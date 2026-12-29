import { renderNotice } from './notice-content.js';
import { noticeEditor, publishNotice } from './notice-editor.js';

const $ = selector => document.querySelector(selector);
const composer = noticeEditor($('#editor'));
const paths = {
  bullets:'M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5',
  quote:'M10 6H6q-3 0-3 4v3h7v6H3v-5M21 6h-4q-3 0-3 4v3h7v6h-7v-5',
  link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  picture:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 17l5-5 3 3 4-5 6 7M9 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0',

  grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  users:'M3 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2 M13 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M16 4a3.5 3.5 0 0 1 0 7 M18 14q4 1 3.5 6',
  speaker:'M3 10v4a1 1 0 0 0 1 1h5l10 5V4L9 9H4a1 1 0 0 0-1 1 M6 15l1 6h4l-1-5 M9 9v6 M22 10v4',
  plus:'M12 4v16M4 12h16', close:'M5 5l14 14M5 19 19 5', arrow:'M9 5l7 7-7 7',
  refresh:'M20.5 9a9 9 0 0 0-15-3L3 9m0-6v6h6m-6 6a9 9 0 0 0 15 3l3-3m0 6v-6h-6',
  exit:'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
  shield:'M12 2 3 6v6q1 7 9 10 8-3 9-10V6z M8 12l3 3 5-6',
  add:'M3 20v-2q0-5 6-5t6 5v2M12.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M16 10h6 M19 7v6',
  headphones:'M3 16v-4a9 9 0 0 1 18 0v4 M3 14q0-2 4-2h1v8H5q-2 0-2-2z M21 14q0-2-4-2h-1v8h3q2 0 2-2z',
  time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l4 2',
  tools:'M4 4a6 6 0 0 0 7 8L19 21l2-2-9-9a6 6 0 0 0-8-7l4 4-2 2-4-4',
  sparkle:'M10 3q0 8 8 9-8 1-8 9-1-8-8-9 7-1 8-9zM19 2v6M16 5h6',
};
const icon = name=>`<svg aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
document.querySelectorAll('[data-icon]').forEach(node=>node.insertAdjacentHTML('afterbegin',icon(node.dataset.icon)));
const date = (t,short=false)=>new Date(t+28800000).toISOString().slice(short?5:0,16).replace('T',' ').replaceAll('-','/');
const format = n=>n.toLocaleString('zh-CN');
const esc = value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
let key='',tab='overview', days=14, summary, items=[], page=0, query='', more=false;
let noticeBefore=0, cursors=[], loading=0, operation, timer, toast;
const clock = ()=>Date.now()+(summary?.offset||0);
const active = item=>!item.withdrawn && (!item.expires || item.expires>clock());
const stateLabel = item=>item.withdrawn?'已撤回':active(item)?'展示中':'已过期';

async function api(path, data) {
  const token=key;
  const response=await fetch('./api/admin/'+path,{
    cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000),
    method:data?'POST':'GET',keepalive:path==='logout',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(data?{'Content-Type':'application/json'}:{})},
    body:data?JSON.stringify(data):undefined,
  });
  if (response.status===413) throw Error('正文或图片过大，请缩小后重试。');
  const result=await response.json();
  if (token!==key) throw new Error('管理会话已切换。');
  if (!response.ok) {
    if (response.status===401 || response.status===404) logout();
    throw new Error(result.error?.message || '操作失败，请重试。');
  }
  return result;
}

function logout() {
  key=''; loading++; operation=null; items=[]; summary=null;
  clearInterval(timer);
  document.querySelectorAll('dialog[open]').forEach(el=>el.close());
  $('#gate').hidden=false; $('#shell').hidden=true;
  composer.reset(); $('#search').reset();query='';page=0;
  $('#cancel').onclick=null; $('#people').replaceChildren(); $('#pages').replaceChildren();
  $('#paging').replaceChildren(); $('#sync').textContent=''; $('#problem').hidden=true;
  for(const id of ['people','metrics','chart','table','received','subject','notice-body']) $('#'+id).replaceChildren();
  $('#key').value=''; $('#operator').value=''; $('#repeat-key').value=''; $('#operator').focus();
}
function feedback(message) {
  clearTimeout(toast);
  $('#toast').textContent=message;
  $('#toast').hidden=false;
  toast=setTimeout(()=>$('#toast').hidden=true,3000);
}
function cards() {
  const [y,t]=summary.days.slice(-2);
  const counts=[
    ['注册用户',summary.total,'users','累计注册账号'],
    ['今日新增',t.added,'add','人',y.added],
    ['今日收听用户',t.listeners,'headphones','人',y.listeners],
    ['今日收听时长',t.duration/3600000,'time','小时',y.duration/3600000],
  ];
  $('#metrics').innerHTML=counts.map(([label,n,s,unit,prev])=>{
    const show=v=>s==='time'?v.toFixed(1):format(v);
    return `<div class="card metric"><div><i>${icon(s)}</i>${label}</div>
      <strong>${show(n)}${s==='time'?'<small> 小时</small>':''}</strong>
      <small>${prev==null?unit:'昨日 '+show(prev)+' '+unit}</small></div>`;
  }).join('');
  chart();
}
function chart() {
  const rows=summary.days.slice(-days), W=800,H=180;
  const max=Math.max(4,...rows.flatMap(d=>[d.listeners,d.added]));
  const step=Math.ceil(max/4);
  const x=i=>i*W/(days-1), y=n=>H-H*n/(step*4);
  const svg=$('#chart');
  const ticks=[4,3,2,1,0];
  const series=['listeners','added'].map((id,index)=>{
    const color=index?'#14ac97':'#2866e7';
    const coords=rows.map((d,i)=>[x(i),y(d[id])]);
    const line=coords.map(([a,b],i)=>{
      if (!i) return 'M0 '+b;
      const mid=(x(i-1)+a)/2;
      return `C${mid} ${coords[i-1][1]} ${mid} ${b} ${a} ${b}`;
    }).join(' ');
    const points=coords.map(([cx,cy])=>`<circle cx="${cx}" cy="${cy}" r="${days===30?2:3.3}" fill="white" stroke="${color}" stroke-width="2"/>`).join('');
    return (index?'':`<path d="${line} V180H0Z" fill="url(#fade)"/>`)+
      `<path fill="none" stroke="${color}" stroke-width="2.6" vector-effect="non-scaling-stroke" d="${line}"/>${points}`;
  });
  const tickCount=Math.min(days,svg.clientWidth<550?4:8);
  const labels=Array.from({length:tickCount},(_,i)=>Math.round(i*(days-1)/(tickCount-1)));
  svg.innerHTML=`<div class="axis">${ticks.map(t=>'<span>'+step*t+'</span>').join('')}</div>
    <svg viewBox="0 0 800 180" preserveAspectRatio="none" role="img" aria-label="最近 ${days} 天收听和新增人数趋势">
      <defs><linearGradient id="fade" x2="0" y2="1"><stop stop-color="#407eff" stop-opacity=".16"/><stop offset="1" stop-color="#407eff" stop-opacity=".01"/></linearGradient></defs>
      ${ticks.map(t=>`<path d="M0 ${y(t*step)}h800" stroke="#e1e7ef" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>`).join('')}
      ${series.join('')}
    </svg>
    <div class="dates">${labels.map(i=>`<span>${date(rows[i].date,true).slice(0,5)}</span>`).join('')}</div><output hidden></output>`;
  const graph=svg.querySelector('svg'), tooltip=svg.querySelector('output');
  svg.querySelectorAll('.dates span').forEach((el,i)=>el.style.left=x(labels[i])/8+'%');
  let selected=-1;
  graph.onpointermove=e=>{
    const box=graph.getBoundingClientRect();
    const container=svg.getBoundingClientRect();
    const px=e.clientX-box.left, py=e.clientY-box.top;
    const i=Math.max(0,Math.min(rows.length-1,Math.round(px/box.width*(days-1))));
    if (selected!==i) {
      selected=i;
      const row=rows[i];
      tooltip.textContent=date(row.date).slice(0,10)+'\n收听用户  '+row.listeners+'\n新增用户  '+row.added;
      tooltip.hidden=false;
    }
    // SVG doesn't expose offsetLeft. Keep pointer and plot in viewport coordinates
    // until the final conversion to the positioned HTML container.
    const width=tooltip.offsetWidth, height=tooltip.offsetHeight;
    const gap=12;
    const left=px+gap+width<=box.width ? px+gap : px-gap-width;
    const top=Math.max(0,Math.min(box.height-height,py-height/2));
    tooltip.style.left=box.left-container.left+Math.max(0,left)+'px';
    tooltip.style.top=box.top-container.top+top+'px';
  };
  graph.onpointerleave=graph.onpointercancel=()=>{
    selected=-1;
    tooltip.hidden=true;
  };
  for(const b of $('#range').children)b.setAttribute('aria-pressed',String(+b.value===days));
}
function notices() {
  const list=tab==='overview'?items.slice(0,3):items;
  $('#table').innerHTML=`<div class="entry head"><span>公告标题</span><span>发布时间</span><span>状态</span><span>已送达</span><span>已读</span><span>已确认</span><span>操作</span></div>`+
    list.map(n=>`<div class="entry">
      <button class="item" data-view="${n.id}"><i data-category="${esc(n.category)}">${icon(n.category==='功能更新'?'sparkle':n.category==='维护通知'?'tools':'speaker')}</i><span>${esc(n.title)}</span></button>
      <time>${date(n.published,true)}</time><span class="tag ${active(n)?'':'off'}">${stateLabel(n)}</span>
      <span class="num">${format(n.delivered)} 人</span>
      <div class="fraction">${format(n.opened)} 人<progress class="meter" aria-label="已读占送达比例" max="${n.delivered||1}" value="${n.opened}"></progress></div>
      <span class="ack">${format(n.confirmed)} 人</span>
      ${active(n)?`<button class="withdraw" data-withdraw="${n.id}">撤回</button>`:`<button class="withdraw" data-view="${n.id}">详情</button>`}
    </div>`).join('')+(list.length?'':'<div class="empty">还没有发布过公告</div>');
  $('#paging').innerHTML=tab==='notices'&&(more||cursors.length)?paging(cursors.length,more):'';
}
function paging(index,hasMore){
  return `<button data-step="-1" ${index?'':'disabled'}>上一页</button>第 ${index+1} 页<button data-step="1" ${hasMore?'':'disabled'}>下一页</button>`;
}
function members(result){
  $('#people').innerHTML=`<div class="entry user head"><span>用户名</span><span>注册时间</span><span>累计收听时长</span></div>`+
    result.users.map(u=>`<div class="entry user"><b>${esc(u.username)}</b><time>${date(u.joined)}</time><span>${Math.floor(u.duration/3600000)} 小时 ${Math.floor(u.duration/60000)%60} 分</span></div>`).join('')+
    (result.total?'':'<div class="empty">没有匹配的账号</div>');
  $('#pages').innerHTML='共 '+result.total+' 人'+paging(page,(page+1)*15<result.total);
}
async function load(silent=false) {
  if (!key) return;
  const version=++loading;
  try {
    const paths=tab==='users'?['users?page='+page+'&q='+encodeURIComponent(query)] :
      [tab==='overview'?'overview':null,'notices?before='+noticeBefore];
    const [data,history]=await Promise.all(paths.map(path=>path&&api(path)));
    if (version!==loading) return;
    if (tab==='users') members(data);
    else {
      if (data) {summary={...data,offset:data.serverTime-Date.now()};cards();}
      items=history.items;more=history.more;
      notices();
    }
    $('#sync').textContent='更新于 '+date((data||history).serverTime).slice(11)+' · 北京时间';
    $('#problem').hidden=true;
    if (!silent) $('#refresh').animate([{transform:'rotate(0)'},{transform:'rotate(360deg)'}],{duration:320});
  } catch(error) {
    if (version!==loading || $('#shell').hidden) throw error;
    $('#problem').textContent=error.message;$('#problem').hidden=false;
  }
}
function navigate(next) {
  tab=next; cursors=[];noticeBefore=0;page=0;
  for(const b of document.querySelectorAll('nav button')){
    b.setAttribute('aria-current',b.dataset.tab===tab?'page':'false');
    if (b.dataset.tab===tab) $('main h1').textContent=b.textContent;
  }
  $('#history h2').textContent=tab==='overview'?'近期公告':'公告记录';
  $('#overview').hidden=tab!=='overview';$('#users').hidden=tab!=='users';
  $('#history').hidden=tab==='users';$('#all').hidden=tab!=='overview';
  void load().catch(fail);
}
function fail(error){
  $('#error').textContent=error.message;
  if (!$('#shell').hidden) feedback(error.message);
}
// Setup is authorized out of band. Scrub the fragment before any network operation.
let proof = /^#setup=([a-f0-9]{64})$/.exec(location.hash)?.[1];
if(location.hash)history.replaceState(null,'',location.pathname);
if (proof) {
  $('#gate h1').textContent='设置管理员账号';
  $('#operator-help').textContent='请自定控制面板用户名和 12–128 位管理密码。此操作不会修改听众账号。';
  $('#key').autocomplete='new-password';
  $('#key').placeholder='至少 12 个字符';
  $('#repeat-field').hidden=false;
  $('#repeat-key').required=true;
  $('#gate button').textContent='完成设置并进入';
}

$('#gate').onsubmit=async e=>{
  e.preventDefault();
  const username=$('#operator').value.trim(), password=$('#key').value;
  $('#error').textContent='';
  if(!username || !password) return;
  if(proof && password!==$('#repeat-key').value) {
    $('#error').textContent='两次输入的密码不一致。';return;
  }
  const button=$('#gate button');
  button.disabled=true;
  try {
    const response=await api(proof?'setup':'login',{username,password,proof});
    if(!response.token)throw Error('管理会话无效。');
    key=response.token;
    if(proof){
      proof=undefined;
      $('#gate h1').textContent='管理员登录';
      $('#gate button').textContent='进入控制面板';
      $('#operator-help').textContent='请使用刚设置的独立管理账号登录。';
      $('#repeat-key').required=false;
      $('#repeat-field').hidden=true;
      $('#key').autocomplete='current-password';
      $('#key').placeholder='输入管理密码';
    }
    $('#repeat-key').value='';
    const result=await api('overview');
    if (!key) return;
    summary={...result,offset:result.serverTime-Date.now()};
    $('#key').value='';
    $('#gate').hidden=true;$('#shell').hidden=false;
    cards(); navigate('overview');
    timer=setInterval(()=>{
      if(document.hidden)return;
      if($('#detail').open){
        void refreshDetail().catch(()=>{$('#detail [role=alert]').textContent='回执刷新失败，稍后重试。';});
      }else if(!$('#editor').open)void load(true).catch(fail);
    },15000);
  } catch(error) {key='';$('#key').value='';$('#repeat-key').value='';fail(error);}
  finally {button.disabled=false;}
};
function endSession() {
  if (key) void api('logout',{}).catch(()=>{});
  logout();
}
$('#exit').onclick=endSession;
window.addEventListener('pagehide',endSession);
$('#refresh').onclick=()=>load().catch(fail);
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>navigate(b.dataset.tab));
$('#all').onclick=()=>navigate('notices');
$('#range').onclick=e=>{if(e.target.value){days=+e.target.value; chart();}};
$('#search').onsubmit=e=>{e.preventDefault();query=$('#search input').value;page=0;void load().catch(fail);};
$('#pages').onclick=e=>{if(e.target.dataset.step){page+=Number(e.target.dataset.step);void load().catch(fail);}};
$('#paging').onclick=e=>{
  if(!e.target.dataset.step)return;
  if(e.target.dataset.step==='1'){cursors.push(noticeBefore);noticeBefore=items.at(-1).id;}
  else noticeBefore=cursors.pop();
  void load().catch(fail);
};
$('#new').onclick=()=>{
  composer.reset();$('#editor [role=alert]').textContent='';
  $('#editor').showModal();
  $('#editor').scrollTop=0;
};
document.querySelectorAll('[data-close]').forEach(button=>button.onclick=()=>button.closest('dialog').close());
$('#draft').onsubmit=e=>{
  e.preventDefault();
  const values=Object.fromEntries(new FormData(e.target));
  if(!values.title.trim()||!values.content.trim()){
    $('#editor [role=alert]').textContent='请填写标题和正文。';return;
  }
  let draft;
  try { draft=composer.read(); }
  catch(error) { $('#editor [role=alert]').textContent=error.message; return; }
  $('#editor').close();
  detail({...values,...draft,days:Number(values.days),requestId:crypto.randomUUID()},'publish');
};
$('#table').onclick=e=>{
  const button=e.target.closest('button');
  if(!button)return;
  const item=items.find(n=>n.id===Number(button.dataset.view||button.dataset.withdraw));
  if(item) detail(item,button.dataset.withdraw?'withdraw':'view');
};
function receiptSummary(n,remove) {
  $('#received').textContent=
    '已送达 '+n.delivered+' 人 · 已读 '+n.opened+' 人 · 已确认 '+n.confirmed+' 人\n已送达未读 '+(n.delivered-n.opened)+' 人 · 已读未确认 '+(n.opened-n.confirmed)+' 人\n'+
    (remove?'撤回后，用户端会移除公告，回执人数将保留。':
    (n.withdrawn?'撤回时间 '+date(n.withdrawn):n.expires?'到期时间 '+date(n.expires):'长期展示')+'\n提示或列表可见计送达，打开正文计已读，点击「确认收到」计确认。每项按账号去重。');
}
async function refreshDetail(){
  const task=operation;
  if (!task || task.action!=='view')return;
  const data=await api('notices?before='+(task.n.id+1));
  if(task!==operation || !$('#detail').open)return;
  const updated=data.items.find(n=>n.id===task.n.id);
  if(updated){
    receiptSummary(updated,false);
    $('#detail [role=alert]').textContent='';
  }
}
function detail(n,action){
  const publish=action==='publish', remove=action==='withdraw';
  operation={n,action};
  $('#heading').textContent=publish?'确认发布':remove?'撤回公告？':'公告详情';
  $('#subject').textContent=n.title;
  $('#detail article small').textContent=n.category+' · '+(publish?(n.days?n.days+' 天':'长期展示'):date(n.published));
  const body=$('#notice-body');
  if (n.rich) {
    const pending=operation;
    body.textContent='正在加载图文…';
    api('notices?detail='+n.id).then(({document})=>{
      if (pending===operation && $('#detail').open) renderNotice(body,document);
    }).catch(error=>{
      if (pending!==operation) return;
      renderNotice(body,n);
      $('#detail [role=alert]').textContent=error.message;
    });
  } else renderNotice(body,n);
  $('#detail [role=alert]').textContent='';
  if(publish) $('#received').textContent='同频用户登录后，会在播放器内看到这条公告。';
  else receiptSummary(n,remove);
  $('#cancel').textContent=publish?'返回编辑':'关闭';
  $('#confirm').hidden=!publish&&!remove;
  $('#confirm').classList.toggle('danger',remove);
  $('#confirm').textContent=remove?'确认撤回':'确认发布';
  $('#cancel').onclick=()=>{$('#detail').close();if(publish)$('#editor').showModal();};
  $('#detail').showModal();
  $('#detail').scrollTop=0;
  $('#detail article').scrollTop=0;
  if(action==='view')void refreshDetail().catch(()=>{$('#detail [role=alert]').textContent='暂时无法刷新回执。';});
}
$('#confirm').onclick=async()=>{
  const task=operation;
  if(!task)return;
  const remove=task.action==='withdraw';
  const confirm=$('#confirm');
  const original = confirm.textContent;
  const modal = $('#detail');
  modal.oncancel = e=>e.preventDefault();
  modal.querySelectorAll('button').forEach(b=>b.disabled=true);
  try{
    if (remove) await api(task.action,{id:task.n.id});
    else await publishNotice(api,task.n,status=>{ $('#confirm').textContent=status; });
    if(operation!==task)return;
    $('#detail').close();
    if (!remove) composer.reset();
    operation=null;
    feedback(remove?'公告已撤回':'公告已发布');
    navigate(tab==='users'?'notices':tab);
  }catch(error){$('#detail [role=alert]').textContent=error.message;}
  finally{
    modal.oncancel=null;
    modal.querySelectorAll('button').forEach(b=>b.disabled=false);
    confirm.textContent=original;
  }
};
