#!/bin/zsh
# Rasterise dist/tile/*.svg to PNG (128 & 256) using headless Edge/Chrome.
cd "${0:A:h}"
B="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
[[ -x "$B" ]] || B="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
mkdir -p dist/png
for f in dist/tile/*.svg; do
  n=${f:t:r}
  for s in 128 256; do
    "$B" --headless=new --disable-gpu --hide-scrollbars --default-background-color=00000000 \
      --window-size=128,128 --force-device-scale-factor=$((s/128)) \
      --screenshot="$PWD/dist/png/${n}-${s}.png" "file://$PWD/$f" >/dev/null 2>&1
  done
done
ls dist/png
