#!/bin/bash
# 使用当前 SDK 自带 Node，测试使用临时 HOME / 数据库，不操作本机正在运行的 Pi。
set -euo pipefail
cd "$(dirname "$0")"
sdk=$(cd node_modules/@earendil-works/pi-roam && pwd -P)
node=${PI_NODE:-"$sdk/../../../../node/bin/node"}
if [ ! -x "$node" ]; then node=$(command -v node); fi
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export HOME="$scratch" TMPDIR="$scratch"
case ${1:-all} in
 check|all) "$node" node_modules/.bin/tsc -p .
    node_modules/.bin/biome check --error-on-warnings .
    "$node" "$sdk/dist/pi-roam.js" plugin check .;;
esac
case ${1:-all} in
 check) exit;;
 all) set -- test/*.test.ts;;
esac
"$node" --import @earendil-works/pi-roam/v1/testing/register --test --test-timeout=90000 --test-concurrency=1 "$@"
