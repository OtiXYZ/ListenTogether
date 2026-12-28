// Offline producer. Signing is delegated to the release environment via stdin.
const fs=require('node:fs');
const {join,resolve}=require('node:path');
const {gzipSync}=require('node:zlib');
const {createPublicKey,sign,createPrivateKey}=require('node:crypto');
const {types,target,sha256,validate}=require('./updates.cjs');
const {site,bootstrap}=require('./site.json');
const {version}=require('./package.json');
const revision=Number(process.argv[2]);
if (!site || !Number.isSafeInteger(revision) || revision<1 || !process.argv[3]) {
  throw Error('node release-ui.cjs <revision> <new-output-directory> < signing.pem');
}
const publicRoot=join(__dirname,'desktop-service','public');
const files={};
for (const file of fs.readdirSync(publicRoot,{recursive:true,withFileTypes:true})) {
  if (!file.isFile() || !Object.hasOwn(types,file.name.split('.').pop())) continue;
  const path=join(file.parentPath,file.name);
  const key=path.slice(publicRoot.length+1).replaceAll('\\','/');
  // Large offline font families ship with the native app. The UI loader
  // falls back to its bundled files when a patch omits that path.
  if (key.startsWith('fonts/')) continue;
  files[key]=fs.readFileSync(path).toString('base64');
}
validate(files,bootstrap);
const bytes=gzipSync(JSON.stringify(files));
if (bytes.length>32*1024*1024) throw Error('Desktop UI exceeds download limit');
const key=createPrivateKey(fs.readFileSync(0));
const pinned=fs.readFileSync(join(__dirname,'web-update-public-key.txt'),'utf8').trim();
if (createPublicKey(key).export({format:'der',type:'spki'}).toString('base64')!==pinned) throw Error('Wrong release key');
const sha=sha256(bytes);
const payload=Buffer.from(JSON.stringify({target,shell:version,origin:site,revision,sha256:sha}));
const manifest={payload:payload.toString('base64url'),signature:sign('sha256',payload,key).toString('base64url')};
const out=resolve(process.argv[3]);
fs.mkdirSync(out,{mode:0o700});
fs.writeFileSync(join(out,sha+'.gz'),bytes);
fs.writeFileSync(join(out,'manifest.json'),JSON.stringify(manifest));
console.log('Verified static bundle ready for desktop-updates/'+version+'/');
