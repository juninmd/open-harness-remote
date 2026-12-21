mod config;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let config_raw = app
                .path()
                .app_config_dir()
                .ok()
                .map(|dir| dir.join(config::CONFIG_FILE))
                .and_then(|path| std::fs::read_to_string(path).ok());
            let primary = std::env::var(config::ENV_PRIMARY).ok();
            let fallback = std::env::var(config::ENV_FALLBACK).ok();
            let target = config::resolve_server_url(
                primary.as_deref(),
                fallback.as_deref(),
                config_raw.as_deref(),
            );
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(target.parse()?));
            #[cfg(desktop)]
            let builder = builder.title("Harness Remote").inner_size(800.0, 600.0);
            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while building harness remote desktop application");
}
