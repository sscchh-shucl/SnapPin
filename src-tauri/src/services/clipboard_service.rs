use image::{ImageBuffer, ImageFormat, Rgba};
use std::io::Cursor;
use std::mem::size_of;

#[cfg(windows)]
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{HANDLE, HGLOBAL, HWND},
        Graphics::Gdi::{BITMAPINFOHEADER, BI_RGB},
        System::{
            DataExchange::{
                CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable,
                OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
            },
            Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE},
        },
    },
};

const CF_DIB_FORMAT: u32 = 8;
const CF_UNICODETEXT_FORMAT: u32 = 13;

/// 将 PNG 字节流解码后同时以 CF_DIB 和 PNG 双格式写入 Windows 剪贴板
/// NOTE: 同时写入 CF_DIB 与 PNG 既保证微信/QQ/Word 100% 兼容，又能让支持透明通道的软件（如 Figma/飞书/PS）获得无损透明图。
#[cfg(windows)]
pub fn copy_png_bytes_to_clipboard(png_bytes: &[u8]) -> Result<(), String> {
    let img = image::load_from_memory(png_bytes)
        .map_err(|e| format!("Failed to decode PNG bytes: {e}"))?
        .to_rgba8();
    let (width, height) = img.dimensions();
    write_dib_and_png_to_clipboard(width, height, img.as_raw(), png_bytes)
}

/// 将纯文本写入 Windows 剪贴板（UTF-16 CF_UNICODETEXT）
#[cfg(windows)]
pub fn copy_text_to_clipboard(text: &str) -> Result<(), String> {
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    let byte_len = wide.len() * size_of::<u16>();

    unsafe {
        open_clipboard_with_retry()?;
        let _ = EmptyClipboard();

        let hmem = GlobalAlloc(GMEM_MOVEABLE, byte_len)
            .map_err(|e| format!("GlobalAlloc failed: {e}"))?;
        let ptr = GlobalLock(hmem);
        if ptr.is_null() {
            let _ = CloseClipboard();
            return Err("GlobalLock failed for text clipboard".to_string());
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr() as *const u8, ptr as *mut u8, byte_len);
        let _ = GlobalUnlock(hmem);

        let res = SetClipboardData(CF_UNICODETEXT_FORMAT, HANDLE(hmem.0));
        let _ = CloseClipboard();
        res.map_err(|e| format!("SetClipboardData(CF_UNICODETEXT) failed: {e}"))?;
    }
    Ok(())
}

/// 从 Windows 剪贴板读取图片（优先读取无损 PNG，其次兼容 CF_DIB），用于快捷键一键贴图
#[cfg(windows)]
pub fn read_image_from_clipboard() -> Result<Option<(u32, u32, Vec<u8>)>, String> {
    unsafe {
        let png_fmt = register_png_format();
        open_clipboard_with_retry()?;

        // 1. 优先尝试读取 PNG 格式（保留完整 Alpha 通道）
        if png_fmt != 0 && IsClipboardFormatAvailable(png_fmt).is_ok() {
            if let Ok(handle) = GetClipboardData(png_fmt) {
                let hglobal = HGLOBAL(handle.0);
                let size = GlobalSize(hglobal);
                let ptr = GlobalLock(hglobal);
                if !ptr.is_null() && size > 0 {
                    let slice = std::slice::from_raw_parts(ptr as *const u8, size);
                    let png_vec = slice.to_vec();
                    let _ = GlobalUnlock(hglobal);
                    let _ = CloseClipboard();

                    if let Ok(img) = image::load_from_memory(&png_vec) {
                        let rgba = img.to_rgba8();
                        let (w, h) = rgba.dimensions();
                        return Ok(Some((w, h, png_vec)));
                    }
                    return Ok(None);
                }
                if !ptr.is_null() {
                    let _ = GlobalUnlock(hglobal);
                }
            }
        }

        // 2. 回退读取标准 CF_DIB 格式
        if IsClipboardFormatAvailable(CF_DIB_FORMAT).is_ok() {
            if let Ok(handle) = GetClipboardData(CF_DIB_FORMAT) {
                let hglobal = HGLOBAL(handle.0);
                let size = GlobalSize(hglobal);
                let ptr = GlobalLock(hglobal);
                if !ptr.is_null() && size >= size_of::<BITMAPINFOHEADER>() {
                    let bytes = std::slice::from_raw_parts(ptr as *const u8, size).to_vec();
                    let _ = GlobalUnlock(hglobal);
                    let _ = CloseClipboard();
                    return decode_dib_to_png(&bytes);
                }
                if !ptr.is_null() {
                    let _ = GlobalUnlock(hglobal);
                }
            }
        }

        let _ = CloseClipboard();
        Ok(None)
    }
}

/// 将 RGBA 像素编码为 PNG 二进制数据
pub fn encode_rgba_to_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, String> {
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(width, height, rgba.to_vec())
        .ok_or_else(|| "Invalid RGBA buffer length for PNG encoding".to_string())?;
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png)
        .map_err(|e| format!("PNG encoding failed: {e}"))?;
    Ok(out.into_inner())
}

#[cfg(windows)]
fn write_dib_and_png_to_clipboard(
    width: u32,
    height: u32,
    rgba: &[u8],
    png_bytes: &[u8],
) -> Result<(), String> {
    let dib_bytes = build_bottom_up_dib32(width, height, rgba);
    let png_fmt = unsafe { register_png_format() };

    unsafe {
        open_clipboard_with_retry()?;
        let _ = EmptyClipboard();

        // 写入 CF_DIB
        if let Err(err) = put_clipboard_blob(CF_DIB_FORMAT, &dib_bytes) {
            let _ = CloseClipboard();
            return Err(err);
        }

        // 写入 PNG 透明格式（容错：失败不影响基础 CF_DIB）
        if png_fmt != 0 {
            let _ = put_clipboard_blob(png_fmt, png_bytes);
        }

        let _ = CloseClipboard();
    }
    Ok(())
}

#[cfg(windows)]
unsafe fn put_clipboard_blob(format: u32, data: &[u8]) -> Result<(), String> {
    let hmem = GlobalAlloc(GMEM_MOVEABLE, data.len())
        .map_err(|e| format!("GlobalAlloc failed: {e}"))?;
    let ptr = GlobalLock(hmem);
    if ptr.is_null() {
        return Err("GlobalLock failed".to_string());
    }
    std::ptr::copy_nonoverlapping(data.as_ptr(), ptr as *mut u8, data.len());
    let _ = GlobalUnlock(hmem);
    SetClipboardData(format, HANDLE(hmem.0))
        .map_err(|e| format!("SetClipboardData failed for format {format}: {e}"))?;
    Ok(())
}

#[cfg(windows)]
unsafe fn open_clipboard_with_retry() -> Result<(), String> {
    // 剪贴板可能短暂被其他程序锁定，进行轻量重试提高成功率
    for _ in 0..8 {
        if OpenClipboard(HWND::default()).is_ok() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(12));
    }
    Err("Failed to open Windows clipboard after retries".to_string())
}

#[cfg(windows)]
unsafe fn register_png_format() -> u32 {
    let name: Vec<u16> = "PNG\0".encode_utf16().collect();
    RegisterClipboardFormatW(PCWSTR(name.as_ptr()))
}

/// 构造标准 32bit Bottom-Up BITMAPINFOHEADER + BGRA 数据块
#[cfg(windows)]
fn build_bottom_up_dib32(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let header_size = size_of::<BITMAPINFOHEADER>();
    let row_bytes = (width as usize) * 4;
    let pixel_bytes = row_bytes * (height as usize);
    let mut dib = vec![0u8; header_size + pixel_bytes];

    let header = BITMAPINFOHEADER {
        biSize: header_size as u32,
        biWidth: width as i32,
        biHeight: height as i32,
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        biSizeImage: pixel_bytes as u32,
        ..Default::default()
    };

    unsafe {
        std::ptr::copy_nonoverlapping(
            &header as *const BITMAPINFOHEADER as *const u8,
            dib.as_mut_ptr(),
            header_size,
        );
    }

    // Bottom-Up 排列，并将 RGBA 转为 BGRA（对透明区域预乘白底以兼容不支持透明的旧软件）
    for y in 0..(height as usize) {
        let src_row_start = ((height as usize) - 1 - y) * row_bytes;
        let dst_row_start = header_size + y * row_bytes;
        for x in 0..(width as usize) {
            let s = src_row_start + x * 4;
            let d = dst_row_start + x * 4;
            let r = rgba[s];
            let g = rgba[s + 1];
            let b = rgba[s + 2];
            let a = rgba[s + 3];
            dib[d] = b;
            dib[d + 1] = g;
            dib[d + 2] = r;
            dib[d + 3] = a;
        }
    }

    dib
}

/// 解析 24bit / 32bit CF_DIB 位图数据并编码为 PNG
#[cfg(windows)]
fn decode_dib_to_png(dib: &[u8]) -> Result<Option<(u32, u32, Vec<u8>)>, String> {
    if dib.len() < size_of::<BITMAPINFOHEADER>() {
        return Ok(None);
    }

    let header: BITMAPINFOHEADER = unsafe {
        std::ptr::read_unaligned(dib.as_ptr() as *const BITMAPINFOHEADER)
    };
    let width = header.biWidth.unsigned_abs();
    let height = header.biHeight.unsigned_abs();
    let top_down = header.biHeight < 0;
    let bpp = header.biBitCount;

    if width == 0 || height == 0 || (bpp != 24 && bpp != 32) {
        return Ok(None);
    }

    let header_len = header.biSize as usize;
    let color_table_bytes = if header.biCompression == 3 { 12 } else { 0 };
    let data_offset = header_len + color_table_bytes;
    let bytes_per_pixel = (bpp / 8) as usize;
    let src_stride = ((width as usize) * bytes_per_pixel + 3) & !3;

    if dib.len() < data_offset + src_stride * (height as usize) {
        return Ok(None);
    }

    let mut rgba = vec![255u8; (width as usize) * (height as usize) * 4];
    for y in 0..(height as usize) {
        let src_y = if top_down { y } else { (height as usize) - 1 - y };
        let src_row = data_offset + src_y * src_stride;
        let dst_row = y * (width as usize) * 4;
        for x in 0..(width as usize) {
            let s = src_row + x * bytes_per_pixel;
            let d = dst_row + x * 4;
            rgba[d] = dib[s + 2];
            rgba[d + 1] = dib[s + 1];
            rgba[d + 2] = dib[s];
            rgba[d + 3] = if bpp == 32 && dib[s + 3] != 0 {
                dib[s + 3]
            } else {
                255
            };
        }
    }

    let png = encode_rgba_to_png(width, height, &rgba)?;
    Ok(Some((width, height, png)))
}
