import { join } from 'node:path';
import { mkdtemp, readFile, writeFile, rm, rename } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { bundleRenderer } from './renderer.mjs';
const client = import.meta.dirname;
const root = join(client,'..');
const output = await mkdtemp(join(client,'build-offline-'));
const name = 'desktop-service';
try {
  execFileSync(process.execPath,[join(root,'scripts/package-selfhost.mjs'),'--out',output,'--name',name],{cwd:root,stdio:'inherit'});
  execFileSync('tar',['-xzf',join(output,name+'.tar.gz'),'-C',output]);
  await bundleRenderer(join(output,name,'public'));
  // The desktop bundle has a private account database. Keep the normal site's
  // password/device login for this output even without a configured HTTPS origin.
  const serverFile=join(output,name,'server/local-server.js');
  const backend=await readFile(serverFile,'utf8');
  const marker='handler ??= createHandler({';
  if (!backend.includes(marker)) throw Error('Review account mode for this revision');
  await writeFile(serverFile,backend.replace(marker,marker+'\n    requireAccountPassword:true, requireAccountDevice:true,'));
  await rename(join(output,name),join(client,name));
  console.log('PASS offline desktop service prepared');
} finally {
  await rm(output,{force:true,recursive:true});
}
