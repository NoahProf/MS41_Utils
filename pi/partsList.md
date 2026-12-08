# Parts list: in-car logger (Pi Zero 2 W)

The K+DCAN cable and the AEM serial adapter plug into a USB hub; the Pi connects to that hub.

```
switched 12 V ── inline fuse ── 12 V → 5 V converter ── Pi Zero 2 W (PWR port or 5 V/GND pins 2 + 6)
                                                          │
                                                          ├─ USB port ── OTG adapter ── USB hub ── K+DCAN
                                                          │                                   └── AEM adapter
                                                          └─ GPIO pins 1, 3, 5, 9 ── DS3231 clock
```

| # | Part | Note |
|---|---|---|
| 1 | Raspberry Pi Zero 2 W | Comes **without pin header**: solder 4 wires for the clock, or buy the **Zero 2 WH** (header already on). |
| 2 | DS3231 clock module (with AT24C32) | Many of these boards **charge their coin cell**: use a rechargeable **LIR2032**, or remove the charging diode/resistor if you use a CR2032 (otherwise the cell can swell). Wiring: VCC → pin 1 (3.3 V), SDA → pin 3, SCL → pin 5, GND → pin 9. |
| 3 | Micro-USB OTG adapter (micro-USB male → USB-A female) | Plug into the Zero's port marked **USB**, not **PWR**. |
| 4 | USB 2.0 hub (USB-A) | **If the hub has its own 5 V supply,** power it from the same switched 12 V, so it can't feed power back into the Pi when the car is off. |
| 5 | High-endurance microSD, 32 GB or more | Made for continuous recording (dashcams). A drive takes about 4–5 MB per hour. |
| 6 | Buck converter 12 V → 5 V / 3 A | The **input range must go down to ~8 V** (voltage dip while cranking). Bare wires → pins 2 (5 V) + 6 (GND), or a micro-USB plug into **PWR**. |
| 7 | Case + heatsink for the Zero 2 W | The GPIO pins must stay reachable for the clock wires; the clock board can sit outside the case. |
| 8 | Inline fuse 1–2 A | On the switched 12 V wire, before the converter. |
| 9 | 4 female-female jumper wires | Only if the Pi has a pin header; otherwise solder wires directly. |

**Total:** roughly 45–55 €, plus the hub and wires.

Setup after the parts arrive: [SETUP.md](SETUP.md).
