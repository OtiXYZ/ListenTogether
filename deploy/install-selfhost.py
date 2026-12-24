#!/usr/bin/env python3
"""Install the reviewed first release without replacing other hosted applications."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
import tarfile
import time
import urllib.request


if not __debug__:
    raise RuntimeError("Deployment requires Python assertion checks")


def private_stage(path):
    root = Path(os.environ.get('TONGPIN_STAGE_ROOT', '/root/release-staging'))
    if Path('/root') not in root.parents or root.resolve(strict=True) != root:
        raise ValueError('TONGPIN_STAGE_ROOT must be a real subdirectory of /root')
    directory = (root / path).resolve(strict=True)
    if root not in directory.parents or not directory.is_dir():
        raise ValueError('Use a private stage below TONGPIN_STAGE_ROOT')
    return directory


def deployment_file(key, default=''):
    raw = os.environ.get(key, default)
    path = Path(raw)
    if (not re.fullmatch(r'/(?!/)[A-Za-z0-9_./-]+', raw) or '..' in path.parts
            or str(path) != raw or path.is_symlink() or not path.is_file()):
        raise ValueError(f'{key} must name an existing regular file by absolute path')
    return path


VHOST = deployment_file('TONGPIN_NGINX_VHOST')
ANCHOR_ROUTE = deployment_file('TONGPIN_NGINX_ANCHOR')
PROTECTED = [deployment_file('TONGPIN_PROTECTED_ROUTE_1'),
             deployment_file('TONGPIN_PROTECTED_ROUTE_2'), ANCHOR_ROUTE]
MUSIC_ROUTE = Path('/etc/listentogether/nginx-music.conf')
NGINX = deployment_file('TONGPIN_NGINX_BIN', '/usr/sbin/nginx')
if not os.access(NGINX, os.X_OK):
    raise ValueError('TONGPIN_NGINX_BIN must be executable')
routes = [VHOST, *PROTECTED, NGINX]
if MUSIC_ROUTE.exists():
    routes.append(MUSIC_ROUTE)
if any(path.samefile(other) for i, path in enumerate(routes) for other in routes[:i]):
    raise ValueError('Deployment files must be distinct')

RELEASE = 'listentogether-20261105-music-r002'
ARCHIVE_SHA256 = '98157b11f433be6920c0c123dc212514b2dcfeedb58a10c86b7281f768291d5b'
DATA_SHA256 = '3b1e93f59ebc9532a39cb76f551e507185084ebaa877aef3a338472334d774a8'
STAGE = private_stage('20261105-music-r002')
ROOT = Path('/opt/listentogether')
STATE = Path('/var/lib/listentogether')
CONFIG = Path('/etc/listentogether')
UNIT = Path('/etc/systemd/system/listentogether.service')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def command(args):
    result = subprocess.run(args, text=True, capture_output=True, timeout=45)
    if result.returncode:
        raise RuntimeError(f'{args[0]} failed: {(result.stderr or result.stdout)[-1600:]}')
    return result.stdout.strip()


def atomic(path, data, mode=0o644):
    temporary = path.with_name(path.name + '.listentogether-tmp')
    with temporary.open('xb') as handle:
        handle.write(data)
    temporary.chmod(mode)
    os.replace(temporary, path)


archive = STAGE / f'{RELEASE}.tar.gz'
source_data = STAGE / 'library-export.json'
assert sha(archive) == ARCHIVE_SHA256, 'Archive checksum mismatch'
assert sha(source_data) == DATA_SHA256, 'Data checksum mismatch'
assert not ROOT.exists() and not STATE.exists() and not UNIT.exists(), 'Existing music deployment requires an upgrade plan'
before = VHOST.read_bytes()
vhost_mode = VHOST.stat().st_mode & 0o777
anchor = f'    include {ANCHOR_ROUTE};\n'.encode()
assert (before.count(anchor) == 1 and anchor in before.splitlines(keepends=True)
        and b'LISTENTOGETHER-MUSIC' not in before), 'Unexpected vhost configuration'
protected_hashes = {str(path): sha(path) for path in PROTECTED}
backup = STAGE / 'before'
backup.mkdir(mode=0o700)
shutil.copy2(VHOST, backup / VHOST.name)
(backup / VHOST.name).chmod(0o600)
(backup / 'routing-hashes.json').write_text(json.dumps(protected_hashes, indent=2))
manifest = json.loads((STAGE / f'{RELEASE}.manifest.json').read_text())
assert manifest['name'] == RELEASE
release_parent = ROOT / 'releases'
release_parent.mkdir(parents=True, mode=0o755)
with tarfile.open(archive, 'r:gz') as bundle:
    for member in bundle.getmembers():
        parts = Path(member.name).parts
        assert parts and parts[0] == RELEASE and '..' not in parts and not Path(member.name).is_absolute()
        assert member.isdir() or member.isfile(), 'Links and special archive entries are not permitted'
        destination = release_parent / member.name
        if member.isdir():
            destination.mkdir(parents=True, exist_ok=True, mode=0o755)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
            with destination.open('xb') as output:
                output.write(bundle.extractfile(member).read())
            destination.chmod(0o644)
release = release_parent / RELEASE
for item in manifest['files']:
    assert sha(release / item['path']) == item['sha256'], f"Release file mismatch: {item['path']}"
(release / 'RELEASE.json').write_text(json.dumps({'release': RELEASE, 'archiveSha256': ARCHIVE_SHA256, 'files': len(manifest['files'])}, indent=2))
try:
    identity = pwd.getpwnam('listentogether')
    assert identity.pw_uid != 0 and identity.pw_dir == str(STATE), 'An unrelated account already uses this service name'
except KeyError:
    command(['useradd', '--system', '--user-group', '--home-dir', str(STATE), '--no-create-home', '--shell', '/usr/sbin/nologin', 'listentogether'])
    identity = pwd.getpwnam('listentogether')
STATE.mkdir(mode=0o700)
CONFIG.mkdir(mode=0o755)
atomic(CONFIG / 'listentogether.env', (STAGE / 'listentogether.env.example').read_bytes(), 0o600)
atomic(CONFIG / 'nginx-music.conf', (STAGE / 'nginx-music.conf').read_bytes())
atomic(UNIT, (STAGE / 'listentogether.service').read_bytes())
(ROOT / 'current').symlink_to(release)
import_program = r'''
import { readFileSync } from 'node:fs';
import { createLocalDatabase } from './server/local-db.js';
const data = JSON.parse(readFileSync(process.argv[1], 'utf8'));
if (data.version !== 1) throw new Error('Invalid data snapshot');
const db = createLocalDatabase({ dbPath: '/var/lib/listentogether/tongpin.sqlite' });
const definitions = {user_playlists:['id','username','platform','source_id','name','data_json','updated_at'],user_library:['username','favorites_json','history_json'],room:['id','revision','state_json']};
db.database.exec('BEGIN IMMEDIATE');
try {
 for (const [table, columns] of Object.entries(definitions)) {
  if (db.database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n !== 0) throw new Error('Target data is not empty');
  const statement = db.database.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
  for (const row of data.tables[table]) {
   if (Object.keys(row).sort().join(',') !== [...columns].sort().join(',')) throw new Error('Snapshot schema mismatch');
   statement.run(...columns.map(column=>row[column]));
  }
 }
 db.database.exec('COMMIT');
 console.log(JSON.stringify(Object.fromEntries(Object.keys(definitions).map(table=>[table,db.database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n]))));
} catch(error) { db.database.exec('ROLLBACK'); throw error; }
finally { db.close(); }
'''
result = subprocess.run(['/usr/local/bin/node', '--input-type=module', '-e', import_program, str(source_data)], cwd=release, capture_output=True, text=True, timeout=30)
if result.returncode:
    raise RuntimeError('Snapshot import failed: ' + result.stderr[-800:])
for path in [STATE, *STATE.rglob('*')]:
    os.chown(path, identity.pw_uid, identity.pw_gid)
    path.chmod(0o700 if path.is_dir() else 0o600)
command(['systemd-analyze', 'verify', str(UNIT)])
command(['systemctl', 'daemon-reload'])
command(['systemctl', 'enable', '--now', 'listentogether.service'])
healthy = False
for _ in range(30):
    try:
        request = urllib.request.Request('http://127.0.0.1:4188/api/session', headers={'Host': 'otisuki.xyz'})
        with urllib.request.urlopen(request, timeout=2) as response:
            healthy = response.status == 200 and json.load(response).get('user') is None
        if healthy:
            break
    except Exception:
        time.sleep(0.2)
if not healthy:
    command(['systemctl', 'stop', 'listentogether.service'])
    raise RuntimeError('New service was not healthy; public routing was not changed')
include = b'    #LISTENTOGETHER-MUSIC-START\n    include /etc/listentogether/nginx-music.conf;\n    #LISTENTOGETHER-MUSIC-END\n'
assert all(sha(Path(path)) == digest for path, digest in protected_hashes.items()), 'An existing application route changed'
assert VHOST.read_bytes() == before, 'Vhost changed concurrently; public routing was not changed'
atomic(VHOST, before.replace(anchor, anchor + include), vhost_mode)
try:
    command([NGINX, '-t'])
    command([NGINX, '-s', 'reload'])
except Exception:
    atomic(VHOST, before, vhost_mode)
    command([NGINX, '-t'])
    command([NGINX, '-s', 'reload'])
    raise
assert all(sha(Path(path)) == digest for path, digest in protected_hashes.items()), 'An existing application route changed'
receipt = {'release': RELEASE, 'archiveSha256': ARCHIVE_SHA256, 'imported': json.loads(result.stdout), 'serviceActive': command(['systemctl', 'is-active', 'listentogether.service']), 'protectedRoutesUnchanged': True, 'vhostBackup': str(backup / VHOST.name), 'published': 'https://otisuki.xyz/music/'}
atomic(STAGE / 'installed.json', (json.dumps(receipt, ensure_ascii=False, indent=2) + '\n').encode(), 0o600)
print(json.dumps(receipt, ensure_ascii=False, indent=2))
