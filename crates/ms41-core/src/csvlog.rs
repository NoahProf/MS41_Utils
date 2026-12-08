//! RomRaider-compatible CSV, byte-for-byte like `toCSV()` in `src/lib/log.ts`:
//! `Time (msec),<col>,…` header, CRLF line ends, empty cell for missing values.

use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// AEM column name used by RomRaider and the app.
pub const WB_COLUMN: &str = "AEM UEGO Wideband [9600 baud] (AFR Gasoline)";

/// JavaScript `Number.prototype.toFixed`: ties round away from zero on the exact binary value.
pub fn to_fixed(v: f64, d: usize) -> String {
    if !v.is_finite() {
        return String::new();
    }
    let neg = v < 0.0;
    let a = v.abs();
    // exact decimal expansion with extra digits, then round half up by hand
    let s = format!("{a:.prec$}", prec = d + 30);
    let (int_part, frac) = s.split_once('.').unwrap();
    let mut digits: Vec<u8> = int_part.bytes().chain(frac[..d].bytes()).map(|c| c - b'0').collect();
    if frac.as_bytes()[d] >= b'5' {
        let mut i = digits.len();
        loop {
            if i == 0 {
                digits.insert(0, 1);
                break;
            }
            i -= 1;
            if digits[i] == 9 {
                digits[i] = 0;
            } else {
                digits[i] += 1;
                break;
            }
        }
    }
    let n_int = digits.len() - d;
    let mut out = String::with_capacity(digits.len() + 2);
    if neg {
        out.push('-');
    }
    out.extend(digits[..n_int].iter().map(|&c| (c + b'0') as char));
    if d > 0 {
        out.push('.');
        out.extend(digits[n_int..].iter().map(|&c| (c + b'0') as char));
    }
    out
}

pub fn header(cols: &[String]) -> String {
    let mut h = String::from("Time (msec)");
    for c in cols {
        h.push(',');
        h.push_str(c);
    }
    h.push_str("\r\n");
    h
}

/// One CSV row; `t` in seconds, `decimals[i]` per column.
pub fn row(t: f64, vals: &[f64], decimals: &[usize]) -> String {
    let mut r = format!("{}", (t * 1000.0 + 0.5).floor() as i64);
    for (v, d) in vals.iter().zip(decimals) {
        r.push(',');
        r.push_str(&to_fixed(*v, *d));
    }
    r.push_str("\r\n");
    r
}

/// Streaming CSV file. Flushes and `fsync`s at most every `sync_every`, and on [`CsvFile::finish`],
/// so a power cut loses only the last seconds.
pub struct CsvFile {
    w: BufWriter<File>,
    path: PathBuf,
    rows: u64,
    last_sync: Instant,
    sync_every: Duration,
}

impl CsvFile {
    pub fn create(path: &Path, cols: &[String], sync_every: Duration) -> io::Result<CsvFile> {
        let mut w = BufWriter::new(File::create(path)?);
        w.write_all(header(cols).as_bytes())?;
        Ok(CsvFile { w, path: path.to_path_buf(), rows: 0, last_sync: Instant::now(), sync_every })
    }
    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn rows(&self) -> u64 {
        self.rows
    }
    pub fn write_row(&mut self, line: &str) -> io::Result<()> {
        self.w.write_all(line.as_bytes())?;
        self.rows += 1;
        if self.last_sync.elapsed() >= self.sync_every {
            self.sync()?;
        }
        Ok(())
    }
    pub fn sync(&mut self) -> io::Result<()> {
        self.w.flush()?;
        self.w.get_ref().sync_data()?;
        self.last_sync = Instant::now();
        Ok(())
    }
    pub fn finish(mut self) -> io::Result<PathBuf> {
        self.sync()?;
        Ok(self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn to_fixed_matches_js() {
        assert_eq!(to_fixed(1.125, 2), "1.13"); // JS rounds the exact tie up; Rust's {:.2} gives 1.12
        assert_eq!(to_fixed(-1.125, 2), "-1.13");
        assert_eq!(to_fixed(0.125, 2), "0.13");
        assert_eq!(to_fixed(1.005, 2), "1.00"); // 1.005 is 1.00499999… in binary
        assert_eq!(to_fixed(-0.75, 2), "-0.75");
        assert_eq!(to_fixed(9.999, 2), "10.00");
        assert_eq!(to_fixed(6415.0, 0), "6415");
        assert_eq!(to_fixed(2.5, 0), "3");
        assert_eq!(to_fixed(-0.001, 2), "-0.00");
        assert_eq!(to_fixed(-0.0, 1), "0.0");
        assert_eq!(to_fixed(75.68627450980392, 1), "75.7");
        assert_eq!(to_fixed(f64::NAN, 2), "");
    }

    #[test]
    fn rows_like_the_app() {
        assert_eq!(header(&["..RPM (RPM)".into(), WB_COLUMN.into()]), format!("Time (msec),..RPM (RPM),{WB_COLUMN}\r\n"));
        assert_eq!(row(1.2345, &[6415.0, f64::NAN, 12.345], &[0, 2, 2]), "1235,6415,,12.35\r\n");
    }

    #[test]
    fn file_roundtrip() {
        let dir = std::env::temp_dir().join(format!("ms41-csv-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("a.csv");
        let mut f = CsvFile::create(&p, &["A (x)".into()], Duration::from_millis(0)).unwrap();
        f.write_row(&row(0.0, &[1.0], &[1])).unwrap();
        f.write_row(&row(0.05, &[2.0], &[1])).unwrap();
        assert_eq!(f.rows(), 2);
        f.finish().unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "Time (msec),A (x)\r\n0,1.0\r\n50,2.0\r\n");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
