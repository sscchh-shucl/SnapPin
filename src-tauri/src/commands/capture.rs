use crate::models::CaptureSessionMeta;
use crate::services::{clipboard_service, screen_capture, window_detector};
use crate::state::{AppState, CaptureCache};
use chrono::{Local, Utc};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use tauri::{ipc::Response, AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State};

/// 异步触发全屏极速截屏并唤起预热叠加层窗口（不阻塞 Windows 快捷键消息循环）
/// NOTE: 若当前叠加层已处于可见态，再次按下截屏快捷键将安全关闭退出，彻底防止任何情况下桌面被卡住。
pub fn trigger_capture_async(app: AppHandle) {
    // 1. 若当前已在截屏态，再按快捷键直接安全退出并通知前端清理画布
    if let Some(overlay) = app.get_webview_window("capture-overlay") {
        if overlay.is_visible().unwrap_or(false) {
            let _ = overlay.hide();
            let _ = overlay.emit("capture:closed", ());
            let state = app.state::<AppState>();
            *state.current_capture.write() = None;
            return;
        }
    }

    // 2. 防重入保护：避免连按热键触发并发全屏采集
    let state = app.state::<AppState>();
    if state
        .is_capturing
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    // 3. 在后台线程完成鼠标所在显示器的极速 BitBlt 采集与窗口边界探测，完全不卡主线程 UI
    std::thread::spawn(move || {
        let capture_res = (|| -> Result<(CaptureSessionMeta, screen_capture::CapturedFrame), String> {
            let frame = screen_capture::capture_active_monitor()?;
            let monitors = screen_capture::enumerate_monitors();
            let windows =
                window_detector::detect_visible_windows(frame.virtual_x, frame.virtual_y);

            let meta = CaptureSessionMeta {
                session_id: uuid::Uuid::new_v4().to_string(),
                width: frame.width,
                height: frame.height,
                virtual_x: frame.virtual_x,
                virtual_y: frame.virtual_y,
                monitors,
                windows,
                timestamp_ms: Utc::now().timestamp_millis(),
            };
            Ok((meta, frame))
        })();

        match capture_res {
            Ok((meta, frame)) => {
                let vx = frame.virtual_x;
                let vy = frame.virtual_y;
                let vw = frame.width;
                let vh = frame.height;

                {
                    let state = app.state::<AppState>();
                    let mut cache = state.current_capture.write();
                    *cache = Some(CaptureCache {
                        meta: meta.clone(),
                        frame,
                    });
                }

                // 回到主线程先定位至目标显示器（触发正确 DPI），再按物理像素设定精确尺寸并显示置顶
                let app_ui = app.clone();
                let meta_emit = meta.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Some(overlay) = app_ui.get_webview_window("capture-overlay") {
                        let _ = overlay.set_position(PhysicalPosition::new(vx, vy));
                        let _ = overlay.set_size(PhysicalSize::new(vw, vh));
                        let _ = overlay.set_always_on_top(true);
                        let _ = overlay.show();
                        // 显示后二次确认物理位置与尺寸，避免跨异 DPI 屏首次切换时 Windows 自动缩放偏移
                        let _ = overlay.set_position(PhysicalPosition::new(vx, vy));
                        let _ = overlay.set_size(PhysicalSize::new(vw, vh));
                        let _ = overlay.set_focus();

                        #[cfg(windows)]
                        if let Ok(hwnd) = overlay.hwnd() {
                            screen_capture::bring_window_to_foreground(hwnd.0 as isize);
                        }

                        let _ = overlay.emit("capture:ready", &meta_emit);
                    }
                    let state = app_ui.state::<AppState>();
                    state.is_capturing.store(false, Ordering::SeqCst);
                });
            }
            Err(err) => {
                log::error!("Screen capture failed: {}", err);
                let state = app.state::<AppState>();
                state.is_capturing.store(false, Ordering::SeqCst);
            }
        }
    });
}

#[tauri::command]
pub fn trigger_capture(app: AppHandle) -> Result<(), String> {
    trigger_capture_async(app);
    Ok(())
}

/// 获取当前截屏会话的元数据（用于窗口首次加载或拉取状态）
#[tauri::command]
pub fn get_capture_meta(state: State<'_, AppState>) -> Option<CaptureSessionMeta> {
    state
        .current_capture
        .read()
        .as_ref()
        .map(|c| c.meta.clone())
}

/// 异步零 Base64 二进制传输当前截屏的完整 RGBA 像素缓冲（在后台线程拷贝，绝不阻塞 UI 主线程）
#[tauri::command]
pub async fn get_capture_frame(app: AppHandle) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let cache = state.current_capture.read();
        let entry = cache
            .as_ref()
            .ok_or_else(|| "当前没有活动截屏帧".to_string())?;
        Ok(Response::new(entry.frame.rgba.clone()))
    })
    .await
    .map_err(|e| format!("读取截屏帧线程异常: {e}"))?
}

/// 关闭截屏叠加层并立即释放大图内存，维持后台极低内存占用
#[tauri::command]
pub fn close_capture_overlay(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if let Some(overlay) = app.get_webview_window("capture-overlay") {
        let _ = overlay.hide();
    }
    let mut cache = state.current_capture.write();
    *cache = None;
    state.is_capturing.store(false, Ordering::SeqCst);
    Ok(())
}

/// 将前端合成导出的 PNG 字节流写入 Windows 剪贴板（双格式 CF_DIB + PNG）
#[tauri::command]
pub async fn copy_image_bytes(png_bytes: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        clipboard_service::copy_png_bytes_to_clipboard(&png_bytes)
    })
    .await
    .map_err(|e| format!("剪贴板写入线程异常: {e}"))?
}

/// 将文本（色值、OCR 文字、二维码内容等）写入 Windows 剪贴板
#[tauri::command]
pub fn copy_text(text: String) -> Result<(), String> {
    clipboard_service::copy_text_to_clipboard(&text)
}

/// 保存 PNG/JPG/WebP 图像至指定路径或默认截图目录
#[tauri::command]
pub async fn save_image_bytes(
    app: AppHandle,
    png_bytes: Vec<u8>,
    file_path: Option<String>,
) -> Result<String, String> {
    let settings = app.state::<AppState>().settings.read().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let target_path = if let Some(path) = file_path {
            PathBuf::from(path)
        } else {
            let dir = PathBuf::from(&settings.default_save_dir);
            fs::create_dir_all(&dir).map_err(|e| format!("无法创建截图保存目录: {e}"))?;
            let ext = match settings.image_format.to_lowercase().as_str() {
                "jpg" | "jpeg" => "jpg",
                "webp" => "webp",
                _ => "png",
            };
            let filename = format!("SnapPin_{}.{}", Local::now().format("%Y%m%d_%H%M%S"), ext);
            dir.join(filename)
        };

        if let Some(parent) = target_path.parent() {
            let _ = fs::create_dir_all(parent);
        }

        let ext = target_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("png")
            .to_lowercase();

        if ext == "jpg" || ext == "jpeg" {
            let img = image::load_from_memory(&png_bytes)
                .map_err(|e| format!("解码图像失败: {e}"))?
                .to_rgb8();
            let mut out =
                fs::File::create(&target_path).map_err(|e| format!("创建文件失败: {e}"))?;
            let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(
                &mut out,
                settings.jpeg_quality.clamp(50, 100),
            );
            encoder
                .encode_image(&img)
                .map_err(|e| format!("编码 JPEG 失败: {e}"))?;
        } else if ext == "webp" {
            let img =
                image::load_from_memory(&png_bytes).map_err(|e| format!("解码图像失败: {e}"))?;
            img.save_with_format(&target_path, image::ImageFormat::WebP)
                .map_err(|e| format!("编码 WebP 失败: {e}"))?;
        } else {
            fs::write(&target_path, &png_bytes).map_err(|e| format!("保存 PNG 文件失败: {e}"))?;
        }

        Ok(target_path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("保存图片线程异常: {e}"))?
}
