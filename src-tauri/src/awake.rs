//! Keeps Windows from idle-sleeping (and the screen from turning off) while a live session runs.
//! `SetThreadExecutionState` is per thread, so a small thread holds the request until the guard drops.

use std::sync::mpsc;

pub struct KeepAwake {
    _stop: mpsc::Sender<()>,
}

impl KeepAwake {
    pub fn new() -> KeepAwake {
        let (tx, rx) = mpsc::channel::<()>();
        std::thread::spawn(move || {
            set(true);
            // returns when the Sender is dropped
            let _ = rx.recv();
            set(false);
        });
        KeepAwake { _stop: tx }
    }
}

#[cfg(windows)]
fn set(on: bool) {
    use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
    unsafe {
        SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED } else { ES_CONTINUOUS });
    }
}

#[cfg(not(windows))]
fn set(_on: bool) {}
