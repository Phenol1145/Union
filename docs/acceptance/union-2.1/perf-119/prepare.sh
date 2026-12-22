#!/bin/bash
set -eu
set -o pipefail
here="$PWD"
repo="${1:-../repo}"
repo=$(cd "$repo" && pwd)
base=deeb280f1012d266aa5c70899463cbcaaa40c22d
head=53c641341259bf9667e75bc7ac3297b9bbf53066
mkdir -p tmp
git -C "$repo" show "$head":scripts/ci/perf/run-perf.mjs > run-perf.mjs
for side in base head; do
  ref=${!side}
  mkdir "$side"
  git -C "$repo" archive "$ref" -- packages/{uniflowengine,unigateway,uniengine,engine-host} deploy/activepieces/transfer-client.mjs | tar -x -C "$side"
  for dir in uniengine engine-host uniflowengine unigateway; do
    ln -s "$repo/packages/$dir/node_modules" "$side/packages/$dir/"
  done
  for dir in unimap-engine unidataset uniagents pi-agent unicards; do
    git -C "$repo" diff --quiet "$base" "$head" -- "packages/$dir"
    ln -s "$repo/packages/$dir" "$side/packages/$dir"
  done
  for dir in engine-host uniengine; do
    (cd "$side/packages/$dir"; node node_modules/typescript/bin/tsc -p tsconfig.json)
  done
done
