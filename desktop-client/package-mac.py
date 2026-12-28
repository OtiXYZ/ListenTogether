"""Offline arm64 development bundle from an already extracted Electron macOS SDK."""
import json
import plistlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

source = Path(__file__).resolve().parent
sdk = Path(sys.argv[1]).resolve()
output = Path(sys.argv[2]).resolve()
manifest = json.loads((source / "package.json").read_text())
name = manifest["build"]["productName"]
if sys.platform != "darwin" or (sdk / "version").read_text().strip().lstrip("v") != manifest["devDependencies"]["electron"]:
    raise SystemExit("Use the matching macOS Electron SDK on macOS")
output.mkdir(parents=True, exist_ok=False)
bundle = output / (name + ".app")
run = subprocess.check_call
run(["ditto", sdk / "Electron.app", bundle])
contents = bundle / "Contents"
app = contents / "Resources/app"
app.mkdir()
if not json.loads((source / "site.json").read_text())["site"]:
    shutil.copytree(source / "desktop-service", contents / "Resources/desktop-service")
else:
    shutil.copytree(source / "desktop-service/public", contents / "Resources/desktop-service/public")
for pattern in ('*-icon.png', '*-touch.png', '*-mark.svg', 'favicon.svg'):
    for asset in (source / 'branding').glob(pattern):
        shutil.copy2(asset, contents / 'Resources/desktop-service/public/assets' / asset.name)
for file in manifest["build"]["files"]:
    shutil.copy2(source / file, app / file)
for file in ("LICENSE", "LICENSES.chromium.html"):
    shutil.copy2(sdk / file, output / file)
(app / "package.json").write_text(json.dumps({k:manifest[k] for k in ("name","version","buildNumber","main")}))
# Keep every Finder/Dock size derived from the approved artwork.
artwork = next((source / "branding").glob("*-icon.png"))
icon = contents / "Resources/AppIcon.icns"
with tempfile.TemporaryDirectory(dir=output.parent, prefix="icon-stage-") as temp:
    iconset = Path(temp) / "AppIcon.iconset"
    iconset.mkdir()
    for size in (16, 32, 128, 256, 512):
        for scale in (1, 2):
            pixels = str(size * scale)
            suffix = "@2x" if scale == 2 else ""
            png = iconset / f"icon_{size}x{size}{suffix}.png"
            run(["sips", "-z", pixels, pixels, artwork, "--out", png], stdout=subprocess.DEVNULL)
    run(["iconutil", "-c", "icns", iconset, "-o", icon])
info = contents / "Info.plist"
data = plistlib.loads(info.read_bytes())
executable = name
(contents / 'MacOS' / data['CFBundleExecutable']).rename(contents / 'MacOS' / executable)
data.update(CFBundleExecutable=executable, CFBundleName=name, CFBundleDisplayName=name,
            CFBundleIdentifier=manifest["build"]["appId"], CFBundleShortVersionString=manifest["version"],
            CFBundleVersion=str(manifest["buildNumber"]), CFBundleIconFile=icon.name, LSApplicationCategoryType="public.app-category.music")
info.write_bytes(plistlib.dumps(data))
run(["codesign","--force","--deep","--sign","-","--timestamp=none",bundle])
run(["codesign","--verify","--deep","--strict",bundle])
run(["ditto","-c","-k","--sequesterRsrc","--keepParent",output,output.with_name(output.name+".zip")])
print("PASS macOS local bundle, ad hoc signature and ZIP")
