#!/bin/sh
set -eu

project_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
workspace_dir=$(CDPATH= cd -- "$project_dir/../../.." && pwd)
studio_app=${DEVECO_CLI_STUDIO_PATH:-/Applications/DevEco-Studio.app}
studio_contents=$studio_app/Contents
node=$studio_contents/tools/node/bin/node
hvigor=$studio_contents/tools/hvigor/bin/hvigorw.js

if [ ! -x "$node" ] || [ ! -f "$hvigor" ]; then
  printf '%s\n' 'DevEco Studio is required. Set DEVECO_CLI_STUDIO_PATH to the installed .app if needed.' >&2
  exit 1
fi

export DEVECO_SDK_HOME="$studio_contents/sdk"
export JAVA_HOME="$studio_contents/jbr/Contents/Home"

adapter="$project_dir/../shared/netease-bridge.js"
resource="$project_dir/entry/src/main/resources/rawfile/netease-bridge.js"
cp "$adapter" "$resource"
cmp "$adapter" "$resource"

cd "$project_dir"
"$node" "$hvigor" assembleHap --mode module -p module=entry@default -p product=default -p buildMode=debug --no-daemon

package="$project_dir/entry/build/default/outputs/default/entry-default-unsigned.hap"
test -s "$package"
unzip -tq "$package"
unzip -p "$package" resources/rawfile/netease-bridge.js | cmp "$adapter" -
output_dir="$workspace_dir/output/mobile"
mkdir -p "$output_dir"
version=$("$node" -p 'JSON.parse(require("node:fs").readFileSync("AppScope/app.json5", "utf8")).app.versionName')
artifact="$output_dir/tongpin-harmony-$version-unsigned.hap"
cp "$package" "$artifact"
shasum -a 256 "$artifact"
