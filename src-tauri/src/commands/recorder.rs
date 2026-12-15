use crate::models::{RecordingConfig, RecordingStatus, Rect};
use crate::services::screen_capture;
use crate::state::AppState;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// 启动区域实时录屏，并生成不可被录制的镂空边框指示窗与悬浮控制条
#[tauri::command]
pub fn start_recording(
    app: AppHandle,
    state: State<'_, AppState>,
    config: RecordingConfig,
) -> Result<RecordingStatus, String> {
    let default_dir = state.settings.read().default_save_dir.clone();
    let rect = config.rect;
    let status = state.recorder.start(config, &default_dir)?;

    spawn_recording_windows(&app, rect)?;
    Ok(status)
}

#[tauri::command]
pub fn pause_recording(state: State<'_, AppState>) -> Result<RecordingStatus, String> {
    state.recorder.set_paused(true)
}

#[tauri::command]
pub fn resume_recording(state: State<'_, AppState>) -> Result<RecordingStatus, String> {
    state.recorder.set_paused(false)
}

#[tauri::command]
pub fn get_recording_status(state: State<'_, AppState>) -> Option<RecordingStatus> {
    state.recorder.status()
}

/// 停止录屏、编码输出文件并关闭录屏边框与控制条窗口
#[tauri::command]
pub async fn stop_recording(app: AppHandle) -> Result<String, String> {
    close_recording_windows(&app);
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        state.recorder.stop()
    })
    .await
    .map_err(|e| format!("等待录屏编码线程失败: {e}"))?
}

#[tauri::command]
pub fn cancel_recording(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    close_recording_windows(&app);
    state.recorder.cancel()
}

fn spawn_recording_windows(app: &AppHandle, rect: Rect) -> Result<(), String> {
    close_recording_windows(app);

    // 1. 录屏区域镂空指示框（鼠标点击完全穿透，且设置 WDA_EXCLUDEFROMCAPTURE 绝不入镜）
    let border_pad = 3;
    let frame_rect = Rect::new(
        rect.x - border_pad,
        rect.y - border_pad,
        rect.width + border_pad * 2,
        rect.height + border_pad * 2,
    );

    if let Ok(frame_win) = WebviewWindowBuilder::new(
        app,
        "recorder-frame",
        WebviewUrl::App("index.html?view=recorder-frame".into()),
    )
    .title("SnapPin Recorder Frame")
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

    // 2. 悬浮录屏控制条（位于选区下方或上方，同样设置防录屏入镜）
    let hud_w = 340;
    let hud_h = 52;
    let virtual_rect = screen_capture::get_virtual_screen_rect();
    let hud_x = (rect.x + (rect.width - hud_w) / 2)
        .clamp(virtual_rect.x + 8, virtual_rect.right() - hud_w - 8);
    let hud_y = if rect.bottom() + hud_h + 16 <= virtual_rect.bottom() {
        rect.bottom() + 10
    } else {
        (rect.y - hud_h - 10).max(virtual_rect.y + 8)
    };

    let hud_win = WebviewWindowBuilder::new(
        app,
        "recorder-hud",
        WebviewUrl::App("index.html?view=recorder-hud".into()),
    )
    .title("SnapPin Recorder")
    .transparent(true)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(false)
    .visible(false)
    .inner_size(hud_w as f64, hud_h as f64)
    .build()
    .map_err(|e| format!("创建录屏控制条失败: {e}"))?;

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

fn close_recording_windows(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("recorder-frame") {
        let _ = w.close();
    }
    if let Some(w) = app.get_webview_window("recorder-hud") {
        let _ = w.close();
    }
}
