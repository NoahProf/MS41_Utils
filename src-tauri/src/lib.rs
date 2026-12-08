mod awake;
mod car;
mod files;
mod session;

pub fn run() {
    tauri::Builder::default()
        // A second copy would share the WebView2 profile and stay white: focus the open window instead.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            use tauri::Manager;
            if let Some(w) = app.webview_windows().values().next() {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(session::LoggerState::default())
        .invoke_handler(tauri::generate_handler![
            files::read_file,
            files::write_file,
            files::write_text,
            files::paths_exist,
            files::list_dir,
            files::append_text,
            files::remove_file,
            files::recovery_dir,
            files::launch_args,
            session::list_ports,
            session::start_logging,
            session::stop_logging,
            session::logging_running,
            car::car_logs,
            car::car_download,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MS41 Utils");
}
