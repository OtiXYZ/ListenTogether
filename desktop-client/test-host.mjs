import { mkdtempSync, copyFileSync, symlinkSync, writeFileSync,rmSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src=import.meta.dirname;
const root=mkdtempSync(join(src,'test-profile-'));
try {
  const manifest=JSON.parse(readFileSync(join(src,'package.json')));
  for (const file of [...manifest.build.files,'smoke-host.cjs']) copyFileSync(join(src,file),join(root,file));
  writeFileSync(join(root,'package.json'),JSON.stringify({name:'local-player-test',main:'smoke-host.cjs'}));
  symlinkSync(join(src,'desktop-service'),join(root,'desktop-service'),'junction');
  await promisify(execFile)(process.argv[2],[root,'--test-hidden','--disable-background-networking','--mute-audio',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--user-data-dir='+root,'--disable-component-update',
    '--no-first-run','--no-proxy-server'],{timeout:35000}).then(result=>{
      assert.match(result.stdout,/PASS embedded runtime/);
      console.log(result.stdout);
      console.log('PASS embedded host and SQLite exited with the player');
    },error=>{console.error(error.stdout,error.stderr?.slice(0,400));process.exitCode=1;});
} finally {
  rmSync(root,{recursive:true,force:true});
}
