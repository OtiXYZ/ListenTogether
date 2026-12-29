import { noticeTokens, inspectNotice, NOTICE_CHARACTERS, NOTICE_IMAGES, NOTICE_PART, NOTICE_UPLOAD_LIMIT } from '../public/notice-content.js';

export const NOTICE_BODY_LIMIT = 31_000;

// The legacy reverse proxies accept at most 32 KiB. Keep one bounded,
// unpublished upload per authenticated panel session, never in the feed.
export function acceptNoticePart(session, { requestId, offset, part }, time, bad) {
  if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId)
      || !Number.isSafeInteger(offset) || offset < 0 || typeof part !== 'string'
      || !part || part.length > NOTICE_PART || !/^[\x20-\x7e]+$/.test(part)
      || offset + part.length > NOTICE_UPLOAD_LIMIT) bad('notice-part', '图片数据不正确或过大。');
  if (!offset) session.upload = { id: requestId, data: '', until: time + 600000 };
  const upload = session.upload;
  if (upload?.id !== requestId || upload.until <= time || upload.data.length !== offset) {
    bad('notice-upload-expired', '图片上传中断，请重新确认发布。', 409);
  }
  upload.data += part;
  return { offset: upload.data.length };
}

function jpeg(url) {
  const prefix = 'data:image/jpeg;base64,';
  if (typeof url !== 'string' || !url.startsWith(prefix) || url.length > 450000) return false;
  const base64 = url.slice(prefix.length);
  if (base64.length % 4 || /[^a-z0-9+/=]/i.test(base64)) return false;
  let bytes;
  try { bytes = atob(base64); } catch { return false; }
  if (!bytes.startsWith('\xff\xd8\xff') || !bytes.endsWith('\xff\xd9')) return false;
  const size = at => bytes.charCodeAt(at)*256 + bytes.charCodeAt(at+1);
  for (let i = 2; i + 9 < bytes.length && bytes.charCodeAt(i) === 255;) {
    const type = bytes.charCodeAt(i+1);
    const length = size(i+2);
    if (length < 2 || i+2+length > bytes.length) return false;
    if (type === 0xc0 || type === 0xc2) {
      const h = size(i+5), w = size(i+7);
      return length >= 11 && h > 0 && w > 0 && Math.max(h,w) <= 2048;
    }
    i += 2 + length;
  }
  return false;
}

export function prepareNotice(data, session, time, bad) {
  const source = typeof data.content === 'string' ? data.content.trim() : '';
  if (!source || source.length > (data.format === 'markdown' ? NOTICE_CHARACTERS : 1000)) {
    bad('invalid-notice', '请检查公告正文及长度。');
  }
  if (data.format == null || data.format === 'text') {
    if (data.uploaded) bad('notice-images', '请切换到 Markdown 模式后插入图片。');
    return { content: source, document: null };
  }
  if (data.format !== 'markdown') bad('invalid-notice', '不支持这种正文格式。');
  let result;
  try { result = inspectNotice(noticeTokens(source)); }
  catch { bad('invalid-markdown', '正文结构太复杂，请简化嵌套后重试。'); }
  const { attachments, images, plain } = result;
  if (!plain) bad('empty-markdown', '请填写公告正文或添加图片。');
  if (images > NOTICE_IMAGES) bad('notice-image-limit', '每篇公告最多插入 6 张图片。');
  const assets = {};
  if (attachments.size) {
    const upload = session.upload;
    if (upload?.id !== data.requestId || upload.until <= time || upload.data.length !== data.uploaded) {
      bad('notice-images-missing', '配图尚未上传完成，请重新确认发布。', 409);
    }
    let decoded;
    try { decoded = JSON.parse(upload.data); }
    catch { bad('notice-images', '配图信息不完整，请重新选择。'); }
    for (const id of attachments) {
      if (!/^[1-9]\d{0,5}$/.test(id) || !jpeg(decoded?.[id])) bad('notice-images', '配图无效，请重新选择。');
      assets[id] = decoded[id];
    }
  }
  return { content: plain, document: JSON.stringify({ format: data.format, content: source, images: assets }) };
}
