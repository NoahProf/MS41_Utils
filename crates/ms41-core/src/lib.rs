//! MS41 logging core, shared by the desktop app (`src-tauri`) and the headless in-car
//! logger (`crates/ms41-logger`). No Tauri dependency; runs on Windows and Linux/ARM.

pub mod csvlog;
pub mod ds2;
pub mod expr;
pub mod link;
pub mod loggerdef;
pub mod mock;
pub mod pulls;
pub mod session;
pub mod wideband;
pub mod xml;
