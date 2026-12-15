use crate::commands::pin::spawn_static_pin_window;
use crate::models::{Rect, ScrollSessionStatus};
use crate::services::{clipboard_service, screen_capture};
use crate::state::AppState;
use chrono::Local;
use std::fs;
use std::path::PathBuf;
use tauri::{ipc::Response, AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// 启动滚动长截图，并打开防入镜选区边框与右侧实时预览控制窗
#[tauri::command]
pub fn start_scroll_capture(
    app: AppHandle,
    state: State<'_, AppState>,
    rect: Rect,
    auto_scroll: bool,
) -> Result<ScrollSessionStatus, String> {
    let status = state.scroll_stitcher.start(rect, auto_scroll)?;
    spawn_scroll_windows(&app, rect)?;
    Ok(status)
}

#[tauri::command]
pub fn toggle_scroll_auto(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<ScrollSessionStatus, String> {
    state.scroll_stitcher.set_auto_scroll(enabled)
}

#[tauri::command]
pub fn get_scroll_status(state: State<'_, AppState>) -> Option<ScrollSessionStatus> {
    state.scroll_stitcher.status()
}

/// 返回实时拼接缩略图 PNG（供侧边栏进度预览）
#[tauri::command]
pub fn get_scroll_preview(state: State<'_, AppState>) -> Result<Response, String> {
    let png = state.scroll_stitcher.preview_png(220)?;
    Ok(Response::new(png))
}

/// 结束滚动长截图：action 支持 "copy" | "pin" | "save"
#[tauri::command]
pub async fn finish_scroll_capture(app: AppHandle, action: String) -> Result<String, String> {
    close_scroll_windows(&app);
    let app_clone = app.clone();
    let (width, height, png) = tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        state.scroll_stitcher.finish()
    })
    .await
    .map_err(|e| format!("长截图完成线程异常: {e}"))??;

    match action.as_str() {
        "pin" => {
            let scale = (900.0 / width as f64).min(900.0 / height as f64).min(1.0);
            let win_w = ((width as f64 * scale).round() as u32).max(160);
            let win_h = ((height as f64 * scale).round() as u32).max(160);
            spawn_static_pin_window(&app, png, 120, 80, win_w, win_h)?;
            Ok(format!("已贴图（{width}×{height}）"))
        }
        "save" => {
            let state = app.state::<AppState>();
            let save_dir = PathBuf::from(&state.settings.read().default_save_dir);
            fs::create_dir_all(&save_dir).map_err(|e| format!("创建保存目录失败: {e}"))?;
            let path = save_dir.join(format!(
                "SnapPin_Long_{}.png",
                Local::now().format("%Y%m%d_%H%M%S")
            ));
            fs::write(&path, &png).map_err(|e| format!("保存长截图失败: {e}"))?;
            Ok(path.to_string_lossy().to_string())
        }
        _ => {
            clipboard_service::copy_png_bytes_to_clipboard(&png)?;
            Ok(format!("已复制到剪贴板（{width}×{height}）"))
        }
    }
}

#[tauri::command]
pub fn cancel_scroll_capture(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    close_scroll_windows(&app);
    state.scroll_stitcher.cancel();
    Ok(())
}

fn spawn_scroll_windows(app: &AppHandle, rect: Rect) -> Result<(), String> {
    close_scroll_windows(app);

    let pad = 3;
    let frame_rect = Rect::new(
        rect.x - pad,
        rect.y - pad,
        rect.width + pad * 2,
        rect.height + pad * 2,
    );

    if let Ok(frame_win) = WebviewWindowBuilder::new(
        app,
        "scroll-frame",
        WebviewUrl::App("index.html?view=scroll-frame".into()),
    )
    .title("SnapPin Scroll Frame")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(false)
    .visible(false)
    .build()
    {
        let _ = frame_win.set_ignore_cursor_events(true);
        #[cfg(windows)]
        if let Ok(hwnd) = frame_win.hwnd() {
            let _ = screen_capture::set_window_exclude_from_capture(hwnd.0 as isize, true);
            let _ = screen_capture::set_window_physical_rect(hwnd.0 as isize, frame_rect, true, false);
        }
        let _ = frame_win.show();
    }

    // 右侧（或左侧自动避让）实时拼接预览条与操作按钮面板
    let hud_w = 248;
    let hud_h = rect.height.clamp(380, 620);
    let vrect = screen_capture::get_virtual_screen_rect();
    let hud_x = if rect.right() + hud_w + 18 <= vrect.right() {
        rect.right() + 12
    } else {
        (rect.x - hud_w - 12).max(vrect.x + 8)
    };
    let hud_y = rect.y.clamp(vrect.y + 8, (vrect.bottom() - hud_h - 8).max(vrect.y + 8));

    let hud_win = WebviewWindowBuilder::new(
        app,
        "scroll-hud",
        WebviewUrl::App("index.html?view=scroll-hud".into()),
    )
    .title("SnapPin Scroll Capture")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(true)
    .resizable(false)
    .visible(false)
    .inner_size(hud_w as f64, hud_h as f64)
    .build()
    .map_err(|e| format!("创建长截图预览窗口失败: {e}"))?;

    #[cfg(windows)]
    if let Ok(hwnd) = hud_win.hwnd() {
        let _ = screen_capture::set_window_exclude_from_capture(hwnd.0 as isize, true);
        let _ = screen_capture::set_window_physical_rect(
            hwnd.0 as isize,
            Rect::new(hud_x, hud_y, hud_w, hud_h),
            true,
            true,
        );
    }
    let _ = hud_win.show();
    Ok(())
}

fn close_scroll_windows(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("scroll-frame") {
        let _ = w.close();
    }
    if let Some(w) = app.get_webview_window("scroll-hud") {
        let _ = w.close();
    }
}
