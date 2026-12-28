// Assemble a portable directory from the vendor's unpacked win32-x64 runtime.
import { cpSync, readFileSync, mkdirSync, copyFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';
const manifest = createRequire(import.meta.url)('./package.json');
const src = import.meta.dirname;
const [sdkArg,destination] = process.argv.slice(2);
if (!sdkArg || !destination) throw Error('node package-windows.mjs <unpacked SDK> <new output directory>');
const sdk=resolve(sdkArg);
const out=resolve(destination);
const separation=relative(sdk,out);
if (!separation || (!separation.startsWith('..') && !isAbsolute(separation))) throw Error('Choose a new output outside the SDK.');
const electron = readFileSync(join(sdk,'electron.exe'));
const offset = electron.readUInt32LE(60);
if (electron.readUInt16LE(0)!==0x5a4d || electron.readUInt32LE(offset)!==0x4550 ||
    electron.readUInt16LE(offset+4)!==0x8664 ||
    readFileSync(join(sdk,'version'),'utf8').trim().replace(/^v/,'')!==manifest.devDependencies.electron) {
  throw Error('Expected the matching Electron Windows x64 runtime');
}
const files=manifest.build.files;
for (const file of files) readFileSync(join(src,file));
mkdirSync(out);
cpSync(sdk,out,{recursive:true});
const app=join(out,'resources','app');
if (!JSON.parse(readFileSync(join(src,'site.json'))).site) {
  cpSync(join(src,'desktop-service'),join(out,'resources','desktop-service'),{recursive:true});
} else {
  cpSync(join(src,'desktop-service/public'),join(out,'resources/desktop-service/public'),{recursive:true});
}
mkdirSync(app);
for (const file of files) copyFileSync(join(src,file),join(app,file));
writeFileSync(join(app,'package.json'),JSON.stringify({name:manifest.name,version:manifest.version,buildNumber:manifest.buildNumber,main:manifest.main}));
renameSync(join(out,'electron.exe'),join(out,manifest.build.productName+'.exe'));
console.log('Windows x64 便携目录已生成，请保留整个目录。');
