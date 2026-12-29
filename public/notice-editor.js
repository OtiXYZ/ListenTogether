import {
  inspectNotice, noticeTokens, renderNotice, NOTICE_CHARACTERS, NOTICE_IMAGES, NOTICE_PART, NOTICE_UPLOAD_LIMIT,
} from './notice-content.js';

const patterns = {
  heading:['## ','小标题',''], bold:['**','加粗文字','**'], italic:['*','斜体文字','*'],
  list:['- ','列表项',''], quote:['> ','引用内容',''], link:['[','链接文字','](https://)'],
};

async function compressImage(file) {
  if (!['image/jpeg','image/webp','image/png'].includes(file.type) || file.size > 12*1024*1024) {
    throw Error('请选择 12 MB 以内的 JPG、PNG 或 WebP 图片。');
  }
  const img = new Image();
  const url = URL.createObjectURL(file);
  try {
    img.src = url;
    await img.decode();
  } catch { throw Error('无法读取图片，请检查文件格式。'); }
  finally { URL.revokeObjectURL(url); }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw Error('当前浏览器暂时无法压缩图片。');
  for (const size of [1920,1440,1080,800]) {
    const scale = Math.min(1,size/Math.max(img.naturalWidth,img.naturalHeight));
    canvas.width = Math.max(1,Math.round(img.naturalWidth*scale));
    canvas.height = Math.max(1,Math.round(img.naturalHeight*scale));
    context.fillStyle = '#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(img,0,0,canvas.width,canvas.height);
    const data = canvas.toDataURL('image/jpeg',.86);
    if (data.startsWith('data:image/jpeg;base64,') && data.length <= 450000) return data;
  }
  throw Error('图片仍然过大，请裁剪后重试。');
}

export function noticeEditor(dialog) {
  const form = dialog.querySelector('form');
  const input = form.elements.content;
  const format = form.elements.format;
  const select = dialog.querySelector('#notice-pictures');
  const error = dialog.querySelector('[role=alert]');
  const hint = dialog.querySelector('#compose-help');
  const output = dialog.querySelector('.compose-output');
  const toolbar = dialog.querySelector('.format-tools');
  const assets = new Map();
  const submit = form.querySelector('footer .primary');
  let generation = 0, serial = 0;

  function documentValue() {
    const data = { content:input.value.trim(), format:format.value, images:{} };
    if (data.format !== 'markdown') return data;
    let result;
    try { result=inspectNotice(noticeTokens(data.content)); }
    catch { throw Error('正文结构太复杂，请简化嵌套后重试。'); }
    if (result.images > NOTICE_IMAGES) throw Error('每篇公告最多插入 6 张图片。');
    if (data.content && !result.plain) throw Error('请填写正文或插入图片。');
    for (const id of result.attachments) {
      if (!assets.has(id)) throw Error('本地配图已失效，请删除对应标记后重新插入。');
      data.images[id] = assets.get(id);
    }
    if (JSON.stringify(data.images).length > NOTICE_UPLOAD_LIMIT) throw Error('配图总量过大，请减少图片或缩小尺寸。');
    return data;
  }
  function update() {
    const markdown = format.value === 'markdown';
    const limit = markdown ? NOTICE_CHARACTERS : 1000;
    input.maxLength = limit;
    input.setCustomValidity(input.value.length > limit ? '正文超过长度限制。' : '');
    dialog.querySelector('#compose-count').textContent = input.value.length.toLocaleString('zh-CN') + ' / ' + limit.toLocaleString('zh-CN');
    toolbar.hidden = !markdown || !output.hidden;
    hint.textContent = submit.disabled ? '正在处理图片…' : markdown
      ? '可粘贴或拖入图片，也可用 ![说明](https://…)。最多 6 张。'
      : '纯文本保留换行，按原样显示所有符号。';
    if (output.hidden) return;
    try {
      const value = documentValue();
      if (value.content) renderNotice(output, value);
      else output.textContent = '写下正文后可在这里预览。';
    } catch (err) { output.replaceChildren(); error.textContent=err.message; }
  }
  function pane(write) {
    input.hidden = !write;
    output.hidden = write;
    dialog.querySelectorAll('[data-pane]').forEach(button=>{
      button.setAttribute('aria-pressed',String((button.dataset.pane === 'write') === write));
    });
    error.textContent='';
    update();
    if (write && dialog.open) input.focus();
  }
  function replace(text, from = text.length, to = from) {
    const start = input.selectionStart, end = input.selectionEnd;
    if (input.value.length + text.length - (end-start) > input.maxLength) throw Error('正文已达长度上限，请删减后重试。');
    input.setRangeText(text, start, end, 'end');
    input.focus();
    input.setSelectionRange(start+from,start+to);
    input.dispatchEvent(new Event('input',{ bubbles:true }));
  }
  function insert(name) {
    const [prefix,sample,suffix] = patterns[name];
    const value = input.value.slice(input.selectionStart,input.selectionEnd) || sample;
    const lead = !suffix && input.selectionStart && input.value[input.selectionStart-1] !== '\n' ? '\n' : '';
    const inner = suffix ? value : value.replaceAll('\n','\n'+prefix);
    const text = lead+prefix+inner+suffix;
    const from = lead.length+prefix.length;
    if (name === 'link') replace(text,text.length-9,text.length-1);
    else replace(text,from,from+inner.length);
  }
  async function addImages(files) {
    if (submit.disabled || !files.length || format.value !== 'markdown') return;
    const current = generation;
    const at = input.selectionStart, end = input.selectionEnd;
    const original = input.value;
    submit.disabled = true;
    error.textContent='';
    update();
    try {
      const present = inspectNotice(noticeTokens(input.value));
      if (present.images+files.length > NOTICE_IMAGES) throw Error('每篇公告最多插入 6 张图片。');
      const lines = [];
      for (const file of files) {
        const data = await compressImage(file);
        if (current !== generation) return;
        const id = String(++serial);
        const alt = file.name.replace(/\.[^.]+$/, '').replace(/[\[\]\\\n\r*\x60]/g,'').slice(0,48) || '图片';
        assets.set(id,data);
        lines.push('!['+alt+'](attachment:'+id+')');
      }
      if (input.value !== original || format.value !== 'markdown') throw Error('正文已更改，请在目标位置重新插入图片。');
      input.setSelectionRange(at,end);
      pane(true);
      replace((at && !original.slice(0,at).endsWith('\n') ? '\n\n' : '')+lines.join('\n\n')+'\n\n');
      documentValue();
    } catch (err) { if (current === generation) error.textContent = err.message; }
    finally {
      if (current === generation) {
        submit.disabled = false;
        update();
      }
    }
  }
  const markdownFile = dialog.querySelector('#markdown-file');
  dialog.querySelector('#load-markdown').onclick = () => markdownFile.click();
  markdownFile.onchange = async () => {
    const [file] = markdownFile.files;
    markdownFile.value = '';
    if (!file) return;
    const current = generation;
    try {
      if (file.size > NOTICE_CHARACTERS * 4 || !/\.(md|markdown)$/i.test(file.name)) {
        throw Error('请选择不超过 6,000 字的 Markdown 文件。');
      }
      const source = (await file.text()).replaceAll('\r\n', '\n').trim();
      if (generation !== current || !dialog.open) return;
      if (!source || source.includes('\0')) throw Error('请检查文件内容并使用 UTF-8 编码。');
      if (source.length + input.value.length - (input.selectionEnd-input.selectionStart) > NOTICE_CHARACTERS) {
        throw Error('导入后正文超过 6,000 字，请删减后再试。');
      }
      format.value='markdown';
      pane(true);
      replace(source);
      if (/!\[[^\]]*\]\((?!https:|attachment:)/i.test(source)) {
        hint.textContent='请用插图按钮补上文件中的本地图片，或改用 HTTPS 图片地址。';
      }
    } catch (err) { if (generation === current) error.textContent = err.message; }
  };
  input.addEventListener('input',()=>{ error.textContent='';update(); });
  format.onchange = () => {
    if (format.value === 'text' && /!\[[^\]]*\]\(attachment:/.test(input.value)) {
      format.value='markdown';
      error.textContent='纯文本无法显示配图，请先删除正文里的本地图片标记。';
      return;
    }
    error.textContent='';
    update();
  };
  dialog.querySelectorAll('[data-pane]').forEach(btn=>{ btn.onclick=()=>pane(btn.dataset.pane==='write'); });
  toolbar.onclick = event => {
    const name=event.target.closest('[data-format]')?.dataset.format;
    if (name==='picture') return select.click();
    if (name) try { insert(name); } catch (err) { error.textContent=err.message; }
  };
  select.onchange = () => { void addImages([...select.files]); select.value=''; };
  input.onpaste = event => {
    const files = [...event.clipboardData.files].filter(file=>file.type.startsWith('image/'));
    if (files.length) { event.preventDefault(); void addImages(files); }
  };
  input.ondragover = event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); };
  input.ondrop = event => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    void addImages([...event.dataTransfer.files]);
  };
  input.onkeydown = event => {
    if (format.value!=='markdown' || (!event.ctrlKey && !event.metaKey) || event.isComposing) return;
    const name = { b:'bold',i:'italic',k:'link' }[event.key.toLowerCase()];
    if (name) {
      event.preventDefault();
      try { insert(name); } catch (err) { error.textContent=err.message; }
    }
  };
  return {
    reset() {
      generation++;
      serial=0;
      assets.clear();
      form.reset();
      submit.disabled=false;
      output.replaceChildren();
      pane(true);
    },
    read() {
      if (submit.disabled) throw Error('请等待图片处理完成。');
      return documentValue();
    },
  };
}

export async function publishNotice(api, draft, progress) {
  const { images, ...payload } = draft;
  if (images && Object.keys(images).length) {
    const json = JSON.stringify(images);
    for (let offset=0;offset<json.length;offset+=NOTICE_PART) {
      const part = json.slice(offset, offset+NOTICE_PART);
      progress('正在上传配图 · '+Math.floor(offset/json.length*100)+'%');
      const result=await api('notice-upload',{ requestId:draft.requestId, offset, part });
      if (result.offset !== offset+part.length) throw Error('图片上传中断，请重试。');
    }
    payload.uploaded=json.length;
  }
  progress('正在发布…');
  return api('publish',payload);
}
