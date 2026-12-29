#!/bin/sh
# 커밋한 확장만 브라우저가 읽는 폴더로 옮긴다. 작업 중인 파일이 쓰는 확장에 섞이지 않게 한다.
set -eu
cd "$(dirname "$0")/.."
target="${OTP_EXTENSION_FOLDER:-$HOME/Applications/otp-extension}"
fresh="$(mktemp -d)"
trap 'rm -rf "$fresh"' EXIT
git archive HEAD:extension | tar -x -C "$fresh"
mkdir -p "$target"
rsync -a --delete "$fresh/" "$target/"
echo "$(git rev-parse --short HEAD) -> $target"
