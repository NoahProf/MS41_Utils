//! BMW DS2 framing for the MS41 (K-line, 9600 8E1), matching RomRaider's implementation.
//!
//! Frame:  [addr] [len] [body ...] [xor]   `len` = total frame length incl. addr, len and checksum.
//! ECU init:        12 04 00 16                    -> 12 LL A0 <ascii ident> CS
//! Set address:     12 LL 0B 01 NN {type a3 a2 a1 a0}*NN CS   -> 12 04 A0 B6 (ACK)
//!                  type: 0 = byte, 1 = word, 2 = ADC procedure (address < 0x1C)
//! Read addresses:  12 05 0B 00 1C                 -> 12 LL A0 <data, in set-address order> CS
//! The K-line is a single wire, so the adapter echoes every request; callers strip it.

use serde::Deserialize;

pub const ECU_ADDR: u8 = 0x12;
pub const STATUS_OK: u8 = 0xA0;
/// RomRaider allows NN < 0x33; 49 keeps the frame length below 256 so it fits the length byte.
pub const MAX_ENTRIES: usize = 49;

pub fn checksum(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0u8, |a, b| a ^ b)
}

pub fn frame(addr: u8, body: &[u8]) -> Vec<u8> {
    let len = body.len() + 3;
    let mut f = Vec::with_capacity(len);
    f.push(addr);
    f.push(len as u8);
    f.extend_from_slice(body);
    f.push(checksum(&f));
    f
}

pub fn ecu_init() -> Vec<u8> {
    frame(ECU_ADDR, &[0x00])
}

pub fn read_address() -> Vec<u8> {
    frame(ECU_ADDR, &[0x0B, 0x00])
}

#[derive(Clone, Debug, Deserialize)]
pub struct AddrEntry {
    /// 32-bit address as written in the logger definition (e.g. 0x0000DA34)
    pub addr: u32,
    /// 0 = byte, 1 = word, 2 = ADC procedure
    pub kind: u8,
    /// number of data bytes the ECU returns for this entry
    pub len: u8,
}

pub fn set_address(entries: &[AddrEntry]) -> Result<Vec<u8>, String> {
    if entries.is_empty() {
        return Err("No parameters selected".into());
    }
    if entries.len() > MAX_ENTRIES {
        return Err(format!("Too many parameters ({} > {MAX_ENTRIES})", entries.len()));
    }
    let mut body = Vec::with_capacity(3 + entries.len() * 5);
    body.extend_from_slice(&[0x0B, 0x01, entries.len() as u8]);
    for e in entries {
        body.push(e.kind);
        body.extend_from_slice(&e.addr.to_be_bytes());
    }
    Ok(frame(ECU_ADDR, &body))
}

pub fn expected_data_len(entries: &[AddrEntry]) -> usize {
    entries.iter().map(|e| e.len as usize).sum()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub addr: u8,
    pub status: u8,
    pub data: Vec<u8>,
}

/// Parse one complete response frame from the start of `buf` (echo already removed).
pub fn parse_frame(buf: &[u8]) -> Result<Frame, String> {
    if buf.len() < 4 {
        return Err(format!("Response too short ({} bytes)", buf.len()));
    }
    let len = buf[1] as usize;
    if len < 4 {
        return Err(format!("Invalid length byte 0x{:02X}", buf[1]));
    }
    if buf.len() < len {
        return Err(format!("Incomplete frame ({}/{len} bytes)", buf.len()));
    }
    let f = &buf[..len];
    let cs = checksum(&f[..len - 1]);
    if cs != f[len - 1] {
        return Err(format!("Checksum error (calc 0x{cs:02X}, got 0x{:02X}): {}", f[len - 1], hex(f)));
    }
    Ok(Frame { addr: f[0], status: f[2], data: f[3..len - 1].to_vec() })
}

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02X}")).collect::<Vec<_>>().join(" ")
}

/// Printable ASCII of the ECU init data (part numbers / custom id such as "SHINDE1").
pub fn ident_ascii(data: &[u8]) -> String {
    data.iter().map(|&c| if (0x20..0x7F).contains(&c) { c as char } else { '.' }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn init_frame_matches_romraider() {
        assert_eq!(ecu_init(), vec![0x12, 0x04, 0x00, 0x16]);
    }

    #[test]
    fn read_frame() {
        assert_eq!(read_address(), vec![0x12, 0x05, 0x0B, 0x00, 0x1C]);
    }

    #[test]
    fn set_address_layout() {
        let e = [
            AddrEntry { addr: 0x0000_DA34, kind: 1, len: 2 },
            AddrEntry { addr: 0x0000_0006, kind: 2, len: 2 },
            AddrEntry { addr: 0x0000_E8D0, kind: 0, len: 1 },
        ];
        let f = set_address(&e).unwrap();
        assert_eq!(f.len(), 6 + 5 * 3);
        assert_eq!(f[1] as usize, f.len());
        assert_eq!(&f[..5], &[0x12, f.len() as u8, 0x0B, 0x01, 3]);
        assert_eq!(&f[5..10], &[1, 0x00, 0x00, 0xDA, 0x34]);
        assert_eq!(&f[10..15], &[2, 0, 0, 0, 0x06]);
        assert_eq!(&f[15..20], &[0, 0, 0, 0xE8, 0xD0]);
        assert_eq!(*f.last().unwrap(), checksum(&f[..f.len() - 1]));
        assert_eq!(expected_data_len(&e), 5);
    }

    #[test]
    fn limits() {
        let many: Vec<_> = (0..MAX_ENTRIES).map(|i| AddrEntry { addr: 0xE000 + i as u32, kind: 0, len: 1 }).collect();
        let f = set_address(&many).unwrap();
        assert!(f.len() <= 255);
        assert_eq!(f[1] as usize, f.len());
        let too_many: Vec<_> = (0..MAX_ENTRIES + 1).map(|i| AddrEntry { addr: i as u32, kind: 0, len: 1 }).collect();
        assert!(set_address(&too_many).is_err());
        assert!(set_address(&[]).is_err());
    }

    #[test]
    fn parse_ack() {
        let f = parse_frame(&[0x12, 0x04, 0xA0, 0xB6]).unwrap();
        assert_eq!(f, Frame { addr: 0x12, status: 0xA0, data: vec![] });
    }

    #[test]
    fn parse_data_and_errors() {
        let mut r = vec![0x12, 0x07, 0xA0, 0x12, 0x34, 0x56];
        r.push(checksum(&r));
        let f = parse_frame(&r).unwrap();
        assert_eq!(f.data, vec![0x12, 0x34, 0x56]);
        let mut bad = r.clone();
        *bad.last_mut().unwrap() ^= 0xFF;
        assert!(parse_frame(&bad).is_err());
        assert!(parse_frame(&r[..5]).is_err());
        assert!(parse_frame(&[0x12, 0x02, 0xA0, 0x00]).is_err());
    }

    #[test]
    fn ident() {
        assert_eq!(ident_ascii(b"SHINDE1\x01"), "SHINDE1.");
    }
}
