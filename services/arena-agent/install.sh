#!/bin/sh
# Run from the unpacked Linux archive on the NUC. No browser-side installer.
set -eu
cd "$(dirname "$0")"
exec python3 ./install.py "$@"
