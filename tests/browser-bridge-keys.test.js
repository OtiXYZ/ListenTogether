import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,stat,rm,symlink,chmod,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {loadBrowserBridgeKey} from '../server/browser-bridge-keys.js';

test('browser encryption key is private and stable across restarts',async t=>{
 const d=await mkdtemp(join(tmpdir(),'lt-browser-key-'));t.after(()=>rm(d,{recursive:true,force:true}));const p=join(d,'accounts','netease-browser-bridge.key');
 const first=loadBrowserBridgeKey(p);const before=await readFile(p);const second=loadBrowserBridgeKey(p);
 assert.equal(first.type,'private');assert.equal(first.asymmetricKeyDetails.modulusLength,2048);assert.deepEqual(first.export({format:'der',type:'pkcs8'}),second.export({format:'der',type:'pkcs8'}));assert.deepEqual(await readFile(p),before);assert.equal((await stat(p)).mode&0o777,0o600);
});
test('browser encryption key refuses symlinks and broad file permissions',async t=>{
 const d=await mkdtemp(join(tmpdir(),'lt-browser-key-'));t.after(()=>rm(d,{recursive:true,force:true}));const p=join(d,'real.key');loadBrowserBridgeKey(p);const s=join(d,'link.key');await symlink(p,s);
 assert.throws(()=>loadBrowserBridgeKey(s),e=>e.code==='BROWSER_BRIDGE_KEY_UNSAFE');if(process.platform!=='win32'){await chmod(p,0o644);assert.throws(()=>loadBrowserBridgeKey(p),e=>e.code==='BROWSER_BRIDGE_KEY_UNSAFE');}
});
