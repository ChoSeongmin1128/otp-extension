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
local_data="$($system/cmd.exe /c 'echo %LOCALAPPDATA%' 2>/dev/null | tr -d '\r')"
folder="$(wslpath "$local_data")/otp-extension"
mkdir -p "$folder/fresh"
tar -x -C "$folder/fresh" 2>/dev/null
cd "$folder"
sed -i 's/\r$//; s/$/\r/' fresh/host/windows/build.cmd
$system/cmd.exe /c "$local_data\\otp-extension\\fresh\\host\\windows\\build.cmd" "$local_data\\otp-extension\\store.new.exe" >/dev/null
mv -f store.new.exe store.exe
python3 fresh/Scripts/registration.py fresh/extension/manifest.json "$local_data\\otp-extension\\store.exe" > otp_extension.json
rsync -r --delete fresh/extension/ extension/
$system/reg.exe add 'HKCU\Software\Google\Chrome\NativeMessagingHosts\otp_extension' /ve /d "$local_data\\otp-extension\\otp_extension.json" /f >/dev/null
rm -r fresh
echo "$local_data\\otp-extension\\extension"
WSL
)" | sed "s|^|$version -> |"
