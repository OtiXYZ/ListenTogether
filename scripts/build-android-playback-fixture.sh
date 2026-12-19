#!/usr/bin/env bash
# Build the isolated WebView fixture package used by verify-weak-playback.mjs.
set -euo pipefail

if [[ $# != 2 ]]; then
  printf 'Usage: %s <checkout> <new-qa-directory>\n' "$0" >&2
  exit 2
fi
source_dir="$(cd "$1" && pwd)"
mkdir "$2"
qa_dir="$(cd "$2" && pwd)"
mkdir "$qa_dir/mobile"
rsync -a --exclude build --exclude .gradle --exclude .idea --exclude local.properties "$source_dir/mobile/android" "$qa_dir/mobile/"
cp -R "$source_dir/mobile/shared" "$qa_dir/mobile/shared"
ln -s "$source_dir/public" "$qa_dir/public"
app_dir="$qa_dir/mobile/android/app"
mkdir -p "$app_dir/src/main/res/raw"
(
  umask 077
  openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$qa_dir/fixture.key" -out "$qa_dir/fixture.crt" \
    -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 >/dev/null 2>&1
)
cp "$qa_dir/fixture.crt" "$app_dir/src/main/res/raw/tongpin_test_loopback.crt"
cat > "$app_dir/src/main/res/xml/tongpin_test_loopback.xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <domain-config cleartextTrafficPermitted="false">
    <domain includeSubdomains="false">127.0.0.1</domain>
    <trust-anchors><certificates src="@raw/tongpin_test_loopback"/></trust-anchors>
  </domain-config>
</network-security-config>
XML
python3 - "$app_dir" <<'PY'
from pathlib import Path
import sys
root = Path(sys.argv[1])
edits = {
    'build.gradle': {
        "applicationId 'xyz.otisuki.tongpin'": "applicationId 'xyz.otisuki.tongpin.weakqa'",
        "'music-direct.otisuki.xyz' : 'otisuki.xyz'": "'127.0.0.1:4197' : '127.0.0.1:4197'",
    },
    'src/main/AndroidManifest.xml': {
        'android:usesCleartextTraffic="false"':
            'android:networkSecurityConfig="@xml/tongpin_test_loopback"\n        android:usesCleartextTraffic="false"',
    },
    'src/main/java/xyz/otisuki/tongpin/ShellUi.java': {
        'WebView.setWebContentsDebuggingEnabled(false)': 'WebView.setWebContentsDebuggingEnabled(true)',
    },
}
for name, replacements in edits.items():
    file = root / name
    text = file.read_text()
    for before, after in replacements.items():
        if text.count(before) != 1:
            raise SystemExit(f'Fixture input no longer matches {name}')
        text = text.replace(before, after)
    file.write_text(text)
PY
skip_tasks=(-x buildFoliaWeb)
if [[ -f "$source_dir/scripts/build-liquid-glass.mjs" ]]; then
  node "$source_dir/scripts/build-liquid-glass.mjs"
  skip_tasks+=(-x buildLiquidGlassWeb)
fi
"$qa_dir/mobile/android/gradlew" -p "$qa_dir/mobile/android" :app:assembleDebug "${skip_tasks[@]}"
printf '%s\n' "$app_dir/build/outputs/apk/debug/app-debug.apk"
