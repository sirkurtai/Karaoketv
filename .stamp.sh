#!/bin/sh
# Sürüm damgası: deneme sayfasının tüm dosyalarına yeni sürüm yazar (önbellek kırma).
cd "$(dirname "$0")/deneme" || exit 1
V=$(date -u +%Y%m%d%H%M%S)
VT=$(TZ=Africa/Tripoli date +"%d.%m %H:%M")
sed -i -E "s/var V = '[^']*'/var V = '$V'/; s/app\.js\?v=[^\"]*\"/app.js?v=$V\"/; s/>[^<]*<\/b><\/p>/>$VT<\/b><\/p>/" index.html
sed -i -E "s/__V__/$V/g; s/sep\.js\?v=[0-9_A-Z]*'/sep.js?v=$V'/; s/worker\.js\?v=[0-9_A-Z]*'/worker.js?v=$V'/; s/sync\.js\?v=[0-9_A-Z]*'/sync.js?v=$V'/" app.js
sed -i "s/__V__/$V/g; s/__VT__/$VT/g" index.html app.js
echo "$V" > version.txt
echo "$V $VT"
