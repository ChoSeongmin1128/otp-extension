#!/bin/sh
# 이 맥의 ego와 크롬이 쓰는 자리에 확장과 저장 프로그램을 넣는다.
set -eu
cd "$(dirname "$0")"
extension="$HOME/Applications/otp-extension"
program="$HOME/Library/Application Support/otp-extension/store"
# ego는 자기 폴더에만 등록했을 때 찾지 못했고, 크롬의 폴더에도 등록한 뒤에 연결됐다. 크롬도 함께 쓰게 된다.
ego="$HOME/Library/Application Support/Citro Labs/ego lite/NativeMessagingHosts"
chrome="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"

fresh="$(mktemp -d)"
trap 'rm -rf "$fresh"' EXIT
version="$(./stage.sh "$fresh")"
"$fresh/host/mac/build.sh" "$fresh/store"

mkdir -p "$extension" "$(dirname "$program")" "$ego" "$chrome"
mv "$fresh/store" "$program"
python3 "$fresh/Scripts/registration.py" "$fresh/extension/manifest.json" "$program" > "$ego/otp_extension.json"
cp "$ego/otp_extension.json" "$chrome/otp_extension.json"
rsync -a --delete "$fresh/extension/" "$extension/"
echo "$version -> $extension"
