#!/bin/sh
# 쓰는 법: Scripts/deploy-windows.sh <WSL의 ssh 주소>. 윈도우의 ego와 크롬이 쓰는 자리에 확장과 저장 프로그램을 넣는다.
set -eu
cd "$(dirname "$0")"
fresh="$(mktemp -d)"
trap 'rm -rf "$fresh"' EXIT
version="$(./stage.sh "$fresh")"

COPYFILE_DISABLE=1 tar -c -C "$fresh" . | tailscale ssh "$1" "$(cat <<'WSL'
set -eu
system=/mnt/c/Windows/System32
cd /mnt/c
# 윈도우 프로그램은 표준 입력을 가져가므로, 받을 파일이 남게 막는다.
local_data="$($system/cmd.exe /c 'echo %LOCALAPPDATA%' 2>/dev/null </dev/null | tr -d '\r')"
folder="$(wslpath "$local_data")/otp-extension"
mkdir -p "$folder/fresh"
tar -x --warning=no-unknown-keyword --warning=no-timestamp -C "$folder/fresh"
cd "$folder"
sed -i 's/\r$//; s/$/\r/' fresh/host/windows/build.cmd
$system/cmd.exe /c "$local_data\\otp-extension\\fresh\\host\\windows\\build.cmd" "$local_data\\otp-extension\\store.new.exe" >/dev/null </dev/null
mv -f store.new.exe store.exe
python3 fresh/Scripts/registration.py fresh/extension/manifest.json "$local_data\\otp-extension\\store.exe" > otp_extension.json
rsync -r --delete fresh/extension/ extension/
$system/reg.exe add 'HKCU\Software\Google\Chrome\NativeMessagingHosts\otp_extension' /ve /d "$local_data\\otp-extension\\otp_extension.json" /f >/dev/null </dev/null
rm -r fresh
WSL
)"
echo "$version -> %LOCALAPPDATA%\\otp-extension\\extension"
