#!/usr/bin/env python3
"""Promote the corrected first public release, retaining the imported data."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tarfile
import time
import urllib.request

RELEASE = 'listentogether-20261105-music-r003'
DIGEST = 'eff82ecae826fe3c7adf846f663fe91a197826f74163bfd3fc4fa7a3e5dbb203'
STAGE = Path('/root/listentogether-deploy/20261105-music-r003')
ROOT = Path('/opt/listentogether')
VHOST = Path('/www/server/panel/vhost/nginx/html_154.64.252.95.conf')
NGINX = '/www/server/nginx/sbin/nginx'
PROTECTED = ['/etc/xeno-panel/gateway.conf', '/etc/xeno-panel/admin-gateway.conf', '/etc/prob-test-web.nginx']
os.umask(0o022)


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def run(args):
    result = subprocess.run(args, text=True, capture_output=True, timeout=45)
    if result.returncode:
        raise RuntimeError(f'{args[0]} failed: {(result.stderr or result.stdout)[-1200:]}')
    return result.stdout.strip()


def replace_file(path, data, mode):
    temporary = path.with_name(path.name + '.music-next')
    with temporary.open('xb') as file:
        file.write(data)
    temporary.chmod(mode)
    os.replace(temporary, path)


archive = STAGE / f'{RELEASE}.tar.gz'
assert digest(archive) == DIGEST
manifest = json.loads((STAGE / f'{RELEASE}.manifest.json').read_text())
assert manifest['name'] == RELEASE
before = VHOST.read_bytes()
vhost_mode = VHOST.stat().st_mode & 0o777
anchor = b'    include /etc/prob-test-web.nginx;\n'
assert before.count(anchor) == 1 and b'LISTENTOGETHER-MUSIC' not in before
protected = {path: digest(path) for path in PROTECTED}
old_release = (ROOT / 'current').resolve()
release = ROOT / 'releases' / RELEASE
assert not release.exists()
with tarfile.open(archive, 'r:gz') as bundle:
    for member in bundle.getmembers():
        parts = Path(member.name).parts
        assert parts and parts[0] == RELEASE and '..' not in parts and not Path(member.name).is_absolute()
        assert member.isdir() or member.isfile()
        path = ROOT / 'releases' / member.name
        if member.isdir():
            path.mkdir(parents=True, exist_ok=True, mode=0o755)
        else:
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
            with path.open('xb') as file:
                file.write(bundle.extractfile(member).read())
            path.chmod(0o644)
expected = {item['path'] for item in manifest['files']}
assert {str(p.relative_to(release)) for p in release.rglob('*') if p.is_file()} == expected
assert all(digest(release / item['path']) == item['sha256'] for item in manifest['files'])
(STAGE / 'vhost-before.conf').write_bytes(before)
(STAGE / 'vhost-before.conf').chmod(0o600)
(release / 'RELEASE.json').write_text(json.dumps({'release': RELEASE, 'sha256': DIGEST}, indent=2))
next_link = ROOT / '.current-next'
next_link.symlink_to(release)
os.replace(next_link, ROOT / 'current')
run(['systemctl', 'restart', 'listentogether.service'])
healthy = False
for _ in range(30):
    try:
        request = urllib.request.Request('http://127.0.0.1:4188/api/session', headers={'Host': 'otisuki.xyz'})
        with urllib.request.urlopen(request, timeout=1) as response:
            healthy = response.status == 200 and json.load(response).get('user') is None
        if healthy:
            break
    except Exception:
        time.sleep(0.2)
if not healthy:
    run(['systemctl', 'stop', 'listentogether.service'])
    next_link.symlink_to(old_release)
    os.replace(next_link, ROOT / 'current')
    raise RuntimeError('Private health check failed; public routing remains unchanged')
assert VHOST.read_bytes() == before
include = b'    #LISTENTOGETHER-MUSIC-START\n    include /etc/listentogether/nginx-music.conf;\n    #LISTENTOGETHER-MUSIC-END\n'
replace_file(VHOST, before.replace(anchor, anchor + include), vhost_mode)
try:
    run([NGINX, '-t'])
    run([NGINX, '-s', 'reload'])
except Exception:
    replace_file(VHOST, before, vhost_mode)
    run([NGINX, '-t'])
    run([NGINX, '-s', 'reload'])
    raise
assert all(digest(path) == value for path, value in protected.items())
receipt = {'release': RELEASE, 'archiveSha256': DIGEST, 'service': run(['systemctl', 'is-active', 'listentogether.service']), 'enabled': run(['systemctl', 'is-enabled', 'listentogether.service']), 'protectedRoutesUnchanged': True, 'url': 'https://otisuki.xyz/music/', 'vhostBackup': str(STAGE / 'vhost-before.conf'), 'dataRetained': True}
replace_file(STAGE / 'installed.json', (json.dumps(receipt, indent=2) + '\n').encode(), 0o600)
print(json.dumps(receipt, indent=2))
