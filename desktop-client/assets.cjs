const { readFile } = require('node:fs/promises');
const { readdirSync } = require('node:fs');
const { join } = require('node:path');

const {types}=require('./updates.cjs');

function installUI(ses,root,folder,update) {
  const assets=new Map();
  let files = [];
  try { files = readdirSync(folder,{recursive:true,withFileTypes:true}); }
  catch { /* The packaged recovery screen remains available outside this directory. */ }
  for (const file of files) {
    if (!file.isFile()) continue;
    const path=join(file.parentPath,file.name);
    const key=path.slice(folder.length+1).replaceAll('\\','/');
    assets.set(new URL(key,root).pathname,path);
  }
  const patches=new Map();
  for (const [key,bytes] of update || []) patches.set(new URL(key,root).pathname,bytes);
  ses.protocol.handle('https',async request=>{
    const url=new URL(request.url);
    if (url.origin===root.origin && request.method==='GET' && !url.pathname.startsWith('/api/')) {
      const patch=patches.get(url.pathname);
      const file=assets.get(url.pathname);
      if (patch || file) {
        // Serve packaged bytes directly, including when Chromium's network
        // service is offline or recovering. The path only comes from the index.
        const type=types[url.pathname.split('.').pop()] || 'application/octet-stream';
        const bytes=patch ?? await readFile(file);
        return new Response(bytes,{headers:{'Content-Type':type,'Cache-Control':'no-store'}});
      }
      if (url.pathname === new URL('music.html',root).pathname) return Response.error();
    }
    if (url.origin===root.origin && !['GET','HEAD'].includes(request.method)) {
      // The protocol callback omits Chromium's generated Origin on writes.
      // Only relay a write initiated by our own page to the same site.
      if (!request.referrer || new URL(request.referrer).origin!==root.origin ||
          request.mode==='navigate' ||
          (request.headers.has('origin') && request.headers.get('origin')!==root.origin)) {
        return new Response(null,{status:403});
      }
      const headers=new Headers(request.headers);
      headers.set('Origin',root.origin);
      return ses.fetch(request.url,{method:request.method,body:request.body,duplex:'half',headers,
        signal:request.signal,redirect:'manual',bypassCustomProtocolHandlers:true});
    }
    return ses.fetch(request,{bypassCustomProtocolHandlers:true});
  });
}
module.exports={installUI};
