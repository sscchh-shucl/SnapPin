use crate::models::OcrResult;
use crate::services::ocr_service;

/// 对前端传入的 PNG 图像执行本地离线 OCR 识别与二维码解码（在后台阻塞线程池执行，不卡主线程 UI）
#[tauri::command]
pub async fn recognize_image_ocr(png_bytes: Vec<u8>) -> Result<OcrResult, String> {
    tauri::async_runtime::spawn_blocking(move || ocr_service::recognize_png_bytes(&png_bytes))
        .await
        .map_err(|e| format!("OCR 工作线程异常: {e}"))?
}
