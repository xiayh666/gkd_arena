#!/usr/bin/env bash
# One-shot OpenSSH transfer. No local installation, password file or listener.
set -euo pipefail
umask 077
target='@USER@@@HOST@'
origin='@ORIGIN@'
digest='@DIGEST@'
host='@HOST@'
work=$(mktemp -d /tmp/arena-nuc.XXXXXXXX)
remote=''
options=(-o ForwardAgent=no -o ForwardX11=no -o ClearAllForwardings=yes -o ConnectTimeout=12
  -o ControlMaster=auto -o ControlPersist=30 -o "ControlPath=$work/ssh")
cleanup() {
  if [[ -n "$remote" && -S "$work/ssh" ]]; then
    ssh -T -o BatchMode=yes "${options[@]}" "$target" "rm -f -- $remote/setup.pyz $remote/link; rmdir -- $remote" </dev/null || true
  fi
  if [[ -S "$work/ssh" ]]; then
    ssh -S "$work/ssh" -O exit "$target" 2>/dev/null || true
  fi
  rmdir "$work" 2>/dev/null || true
}
trap cleanup EXIT
printf 'Arena · %s\n' "$target"
printf '首次登录请先核对 SSH 主机指纹。密码只交给系统 SSH 和 NUC 的 sudo。\n'
location=$(ssh -T "${options[@]}" "$target" 'set -eu; umask 077
  dir=$(mktemp -d /tmp/arena-nuc.XXXXXXXX)
  if base64 -d > "$dir/setup.pyz"; then printf "%s" "$dir"
  else rm -f "$dir/setup.pyz"; rmdir "$dir"; exit 1; fi' <<'ARENA_PACKAGE'
@PAYLOAD@
ARENA_PACKAGE
)
if [[ ! "$location" =~ ^/tmp/arena-nuc\.[[:alnum:]]{8}$ ]]; then
  printf 'NUC 未确认接收安装文件，请检查 SSH 登录环境。\n' >&2
  exit 1
fi
remote=$location
ssh -tt "${options[@]}" "$target" "set -eu; umask 077; cd $remote
  printf '%s  setup.pyz\n' '$digest' | sha256sum --check --status
  sudo python3 -I setup.pyz --session \"\$SSH_CONNECTION\" --fragment > link"
fragment=$(ssh -T "${options[@]}" "$target" "cat $remote/link" </dev/null)
# macOS limits repetition counts in a POSIX regex. Check lengths in Bash.
if [[ "$fragment" != "#nuc-v1=$host~"* || ! "$fragment" =~ ^#nuc-v1=[0-9a-f.:]+~([a-zA-Z0-9_-]+)~([a-zA-Z0-9_-]+)$ ]] ||
   (( ${#BASH_REMATCH[1]} < 64 || ${#BASH_REMATCH[1]} > 2300 ||
      ${#BASH_REMATCH[2]} < 64 || ${#BASH_REMATCH[2]} > 2300 )); then
  printf '请核查安装状态，未收到有效的接入信息。\n' >&2
  exit 1
fi
url="$origin/devices?type=nuc$fragment"
printf '请核对终端显示的指纹。若浏览器未打开，请打开下方接入链接。\n%s\n' "$url"
if command -v xdg-open >/dev/null; then xdg-open "$url" || true
elif command -v open >/dev/null; then open "$url" || true
fi
