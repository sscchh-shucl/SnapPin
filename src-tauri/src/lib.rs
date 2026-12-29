mod commands;
mod models;
mod services;
mod state;

use crate::commands::{capture, live_capture, ocr, pin, recorder, scroll, settings};
use crate::models::AppSettings;
use crate::state::AppState;
use std::sync::atomic::Ordering;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// 按当前设置重新绑定全部全局快捷键（支持用户在设置页即时修改热键）
pub fn register_global_shortcuts(app: &AppHandle, cfg: &AppSettings) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();

    bind_shortcut(app, &cfg.capture_shortcut, |handle| {
        capture::trigger_capture_async(handle);
    });

    bind_shortcut(app, &cfg.pin_clipboard_shortcut, |handle| {
        let _ = pin::pin_from_clipboard_internal(&handle);
    });

    bind_shortcut(app, &cfg.toggle_pins_shortcut, |handle| {
        let _ = pin::toggle_all_pins_internal(&handle);
    });

    bind_shortcut(app, &cfg.restore_pin_shortcut, |handle| {
        let _ = pin::restore_last_pin_internal(&handle);
    });

    Ok(())
}

fn bind_shortcut<F>(app: &AppHandle, accelerator: &str, callback: F)
where
    F: Fn(AppHandle) + Send + Sync + 'static,
{
    let trimmed = accelerator.trim();
    if trimmed.is_empty() {
        return;
    }

    let parsed: Result<Shortcut, _> = trimmed.parse();
    let Ok(shortcut) = parsed else {
        log::warn!("Invalid shortcut string skipped: {}", trimmed);
        return;
    };

    if let Err(err) = app.global_shortcut().on_shortcut(shortcut, move |handle, _sc, event| {
        if event.state() == ShortcutState::Pressed {
            callback(handle.clone());
        }
    }) {
        log::warn!("Failed to register global shortcut '{}': {}", trimmed, err);
    }
}

fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let capture_key = app.state::<AppState>().settings.read().capture_shortcut.clone();
    let pin_key = app.state::<AppState>().settings.read().pin_clipboard_shortcut.clone();
    let item_capture = MenuItem::with_id(
        app,
        "tray_capture",
        format!("截屏 ({capture_key})"),
        true,
        None::<&str>,
    )?;
    let item_pin_clip = MenuItem::with_id(
        app,
        "tray_pin_clip",
        format!("剪贴板贴图 ({pin_key})"),
        true,
        None::<&str>,
    )?;
    let item_restore =
        MenuItem::with_id(app, "tray_restore_pin", "恢复上次贴图", true, None::<&str>)?;
    let item_toggle =
        MenuItem::with_id(app, "tray_toggle_pins", "显示 / 隐藏全部贴图", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let item_settings = MenuItem::with_id(app, "tray_settings", "偏好设置...", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let item_quit = MenuItem::with_id(app, "tray_quit", "退出 SnapPin", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &item_capture,
            &item_pin_clip,
            &item_restore,
            &item_toggle,
            &sep1,
            &item_settings,
            &sep2,
            &item_quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("snappin-tray")
        .tooltip("SnapPin - 实时截屏与贴图工具（左键截屏，右键菜单）")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_capture" => {
                capture::trigger_capture_async(app.clone());
            }
            "tray_pin_clip" => {
                let _ = pin::pin_from_clipboard_internal(app);
            }
            "tray_restore_pin" => {
                let _ = pin::restore_last_pin_internal(app);
            }
            "tray_toggle_pins" => {
                let _ = pin::toggle_all_pins_internal(app);
            }
            "tray_settings" => {
                let _ = settings::open_settings_window_internal(app);
            }
            "tray_quit" => {
                let state = app.state::<AppState>();
                state.allow_exit.store(true, Ordering::SeqCst);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                capture::trigger_capture_async(tray.app_handle().clone());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info")).init();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::new())
        .on_window_event(|window, event| {
            // 防止用户按 Alt+F4 销毁预热截屏窗口，改为安全隐藏并释放缓存
            if window.label() == "capture-overlay" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.emit("capture:closed", ());
                    let state = window.app_handle().state::<AppState>();
                    *state.current_capture.write() = None;
                }
            }
        })
        .setup(|app| {
            setup_tray(app)?;
            let cfg = app.state::<AppState>().settings.read().clone();
            let _ = register_global_shortcuts(app.handle(), &cfg);
            log::info!("SnapPin initialized and listening in system tray");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // 截屏与剪贴板/导出
            capture::trigger_capture,
            capture::get_capture_meta,
            capture::get_capture_frame,
            capture::close_capture_overlay,
            capture::copy_image_bytes,
            capture::copy_text,
            capture::save_image_bytes,
            // 静态贴图
            pin::create_static_pin,
            pin::pin_from_clipboard,
            pin::get_pin_meta,
            pin::get_pin_image,
            pin::update_pin_image,
            pin::close_pin,
            pin::restore_last_pin,
            pin::toggle_all_pins,
            pin::set_pin_click_through,
            pin::set_pin_physical_bounds,
            pin::get_window_physical_bounds,
            // 实时动态贴图
            live_capture::create_live_pin,
            live_capture::get_live_pin_meta,
            live_capture::get_live_frame,
            live_capture::toggle_live_pin_pause,
            live_capture::snapshot_live_pin,
            live_capture::close_live_pin,
            // 离线 OCR 与二维码
            ocr::recognize_image_ocr,
            // 区域实时录屏
            recorder::start_recording,
            recorder::pause_recording,
            recorder::resume_recording,
            recorder::get_recording_status,
            recorder::stop_recording,
            recorder::cancel_recording,
            // 滚动长截图
            scroll::start_scroll_capture,
            scroll::toggle_scroll_auto,
            scroll::get_scroll_status,
            scroll::get_scroll_preview,
            scroll::finish_scroll_capture,
            scroll::cancel_scroll_capture,
            // 设置中心
            settings::get_settings,
            settings::save_settings,
            settings::open_settings_window,
        ])
        .build(tauri::generate_context!())
        .expect("Failed to build SnapPin Tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = app_handle.state::<AppState>();
            if !state.allow_exit.load(Ordering::SeqCst) {
                // 保持托盘常驻，不因所有临时窗口关闭而退出
                api.prevent_exit();
            }
        }
    });
}
