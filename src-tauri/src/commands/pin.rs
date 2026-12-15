use crate::models::{PinWindowMeta, Rect};
use crate::services::{clipboard_service, screen_capture};
use crate::state::AppState;
use chrono::Utc;
use tauri::{ipc::Response, AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// 创建静态置顶悬浮贴图窗口，并以物理像素 1:1 无缝衔接原选区位置
pub fn spawn_static_pin_window(
    app: &AppHandle,
    png_bytes: Vec<u8>,
    screen_x: i32,
    screen_y: i32,
    width: u32,
    height: u32,
) -> Result<PinWindowMeta, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let label = format!("pin-{id}");
    let url = format!("index.html?view=pin&id={id}");

    let meta = PinWindowMeta {
        id: id.clone(),
        width: width.max(24),
        height: height.max(24),
        screen_x,
        screen_y,
        opacity: 1.0,
        click_through: false,
        created_at: Utc::now().timestamp_millis(),
    };

    {
        let state = app.state::<AppState>();
        let mut manager = state.pin_manager.write();
        manager.insert_static_pin(meta.clone(), png_bytes);
    }

    let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
        .title("SnapPin Pin")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(true)
        .resizable(true)
        .visible(false)
        .inner_size(meta.width as f64, meta.height as f64)
        .build()
        .map_err(|e| format!("创建贴图窗口失败: {e}"))?;

    #[cfg(windows)]
    if let Ok(hwnd) = win.hwnd() {
        let _ = screen_capture::set_window_physical_rect(
            hwnd.0 as isize,
            Rect::new(screen_x, screen_y, meta.width as i32, meta.height as i32),
            true,
            true,
        );
    }
    let _ = win.show();
    let _ = win.set_focus();

    Ok(meta)
}

#[tauri::command]
pub fn create_static_pin(
    app: AppHandle,
    png_bytes: Vec<u8>,
    screen_x: i32,
    screen_y: i32,
    width: u32,
    height: u32,
) -> Result<PinWindowMeta, String> {
    spawn_static_pin_window(&app, png_bytes, screen_x, screen_y, width, height)
}

/// 将 Windows 剪贴板中现有的图片直接贴在屏幕中央或鼠标附近（F3 经典功能）
pub fn pin_from_clipboard_internal(app: &AppHandle) -> Result<Option<PinWindowMeta>, String> {
    let Some((width, height, png_bytes)) = clipboard_service::read_image_from_clipboard()? else {
        return Ok(None);
    };

    let (cx, cy) = screen_capture::get_cursor_screen_pos().unwrap_or((400, 300));
    // 限制初始窗口不超过 1200x900 物理像素，防止超大图直接铺满屏幕
    let scale = (1200.0 / width as f64).min(900.0 / height as f64).min(1.0);
    let win_w = ((width as f64 * scale).round() as u32).max(48);
    let win_h = ((height as f64 * scale).round() as u32).max(48);
    let x = cx - (win_w as i32) / 2;
    let y = cy - (win_h as i32) / 2;

    let meta = spawn_static_pin_window(app, png_bytes, x, y, win_w, win_h)?;
    Ok(Some(meta))
}

#[tauri::command]
pub fn pin_from_clipboard(app: AppHandle) -> Result<Option<PinWindowMeta>, String> {
    pin_from_clipboard_internal(&app)
}

#[tauri::command]
pub fn get_pin_meta(state: State<'_, AppState>, id: String) -> Option<PinWindowMeta> {
    state
        .pin_manager
        .read()
        .active_pins
        .get(&id)
        .map(|entry| entry.meta.clone())
}

/// 二进制返回静态贴图 PNG 字节流
#[tauri::command]
pub fn get_pin_image(state: State<'_, AppState>, id: String) -> Result<Response, String> {
    let manager = state.pin_manager.read();
    let entry = manager
        .active_pins
        .get(&id)
        .ok_or_else(|| format!("贴图 {id} 不存在"))?;
    Ok(Response::new(entry.png_bytes.clone()))
}

#[tauri::command]
pub fn update_pin_image(
    state: State<'_, AppState>,
    id: String,
    width: u32,
    height: u32,
    png_bytes: Vec<u8>,
) -> Result<PinWindowMeta, String> {
    let mut manager = state.pin_manager.write();
    manager.update_static_pin_image(&id, width, height, png_bytes)
}

/// 关闭指定静态贴图并将其存入历史栈，允许随时恢复
#[tauri::command]
pub fn close_pin(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let mut manager = state.pin_manager.write();
        manager.archive_static_pin(&id);
    }
    let label = format!("pin-{id}");
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.close();
    }
    Ok(())
}

/// 恢复最近关闭的一张静态贴图
pub fn restore_last_pin_internal(app: &AppHandle) -> Result<Option<PinWindowMeta>, String> {
    let popped = {
        let state = app.state::<AppState>();
        let mut manager = state.pin_manager.write();
        manager.pop_last_closed_pin()
    };

    if let Some(entry) = popped {
        let meta = spawn_static_pin_window(
            app,
            entry.png_bytes,
            entry.meta.screen_x,
            entry.meta.screen_y,
            entry.meta.width,
            entry.meta.height,
        )?;
        Ok(Some(meta))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub fn restore_last_pin(app: AppHandle) -> Result<Option<PinWindowMeta>, String> {
    restore_last_pin_internal(&app)
}

/// 全局一键隐藏/显示所有静态贴图与动态贴图，并在显示时自动取消鼠标穿透
pub fn toggle_all_pins_internal(app: &AppHandle) -> Result<bool, String> {
    let (should_hide, pin_ids, live_ids) = {
        let state = app.state::<AppState>();
        let mut manager = state.pin_manager.write();
        manager.pins_hidden = !manager.pins_hidden;
        let pin_ids: Vec<String> = manager.active_pins.keys().cloned().collect();
        let live_ids: Vec<String> = manager.live_pins.keys().cloned().collect();
        (manager.pins_hidden, pin_ids, live_ids)
    };

    for id in pin_ids {
        if let Some(win) = app.get_webview_window(&format!("pin-{id}")) {
            if should_hide {
                let _ = win.hide();
            } else {
                let _ = win.set_ignore_cursor_events(false);
                let _ = win.show();
            }
        }
    }

    for id in live_ids {
        if let Some(win) = app.get_webview_window(&format!("live-{id}")) {
            if should_hide {
                let _ = win.hide();
            } else {
                let _ = win.set_ignore_cursor_events(false);
                let _ = win.show();
            }
        }
    }

    Ok(should_hide)
}

#[tauri::command]
pub fn toggle_all_pins(app: AppHandle) -> Result<bool, String> {
    toggle_all_pins_internal(&app)
}

/// 切换贴图鼠标点击穿透模式（开启后可穿透贴图操作底层软件，通过托盘或快捷键恢复）
#[tauri::command]
pub fn set_pin_click_through(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    if let Some(entry) = state.pin_manager.write().active_pins.get_mut(&id) {
        entry.meta.click_through = enabled;
    }
    if let Some(win) = app.get_webview_window(&format!("pin-{id}")) {
        win.set_ignore_cursor_events(enabled)
            .map_err(|e| format!("设置鼠标穿透失败: {e}"))?;
    }
    Ok(())
}

/// 按物理像素平滑调整贴图窗口尺寸与位置（用于滚轮缩放与缩略图模式切换）
#[tauri::command]
pub fn set_pin_physical_bounds(
    app: AppHandle,
    label: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(&label) {
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            screen_capture::set_window_physical_rect(
                hwnd.0 as isize,
                Rect::new(x, y, width.max(48), height.max(48)),
                true,
                false,
            )?;
        }
    }
    Ok(())
}

/// 获取指定窗口当前物理像素边界（避免前端受 CSS 缩放干扰）
#[tauri::command]
pub fn get_window_physical_bounds(app: AppHandle, label: String) -> Result<Rect, String> {
    let win = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("窗口 {label} 不存在"))?;
    let pos = win
        .outer_position()
        .map_err(|e| format!("读取窗口位置失败: {e}"))?;
    let size = win
        .outer_size()
        .map_err(|e| format!("读取窗口尺寸失败: {e}"))?;
    Ok(Rect::new(pos.x, pos.y, size.width as i32, size.height as i32))
}
