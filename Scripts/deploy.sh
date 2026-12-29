#!/bin/sh
# 커밋한 것만 브라우저가 쓰는 자리로 옮긴다. 작업 중인 파일이 쓰는 확장에 섞이지 않게 한다.
set -eu
cd "$(dirname "$0")/.."
extension="$HOME/Applications/otp-extension"
program="$HOME/Library/Application Support/otp-extension/store"
# ego는 자기 폴더에만 등록했을 때 찾지 못했고, 크롬의 폴더에도 등록한 뒤에 연결됐다. 크롬도 함께 쓰게 된다.
ego="$HOME/Library/Application Support/Citro Labs/ego lite/NativeMessagingHosts"
chrome="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"

fresh="$(mktemp -d)"
trap 'rm -rf "$fresh"' EXIT
git archive HEAD extension host | tar -x -C "$fresh"
"$fresh/host/build.sh" "$fresh/store"
# 확장 페이지의 버전으로 새로고침했는지 알 수 있게, 확장을 고친 커밋 수를 끝자리에 넣는다.
version="0.1.$(git rev-list --count HEAD -- extension)"
sed -i '' "s/\"version\": \"[^\"]*\"/\"version\": \"$version\"/" "$fresh/extension/manifest.json"

mkdir -p "$extension" "$(dirname "$program")" "$ego" "$chrome"
mv "$fresh/store" "$program"
python3 - "$fresh/extension/manifest.json" "$program" > "$ego/otp_extension.json" <<'P'
import base64, hashlib, json, sys
key = base64.b64decode(json.load(open(sys.argv[1]))["key"])
extension_id = "".join(chr(ord("a") + int(digit, 16)) for digit in hashlib.sha256(key).hexdigest()[:32])
print(json.dumps({"name": "otp_extension", "description": "인증 코드 확장의 저장소", "path": sys.argv[2],
                  "type": "stdio", "allowed_origins": [f"chrome-extension://{extension_id}/"]}, ensure_ascii=False, indent=2))
P
cp "$ego/otp_extension.json" "$chrome/otp_extension.json"
rsync -a --delete "$fresh/extension/" "$extension/"
echo "$version ($(git rev-parse --short HEAD)) -> $extension"
