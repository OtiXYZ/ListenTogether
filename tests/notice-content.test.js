import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { inspectNotice, noticeTokens, renderNotice } from '../public/notice-content.js';
import { publishNotice } from '../public/notice-editor.js';

function body(t) {
  const { window } = new JSDOM('<body><article></article></body>',{ url:'https://example.org/' });
  const old = Object.getOwnPropertyDescriptor(globalThis,'document');
  globalThis.document = window.document;
  t.after(()=>{
    window.close();
    if (old) Object.defineProperty(globalThis,'document',old);
    else delete globalThis.document;
  });
  return document.querySelector('article');
}

test('the reader and publisher share structured Markdown and keep legacy content literal',t=>{
  const node = body(t);
  const content = '## 标题\n\n**更新**，*斜体*，~~过期~~\n\n- 一\n- 二\n\n> 提示\n\n| 标题 | 文字 |\n|---|---|\n|A|B|\n\n`code`\n\n![封面](attachment:2)';
  const tokens = inspectNotice(noticeTokens(content));
  assert.deepEqual([...tokens.attachments],['2']);
  assert.equal(tokens.images,1);
  assert.ok(tokens.plain.includes('标题'));
  assert.ok(!tokens.plain.includes('attachment:'));
  renderNotice(node,{content,format:'markdown',images:{2:'data:image/jpeg;base64,/9j/2Q=='}});
  for(const selector of ['h4','strong','em','del','blockquote','th','td','code','img']) {
    assert.ok(node.querySelector(selector),selector);
  }
  assert.equal(node.querySelector('img').alt,'封面');
  assert.equal(node.querySelectorAll('li').length,2);
  renderNotice(node,{content});
  assert.equal(node.textContent,content);
  assert.equal(node.querySelector('img,strong,em,li'),null);
});

test('untrusted HTML stays literal, active URL schemes and raw data images are never activated',t=>{
  const node=body(t);
  for (const value of ['<svg onload=alert(1)>','<script>alert(0)</script>', '<iframe src="https://example.org/">',
    '[test](javascript:alert(1))','![image](data:image/svg+xml,hi)','![test](http://example.org/not-secure.jpg)',
    '[x](https://root:example@example.org)','![test](file:///etc/example)','[a](//example.test)','![img](attachment:__proto__)']) {
    renderNotice(node,{format:'markdown',content:value});
    assert.equal(node.querySelector('svg,script,iframe,a,img,[onload],[onerror]'),null,value);
  }
  renderNotice(node,{format:'markdown',content:'[更多](https://example.org/help) ![示意图](https://example.org/pic.jpg)'});
  const link=node.querySelector('a');
  assert.equal(link.href,'https://example.org/help');
  assert.equal(link.rel,'noopener noreferrer');
  assert.equal(node.querySelector('img').referrerPolicy,'no-referrer');
  assert.equal(inspectNotice(noticeTokens('`![图片](attachment:1)`')).images,0);
});

test('picture transfer uses the expected draft and offset, stays within proxy limits and fails closed on interruption',async()=>{
  let sent='', committed;
  const draft={requestId:crypto.randomUUID(),images:{1:'data:image/jpeg;base64,'+'x'.repeat(49000)},format:'markdown',content:'![封面](attachment:1)'};
  await publishNotice(async(path,data)=>{
    assert.ok(Buffer.byteLength(JSON.stringify(data))<32000);
    if(path==='publish') { committed=data; return {id:5}; }
    assert.equal(path,'notice-upload');
    assert.equal(data.offset,sent.length);
    assert.equal(data.requestId,draft.requestId);
    sent+=data.part;
    return {offset:sent.length};
  },draft,()=>{});
  assert.deepEqual(JSON.parse(sent),draft.images);
  assert.equal(committed.uploaded,sent.length);
  assert.equal(committed.images,undefined);
  let attempts=0;
  await assert.rejects(publishNotice(async()=>{ attempts++; return {offset:2}; },draft,()=>{}));
  assert.equal(attempts,1);
});
