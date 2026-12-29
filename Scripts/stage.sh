#!/bin/sh
# 쓰는 법: Scripts/stage.sh <폴더>. 커밋한 것만 꺼내고 버전을 매긴다. 작업 중인 파일이 쓰는 확장에 섞이지 않게 한다.
set -eu
cd "$(dirname "$0")/.."
git archive HEAD extension host Scripts/registration.py | tar -x -C "$1"
# 확장 페이지의 버전으로 새로고침했는지 알 수 있게, 확장을 고친 커밋 수를 끝자리에 넣는다.
version="0.1.$(git rev-list --count HEAD -- extension)"
sed -i '' "s/\"version\": \"[^\"]*\"/\"version\": \"$version\"/" "$1/extension/manifest.json"
echo "$version ($(git rev-parse --short HEAD))"
