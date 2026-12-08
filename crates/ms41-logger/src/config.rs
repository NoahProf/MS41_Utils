//! `ms41-logger.toml`. Every field has a default, so a config only lists what differs.
//! See `pi/ms41-logger.toml` for a commented example.

use ms41_core::pulls::PullOpts;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub ecu: EcuCfg,
    pub wideband: WbCfg,
    pub output: OutputCfg,
    pub pulls: PullsCfg,
    pub web: WebCfg,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct EcuCfg {
    /// serial port of the K+DCAN cable, "DEMO-ECU" for the simulator, "" = wideband only
    pub port: String,
    pub dtr: bool,
    pub rts: bool,
    /// RomRaider logger definition XML; "" = built-in definition (simulator parameters only)
    pub logger_def: String,
    /// ECU id in the definition (e.g. "SHINDE1"); "" = the only one in the definition
    pub ecu_id: String,
    /// parameter names or ids; empty = the app's default set
    pub params: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct WbCfg {
    /// serial port of the AEM UEGO, "DEMO-AEM" for the simulator, "" = none
    pub port: String,
    pub baud: u32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct OutputCfg {
    pub dir: PathBuf,
    /// write the whole drive to `<date>_<time>_drive.csv`
    pub save_drives: bool,
    /// drives shorter than this (s) without a pull are deleted (ignition on, engine never ran)
    pub min_drive_s: f64,
    /// no ECU answer for this long (s) ends the drive
    pub drive_end_s: f64,
    /// oldest logs are deleted when all logs together exceed this (MB); 0 = no limit
    pub max_total_mb: u64,
    /// flush + fsync interval (s): the most a power cut can lose
    pub sync_every_s: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct PullsCfg {
    /// save every full-throttle pull to `<date>_<time>_pullNN.csv`
    pub enabled: bool,
    /// throttle % that starts a pull (the MS41 reads ~75.7 % at full throttle)
    pub tps: f64,
    /// shortest pull that counts (s)
    pub min_dur: f64,
    /// throttle dips shorter than this (s) don't end the pull (gear change)
    pub gap: f64,
    /// seconds before / after the pull included in the pull file
    pub pre_s: f64,
    pub post_s: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct WebCfg {
    pub enabled: bool,
    /// address:port; 0.0.0.0 = reachable from the phone / home network
    pub bind: String,
}

impl Default for Config {
    fn default() -> Self {
        Config { ecu: EcuCfg::default(), wideband: WbCfg::default(), output: OutputCfg::default(), pulls: PullsCfg::default(), web: WebCfg::default() }
    }
}
impl Default for EcuCfg {
    fn default() -> Self {
        EcuCfg { port: "/dev/ms41-kdcan".into(), dtr: false, rts: false, logger_def: String::new(), ecu_id: String::new(), params: vec![] }
    }
}
impl Default for WbCfg {
    fn default() -> Self {
        WbCfg { port: String::new(), baud: 9600 }
    }
}
impl Default for OutputCfg {
    fn default() -> Self {
        OutputCfg { dir: "logs".into(), save_drives: true, min_drive_s: 10.0, drive_end_s: 15.0, max_total_mb: 0, sync_every_s: 2.0 }
    }
}
impl Default for PullsCfg {
    fn default() -> Self {
        let d = PullOpts::default();
        PullsCfg { enabled: true, tps: d.tps, min_dur: d.min_dur, gap: d.gap, pre_s: 2.0, post_s: 2.0 }
    }
}

impl PullsCfg {
    pub fn opts(&self) -> PullOpts {
        PullOpts { tps: self.tps, min_dur: self.min_dur, gap: self.gap }
    }
}
impl Default for WebCfg {
    fn default() -> Self {
        WebCfg { enabled: true, bind: "0.0.0.0:8080".into() }
    }
}

impl Config {
    pub fn load(path: &Path) -> Result<Config, String> {
        let text = std::fs::read_to_string(path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
        let mut c: Config = toml::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
        // relative paths are relative to the config file
        let base = path.parent().unwrap_or(Path::new("."));
        if c.output.dir.is_relative() {
            c.output.dir = base.join(&c.output.dir);
        }
        if !c.ecu.logger_def.is_empty() && Path::new(&c.ecu.logger_def).is_relative() {
            c.ecu.logger_def = base.join(&c.ecu.logger_def).to_string_lossy().into_owned();
        }
        Ok(c)
    }

    /// Simulator on both ports, built-in definition, logs in ./logs.
    pub fn demo() -> Config {
        let mut c = Config::default();
        c.ecu.port = ms41_core::mock::DEMO_ECU.into();
        c.wideband.port = ms41_core::mock::DEMO_AEM.into();
        c
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_config_and_defaults() {
        let c: Config = toml::from_str(
            r#"
            [ecu]
            port = "DEMO-ECU"
            params = ["..RPM", "..TPS"]
            [pulls]
            tps = 65
            post_s = 3
            "#,
        )
        .unwrap();
        assert_eq!(c.ecu.port, "DEMO-ECU");
        assert_eq!(c.ecu.params.len(), 2);
        assert_eq!(c.pulls.tps, 65.0);
        assert_eq!(c.pulls.gap, 0.4);
        assert_eq!(c.pulls.post_s, 3.0);
        assert!(c.web.enabled);
        assert_eq!(c.output.drive_end_s, 15.0);
    }

    #[test]
    fn typos_are_errors() {
        assert!(toml::from_str::<Config>("[ecu]\nprot = \"x\"").is_err());
    }

    #[test]
    fn example_config_parses() {
        let text = include_str!("../../../pi/ms41-logger.toml");
        let c: Config = toml::from_str(text).unwrap();
        assert_eq!(c.ecu.port, "/dev/ms41-kdcan");
    }
}
