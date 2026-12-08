//! AEM UEGO serial reader (like RomRaider's AEM plugin): 9600 8N1, one ASCII AFR value per line.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct WbValue {
    pub afr: Option<f64>,
    pub at: Option<Instant>,
}

impl WbValue {
    /// Latest AFR, or None if older than 1 s (sensor/cable lost).
    pub fn fresh(&self) -> Option<f64> {
        match (self.afr, self.at) {
            (Some(v), Some(t)) if t.elapsed() < Duration::from_secs(1) => Some(v),
            _ => None,
        }
    }
}

/// Extract the AFR value from one line. Accepts plain numbers ("14.7") and tolerates
/// leading/trailing junk ("AFR 14.7", "14.70\r").
pub fn parse_line(line: &str) -> Option<f64> {
    let s = line.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(v) = s.parse::<f64>() {
        return Some(v);
    }
    let num: String = s
        .chars()
        .skip_while(|c| !(c.is_ascii_digit() || *c == '.' || *c == '-'))
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect();
    num.parse::<f64>().ok()
}

pub type Status = dyn Fn(&str, String) + Send + Sync;

pub fn run(port: String, baud: u32, value: Arc<Mutex<WbValue>>, stop: Arc<AtomicBool>, status: Arc<Status>) {
    if port == crate::mock::DEMO_AEM {
        let t0 = Instant::now();
        status("info", "Wideband: simulated AEM running".into());
        while !stop.load(Ordering::Relaxed) {
            let mut v = value.lock().unwrap();
            v.afr = Some((crate::mock::sim_afr(t0.elapsed().as_secs_f64()) * 100.0).round() / 100.0);
            v.at = Some(Instant::now());
            drop(v);
            std::thread::sleep(Duration::from_millis(50));
        }
        return;
    }
    while !stop.load(Ordering::Relaxed) {
        let p = serialport::new(&port, baud)
            .data_bits(serialport::DataBits::Eight)
            .parity(serialport::Parity::None)
            .stop_bits(serialport::StopBits::One)
            .timeout(Duration::from_millis(100))
            .open();
        let mut p = match p {
            Ok(p) => p,
            Err(e) => {
                status("error", format!("Wideband: cannot open {port}: {e} (retrying)"));
                sleep_unless_stopped(&stop, 2000);
                continue;
            }
        };
        status("info", format!("Wideband: {port} open, waiting for data"));
        let mut line = String::new();
        let mut buf = [0u8; 128];
        let mut got_any = false;
        let mut last_rx = Instant::now();
        while !stop.load(Ordering::Relaxed) {
            match std::io::Read::read(&mut p, &mut buf) {
                Ok(n) => {
                    for &b in &buf[..n] {
                        if b == b'\n' || b == b'\r' {
                            if let Some(v) = parse_line(&line) {
                                let mut w = value.lock().unwrap();
                                w.afr = Some(v);
                                w.at = Some(Instant::now());
                                last_rx = Instant::now();
                                if !got_any {
                                    got_any = true;
                                    status("ok", format!("Wideband: receiving ({v:.2})"));
                                }
                            }
                            line.clear();
                        } else if line.len() < 64 {
                            line.push(b as char);
                        }
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => {
                    status("error", format!("Wideband: read error {e} (reconnecting)"));
                    break;
                }
            }
            if got_any && last_rx.elapsed() > Duration::from_secs(2) {
                status("error", "Wideband: no data for 2 s".into());
                got_any = false;
            }
        }
    }
}

pub fn sleep_unless_stopped(stop: &AtomicBool, ms: u64) {
    let t = Instant::now();
    while t.elapsed() < Duration::from_millis(ms) && !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(test)]
mod tests {
    use super::parse_line;
    #[test]
    fn lines() {
        assert_eq!(parse_line("14.7"), Some(14.7));
        assert_eq!(parse_line(" 11.25\r"), Some(11.25));
        assert_eq!(parse_line("AFR 12.3"), Some(12.3));
        assert_eq!(parse_line("99.9"), Some(99.9));
        assert_eq!(parse_line(""), None);
        assert_eq!(parse_line("abc"), None);
    }
}
