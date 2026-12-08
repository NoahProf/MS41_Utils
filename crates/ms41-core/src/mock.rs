//! Simulated MS41 on the K-line ("DEMO-ECU") so the app can be tested without a car.
//! Speaks real DS2 frames, including the adapter echo, and plays a repeating 75 s drive with three pulls.

use crate::ds2::{self, AddrEntry};
use crate::link::Link;
use std::collections::VecDeque;
use std::io;
use std::time::Instant;

pub const DEMO_ECU: &str = "DEMO-ECU";
pub const DEMO_AEM: &str = "DEMO-AEM";

pub struct MockEcu {
    rx: VecDeque<u8>,
    entries: Vec<AddrEntry>,
    start: Instant,
}

impl MockEcu {
    pub fn new() -> Self {
        Self { rx: VecDeque::new(), entries: vec![], start: Instant::now() }
    }

    fn reply(&mut self, body: &[u8]) {
        let f = ds2::frame(ds2::ECU_ADDR, body);
        self.rx.extend(f);
    }

    fn handle(&mut self, req: &[u8]) {
        if req.len() < 4 || req[0] != ds2::ECU_ADDR {
            return;
        }
        match &req[2..req.len() - 1] {
            [0x00] => {
                let mut b = vec![ds2::STATUS_OK];
                b.extend_from_slice(b"SHINDE1 DEMO SIMULATOR");
                self.reply(&b);
            }
            [0x0B, 0x01, n, rest @ ..] => {
                self.entries = rest
                    .chunks(5)
                    .take(*n as usize)
                    .map(|c| {
                        let addr = u32::from_be_bytes([c[1], c[2], c[3], c[4]]);
                        AddrEntry { addr, kind: c[0], len: if c[0] == 0 { 1 } else { 2 } }
                    })
                    .collect();
                self.reply(&[ds2::STATUS_OK]);
            }
            [0x0B, 0x00] => {
                let t = self.start.elapsed().as_secs_f64();
                let mut b = vec![ds2::STATUS_OK];
                for (i, e) in self.entries.clone().iter().enumerate() {
                    let raw = sim_raw(e.addr, t, i);
                    if e.len == 1 {
                        b.push(raw.clamp(0.0, 255.0) as u8);
                    } else {
                        b.extend_from_slice(&(raw.clamp(0.0, 65535.0) as u16).to_be_bytes());
                    }
                }
                self.reply(&b);
            }
            _ => self.reply(&[0xA2]),
        }
    }
}

/// Length of one simulated drive (s); it repeats.
pub const SIM_CYCLE: f64 = 75.0;

/// Physical state of the simulated car at time t (s): (rpm, load mg/stroke, tps %, knock °).
/// One 75 s drive: idle · 2nd-gear pull · decel · cruise · 3rd-gear pull · decel · idle ·
/// 4th-gear pull with two knock bursts · decel · idle. Full throttle reads 75.7 % like the real car.
pub fn sim_state(t: f64) -> (f64, f64, f64, f64) {
    let c = t % SIM_CYCLE;
    let idle = |c: f64| (900.0 + 30.0 * (c * 3.0).sin(), 115.0, 0.0, 0.0);
    let decel = |k: f64, r0: f64, r1: f64| (r0 + (r1 - r0) * k, 90.0 + 30.0 * k, 0.0, 0.0);
    // full-throttle pull: k = 0..1, load builds with boost, falls off a little at the top
    let pull = |k: f64, r0: f64, r1: f64| {
        let rpm = r0 + (r1 - r0) * k;
        let load = (300.0 + 1000.0 * (k * 3.0).min(1.0)).min(1270.0) - if rpm > 5750.0 { (rpm - 5750.0) * 0.2 } else { 0.0 };
        (rpm, load, 75.7)
    };
    match c {
        c if c < 5.0 => idle(c),
        c if c < 9.5 => { let (r, l, p) = pull((c - 5.0) / 4.5, 3200.0, 6500.0); (r, l, p, 0.0) }
        c if c < 14.0 => decel((c - 9.5) / 4.5, 6400.0, 2500.0),
        c if c < 26.0 => (2500.0 + 40.0 * (c * 0.8).sin(), 300.0 + 20.0 * (c * 1.3).sin(), 18.0, 0.0),
        c if c < 34.0 => {
            let (r, l, p) = pull((c - 26.0) / 8.0, 3000.0, 6500.0);
            let knock = if r > 6300.0 { -0.75 * ((r - 6300.0) / 70.0).floor().min(3.0) } else { 0.0 };
            (r, l, p, knock)
        }
        c if c < 40.0 => decel((c - 34.0) / 6.0, 6400.0, 1500.0),
        c if c < 46.0 => idle(c),
        c if c < 57.0 => {
            let (r, l, p) = pull((c - 46.0) / 11.0, 2800.0, 6400.0);
            let knock = if (4400.0..4700.0).contains(&r) { -0.75 } else if (5600.0..6000.0).contains(&r) { -1.5 } else { 0.0 };
            (r, l, p, knock)
        }
        c if c < 65.0 => decel((c - 57.0) / 8.0, 6400.0, 1200.0),
        c => idle(c),
    }
}

fn sim_raw(addr: u32, t: f64, i: usize) -> f64 {
    let (rpm, load, tps, knock) = sim_state(t);
    let maf_kgh = (load * rpm * 180.0 / 1e6).min(1309.75);
    let vmaf = (0.6 + 4.38 * (maf_kgh / 1309.75).powf(0.36)).min(4.98);
    let ign = if load > 600.0 { 4.0 + (rpm - 4000.0).max(0.0) / 500.0 } else { 30.0 };
    match addr {
        0xDA2A => rpm,
        0xFC52 => load / 0.021195,
        0xE80A => load / (0.021195 * 4.0),
        0xE8D0 => tps * 255.0 / 100.0,
        0xE989 => (ign + 23.6) / 0.373,
        0xE98D => knock / 0.375 + 128.0,
        0x0006 => vmaf / 0.01952,
        0xDA34 => maf_kgh / 0.25,
        0xDA5A => (87.0 + 48.0) / 0.747,
        0xDA50 => (5.0 + 48.0) / 0.747,
        _ => 128.0 + 100.0 * (t * 0.7 + i as f64).sin(),
    }
}

/// Simulated AEM UEGO AFR for time t.
pub fn sim_afr(t: f64) -> f64 {
    let (_, load, tps, _) = sim_state(t);
    if tps > 50.0 {
        (12.6 - load / 800.0).max(10.2) + 0.15 * (t * 7.0).sin()
    } else if load < 100.0 {
        99.9
    } else {
        14.7 + 0.3 * (t * 2.0).sin()
    }
}

impl Link for MockEcu {
    fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        self.rx.extend(data.iter().copied()); // K-line echo
        std::thread::sleep(std::time::Duration::from_millis(data.len() as u64 + 8)); // ~1 ms/byte @9600 + ECU latency
        self.handle(data);
        Ok(())
    }
    fn read_some(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.rx.is_empty() {
            std::thread::sleep(std::time::Duration::from_millis(5));
            return Ok(0);
        }
        let n = self.rx.len().min(buf.len());
        for b in buf.iter_mut().take(n) {
            *b = self.rx.pop_front().unwrap();
        }
        Ok(n)
    }
    fn clear_input(&mut self) -> io::Result<()> {
        self.rx.clear();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::link::transact;
    use std::time::Duration;

    #[test]
    fn full_session() {
        let mut m = MockEcu::new();
        let init = transact(&mut m, &ds2::ecu_init(), Duration::from_millis(500)).unwrap();
        assert!(ds2::ident_ascii(&init.data).starts_with("SHINDE1"));
        let entries = vec![
            AddrEntry { addr: 0xDA2A, kind: 1, len: 2 },
            AddrEntry { addr: 0xE8D0, kind: 0, len: 1 },
            AddrEntry { addr: 0x0006, kind: 2, len: 2 },
        ];
        transact(&mut m, &ds2::set_address(&entries).unwrap(), Duration::from_millis(500)).unwrap();
        let r = transact(&mut m, &ds2::read_address(), Duration::from_millis(500)).unwrap();
        assert_eq!(r.data.len(), ds2::expected_data_len(&entries));
    }

    #[test]
    fn demo_drive_has_three_pulls_and_knock() {
        let (mut pulls, mut on, mut knock) = (0, false, false);
        let mut t = 0.0;
        while t < SIM_CYCLE {
            let (rpm, _, tps, k) = sim_state(t);
            assert!((600.0..7000.0).contains(&rpm));
            if tps >= 70.0 && !on { pulls += 1; }
            on = tps >= 70.0;
            knock |= k < 0.0;
            t += 0.1;
        }
        assert_eq!(pulls, 3);
        assert!(knock);
    }
}
