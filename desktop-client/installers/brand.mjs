// Run only on an unsigned, unpacked desktop application, before code signing.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NtExecutable, NtExecutableResource } from 'pe-library';
import { Data, Resource } from 'resedit';

const [root, buildArg = '0'] = process.argv.slice(2);
if (!root) throw new Error('Usage: node brand.mjs <unpacked application folder> [build number]');
const info = JSON.parse(readFileSync(join(root, 'resources/app/package.json'), 'utf8'));
const files = readdirSync(root).filter(name => name.toLowerCase().endsWith('.exe'));
if (files.length !== 1 || !/^\d+\.\d+\.\d+$/.test(info.version) || info.name !== 'tongpin-desktop')
  throw new Error('Expected a Tongpin desktop folder with one executable and an x.y.z version');
const parts = [...info.version.split('.').map(Number), Number(info.buildNumber ?? buildArg)];
if (!parts.every(n => Number.isInteger(n) && n >= 0 && n < 65535)) throw new Error('Invalid file version');
const path = join(root, files[0]);
const input = readFileSync(path);
if (input.readUInt16LE(input.readUInt32LE(60) + 4) !== 0x8664) throw new Error('Expected Windows x64');
const exe = NtExecutable.from(input);
const resources = NtExecutableResource.from(exe);
const icon = Data.IconFile.from(readFileSync(fileURLToPath(new URL('art/app.ico', import.meta.url))));
const group = Resource.IconGroupEntry.fromEntries(resources.entries)[0];
if (!group) throw new Error('Missing Electron icon group');
Resource.IconGroupEntry.replaceIconsForResource(resources.entries,group.id,group.lang,icon.icons.map(i=>i.data));
const version = Resource.VersionInfo.fromEntries(resources.entries)[0];
version.setFileVersion(...parts,1033);
version.setProductVersion(...parts,1033);
version.setStringValues({ lang:1033, codepage:1200 }, {
  CompanyName:'同频', FileDescription:'同频桌面端', ProductName:'同频', InternalName:'Tongpin',
  OriginalFilename:basename(path), ProductVersion:info.version, FileVersion:parts.join('.'),
  LegalCopyright:'同频 · Electron and Chromium licenses included'
});
version.outputToResourceEntries(resources.entries);
resources.outputResource(exe);
writeFileSync(path, Buffer.from(exe.generate()));
console.log(basename(path), parts.join('.'), icon.icons.length, 'icon sizes');
