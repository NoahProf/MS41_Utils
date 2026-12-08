# In-car logger on a Raspberry Pi

`ms41-logger` logs every drive by itself: ignition on → the ECU answers → a new drive file. Full-throttle pulls are saved separately. A web page shows live values on your phone, and at home the desktop app imports the logs (*Logs & tunes › Import from car*).

This guide follows a setup that runs in a real car: Pi Zero 2 W, 64 GB card, Raspberry Pi OS Lite (trixie, 64-bit), K+DCAN cable, AEM wideband and DS3231 clock.

- [Quick start](#quick-start): from an empty card to a logger in the car
- [Using it](#using-it) · [Update](#update) · [Problems](#problems)
- [Parts](#parts) · [Power and shutdown](#power-and-shutdown)
- [Optional extras](#optional-extras): SSH over USB, phone hotspot, own build

## Quick start

You need the [parts](#parts), a PC with a card reader, your home Wi-Fi, and the RomRaider **logger definition** XML you use in the app. Do steps 1 to 6 at your desk, not in the car.

### 1. Write the card

In [Raspberry Pi Imager](https://www.raspberrypi.com/software/) choose your Pi and *Raspberry Pi OS (other) › Raspberry Pi OS Lite (64-bit)*. In the settings:

- **Hostname:** `ms41-logger`
- **User and password:** your choice. Pick the final password now; changing it later is awkward once the system is read-only.
- **Wi-Fi:** your home network, with the right **country**
- **Time zone:** yours. The logger writes local time into the files.
- **SSH:** on

### 2. Prepare the card

Take the card out and put it back in. A small drive called `bootfs` appears.

> ⚠ Windows may offer to **format** the other part of the card. Always cancel: that is the Linux system.
>
> No `bootfs` drive? Open *Disk Management*, right-click the 512 MB partition of the card, *Change Drive Letter and Paths › Add*.

1. Copy your **logger definition XML** onto `bootfs`.
2. Stop the system from taking over the whole card, so there is room for a separate log partition. This only works **before the first boot**:
   - In `cmdline.txt`, delete the word `resize`. Everything must stay on one line.
   - At the end of `user-data`, add:

     ```yaml
     growpart:
       mode: 'off'
     resize_rootfs: false
     ```

Eject the card properly.

You can skip point 2 for a quick try. The logger works, but you can't make the system read-only later without writing the card again.

### 3. First start

Put the card into the Pi and power it. The first start takes 2 to 4 minutes and the Pi may disappear from the network once in between. Then connect from the PC's terminal:

```sh
ssh <user>@ms41-logger.local
```

You see nothing while typing the password; that's normal.

### 4. Install

On the Pi:

```sh
curl -fL https://github.com/NoahProf/MS41_Utils/releases/latest/download/ms41-logger-pi-arm64.tar.gz | tar xz
cd ms41-logger-pi
sudo sh setup.sh --data-partition     # skip this line if you skipped point 2 above
sudo sh setup.sh
```

The first script run gives the system 16 GB (8 GB on smaller cards) and turns the rest into `/data` for the logs. The second asks for your ECU software, whether a wideband and a clock module are connected, and a password for the Pi's own Wi-Fi. Then it installs and starts the logger. You can run it again to change an answer.

**Which ECU software?** The numbers in the list are BMW part numbers; `SHINDE1` is the MS41.3 custom code. If you pick the wrong one, the page shows a warning with what the ECU really reports.

On a 32-bit system, use `armv7` instead of `arm64`.

### 5. Clock

Solder the DS3231 with the **power off**: VCC → pin 1 (3.3 V, not 5 V), SDA → pin 3, SCL → pin 5, GND → pin 9. Check that no solder joint touches its neighbour. If the Pi's green LED stays off afterwards, unplug it at once and look for a short.

If you answered *no* to the clock question before, run `sudo sh setup.sh` again and answer *yes*. Then:

```sh
sudo reboot
# connect again, then:
cd ms41-logger-pi
sudo sh setup.sh --set-clock
```

The Pi needs the right time for this, so do it where it has internet. Without internet, send the time from a Windows PC (PowerShell):

```powershell
ssh -t <user>@ms41-logger.local "cd ms41-logger-pi && sudo sh setup.sh --set-clock $([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())"
```

### 6. Test the hotspot

The Pi opens its own Wi-Fi `MS41-Logger` when it starts and your home Wi-Fi isn't there. Test it once at home:

```sh
sudo nmcli con up car-hotspot
```

Your SSH connection drops, because the Pi leaves your home Wi-Fi. Join `MS41-Logger` with the phone and open **http://10.42.0.1:8080**. "No internet" on the phone is normal. Afterwards, restart the Pi to get back to the home Wi-Fi.

### 7. Connect the adapters and test in the car

Power the Pi through **PWR** or the 5 V pins. The port marked **USB** is now for the hub with the K+DCAN cable and the AEM adapter. Then look at the page:

| Ignition | What you should see |
|---|---|
| Off | *echo received but no ECU answer*: the cable works, the ECU is just asleep |
| On, engine off | Connected, a drive is recording, RPM 0, plausible temperatures, about 10 samples per second. The wideband shows a very high AFR (free air). |
| Engine running | RPM, load and AFR move |

Restart the Pi once with everything plugged in, and check that **both** adapters come back by themselves. If not, see [Adapters](#adapters).

### 8. Make it read-only

Do this last, when everything works. In the car the power is cut after every drive, and a read-only system can't be damaged by that. During our own setup, hard power-offs without it made a network setting disappear.

The Pi needs internet once for this step (home Wi-Fi or a [phone hotspot](#phone-hotspot)).

```sh
cd ms41-logger-pi
sudo sh setup.sh --read-only
sudo reboot
```

**Check after the reboot**, because otherwise your logs could be lost at every power-off:

```sh
findmnt /        # must show: overlay
findmnt /data    # must show: ext4  (not overlay!)
```

Then take a short drive, switch the car off and on, and check that the drive is still in the list. More about this mode: [Read-only system](#read-only-system).

## Using it

- **In the car:** connect the phone to the Wi-Fi `MS41-Logger` and open **http://10.42.0.1:8080**. The Pi opens this network when your home Wi-Fi isn't in range.
- **At home:** **http://ms41-logger.local:8080**, and in the app *Import from car* with `ms41-logger.local`.
- **Drive:** starts when the ECU answers, ends 15 s after it stops (ignition off). Drives shorter than 10 s without a pull are deleted.
- **Files** in `/data/logs`: `2026-11-20_1734_drive.csv`, `2026-11-20_1734_pull01.csv`, …, and `pulls.jsonl` (one summary per pull). The oldest logs are deleted when `max_total_mb` is reached. Each row has `Time (msec)` and `Clock (local)` (`21:42:26.350`); the page lists drives as *2 Dec 2026 · 21:42–21:58 (16 min)*. The desktop app skips the clock column.
- **Parameters:** choose them on the page (*Parameters › Choose…*). The choice is saved in `/data/logs/selected-params.json` (so it survives the read-only system) and wins over `ecu.params` in the config; *Default set* goes back to the config. Saving closes the current drive and restarts logging.
- **INPA / laptop:** only one tester can use the K-line. Press *Pause* on the web page (or `sudo systemctl stop ms41-logger`), then *Resume*.
- **Sample rate** ~10–15/s with the default 28 parameters; fewer parameters = faster (the page shows the bytes per poll).

The page has no login: anyone in the same network can see, download and delete logs. Only use it in your own password-protected network.

More settings (pull threshold, size limit, parameters) are in `/etc/ms41-logger/ms41-logger.toml`, with a comment for each. After a change: `ms41-logger --check`, then `sudo systemctl restart ms41-logger`.

## Update

Repeat step 4 of the quick start, without the `--data-partition` line. Your settings and logs are kept. If the system is read-only, run `sudo sh setup.sh --writable` in the old folder and reboot **first**, and `--read-only` again afterwards.

## Problems

| Problem | What to do |
|---|---|
| Windows shows *BCM2710 Boot* when the Pi is on the PC | The Pi finds no bootable card: no card inserted, not seated properly, or not written correctly. |
| Phone sees `MS41-Logger` but can't join | Let the phone *forget* the network and join again. The hotspot must use plain WPA2; `setup.sh` sets that up, but the default settings of NetworkManager don't work on the Zero 2 W. |
| Phone is connected, but the page doesn't load | The phone uses mobile data because the Wi-Fi has no internet. Switch mobile data off for a moment. |
| The Pi doesn't join the home Wi-Fi or phone hotspot | It chooses its network at startup and stays on its own hotspot once that runs. Restart it with the other network in range. |
| `ms41-logger.local` isn't found | Give the first boot a few minutes. Otherwise look up the Pi's IP address in your router, or use [SSH over USB](#ssh-over-the-usb-cable). |
| `curl` answers 404 | There is no release yet. [Build the program yourself](#build-it-yourself). |
| The page doesn't open | `systemctl status ms41-logger` and `journalctl -u ms41-logger -n 50` show the reason. |
| The page opens, but no ECU values | Ignition on? Laptop disconnected from the ECU? Then check the [adapters](#adapters). |
| Wrong dates in the file names | No clock module, or its time was never set (`sudo sh setup.sh --set-clock`). |
| No `MS41-Logger` Wi-Fi | It only appears when the Pi starts without the home Wi-Fi in range, after about half a minute. If it never does, set the Wi-Fi country: `sudo raspi-config nonint do_wifi_country <two-letter code>`. |

### Adapters

`ls -l /dev/ms41-*` should show `ms41-kdcan` and `ms41-aem`. The rules in `/etc/udev/rules.d/99-ms41-logger.rules` recognize the K+DCAN cable (FTDI `0403:6001`) and the AEM adapter (Prolific `067b:23a3` / `067b:2303`) by chip. If `lsusb` shows other ids for yours, change them there, then run `sudo udevadm control --reload && sudo udevadm trigger`.

**An adapter is missing after a restart**, and `sudo dmesg` shows `device not accepting address … error -32`: this happened to us with the AEM adapter. It didn't get registered when the Pi and the hub started together. Unplug it from the hub and plug it back in; the logger picks it up by itself. The likely cause is too little power at startup, so if it keeps happening, give the hub its own 5 V supply, or power the Pi through PWR / the 5 V pins instead of a weak USB port.

`ttyUSB0` and `ttyUSB1` can swap after a restart. That doesn't matter: the logger uses the fixed names.

## Parts

Compact shopping list with wiring: [partsList.md](partsList.md).

| Part | Example / spec | Why |
|---|---|---|
| **Raspberry Pi Zero 2 W** | with pre-soldered header ("Zero 2 WH") if you want the GPIO without soldering | Enough for DS2 (9600 baud), ~1 W, Wi-Fi built in. A Pi 4 / 5 works too, but isn't needed. |
| **USB hub** | micro-USB OTG adapter + small USB 2.0 hub, or a USB hub HAT for the Zero | The Zero 2 W has **one** USB data port; the K+DCAN cable and the AEM adapter need two. |
| **12 V → 5 V buck converter** | ≥ 3 A, input ~8–30 V | Must survive the voltage dip while cranking. Power the Pi through the 5 V pins or the PWR micro-USB, never the data port. |
| **microSD, "High Endurance"** | 32 GB, e.g. SanDisk High Endurance / Samsung PRO Endurance | Logging writes all the time; normal cards wear out. |
| **Real-time clock** | DS3231 module on I²C (pins 1, 3, 5, 9) | The Pi has no clock. Without Wi-Fi in the car it would start every drive at the time of the last shutdown, and the file names would be wrong. |
| **Clean shutdown** ([details](#power-and-shutdown)) | UPS / supercap HAT + ignition sense | Optional. A read-only system protects the card without it. |
| Your cables | K+DCAN (FTDI), AEM USB-serial adapter | Plug in as they are. |
| Housing | vented case, away from direct sun | Cabin heat in summer. |

## Power and shutdown

Simplest setup, good enough to start: power from a **switched 12 V** (ignition). The logger fsyncs every 2 s, so cutting the power loses at most the last 2 seconds of the drive. For the best protection of the card, add the [read-only system](#read-only-system).

Later, for a clean shutdown: keep the Pi powered for ~10 s after ignition off (UPS/supercap HAT, or a delay relay from permanent 12 V), and sense the ignition on a GPIO through an optocoupler (12 V never directly to a pin!). Linux does the rest:

```
# /boot/firmware/config.txt — shut down when GPIO 17 goes low (ignition off)
dtoverlay=gpio-shutdown,gpio_pin=17,active_low=1,gpio_pull=up
```

systemd then stops `ms41-logger` with SIGTERM: it closes the drive file and fsyncs before the Pi powers off.

## Optional extras

### Read-only system

Steps 2, 4 and 8 of the quick start set this up. How it works:

- The system partition is never written; changes only go to RAM. Only the logs on their own partition `/data` are written, and at most the last 2 seconds are lost when the power is cut.
- Logs and the parameter choice from the phone page are **kept**. Every other change is **lost at the next reboot**: new Wi-Fi networks, a new password, a new logger version.
- **To change something:** `sudo sh setup.sh --writable`, reboot, change it, then `sudo sh setup.sh --read-only` and reboot again.
- **If the Pi doesn't boot properly:** put the card into a PC and remove `overlayroot=tmpfs:recurse=0` from `cmdline.txt` on `bootfs`.

**By hand, without the script:** `raspi-config` can switch on the same mode, but by default it also covers `/data`. Everything looks fine then, and the logs are gone after every drive. `overlayroot=tmpfs:recurse=0` instead of `overlayroot=tmpfs` in `cmdline.txt` prevents that; `setup.sh` sets and checks it.

**The card is already in use and the system fills it?** It can't be shrunk while it runs, and Windows can't do it either. Copy your logs away (*Import from car*) and write the card again; that's faster than any workaround.

### SSH over the USB cable

No Wi-Fi needed, useful in the car and when testing the hotspot. Cable from the laptop into the Zero's **USB** port (not PWR; it also powers the Pi). Before the first boot, on the card's boot partition add `dtoverlay=dwc2` at the end of `config.txt` and `modules-load=dwc2,g_ether` after `rootwait` in `cmdline.txt` (one line). Windows 10/11 needs the **Raspberry Pi RNDIS driver** (`rpi-usb-gadget-driver-setup.exe` from [github.com/raspberrypi/rpi-usb-gadget/releases](https://github.com/raspberrypi/rpi-usb-gadget/releases)); without it the Pi shows up as a COM port. Then give the Pi a fixed address on the cable, so it's the same every boot:

```sh
# NetworkManager leaves usb0 "unmanaged" unless told otherwise
printf '[device-usb0]\nmatch-device=interface-name:usb0\nmanaged=1\n' | sudo tee /etc/NetworkManager/conf.d/90-usb0-managed.conf
sudo nmcli general reload conf
sudo nmcli con add type ethernet ifname usb0 con-name usb0-fixed autoconnect yes \
  ipv4.method manual ipv4.addresses 169.254.42.42/16 ipv4.never-default yes ipv6.method link-local
```

and connect with `ssh <user>@169.254.42.42`. Use a plain NetworkManager connection like this, not one in `network-config` / netplan: NetworkManager keeps rewriting the netplan files, and a hard power-off while it does can lose the file — `usb0` then silently stops working.

### Phone hotspot

Laptop and Pi both on the phone, SSH without the cable: add it between home and the Pi's own hotspot. The Zero 2 W only has 2.4 GHz, so on an iPhone turn on *Maximize Compatibility*.

```sh
sudo nmcli con add type wifi ifname wlan0 con-name phone ssid "<phone hotspot name>" autoconnect yes \
  connection.autoconnect-priority -5 wifi-sec.key-mgmt wpa-psk wifi-sec.psk 'phone hotspot password'
```

The Pi picks its network when it starts; while its own hotspot runs it doesn't look for others. So turn the phone hotspot on before the Pi starts.

### Build it yourself

On Linux or WSL with Docker:

```sh
cargo install cross
cross build --release -p ms41-logger --target aarch64-unknown-linux-gnu
# → target/aarch64-unknown-linux-gnu/release/ms41-logger
```

On **Windows without Docker**: the logger has no C dependencies, so a static musl binary links with Rust's own linker:

```sh
rustup target add aarch64-unknown-linux-musl
CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld \
  cargo build --release -p ms41-logger --target aarch64-unknown-linux-musl
# → target/aarch64-unknown-linux-musl/release/ms41-logger (static, runs on any 64-bit Pi OS)
```

(In PowerShell: `$env:CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER="rust-lld"` first.)

Or build on the Pi itself (slow, ~20 min on a Zero 2 W): `curl https://sh.rustup.rs -sSf | sh`, then `cargo build --release -p ms41-logger -j1`.

Then copy the `pi/` folder to the Pi, put the `ms41-logger` file into it, and run `sudo sh setup.sh` there.
