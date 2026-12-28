#!/usr/bin/env bash
set -euo pipefail
# Package only the Linux server output. Do not copy the checkout or any runtime secrets.
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
cd .next/standalone
test -s server.js && test -s .next/BUILD_ID
cp -a .next server.js package.json node_modules "$root/"
for sub in lib packages skills; do
  if [[ -d $sub ]]; then cp -a "$sub" "$root/"; fi
done
cd ../..
cp -a public "$root/"
cp -a .next/static "$root/.next/"
cp scripts/saas-generation-worker.mjs "$root/"
# Verify that the separately launched parser can resolve its native dependencies
# from the isolated release, without falling back to the checkout's node_modules.
test -s "$root/lib/document/extractors/word-worker.mjs"
(cd "$root" && node -e "require('word-extractor')")
rm -rf "$root/.next/cache"
if find "$root" \( -name '.env*' -o -name '*.pem' -o -name '*.key' -o -name .git \) -print -quit | grep -q .; then
  echo 'Unexpected private file in release' >&2
  exit 1
fi
tar --exclude='*.map' -C "$root" -cf - . | zstd -5 -T2 -o release.tar.zst
sha256sum release.tar.zst
