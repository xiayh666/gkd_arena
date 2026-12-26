#!/usr/bin/env bash
# One-time provisioning over an existing trusted administrative connection.
# The installed SSH command, host key and daemon are never in a CI artifact.
set -euo pipefail
umask 077
cd "$HOME/services/arena"
root=$PWD
user=$(id -un)
[[ "$root" =~ ^/[A-Za-z0-9._/-]+$ && "$user" =~ ^[a-z_][a-z0-9_-]*$ ]]
[[ "$(id -u)" != 0 ]]
src=$(dirname "$(realpath "$0")")
key=$(realpath "$1")
ssh-keygen -l -f "$key" >/dev/null
grep -qxE 'ssh-ed25519 [a-zA-Z0-9+/=]+( [a-zA-Z0-9_-]+)?' "$key"
test "$(wc -l < "$key")" -eq 1
mkdir -p delivery "$HOME/.config/systemd/user"
chmod 700 delivery
if ! test -e delivery/host_ed25519; then
  ssh-keygen -q -t ed25519 -N '' -f delivery/host_ed25519 -C arena-delivery
fi
sed -e "s|@ROOT@|$root|g" -e "s|@USER@|$user|g" "$src/sshd_config.in" > delivery/sshd_config.new
/usr/bin/sshd -t -f "$root/delivery/sshd_config.new"
python3 -I -m py_compile "$src/publish.py"
sed 's/^/restrict /' "$key" > delivery/actions.pub.new
install -m600 "$src/publish.py" delivery/publish.py.new
mv -f delivery/sshd_config.new delivery/sshd_config
mv -f delivery/actions.pub.new delivery/actions.pub
mv -f delivery/publish.py.new delivery/publish.py
install -m644 "$src/arena-site-delivery.service" "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable arena-site-delivery.service
systemctl --user restart arena-site-delivery.service
systemctl --user is-active arena-site-delivery.service
ssh-keygen -lf delivery/host_ed25519.pub
