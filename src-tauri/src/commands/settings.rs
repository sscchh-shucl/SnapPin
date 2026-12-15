use crate::models::AppSettings;
use crate::services::settings_service;
use crate::state::AppState;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.settings.read().clone()
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, String> {
    settings_service::save_settings(&settings)?;
    {
        let mut current = state.settings.write();
        *current = settings.clone();
    }
    crate::register_global_shortcuts(&app, &settings)?;
    Ok(settings)
}

/// 打开或激活 SnapPin 偏好设置窗口
pub fn open_settings_window_internal(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok(());
    }

    let win = WebviewWindowBuilder::new(
        app,
        "settings",
        WebviewUrl::App("index.html?view=settings".into()),
    )
    .title("SnapPin 偏好设置")
    .inner_size(780.0, 600.0)
    .min_inner_size(680.0, 520.0)
    .resizable(true)
    .center()
    .build()
    .map_err(|e| format!("打开设置窗口失败: {e}"))?;

    let _ = win.set_focus();
    Ok(())
}

#[tauri::command]
pub fn open_settings_window(app: AppHandle) -> Result<(), String> {
    open_settings_window_internal(&app)
}
