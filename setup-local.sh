#!/bin/bash
# 本机 SDK 开发模式；不向 Pi 的安装目录写入，也不执行 plugin install / apply。
set -euo pipefail
cd "$(dirname "$0")"
sdk=$(cd "${1:?请传入 @earendil-works/pi-roam 的包目录}" && pwd -P)
test -f "$sdk/config/tsconfig.plugin.json"
mkdir -p .tools node_modules/.bin
printf '{"name":"daemon-tools","private":true}\n' > .tools/package.json
npm install --prefix .tools --ignore-scripts --no-audit --no-fund --prefer-offline typescript@5.9.3 @biomejs/biome@2.3.5 acorn@8.18.0
link(){
  if [[ -e "$2" && ! -L "$2" ]]; then echo "保留已有依赖 $2，请用干净目录执行。" >&2; exit 1; fi
  ln -sfn "$1" "$2"
}
for d in @earendil-works @types react react-dom undici-types; do link "$sdk/../../$d" "node_modules/$d"; done
# 构建器要求运行时依赖的 realpath 在这个包自己的 node_modules 下。
link "$PWD/.tools/node_modules/typescript" node_modules/typescript
if [[ -L node_modules/acorn ]]; then unlink node_modules/acorn; fi
if [[ ! -e node_modules/acorn ]]; then cp -R .tools/node_modules/acorn node_modules/acorn; fi
cmp .tools/node_modules/acorn/package.json node_modules/acorn/package.json
for t in tsc biome; do link "$PWD/.tools/node_modules/.bin/$t" "node_modules/.bin/$t"; done
