#!/bin/sh
# Guided setup of the in-car logger. Run it on the Pi, from the unpacked package:
#
#   sudo sh setup.sh              install or update, then ask a few questions (safe to run again)
#   sudo sh setup.sh --data-partition     before the first install: separate partition for the logs
#   sudo sh setup.sh --set-clock [TIME]   write the Pi's time into the DS3231 clock
#                                         (TIME = Unix time, if the Pi has no internet)
#   sudo sh setup.sh --read-only          protect the system against power cuts (needs the partition)
#   sudo sh setup.sh --writable           undo --read-only, e.g. before an update
set -eu
export PATH="$PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

HERE="$(cd "$(dirname "$0")" && pwd)"
ETC=/etc/ms41-logger
CONF="$ETC/ms41-logger.toml"
DEF="$ETC/MS41 Logger Definitions.xml"
BOOT=/boot/firmware
RTC=/sys/class/rtc/rtc0
BLOCK=/sys/block
FSTAB=/etc/fstab
DATA=/data
HOTSPOT=car-hotspot

say() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# yesno "question" y|n   (second argument = answer when you just press Enter)
yesno() {
  if [ "$2" = y ]; then hint="Y/n"; else hint="y/N"; fi
  while :; do
    printf '%s [%s] ' "$1" "$hint"
    read -r a || die "No input"
    case "${a:-$2}" in
      [Yy]*) return 0 ;;
      [Nn]*) return 1 ;;
    esac
  done
}

# set_key section key value: change one existing line in the config, keep everything else
set_key() {
  awk -v sec="[$1]" -v key="$2" -v val="$3" '
    /^\[/ { cur = $0; sub(/[ \t\r]+$/, "", cur) }
    cur == sec && !done && $0 ~ "^" key "[ \t]*=" { print key " = \"" val "\""; done = 1; next }
    { print }
    END { if (!done) exit 3 }
  ' "$CONF" > "$CONF.new" || { rm -f "$CONF.new"; die "Setting $1.$2 not found in $CONF"; }
  chmod 0644 "$CONF.new"
  mv "$CONF.new" "$CONF"
}

is_readonly() { [ "$(findmnt -n -o FSTYPE / 2>/dev/null || true)" = overlay ]; }

[ "$(id -u)" = 0 ] || die "Run with sudo: sudo sh setup.sh"

case "${1:-}" in
  "") ;;
  --data-partition)
    is_readonly && die "The system is read-only. Run --writable and reboot first."
    mountpoint -q "$DATA" && { say "$DATA is already a separate partition."; exit 0; }
    [ -z "$(ls -A "$DATA" 2>/dev/null)" ] || die "$DATA already has files. This step comes before the first install, on a freshly written card."
    root="$(findmnt -n -o SOURCE /)"
    case "$root" in
      /dev/mmcblk[0-9]p2) ;;
      *) die "The system is on $root, not on the second partition of an SD card." ;;
    esac
    disk="${root%p2}"
    part="$disk"p3
    sys="$BLOCK/${disk##*/}"
    start="$(cat "$sys/${root##*/}/start")"
    total="$(cat "$sys/size")"
    # sizes in 512-byte sectors: 16 GiB for the system, 8 GiB on cards under ~48 GB
    if [ "$total" -ge 93750000 ]; then want=33554432; gb=16; else want=16777216; gb=8; fi
    if [ ! -e "$sys/${part##*/}" ]; then
      [ "$(cat "$sys/${root##*/}/size")" -le "$want" ] || die "The system already fills the card and can't be made smaller while it runs. Write the card again and stop the automatic resize before the first boot, see SETUP.md."
      [ $((total - start - want)) -ge 8388608 ] || die "The card is too small for a separate partition."
      say "System: $gb GB. Logs ($DATA): the remaining $(((total - start - want) / 2097152)) GB of $disk."
      yesno "Change the partitions now?" n || exit 1
      sfdisk -d "$disk" > /root/ptable-before.sfdisk
      echo "$start,$want" | sfdisk --no-reread --no-tell-kernel -N 2 "$disk"
      echo "$((start + want)),,83" | sfdisk --no-reread --no-tell-kernel --append "$disk"
      partx -u -n 2 "$disk"
      partx -a -n 3 "$disk"
      udevadm settle
    fi
    resize2fs "$root"
    fs="$(blkid "$part" || true)"
    case "$fs" in
      *'LABEL="data"'*) say "Found an existing data partition, keeping its files." ;;
      *)
        [ -z "$fs" ] || yesno "$part contains something else ($fs). Erase it?" n || exit 1
        mkfs.ext4 -F -L data "$part" ;;
    esac
    mkdir -p "$DATA"
    # nofail: a problem with the data partition must never stop the boot (no network, no SSH)
    grep -q '^LABEL=data' "$FSTAB" || echo "LABEL=data  $DATA  ext4  defaults,nofail,noatime,commit=5  0  2" >> "$FSTAB"
    systemctl daemon-reload
    mount "$DATA"
    say "Done. Now install the logger: sudo sh setup.sh"
    exit 0 ;;
  --set-clock)
    [ -e "$RTC/time" ] || die "No clock found. Check the wiring, run setup.sh, answer yes to the clock question and reboot."
    if [ -n "${2:-}" ]; then
      case "$2" in *[!0-9]*) die "TIME must be a Unix time in seconds." ;; esac
      date -u -s "@$2" >/dev/null
    fi
    say "The Pi's time is $(date '+%Y-%m-%d %H:%M:%S %Z')."
    yesno "Is that right?" y || die "Connect the Pi to the internet, wait a minute and try again, or pass the time from your PC (see SETUP.md)."
    # set-time is refused while network time is on
    timedatectl set-ntp false
    sleep 1
    ok=1
    timedatectl set-time "$(date '+%Y-%m-%d %H:%M:%S')" || ok=0
    timedatectl set-ntp true
    [ "$ok" = 1 ] || die "Could not set the clock."
    say "Clock set. It stores UTC: $(cat "$RTC/date") $(cat "$RTC/time")"
    exit 0 ;;
  --read-only)
    is_readonly && { say "The system is already read-only."; exit 0; }
    # without a real partition, the logs would only live in RAM and be gone after every drive
    mountpoint -q "$DATA" || die "$DATA is not a separate partition, so logs would be lost at power-off. See \"Read-only system\" in SETUP.md."
    dpkg -s overlayroot >/dev/null 2>&1 || getent hosts deb.debian.org >/dev/null || die "This needs internet once, to install a package. Connect the Pi to your home Wi-Fi or a phone hotspot."
    say "From now on, changes to the system are lost at every reboot, including a new password."
    yesno "Is everything set up and tested?" y || exit 1
    raspi-config nonint enable_overlayfs
    raspi-config nonint enable_bootro
    mount -o remount,rw "$BOOT"
    # by default the overlay also covers /data: recurse=0 keeps it a real, writable partition
    sed -i 's/overlayroot=tmpfs\( \|$\)/overlayroot=tmpfs:recurse=0\1/' "$BOOT/cmdline.txt"
    if ! grep -q 'overlayroot=tmpfs:recurse=0' "$BOOT/cmdline.txt"; then
      raspi-config nonint disable_overlayfs || true
      raspi-config nonint disable_bootro || true
      die "Could not keep /data writable, so read-only was switched off again."
    fi
    sync
    say "Done. Reboot now (sudo reboot), then check: findmnt /data  must show ext4, not overlay."
    exit 0 ;;
  --writable)
    raspi-config nonint disable_overlayfs
    raspi-config nonint disable_bootro
    say "Done. Reboot now (sudo reboot). Afterwards changes are kept again."
    exit 0 ;;
  *) sed -n '2,10s/^# \{0,1\}//p' "$0"; exit 1 ;;
esac

is_readonly && die "The system is read-only, so changes would be lost. Run: sudo sh setup.sh --writable, reboot, and try again."
[ -f "$HERE/ms41-logger" ] || die "The program ms41-logger is missing next to setup.sh. Use the package from the Releases page, or copy your own build here."
chmod +x "$HERE/ms41-logger"
"$HERE/ms41-logger" --help >/dev/null 2>&1 || die "ms41-logger doesn't run on this system. Take the arm64 package for a 64-bit system, armv7 for 32-bit (yours: $(uname -m))."

step "1/5 Logger definition"
found=""
user_home="$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)"
for f in "$HERE"/*.xml "$user_home"/*.xml "$BOOT"/*.xml; do
  [ -f "$f" ] || continue
  if "$HERE/ms41-logger" --ecus "$f" >/dev/null 2>&1; then found="$f"; break; fi
done
if [ -n "$found" ]; then
  say "Using $found"
elif [ -f "$DEF" ]; then
  found="$DEF"
  say "Keeping the installed definition."
else
  die "No RomRaider logger definition found. Copy the XML to $user_home or to the card's boot partition and run setup.sh again."
fi
ids="$("$HERE/ms41-logger" --ecus "$found")"
n="$(printf '%s\n' "$ids" | wc -l | tr -d ' ')"
if [ "$n" = 1 ]; then
  ecu="$ids"
else
  say "Which ECU software do you have?"
  printf '%s\n' "$ids" | awk '{ printf "  %2d) %s\n", NR, $0 }'
  ecu=""
  while [ -z "$ecu" ]; do
    printf 'Number: '
    read -r i || die "No input"
    case "$i" in ''|*[!0-9]*) continue ;; esac
    ecu="$(printf '%s\n' "$ids" | awk -v i="$i" 'NR == i + 0')"
  done
fi
say "ECU: $ecu"

step "2/5 Wideband"
if yesno "Is an AEM wideband connected by USB?" y; then wb=/dev/ms41-aem; else wb=""; fi

step "3/5 Wi-Fi hotspot"
say "Away from your home Wi-Fi, the Pi opens the network MS41-Logger for your phone."
have=0
nmcli -g NAME con show 2>/dev/null | grep -qx "$HOTSPOT" && have=1
psk=""
while :; do
  if [ "$have" = 1 ]; then printf 'New password (Enter = keep the old one): '; else printf 'Choose a password (8 to 63 characters): '; fi
  read -r psk || die "No input"
  [ -z "$psk" ] && [ "$have" = 1 ] && break
  [ "${#psk}" -ge 8 ] && [ "${#psk}" -le 63 ] && break
  say "It must have 8 to 63 characters."
done

step "4/5 Clock"
say "The Pi has no clock of its own. Without a DS3231 module, file names get a wrong date in the car."
if yesno "Is a DS3231 clock module connected?" n; then rtc=1; else rtc=0; fi

step "5/5 Installing"
MS41_SETUP=1 sh "$HERE/install.sh" "$HERE/ms41-logger"
[ "$found" = "$DEF" ] || install -m 0644 "$found" "$DEF"
set_key ecu logger_def "$DEF"
set_key ecu ecu_id "$ecu"
set_key wideband port "$wb"

if [ "$have" = 0 ]; then
  # WPA2/CCMP only and PMF off: with the default mixed mode, phones can't join the Zero 2 W.
  # Priority -10: your home Wi-Fi (priority 0) wins when it's in range.
  nmcli con add type wifi ifname wlan0 con-name "$HOTSPOT" autoconnect yes ssid MS41-Logger \
    802-11-wireless.mode ap 802-11-wireless.band bg 802-11-wireless.channel 6 \
    802-11-wireless.powersave 2 ipv4.method shared ipv6.method ignore \
    wifi-sec.key-mgmt wpa-psk wifi-sec.proto rsn wifi-sec.pairwise ccmp wifi-sec.group ccmp \
    wifi-sec.pmf disable wifi-sec.psk "$psk" connection.autoconnect-priority -10 >/dev/null
elif [ -n "$psk" ]; then
  nmcli con modify "$HOTSPOT" wifi-sec.psk "$psk"
fi

reboot=0
if [ "$rtc" = 1 ]; then
  if ! grep -q '^dtoverlay=i2c-rtc,ds3231' "$BOOT/config.txt"; then
    printf '\n[all]\ndtoverlay=i2c-rtc,ds3231\n' >> "$BOOT/config.txt"
    reboot=1
  fi
  install -m 0644 "$HERE/rtc-to-system.service" /etc/systemd/system/rtc-to-system.service
  systemctl daemon-reload
  systemctl enable rtc-to-system.service
fi

ms41-logger --check "$CONF" >/dev/null || { ms41-logger --check "$CONF" || true; die "The configuration has a problem, see above."; }
systemctl restart ms41-logger

step "Done"
[ -e /dev/ms41-kdcan ] || say "! K+DCAN cable not found. Plug it in; if it stays missing, see \"Adapters\" in SETUP.md."
[ -z "$wb" ] || [ -e "$wb" ] || say "! AEM adapter not found. Plug it in; if it stays missing, see \"Adapters\" in SETUP.md."
say "At home:    http://$(hostname).local:8080"
say "In the car: join the Wi-Fi MS41-Logger, then open http://10.42.0.1:8080"
if [ "$reboot" = 1 ]; then
  say "Clock:      reboot once (sudo reboot), then run: sudo sh setup.sh --set-clock"
fi
