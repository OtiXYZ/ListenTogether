// Runs as a separate Electron utility process with its own SQLite worker.
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const service=process.argv[3];
const load=module=>import(pathToFileURL(join(service,'server',module)));
const { createLocalServer } = await load('local-server.js');
const { createLocalMusicAccounts } = await load('music-account-service.js');

const channel = process.parentPort;
if (!channel || !process.argv[2]) throw Error('Launch from the desktop client');
const data = process.argv[2];
mkdirSync(data,{recursive:true,mode:0o700});
const accounts = createLocalMusicAccounts({directory:join(data,'music-accounts')});
const backend = createLocalServer({
  host:'127.0.0.1',port:0,
  dbPath:join(data,'desktop.sqlite'),
  env:{ MUSIC_ACCOUNTS:accounts, HOMEPAGE:'music.html' },
});
const server=backend.server;
const [route]=server.listeners('request');
server.removeListener('request',route);
let capability;
server.on('request',(req,res)=>{
  const permitted = capability && req.headers['x-tp-local'] === capability &&
    req.headers.host === '127.0.0.1:'+server.address()?.port;
  delete req.headers['x-tp-local'];
  if (!permitted) {
    res.writeHead(403,{'Cache-Control':'no-store','Connection':'close'});
    return res.end();
  }
  return route(req,res);
});
channel.once('message',async({data:token})=>{
  if (typeof token !== 'string' || token.length!==64) process.exit(1);
  capability=token;
  try {
    const {port}=await backend.listen(0,'127.0.0.1');
    channel.postMessage(port);
  } catch { process.exit(1); }
});
channel.on('message',({data:command})=>{
  if (command!=='quit') return;
  capability=null;
  server.closeAllConnections();
  void backend.close().then(()=>process.exit(0),()=>process.exit(1));
});
