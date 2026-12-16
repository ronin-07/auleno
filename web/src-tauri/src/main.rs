#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod local_files;
mod storage;
mod title_bar;

use backend::Backend;
use std::{
    env,
    ffi::OsStr,
    fs,
    path::PathBuf,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, RunEvent};

#[tauri::command]
async fn desktop_backend(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Backend>().session().map(|keys| keys.session)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn main() {
    let mut args = env::args_os().skip(1);
    let report = if args.next().as_deref() == Some(OsStr::new("--smoke")) {
        Some(PathBuf::from(
            args.next().expect("missing smoke report path"),
        ))
    } else {
        None
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_dialog::init())
        .on_window_event(local_files::on_pdf_drop)
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                local_files::reset_pdf_drop_target(webview.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            desktop_backend,
            local_files::desktop_select_pdfs,
            local_files::desktop_set_pdf_drop_target,
            local_files::desktop_take_pdf_drop,
            local_files::desktop_add_pdfs,
            local_files::desktop_sources,
            local_files::desktop_relink_pdf,
            storage::desktop_switch_workspace,
            storage::desktop_move_workspace,
            title_bar::desktop_title_bar
        ])
        .setup(move |app| {
            app.manage(local_files::SelectedPdfs::default());
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                title_bar::apply(&window, true);
            }
            if let Some(report) = report {
                let (signal, snapshot) = mpsc::channel();
                app.manage(Backend::new(report.with_file_name("workspace"), Some(signal)));
                let handle = app.handle().clone();
                thread::spawn(move || {
                    let launched = Instant::now();
                    let ready = snapshot.recv_timeout(Duration::from_secs(40))
                        .unwrap_or_else(|_| Err("The native window did not load the local workspace.".into()));
                    let elapsed = launched.elapsed().as_secs_f32();
                    let stopped = handle.state::<Backend>().shutdown();
                    let (code, message) = match ready.and(stopped) {
                        Ok(()) => (0, format!("Native workspace API responded after {elapsed:.2}s and shut down cleanly.")),
                        Err(error) => (1, error),
                    };
                    let report_written = fs::write(report, message).is_ok();
                    handle.exit(if report_written { code } else { 1 });
                });
            } else {
                app.manage(Backend::new(app.path().app_local_data_dir()?, None));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start Auleno")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                let _ = app.state::<Backend>().shutdown();
            }
        });
}
