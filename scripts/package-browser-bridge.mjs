import {createHash,createPublicKey} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,rmSync,renameSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);if(![2,4].includes(args.length)||args[0]!=='--public-config'||(args.length===4&&(args[2]!=='--revision'||!/^r\d{3}[a-z]?$/.test(args[3]))))throw Error('Usage: node scripts/package-browser-bridge.mjs --public-config <public-key.json> [--revision r021b]');
const revision=args[3]||'r021';
const input=JSON.parse(readFileSync(resolve(args[1]),'utf8'));
if(input.origin!=='https://otisuki.xyz'||input.path!=='/music/'||typeof input.publicKeySpki!=='string')throw Error('Unexpected deployment origin or key');
const der=Buffer.from(input.publicKeySpki,'base64');if(der.toString('base64')!==input.publicKeySpki)throw Error('Non-canonical public key');
const pub=createPublicKey({key:der,type:'spki',format:'der'});if(pub.asymmetricKeyType!=='rsa'||pub.asymmetricKeyDetails.modulusLength<2048)throw Error('Invalid deployment public key');
const digest=createHash('sha256').update(der).digest('hex');const keyId=digest.slice(0,16);const extensionId=digest.slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
if(input.keyId!==keyId||input.extensionId!==extensionId)throw Error('Deployment key identifiers do not match');
const files=['manifest.json','config.js','bridge-core.js','background.js','confirm.html','confirm.js','confirm.css','README.md'];
const source=join(root,'deploy/netease-browser-bridge');const stage=mkdtempSync(join(tmpdir(),'lt-browser-extension-'));const out=join(root,`output/netease-browser-bridge-${revision}-`+keyId);
if(existsSync(out))throw Error('Refusing to overwrite an immutable extension build');
const sha=b=>createHash('sha256').update(b).digest('hex');const inventory=[];
try{
 for(const name of files){const p=join(source,name);if(!lstatSync(p).isFile()||lstatSync(p).isSymbolicLink())throw Error('Unexpected extension source');let bytes=readFileSync(p);
  if(name==='manifest.json'){const m=JSON.parse(bytes);if(m.manifest_version!==3||JSON.stringify(m.optional_permissions)!=='["cookies"]'||JSON.stringify(m.optional_host_permissions)!=='["https://music.163.com/*"]'||JSON.stringify(m.externally_connectable)!=='{"matches":["https://otisuki.xyz/music/*"]}'||m.permissions?.length||m.host_permissions?.length||m.content_scripts?.length||m.web_accessible_resources?.length)throw Error('Review changed extension permissions');m.key=input.publicKeySpki;bytes=Buffer.from(JSON.stringify(m,null,2)+'\n');}
  if(name==='config.js')bytes=Buffer.from(`// Fixed deployment public key; no private key is included.\nexport const SERVER_PUBLIC_KEY_SPKI = ${JSON.stringify(input.publicKeySpki)};\nexport const KEY_ID = ${JSON.stringify(keyId)};\nexport const EXTENSION_ID = ${JSON.stringify(extensionId)};\n`);
  if(name==='README.md')bytes=Buffer.from(`# 同频网易云连接器：可安装构建 ${revision}\n\n本包已固定生产服务器公钥，不包含私钥。扩展ID：${extensionId}；公钥标识：${keyId}。\n\n安装和连接须经本人确认：\n1. 仅在电脑 Edge / Chrome 使用；先在网易云官网正常登录。\n2. 解压本包，在浏览器扩展管理页启用开发人员模式，选择“加载解压缩的扩展”并选取此文件夹。\n3. 回到 https://otisuki.xyz/music/ 的“音乐账号”，点“连接官网登录”，在连接器窗口逐次确认，再由浏览器询问网易云站点 Cookie 权限。\n4. 此包仅连接当前同频会话，手机和其他浏览器不自动继承。连接成功仍需实际会员和无损音源验收。\n5. 可随时关闭或卸载扩展。已经交同频保存的授权需在同频“音乐账号”中“断开连接”清除，卸载扩展不会自动清除服务器授权。\n\n下面为源码说明（其中模板描述适用于源码目录；本构建已填好固定公钥配置）。\n\n`+bytes.toString('utf8'));
  writeFileSync(join(stage,name),bytes,{mode:0o644});inventory.push({path:name,sha256:sha(bytes),bytes:bytes.length});
 }
 const archive=join(stage,'bridge.zip');execFileSync('zip',['-X','-q',archive,...files],{cwd:stage,stdio:'pipe'});const archiveBytes=readFileSync(archive);const members=execFileSync('unzip',['-Z1',archive],{encoding:'utf8'}).trim().split('\n');if(JSON.stringify(members)!==JSON.stringify(files))throw Error('Unexpected archive member');
 mkdirSync(join(root,'output'),{recursive:true});mkdirSync(out,{mode:0o755});for(const name of files)writeFileSync(join(out,name),readFileSync(join(stage,name)),{mode:0o644,flag:'wx'});
 const publicZip=join(root,'public/netease-browser-bridge.zip');const next=join(root,'public/.netease-browser-bridge.zip.next');writeFileSync(next,archiveBytes,{mode:0o644});renameSync(next,publicZip);
 const report={revision,keyId,extensionId,archive:'public/netease-browser-bridge.zip',sha256:sha(archiveBytes),bytes:archiveBytes.length,unpacked:out,files:inventory};writeFileSync(join(root,'output/netease-browser-bridge-build.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({keyId,extensionId,sha256:report.sha256,bytes:report.bytes,unpacked:out}));
}finally{rmSync(stage,{recursive:true,force:true});}
