#!/usr/bin/env python3
"""Promote the corrected first public release, retaining the imported data."""
import hashlib
import json
import os
from pathlib import Path
import re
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
routes = [VHOST, MUSIC_ROUTE, *PROTECTED, NGINX]
if any(path.samefile(other) for i, path in enumerate(routes) for other in routes[:i]):
    raise ValueError('Deployment files must be distinct')

RELEASE = 'listentogether-20261105-music-r003'
DIGEST = 'eff82ecae826fe3c7adf846f663fe91a197826f74163bfd3fc4fa7a3e5dbb203'
STAGE = private_stage('20261105-music-r003')
ROOT = Path('/opt/listentogether')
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
anchor = f'    include {ANCHOR_ROUTE};\n'.encode()
assert (before.count(anchor) == 1 and anchor in before.splitlines(keepends=True)
        and b'LISTENTOGETHER-MUSIC' not in before)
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
assert all(digest(path) == value for path, value in protected.items())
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
