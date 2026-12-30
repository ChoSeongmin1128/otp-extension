#!/bin/sh
# 쓰는 법: host/build.sh <만들 파일> [시험용 키체인]
set -eu
cd "$(dirname "$0")"
set -- "$1" ${2:+"-DTEST_KEYCHAIN=\"$2\""}
out="$1"; shift
xcrun clang -Os -fobjc-arc -Wall -Wextra -Werror "$@" -framework Foundation -framework Security -Wl,-delay_framework,LocalAuthentication main.m -o "$out"
# 같은 서명을 쓰면 다시 만들어도 키체인이 같은 프로그램으로 본다.
identity="$(security find-identity -v -p codesigning | sed -n 's/.*\([0-9A-F]\{40\}\) "Developer ID Application.*/\1/p' | head -1)"
test -n "$identity" || { echo "Developer ID 서명이 없음" >&2; exit 1; }
codesign --force --sign "$identity" --identifier otp-extension.store --options runtime --timestamp=none "$out" 2>/dev/null
