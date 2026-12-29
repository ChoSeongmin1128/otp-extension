#!/bin/sh
# 커밋한 것만 브라우저가 쓰는 자리로 옮긴다. 작업 중인 파일이 쓰는 확장에 섞이지 않게 한다.
set -eu
cd "$(dirname "$0")/.."
extension="$HOME/Applications/otp-extension"
program="$HOME/Library/Application Support/otp-extension/store"
ego="$HOME/Library/Application Support/Citro Labs/ego lite"

fresh="$(mktemp -d)"
trap 'rm -rf "$fresh"' EXIT
git archive HEAD extension host | tar -x -C "$fresh"
"$fresh/host/build.sh" "$fresh/store"

mkdir -p "$extension" "$(dirname "$program")" "$ego/NativeMessagingHosts"
mv "$fresh/store" "$program"
python3 - "$fresh/extension/manifest.json" "$program" > "$ego/NativeMessagingHosts/otp_extension.json" <<'P'
import base64, hashlib, json, sys
key = base64.b64decode(json.load(open(sys.argv[1]))["key"])
extension_id = "".join(chr(ord("a") + int(digit, 16)) for digit in hashlib.sha256(key).hexdigest()[:32])
print(json.dumps({"name": "otp_extension", "description": "인증 코드 확장의 저장소", "path": sys.argv[2],
                  "type": "stdio", "allowed_origins": [f"chrome-extension://{extension_id}/"]}, ensure_ascii=False, indent=2))
P
rsync -a --delete "$fresh/extension/" "$extension/"
echo "$(git rev-parse --short HEAD) -> $extension"
