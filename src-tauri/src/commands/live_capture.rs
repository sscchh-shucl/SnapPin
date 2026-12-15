use crate::commands::pin::spawn_static_pin_window;
use crate::models::{LivePinMeta, Rect};
use crate::services::{clipboard_service, screen_capture};
use crate::state::AppState;
use tauri::{ipc::Response, AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// 创建实时动态贴图窗口（实时镜像屏幕指定区域，自动设置 WDA_EXCLUDEFROMCAPTURE 防递归套娃）
#[tauri::command]
pub fn create_live_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    source_rect: Rect,
    fps: Option<u32>,
) -> Result<LivePinMeta, String> {
    let target_fps = fps.unwrap_or_else(|| state.settings.read().live_pin_fps);
    let id = uuid::Uuid::new_v4().to_string();
    let meta = {
        let mut manager = state.pin_manager.write();
        manager.create_live_pin(id.clone(), source_rect, target_fps)?
    };

    let label = format!("live-{id}");
    let url = format!("index.html?view=live&id={id}");

    // 初始窗口与监控区域稍微错开 28px，方便用户直观感知动态镜像已生效
    let initial_x = source_rect.x + 28;
    let initial_y = source_rect.y + 28;

    let win = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title("SnapPin Live")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(true)
        .resizable(true)
        .visible(false)
        .inner_size(source_rect.width as f64, source_rect.height as f64)
        .build()
        .map_err(|e| format!("创建实时动态贴图窗口失败: {e}"))?;

    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        // 关键：在显示前启用 WDA_EXCLUDEFROMCAPTURE，使该窗口拖到源区域上方时完全透明不可被自身拍到
        let _ = screen_capture::set_window_exclude_from_capture(hwnd.0 as isize, true);
        let _ = screen_capture::set_window_physical_rect(
            hwnd.0 as isize,
            Rect::new(initial_x, initial_y, source_rect.width, source_rect.height),
            true,
            true,
        );
    }

    let _ = win.show();
    let _ = win.set_focus();
    Ok(meta)
}

#[tauri::command]
pub fn get_live_pin_meta(state: State<'_, AppState>, id: String) -> Option<LivePinMeta> {
    state
        .pin_manager
        .read()
        .live_pins
        .get(&id)
        .map(|entry| entry.meta.clone())
}

/// 拉取实时动态贴图的最新一帧原始 RGBA 像素流（由前端按帧率按需拉取，杜绝帧堆积延迟）
#[tauri::command]
pub fn get_live_frame(state: State<'_, AppState>, id: String) -> Result<Response, String> {
    let manager = state.pin_manager.read();
    let rgba = manager.capture_live_frame(&id)?;
    Ok(Response::new(rgba))
}

#[tauri::command]
pub fn toggle_live_pin_pause(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let mut manager = state.pin_manager.write();
    manager.toggle_live_pause(&id)
}

/// 将动态贴图当前画面定格为一张静态贴图或直接复制进剪贴板
#[tauri::command]
pub fn snapshot_live_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    pin_as_static: bool,
) -> Result<(), String> {
    let (rect, rgba) = {
        let manager = state.pin_manager.read();
        let entry = manager
            .live_pins
            .get(&id)
            .ok_or_else(|| format!("动态贴图 {id} 不存在"))?;
        let rect = entry.meta.source_rect;
        let rgba = manager.capture_live_frame(&id)?;
        (rect, rgba)
    };

    let png = clipboard_service::encode_rgba_to_png(rect.width as u32, rect.height as u32, &rgba)?;
    if pin_as_static {
        spawn_static_pin_window(
            &app,
            png,
            rect.x + 48,
            rect.y + 48,
            rect.width as u32,
            rect.height as u32,
        )?;
    } else {
        clipboard_service::copy_png_bytes_to_clipboard(&png)?;
    }
    Ok(())
}

#[tauri::command]
pub fn close_live_pin(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let mut manager = state.pin_manager.write();
        manager.remove_live_pin(&id);
    }
    if let Some(win) = app.get_webview_window(&format!("live-{id}")) {
        let _ = win.close();
    }
    Ok(())
}
