//! Byte transport (real serial port or simulator) + request/response with K-line echo handling.

use crate::ds2::{self, Frame};
use std::io;
use std::time::{Duration, Instant};

pub trait Link: Send {
    fn write_all(&mut self, data: &[u8]) -> io::Result<()>;
    /// Read whatever is available; Ok(0) on timeout.
    fn read_some(&mut self, buf: &mut [u8]) -> io::Result<usize>;
    fn clear_input(&mut self) -> io::Result<()>;
}

pub struct SerialLink(pub Box<dyn serialport::SerialPort>);

impl Link for SerialLink {
    fn write_all(&mut self, data: &[u8]) -> io::Result<()> {
        io::Write::write_all(&mut self.0, data)?;
        io::Write::flush(&mut self.0)
    }
    fn read_some(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match io::Read::read(&mut self.0, buf) {
            Ok(n) => Ok(n),
            Err(e) if e.kind() == io::ErrorKind::TimedOut => Ok(0),
            Err(e) => Err(e),
        }
    }
    fn clear_input(&mut self) -> io::Result<()> {
        self.0.clear(serialport::ClearBuffer::Input).map_err(io::Error::other)
    }
}

/// DS2 port: 9600 baud, 8 data bits, even parity, 1 stop bit (RomRaider: parity="2").
pub fn open_ds2(name: &str, dtr: bool, rts: bool) -> Result<SerialLink, String> {
    let mut p = serialport::new(name, 9600)
        .data_bits(serialport::DataBits::Eight)
        .parity(serialport::Parity::Even)
        .stop_bits(serialport::StopBits::One)
        .flow_control(serialport::FlowControl::None)
        .timeout(Duration::from_millis(10))
        .open()
        .map_err(|e| format!("Cannot open {name}: {e}"))?;
    let _ = p.write_data_terminal_ready(dtr);
    let _ = p.write_request_to_send(rts);
    Ok(SerialLink(p))
}

/// Send a request, drop the adapter echo (if present) and return the parsed ECU response.
pub fn transact(link: &mut dyn Link, req: &[u8], timeout: Duration) -> Result<Frame, String> {
    link.clear_input().map_err(|e| format!("Serial error: {e}"))?;
    link.write_all(req).map_err(|e| format!("Serial write failed: {e}"))?;
    let deadline = Instant::now() + timeout;
    let mut buf: Vec<u8> = Vec::with_capacity(300);
    let mut tmp = [0u8; 256];
    let mut echo_done = false;
    loop {
        if !echo_done {
            if buf.len() >= req.len() && buf.starts_with(req) {
                buf.drain(..req.len());
                echo_done = true;
            } else if !req.starts_with(&buf) {
                // bytes are not our echo -> adapter does not echo, treat as response
                echo_done = true;
            }
        }
        if echo_done && buf.len() >= 2 {
            let len = buf[1] as usize;
            if len >= 4 && buf.len() >= len {
                let f = ds2::parse_frame(&buf)?;
                if f.addr != ds2::ECU_ADDR {
                    return Err(format!("Unexpected address 0x{:02X}: {}", f.addr, ds2::hex(&buf)));
                }
                if f.status != ds2::STATUS_OK {
                    return Err(format!("ECU rejected request (status 0x{:02X})", f.status));
                }
                return Ok(f);
            }
        }
        if Instant::now() >= deadline {
            return Err(if buf.is_empty() && !echo_done {
                "Timeout: no bytes received (cable connected? ignition on? K-line mode?)".to_string()
            } else if buf.is_empty() {
                "Timeout: echo received but no ECU answer (ignition on? correct pins / 7+8 bridged?)".to_string()
            } else {
                format!("Timeout: incomplete answer: {}", ds2::hex(&buf))
            });
        }
        let n = link.read_some(&mut tmp).map_err(|e| format!("Serial read failed: {e}"))?;
        buf.extend_from_slice(&tmp[..n]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    struct Fake { rx: VecDeque<u8>, reply: Vec<u8>, echo: bool }
    impl Link for Fake {
        fn write_all(&mut self, d: &[u8]) -> io::Result<()> {
            if self.echo { self.rx.extend(d.iter().copied()); }
            self.rx.extend(self.reply.iter().copied());
            Ok(())
        }
        fn read_some(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            // deliver in small chunks like a real UART
            let n = self.rx.len().min(3).min(buf.len());
            for b in buf.iter_mut().take(n) { *b = self.rx.pop_front().unwrap(); }
            Ok(n)
        }
        fn clear_input(&mut self) -> io::Result<()> { self.rx.clear(); Ok(()) }
    }

    #[test]
    fn with_and_without_echo() {
        for echo in [true, false] {
            let mut l = Fake { rx: VecDeque::new(), reply: vec![0x12, 0x04, 0xA0, 0xB6], echo };
            let f = transact(&mut l, &ds2::read_address(), Duration::from_millis(200)).unwrap();
            assert_eq!(f.status, 0xA0);
        }
    }

    #[test]
    fn rejected_and_timeout() {
        let mut r = vec![0x12, 0x04, 0xA2];
        r.push(ds2::checksum(&r));
        let mut l = Fake { rx: VecDeque::new(), reply: r, echo: true };
        assert!(transact(&mut l, &ds2::ecu_init(), Duration::from_millis(100)).unwrap_err().contains("rejected"));
        let mut l = Fake { rx: VecDeque::new(), reply: vec![], echo: true };
        assert!(transact(&mut l, &ds2::ecu_init(), Duration::from_millis(50)).unwrap_err().contains("echo received"));
    }
}
