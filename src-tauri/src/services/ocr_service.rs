use crate::models::{OcrLine, OcrResult, OcrWord, Rect};

#[cfg(windows)]
use windows::{
    Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap},
    Media::Ocr::OcrEngine,
    Storage::Streams::DataWriter,
};

/// 对 PNG 字节流执行离线 OCR 文字识别与二维码解析
pub fn recognize_png_bytes(png_bytes: &[u8]) -> Result<OcrResult, String> {
    let img = image::load_from_memory(png_bytes)
        .map_err(|e| format!("Failed to decode image for OCR: {e}"))?
        .to_rgba8();
    let (width, height) = img.dimensions();
    recognize_rgba(width, height, img.as_raw())
}

/// 调用 Windows 原生离线 WinRT OcrEngine 识别中英文并返回词级坐标，同时并行解码二维码
#[cfg(windows)]
pub fn recognize_rgba(width: u32, height: u32, rgba: &[u8]) -> Result<OcrResult, String> {
    if width == 0 || height == 0 {
        return Err("Image dimensions must be non-zero".to_string());
    }

    // 1. 纯 Rust 离线二维码识别
    let qr_codes = decode_qr_codes(width, height, rgba);

    // 2. 构建 WinRT SoftwareBitmap（直接拷贝 RGBA8，无临时文件落盘）
    let writer = DataWriter::new().map_err(|e| format!("DataWriter::new failed: {e}"))?;
    writer
        .WriteBytes(rgba)
        .map_err(|e| format!("DataWriter::WriteBytes failed: {e}"))?;
    let buffer = writer
        .DetachBuffer()
        .map_err(|e| format!("DataWriter::DetachBuffer failed: {e}"))?;

    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &buffer,
        BitmapPixelFormat::Rgba8,
        width as i32,
        height as i32,
    )
    .map_err(|e| format!("SoftwareBitmap::CreateCopyFromBuffer failed: {e}"))?;

    // 优先使用系统用户语言配置（通常覆盖中英文），不可用时回退至首个可用离线语言包
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .or_else(|_| {
            let langs = OcrEngine::AvailableRecognizerLanguages()?;
            if langs.Size()? > 0 {
                let first = langs.GetAt(0)?;
                OcrEngine::TryCreateFromLanguage(&first)
            } else {
                Err(windows::core::Error::from_win32())
            }
        })
        .map_err(|e| {
            format!(
                "无法初始化 Windows 离线 OCR 引擎（请在系统设置中确认已安装中文或英文语言包）: {e}"
            )
        })?;

    let language = engine
        .RecognizerLanguage()
        .and_then(|l| l.LanguageTag())
        .map(|s| s.to_string())
        .unwrap_or_else(|_| "auto".to_string());

    let async_op = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| format!("OcrEngine::RecognizeAsync failed: {e}"))?;
    let raw_result = async_op
        .get()
        .map_err(|e| format!("OcrEngine await failed: {e}"))?;

    let raw_lines = raw_result
        .Lines()
        .map_err(|e| format!("Failed to read OCR lines: {e}"))?;

    let mut lines = Vec::new();
    let mut full_lines_text = Vec::new();

    for i in 0..raw_lines.Size().unwrap_or(0) {
        let line = match raw_lines.GetAt(i) {
            Ok(l) => l,
            Err(_) => continue,
        };
        let raw_words = match line.Words() {
            Ok(w) => w,
            Err(_) => continue,
        };

        let mut words = Vec::new();
        let mut min_x = i32::MAX;
        let mut min_y = i32::MAX;
        let mut max_r = i32::MIN;
        let mut max_b = i32::MIN;

        for j in 0..raw_words.Size().unwrap_or(0) {
            let word = match raw_words.GetAt(j) {
                Ok(w) => w,
                Err(_) => continue,
            };
            let text = word
                .Text()
                .map(|s| s.to_string())
                .unwrap_or_default();
            if text.is_empty() {
                continue;
            }
            let br = match word.BoundingRect() {
                Ok(r) => r,
                Err(_) => continue,
            };
            let rx = br.X.round() as i32;
            let ry = br.Y.round() as i32;
            let rw = br.Width.round().max(1.0) as i32;
            let rh = br.Height.round().max(1.0) as i32;

            min_x = min_x.min(rx);
            min_y = min_y.min(ry);
            max_r = max_r.max(rx + rw);
            max_b = max_b.max(ry + rh);

            words.push(OcrWord {
                text,
                rect: Rect::new(rx, ry, rw, rh),
            });
        }

        if words.is_empty() {
            continue;
        }

        let cleaned_line = join_ocr_words_smart(&words);
        full_lines_text.push(cleaned_line.clone());

        lines.push(OcrLine {
            text: cleaned_line,
            words,
            rect: Rect::new(min_x, min_y, (max_r - min_x).max(1), (max_b - min_y).max(1)),
        });
    }

    Ok(OcrResult {
        full_text: full_lines_text.join("\n"),
        lines,
        qr_codes,
        language,
    })
}

/// 智能拼接词组：清除 Windows OCR 在中文字符间插入的多余空格，保留英文单词间空格
fn join_ocr_words_smart(words: &[OcrWord]) -> String {
    let mut out = String::new();
    for (idx, word) in words.iter().enumerate() {
        if idx > 0 {
            let prev_last = out.chars().last();
            let curr_first = word.text.chars().next();
            let need_space = match (prev_last, curr_first) {
                (Some(a), Some(b)) => !(is_cjk_or_fullwidth(a) || is_cjk_or_fullwidth(b)),
                _ => false,
            };
            if need_space {
                out.push(' ');
            }
        }
        out.push_str(&word.text);
    }
    out
}

fn is_cjk_or_fullwidth(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3000..=0x303F
            | 0x4E00..=0x9FFF
            | 0x3400..=0x4DBF
            | 0xFF00..=0xFFEF
            | 0x20000..=0x2A6DF
    )
}

/// 纯 Rust 二维码扫描识别
fn decode_qr_codes(width: u32, height: u32, rgba: &[u8]) -> Vec<String> {
    let w = width as usize;
    let h = height as usize;
    let mut luma = vec![0u8; w * h];
    for (idx, px) in rgba.chunks_exact(4).enumerate() {
        luma[idx] = ((px[0] as u32 * 299 + px[1] as u32 * 587 + px[2] as u32 * 114) / 1000) as u8;
    }

    let mut prepared = rqrr::PreparedImage::prepare_from_greyscale(w, h, |x, y| luma[y * w + x]);
    let mut results = Vec::new();
    for grid in prepared.detect_grids() {
        if let Ok((_, content)) = grid.decode() {
            if !content.is_empty() && !results.contains(&content) {
                results.push(content);
            }
        }
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_join_ocr_words_smart_mixed_cjk_and_english() {
        let words = vec![
            OcrWord {
                text: "你".to_string(),
                rect: Rect::new(0, 0, 10, 10),
            },
            OcrWord {
                text: "好".to_string(),
                rect: Rect::new(12, 0, 10, 10),
            },
            OcrWord {
                text: "SnapPin".to_string(),
                rect: Rect::new(26, 0, 40, 10),
            },
            OcrWord {
                text: "Tool".to_string(),
                rect: Rect::new(70, 0, 25, 10),
            },
        ];
        assert_eq!(join_ocr_words_smart(&words), "你好SnapPin Tool");
    }
}

