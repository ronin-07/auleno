fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "desktop_backend",
            "desktop_select_pdfs",
            "desktop_set_pdf_drop_target",
            "desktop_take_pdf_drop",
            "desktop_add_pdfs",
            "desktop_sources",
            "desktop_relink_pdf",
            "desktop_switch_workspace",
            "desktop_move_workspace",
            "desktop_title_bar",
        ]),
    ))
    .expect("failed to prepare the desktop app");
}
