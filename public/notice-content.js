import { lexer } from './marked.js';

export const NOTICE_CHARACTERS = 6000;
export const NOTICE_IMAGES = 6;
export const NOTICE_UPLOAD_LIMIT = 1_500_000;
export const NOTICE_PART = 24000;

export function noticeTokens(source) {
  return lexer(source.trim(), { gfm: true, breaks: true });
}

function children(token) {
  if (token.type === 'list') return token.items;
  if (token.type === 'table') return [...token.header, ...token.rows.flat()];
  return token.tokens;
}

// Inspect only parsed images. Examples in code blocks and escaped text are literal.
export function inspectNotice(tokens) {
  const attachments = new Set();
  let images = 0;
  const text = nodes => nodes.map(token => {
    if (token.type === 'image') {
      images++;
      if (token.href.startsWith('attachment:')) attachments.add(token.href.slice(11));
      return '【' + (token.text || '图片') + '】';
    }
    const parts = children(token);
    if (parts) return text(parts) + (['heading','paragraph','list_item','blockquote','table'].includes(token.type) ? '\n' : '');
    return token.type === 'br' ? '\n' : token.type === 'space' ? '\n\n' : token.text || '';
  }).join('');
  const plain = text(tokens).replace(/\n{3,}/g, '\n\n').trim();
  return { attachments, images, plain };
}

function webURL(href, image) {
  if (!/^https?:\/\//i.test(href) || /[\u0000-\u0020\\]/u.test(href)) return null;
  try {
    const url = new URL(href);
    if (url.username || url.password || (image && url.protocol !== 'https:')) return null;
    return url.href;
  } catch { return null; }
}

function imageNode(token, images) {
  const alt = token.text || '公告配图';
  const id = token.href.startsWith('attachment:') ? token.href.slice(11) : '';
  const asset = id && Object.hasOwn(images, id) && images[id];
  const src = asset && asset.startsWith('data:image/jpeg;base64,') ? asset : webURL(token.href, true);
  const label = message => document.createTextNode('〔' + alt + ' · ' + message + '〕');
  if (!src) return label('请选择本地图片或使用 HTTPS 图片地址');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'notice-illustration';
  button.setAttribute('aria-label', '放大查看' + alt);
  const img = document.createElement('img');
  img.alt = alt;
  img.loading = 'lazy';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.onerror = () => button.replaceWith(label('图片加载失败'));
  img.src = src;
  button.append(img);
  button.onclick = () => {
    const viewer = document.createElement('dialog');
    viewer.className = 'notice-viewer';
    viewer.setAttribute('aria-label', alt);
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', '关闭大图');
    const picture = img.cloneNode();
    picture.loading = 'eager';
    viewer.append(picture, close);
    const owner = button.closest('dialog');
    (owner || document.body).append(viewer);
    viewer.onclick = () => viewer.close();
    viewer.onclose = () => viewer.remove();
    owner?.addEventListener('close', () => viewer.close(), { once:true, signal:cleanupOnClose(viewer) });
    viewer.showModal();
  };
  return button;
}

function cleanupOnClose(dialog) {
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort(), { once:true });
  return controller.signal;
}

const tags = {
  paragraph:'p', blockquote:'blockquote', strong:'strong', em:'em', del:'del', list_item:'li',
  codespan:'code', br:'br', hr:'hr', link:'a',
};

// Never feed Markdown or user HTML to an HTML parser. The editor and all player
// surfaces use this same allowlist of elements and attributes.
export function renderNotice(container, { content, format, images = {} }) {
  container.replaceChildren();
  container.classList.add('notice-body');
  if (format !== 'markdown') {
    const paragraph = document.createElement('p');
    paragraph.textContent = content;
    paragraph.className = 'notice-plain';
    container.append(paragraph);
    return;
  }
  function append(parent, tokens) {
    for (const t of tokens) {
      if (t.type === 'space') continue;
      if (t.type === 'image') { parent.append(imageNode(t, images)); continue; }
      if (t.type === 'text' && t.tokens) { append(parent, t.tokens); continue; }
      if (t.type === 'table') {
        const table = document.createElement('table');
        const wrap = document.createElement('div');
        wrap.className = 'notice-table';
        for (const [i, row] of [t.header, ...t.rows].entries()) {
          const tr = table.insertRow();
          for (const cell of row) {
            const td = document.createElement(i ? 'td' : 'th');
            append(td, cell.tokens);
            tr.append(td);
          }
        }
        wrap.append(table);
        parent.append(wrap);
        continue;
      }
      if (t.type === 'code') {
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = t.text;
        pre.append(code);
        parent.append(pre);
        continue;
      }
      if (t.type === 'checkbox') { parent.append(t.checked ? '☑ ' : '☐ '); continue; }
      let tag = Object.hasOwn(tags, t.type) ? tags[t.type] : null;
      if (t.type === 'heading') tag = 'h' + Math.min(6, t.depth + 2);
      if (t.type === 'list') tag = t.ordered ? 'ol' : 'ul';
      const href = tag === 'a' && webURL(t.href, false);
      if (tag === 'a' && !href) tag = 'span';
      if (!tag) { parent.append(t.text || ''); continue; }
      const el = document.createElement(tag);
      if (href) {
        el.href = href;
        el.target = '_blank';
        el.rel = 'noopener noreferrer';
      }
      if (tag === 'ol') el.start = t.start;
      const parts = children(t);
      if (parts) append(el, parts);
      parent.append(el);
    }
  }
  append(container, noticeTokens(content));
}
