#!/bin/sh
# Install ms41-logger on a Raspberry Pi (run on the Pi, from the folder with the binary):
#   sudo sh install.sh ./ms41-logger
set -eu

BIN="${1:-./ms41-logger}"
HERE="$(dirname "$0")"
[ -f "$BIN" ] || { echo "Binary not found: $BIN"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "Run with sudo"; exit 1; }

id ms41 >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin -G dialout ms41

install -m 0755 "$BIN" /usr/local/bin/ms41-logger
mkdir -p /etc/ms41-logger
[ -f /etc/ms41-logger/ms41-logger.toml ] || install -m 0644 "$HERE/ms41-logger.toml" /etc/ms41-logger/ms41-logger.toml
install -m 0644 "$HERE/99-ms41-logger.rules" /etc/udev/rules.d/99-ms41-logger.rules
install -m 0644 "$HERE/ms41-logger.service" /etc/systemd/system/ms41-logger.service

mkdir -p /data/logs
chown ms41:dialout /data/logs

udevadm control --reload
udevadm trigger
systemctl daemon-reload
systemctl enable ms41-logger

# setup.sh does the rest itself
[ -z "${MS41_SETUP:-}" ] || exit 0

echo
echo "Installed. Next:"
echo "  1. Check that ls -l /dev/ms41-* shows both adapters; if not, edit the ids in /etc/udev/rules.d/99-ms41-logger.rules"
echo "  2. Copy your RomRaider logger definition to /etc/ms41-logger/ and check:"
echo "       ms41-logger --check /etc/ms41-logger/ms41-logger.toml"
echo "  3. sudo systemctl start ms41-logger ; journalctl -u ms41-logger -f"
echo "  4. Open http://$(hostname).local:8080 on your phone"
