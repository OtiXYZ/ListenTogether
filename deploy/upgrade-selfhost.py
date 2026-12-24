#!/usr/bin/env python3
"""Verify and atomically promote a code release without replacing live data."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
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
    directory = Path(path).resolve(strict=True)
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


parser = argparse.ArgumentParser()
parser.add_argument('--release', required=True)
parser.add_argument('--sha256', required=True)
parser.add_argument('--stage', required=True)
args = parser.parse_args()
assert re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,79}', args.release)
assert re.fullmatch(r'[a-f0-9]{64}', args.sha256)
stage = private_stage(args.stage)

VHOST = deployment_file('TONGPIN_NGINX_VHOST')
ANCHOR_ROUTE = deployment_file('TONGPIN_NGINX_ANCHOR')
PROTECTED = [deployment_file('TONGPIN_PROTECTED_ROUTE_1'),
             deployment_file('TONGPIN_PROTECTED_ROUTE_2'), ANCHOR_ROUTE]
MUSIC_ROUTE = Path('/etc/listentogether/nginx-music.conf')
protected_paths = [VHOST, MUSIC_ROUTE, *PROTECTED]
if any(path.samefile(other) for i, path in enumerate(protected_paths) for other in protected_paths[:i]):
    raise ValueError('Deployment files must be distinct')

root = Path('/opt/listentogether')
state = Path('/var/lib/listentogether')
old = (root / 'current').resolve()
release = root / 'releases' / args.release
assert old.is_dir() and old.parent == root / 'releases' and not release.exists()
os.umask(0o022)


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def run(command):
    result = subprocess.run(command, capture_output=True, text=True, timeout=45)
    if result.returncode:
        raise RuntimeError(command[0] + ' failed: ' + (result.stderr or result.stdout)[-1200:])
    return result.stdout.strip()


def healthy():
    for _ in range(30):
        try:
            request = urllib.request.Request('http://127.0.0.1:4188/api/session', headers={'Host': 'otisuki.xyz'})
            with urllib.request.urlopen(request, timeout=1) as response:
                if response.status == 200 and json.load(response).get('user') is None:
                    return True
        except Exception:
            pass
        time.sleep(0.2)
    return False


protected = {path: sha(path) for path in protected_paths}
archive = stage / f'{args.release}.tar.gz'
assert sha(archive) == args.sha256
manifest = json.loads((stage / f'{args.release}.manifest.json').read_text())
assert manifest['name'] == args.release
with tarfile.open(archive, 'r:gz') as bundle:
    for member in bundle.getmembers():
        parts = Path(member.name).parts
        assert parts and parts[0] == args.release and '..' not in parts and not Path(member.name).is_absolute()
        assert member.isdir() or member.isfile()
        path = root / 'releases' / member.name
        if member.isdir():
            path.mkdir(parents=True, exist_ok=True, mode=0o755)
        else:
            path.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
            with path.open('xb') as output:
                output.write(bundle.extractfile(member).read())
            path.chmod(0o644)
assert {str(p.relative_to(release)) for p in release.rglob('*') if p.is_file()} == {f['path'] for f in manifest['files']}
assert all(sha(release / f['path']) == f['sha256'] for f in manifest['files'])
backup = stage / 'private-backup'
backup.mkdir(mode=0o700)
source = sqlite3.connect('file:' + str(state / 'tongpin.sqlite') + '?mode=ro', uri=True)
target = sqlite3.connect(backup / 'tongpin.sqlite')
source.backup(target)
source.close()
target.close()
(backup / 'tongpin.sqlite').chmod(0o600)
accounts = state / 'music-accounts'
if accounts.exists():
    shutil.copytree(accounts, backup / 'music-accounts')
shutil.copy2('/etc/listentogether/listentogether.env', backup / 'listentogether.env')
(backup / 'listentogether.env').chmod(0o600)
assert all(sha(path) == value for path, value in protected.items()), 'A route changed concurrently'
next_link = root / '.current-next'
next_link.symlink_to(release)
os.replace(next_link, root / 'current')
run(['systemctl', 'restart', 'listentogether.service'])
if not healthy():
    next_link.symlink_to(old)
    os.replace(next_link, root / 'current')
    run(['systemctl', 'restart', 'listentogether.service'])
    raise RuntimeError('New release failed health; previous code restored, live data retained')
assert all(sha(path) == value for path, value in protected.items())
receipt = {'release': args.release, 'archiveSha256': args.sha256, 'previousRelease': str(old), 'service': run(['systemctl', 'is-active', 'listentogether.service']), 'routingUnchanged': True, 'liveDataRetained': True, 'privateBackup': str(backup)}
(stage / 'upgraded.json').write_text(json.dumps(receipt, indent=2) + '\n')
(stage / 'upgraded.json').chmod(0o600)
print(json.dumps(receipt, indent=2))
