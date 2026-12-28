#!/usr/bin/env python3
"""Create a drag-install image from a prebuilt, signed Tongpin.app."""
import argparse
import os
import plistlib
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
import dmgbuild

def run(*args):
    subprocess.run(args, check=True)

def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('app', type=Path)
    cli.add_argument('--output', type=Path, default=Path('dist'))
    args = cli.parse_args()
    app = args.app.resolve()
    if app.suffix != '.app':
        cli.error('Pass the .app bundle, not its enclosing folder.')
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    name = info['CFBundleName']
    version = info['CFBundleShortVersionString']
    if not re.fullmatch(r'\d+(?:\.\d+){2,3}', version):
        cli.error('Expected a numeric version in Info.plist.')
    binary = app / 'Contents/MacOS' / info['CFBundleExecutable']
    archs = subprocess.check_output(['lipo', '-archs', binary], text=True).split()
    arch = 'universal' if len(archs) > 1 else archs[0]
    icon = app / 'Contents/Resources' / info['CFBundleIconFile']
    if not icon.suffix:
        icon = icon.with_suffix('.icns')
    run('codesign', '--verify', '--strict', '--deep', app)
    art = Path(__file__).resolve().parent / 'art'
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    dmg = out / f'Tongpin-{version}-macOS-{arch}.dmg'
    if dmg.exists():
        cli.error('Output exists. Choose a new --output folder: ' + str(dmg))
    with tempfile.TemporaryDirectory(dir=out, prefix='dmg-') as tmp:
        tmp = Path(tmp)
        items = [str(app)]
        licenses = tmp / '.licenses'
        for source in app.parent.glob('LICENSE*'):
            if source.is_file() and not source.is_symlink():
                licenses.mkdir(exist_ok=True)
                shutil.copyfile(source, licenses / source.name)
        if licenses.exists():
            items.append(str(licenses))
        stage = tmp / dmg.name
        dmgbuild.build_dmg(str(stage), name, settings={
            'format': 'UDZO', 'filesystem': 'HFS+', 'files': items,
            'symlinks': {'Applications': '/Applications'},
            'icon': str(icon), 'background': str(art / 'grid.png'),
            'window_rect': ((180, 150), (680, 400)),
            'icon_size': 114, 'text_size': 14,
            'icon_locations': {app.name: (172, 184), 'Applications': (508, 184)},
            'show_icon_preview': True, 'show_status_bar': False,
            'show_toolbar': False, 'show_pathbar': False, 'show_sidebar': False,
        })
        run('hdiutil', 'verify', stage)
        mount = tmp / 'mounted'
        run('hdiutil', 'attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, stage)
        try:
            run('codesign', '--verify', '--strict', '--deep', mount / app.name)
            if os.readlink(mount / 'Applications') != '/Applications':
                raise RuntimeError('Applications link is missing')
            if not (mount / '.background.tiff').is_file():
                raise RuntimeError('Finder background is missing')
        finally:
            run('hdiutil', 'detach', mount)
        stage.rename(dmg)
    print(dmg)

if __name__ == '__main__':
    main()
