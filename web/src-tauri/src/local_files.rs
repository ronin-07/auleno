use crate::backend::Backend;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use tauri::{DragDropEvent, Emitter, Manager, Window, WindowEvent};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
pub struct PdfSelection {
    id: u32,
    paths: Vec<String>,
    drop_target: Option<u32>,
    drop_id: u32,
    dropped: Option<Vec<PathBuf>>,
}

pub type SelectedPdfs = Mutex<PdfSelection>;

impl PdfSelection {
    fn set_drop_target(&mut self, target: Option<u32>) {
        self.drop_target = target;
        self.dropped = None;
    }

    fn stage(&mut self, paths: Vec<String>) -> Value {
        self.id = self.id.wrapping_add(1);
        let names: Vec<_> = paths
            .iter()
            .map(|path| {
                Path::new(path)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("Selected PDF")
            })
            .collect();
        let result = json!({ "id": self.id, "names": names });
        self.paths = paths;
        result
    }
}

pub fn reset_pdf_drop_target(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<SelectedPdfs>() else {
        return;
    };
    let Ok(mut selection) = state.lock() else {
        return;
    };
    selection.set_drop_target(None);
}

pub fn on_pdf_drop(window: &Window, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    let WindowEvent::DragDrop(event) = event else {
        return;
    };
    let payload = {
        let Some(state) = window.try_state::<SelectedPdfs>() else {
            return;
        };
        let Ok(mut selection) = state.lock() else {
            return;
        };
        let Some(target) = selection.drop_target else {
            return;
        };
        match event {
            DragDropEvent::Enter { .. } => json!({ "type": "enter", "target": target }),
            DragDropEvent::Leave => json!({ "type": "leave", "target": target }),
            DragDropEvent::Drop { paths, .. } => {
                selection.drop_id = selection.drop_id.wrapping_add(1);
                selection.dropped = Some(paths.clone());
                json!({ "type": "drop", "id": selection.drop_id, "target": target })
            }
            _ => return,
        }
    };
    let _ = window.emit("studyhub-pdf-drop", payload);
}

#[tauri::command]
pub fn desktop_set_pdf_drop_target(
    app: tauri::AppHandle,
    target: u32,
    enabled: bool,
) -> Result<(), String> {
    let state = app.state::<SelectedPdfs>();
    let mut selection = state
        .lock()
        .map_err(|_| "Could not change the PDF drop target.")?;
    if enabled {
        selection.set_drop_target(Some(target));
    } else if selection.drop_target == Some(target) {
        selection.set_drop_target(None);
    }
    Ok(())
}

#[tauri::command]
pub fn desktop_take_pdf_drop(
    app: tauri::AppHandle,
    target: u32,
    drop_id: u32,
    single: bool,
) -> Result<Value, String> {
    let state = app.state::<SelectedPdfs>();
    let mut selection = state
        .lock()
        .map_err(|_| "Could not read the dropped files.")?;
    if selection.drop_target != Some(target) || selection.drop_id != drop_id {
        return Err("Drop the files again on Resources to select them.".into());
    }
    let paths = selection
        .dropped
        .take()
        .ok_or("Drop the files again to select them.")?;
    if single && paths.len() != 1 {
        return Err("Choose one solution PDF for this exam paper.".into());
    }
    if paths.len() > 30 {
        return Err("Choose up to 30 PDFs at a time.".into());
    }
    if paths.is_empty()
        || paths.iter().any(|path| {
            !path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("pdf"))
        })
    {
        return Err("Drop PDF files only.".into());
    }
    let paths = paths
        .into_iter()
        .map(|path| {
            path.into_os_string()
                .into_string()
                .map_err(|_| "The PDF name could not be read.")
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(selection.stage(paths))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Destination {
    course_id: Option<String>,
    week_number: Option<u8>,
    kind: String,
    exam_paper_id: Option<String>,
}

async fn pick(
    app: tauri::AppHandle,
    single: Option<&'static str>,
) -> Result<Option<Vec<String>>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().file().add_filter("PDF documents", &["pdf"]);
        let dialog = match app.get_webview_window("main") {
            Some(window) => dialog.set_parent(&window),
            None => dialog,
        };
        let paths = match single {
            Some(title) => dialog
                .set_title(title)
                .blocking_pick_file()
                .map(|path| vec![path]),
            None => dialog
                .set_title("Choose PDFs for Auleno")
                .blocking_pick_files(),
        };
        let Some(paths) = paths else { return Ok(None) };
        if paths.len() > 30 {
            return Err("Choose up to 30 PDFs at a time.".into());
        }
        paths
            .into_iter()
            .map(|file| {
                let path = file.into_path().map_err(|error| error.to_string())?;
                path.to_str()
                    .map(str::to_owned)
                    .ok_or_else(|| "The PDF name could not be read.".to_owned())
            })
            .collect::<Result<Vec<_>, _>>()
            .map(Some)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn desktop_select_pdfs(
    app: tauri::AppHandle,
    single: bool,
) -> Result<Option<Value>, String> {
    let Some(paths) = pick(app.clone(), single.then_some("Choose the solution PDF")).await? else {
        return Ok(None);
    };
    let state = app.state::<SelectedPdfs>();
    let mut selection = state
        .lock()
        .map_err(|_| "Could not read the file selection.")?;
    Ok(Some(selection.stage(paths)))
}

#[tauri::command]
pub async fn desktop_add_pdfs(
    app: tauri::AppHandle,
    selection_id: u32,
    file_indices: Vec<usize>,
    mode: String,
    destination: Destination,
) -> Result<Value, String> {
    if !matches!(mode.as_str(), "link" | "copy") {
        return Err("Choose how to store the selected PDFs.".into());
    }
    let paths = {
        let state = app.state::<SelectedPdfs>();
        let selection = state
            .lock()
            .map_err(|_| "Could not read the file selection.")?;
        if selection.id != selection_id || file_indices.is_empty() || file_indices.len() > 30 {
            return Err("Choose the PDFs again before adding them.".into());
        }
        file_indices
            .iter()
            .map(|&index| {
                selection
                    .paths
                    .get(index)
                    .cloned()
                    .ok_or("Choose the PDFs again before adding them.")
            })
            .collect::<Result<Vec<_>, _>>()?
    };
    post(app, "/api/desktop/pdfs".to_owned(), json!({
        "paths": paths, "mode": mode, "course_id": destination.course_id,
        "week_number": destination.week_number, "kind": destination.kind, "exam_paper_id": destination.exam_paper_id
    })).await
}

#[tauri::command]
pub async fn desktop_relink_pdf(
    app: tauri::AppHandle,
    resource_id: String,
) -> Result<bool, String> {
    if resource_id.is_empty()
        || resource_id.len() > 80
        || !resource_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("Invalid PDF link.".into());
    }
    let Some(paths) = pick(app.clone(), Some("Locate the linked PDF")).await? else {
        return Ok(false);
    };
    post(
        app,
        format!("/api/desktop/pdfs/{resource_id}/relink"),
        json!({ "path": paths.first() }),
    )
    .await?;
    Ok(true)
}

#[tauri::command]
pub async fn desktop_sources(
    app: tauri::AppHandle,
    action: String,
    folder: Option<String>,
    query: Option<String>,
    cursor: Option<String>,
    files: Option<Vec<String>>,
    mode: Option<String>,
    destination: Option<Destination>,
) -> Result<Value, String> {
    let path = match action.as_str() {
        "watch" => {
            let handle = app.clone();
            let picked = tauri::async_runtime::spawn_blocking(move || {
                let dialog = handle.dialog().file().set_title("Watch a folder for PDFs");
                let dialog = match handle.get_webview_window("main") {
                    Some(window) => dialog.set_parent(&window),
                    None => dialog,
                };
                dialog.blocking_pick_folder()
            })
            .await
            .map_err(|error| error.to_string())?;
            let Some(folder) = picked else {
                return Ok(Value::Null);
            };
            let root = folder.into_path().map_err(|error| error.to_string())?;
            Some(root.into_os_string().into_string().map_err(|_| "Invalid folder name.")?)
        }
        "browse" | "connect" | "scan" | "forget" | "add" | "drive" | "pick" | "reconnect" | "link" | "sync" | "disconnect" | "availability" | "cancel" | "progress" => None,
        _ => return Err("Unknown document source.".into()),
    };
    let mut body = json!({
        "action": action, "path": path, "folder": folder,
        "query": query.unwrap_or_default(), "cursor": cursor,
        "files": files.unwrap_or_default(), "mode": mode.as_deref().unwrap_or("link"),
    });
    if let Some(target) = destination {
        body["course_id"] = json!(target.course_id);
        body["week_number"] = json!(target.week_number);
        body["kind"] = json!(target.kind);
    }
    post(app, "/api/desktop/sources".to_owned(), body).await
}

async fn post(app: tauri::AppHandle, path: String, body: Value) -> Result<Value, String> {
    let credentials =
        tauri::async_runtime::spawn_blocking(move || app.state::<Backend>().session())
            .await
            .map_err(|error| error.to_string())??;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(if body["action"] == "drive" || body["action"] == "pick" || body["action"] == "reconnect" { 330 } else { 120 }))
        .build()
        .map_err(|error| error.to_string())?;
    let origin = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    let response = client
        .post(format!("http://127.0.0.1:8766{path}"))
        .header("Origin", origin)
        .header("X-Study-Hub-Desktop", "prototype-5.5a")
        .header("X-Study-Hub-Session", credentials.session)
        .header("X-Study-Hub-Picker", credentials.picker)
        .json(&body)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    let result: Value = response.json().await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        return Err(result
            .get("detail")
            .and_then(Value::as_str)
            .unwrap_or("Auleno could not add these PDFs. Check the selection and retry.")
            .to_owned());
    }
    Ok(result)
}
