use crate::models::{Rect, ScrollSessionStatus};
use crate::services::clipboard_service::encode_rgba_to_png;
use crate::services::screen_capture::PersistentRegionCapturer;
use parking_lot::Mutex;
use std::mem::size_of;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT,
};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::SetCursorPos;

const MAX_STITCHED_HEIGHT: usize = 32_000;

struct ScrollCanvasState {
    width: usize,
    height: usize,
    /// 已拼接的主图 RGBA 数据（不含底部固定栏）
    stitched_rgba: Vec<u8>,
    /// 最近一帧完整 RGBA 数据（用于匹配及最终补全底部固定栏）
    last_frame: Vec<u8>,
    frame_height: usize,
    top_fixed_rows: usize,
    bottom_fixed_rows: usize,
    frame_count: usize,
    reached_bottom: bool,
}

struct ActiveScrollSession {
    id: String,
    rect: Rect,
    stop_flag: Arc<AtomicBool>,
    auto_scroll_flag: Arc<AtomicBool>,
    canvas: Arc<Mutex<ScrollCanvasState>>,
    worker: Option<JoinHandle<()>>,
}

/// 滚动长截图与智能图像拼接服务
pub struct ScrollStitcherService {
    active: Mutex<Option<ActiveScrollSession>>,
}

impl ScrollStitcherService {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    /// 启动滚动长截图会话（自动先抓取首帧）
    pub fn start(&self, rect: Rect, auto_scroll: bool) -> Result<ScrollSessionStatus, String> {
        let mut guard = self.active.lock();
        if guard.is_some() {
            return Err("当前已有正在进行的长截图任务".to_string());
        }
        if !rect.is_valid() || rect.width < 40 || rect.height < 60 {
            return Err("长截图选区过小，请选择至少 40×60 像素的区域".to_string());
        }

        let capturer = PersistentRegionCapturer::new(rect)?;
        let mut first_frame = Vec::new();
        capturer.capture_rgba(&mut first_frame)?;

        let width = rect.width as usize;
        let frame_height = rect.height as usize;

        let canvas = Arc::new(Mutex::new(ScrollCanvasState {
            width,
            height: frame_height,
            stitched_rgba: first_frame.clone(),
            last_frame: first_frame,
            frame_height,
            top_fixed_rows: 0,
            bottom_fixed_rows: 0,
            frame_count: 1,
            reached_bottom: false,
        }));

        let id = uuid::Uuid::new_v4().to_string();
        let stop_flag = Arc::new(AtomicBool::new(false));
        let auto_scroll_flag = Arc::new(AtomicBool::new(auto_scroll));

        let stop_c = Arc::clone(&stop_flag);
        let auto_c = Arc::clone(&auto_scroll_flag);
        let canvas_c = Arc::clone(&canvas);

        let worker = thread::spawn(move || {
            run_scroll_capture_loop(capturer, rect, stop_c, auto_c, canvas_c);
        });

        let status = ScrollSessionStatus {
            session_id: id.clone(),
            is_running: true,
            auto_scroll,
            rect,
            stitched_width: width as u32,
            stitched_height: frame_height as u32,
            frame_count: 1,
            reached_bottom: false,
        };

        *guard = Some(ActiveScrollSession {
            id,
            rect,
            stop_flag,
            auto_scroll_flag,
            canvas,
            worker: Some(worker),
        });

        Ok(status)
    }

    pub fn set_auto_scroll(&self, enabled: bool) -> Result<ScrollSessionStatus, String> {
        let guard = self.active.lock();
        let session = guard
            .as_ref()
            .ok_or_else(|| "当前没有活动长截图任务".to_string())?;
        session.auto_scroll_flag.store(enabled, Ordering::Relaxed);
        Ok(self.read_status(session))
    }

    pub fn status(&self) -> Option<ScrollSessionStatus> {
        let guard = self.active.lock();
        guard.as_ref().map(|s| self.read_status(s))
    }

    /// 生成缩放后的长截图预览 PNG，供侧边栏实时展示拼接进度
    pub fn preview_png(&self, max_width: u32) -> Result<Vec<u8>, String> {
        let guard = self.active.lock();
        let session = guard
            .as_ref()
            .ok_or_else(|| "当前没有活动长截图任务".to_string())?;
        let state = session.canvas.lock();

        let src_w = state.width as u32;
        let src_h = state.height as u32;
        if src_w <= max_width {
            return encode_rgba_to_png(src_w, src_h, &state.stitched_rgba);
        }

        // 快速最近邻降采样生成轻量预览图，避免阻塞拼接线程
        let dst_w = max_width.max(64);
        let dst_h = ((src_h as u64 * dst_w as u64) / src_w as u64).max(1) as u32;
        let mut preview = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];

        for y in 0..(dst_h as usize) {
            let sy = (y * state.height) / (dst_h as usize);
            for x in 0..(dst_w as usize) {
                let sx = (x * state.width) / (dst_w as usize);
                let s = (sy * state.width + sx) * 4;
                let d = (y * (dst_w as usize) + x) * 4;
                preview[d..d + 4].copy_from_slice(&state.stitched_rgba[s..s + 4]);
            }
        }

        encode_rgba_to_png(dst_w, dst_h, &preview)
    }

    /// 结束长截图拼接并输出完整高清 PNG 字节流及宽高
    pub fn finish(&self) -> Result<(u32, u32, Vec<u8>), String> {
        let mut session = {
            let mut guard = self.active.lock();
            guard
                .take()
                .ok_or_else(|| "当前没有活动长截图任务".to_string())?
        };
        session.stop_flag.store(true, Ordering::SeqCst);
        if let Some(worker) = session.worker.take() {
            let _ = worker.join();
        }

        let state = session.canvas.lock();
        let width = state.width as u32;
        let height = state.height as u32;
        let png = encode_rgba_to_png(width, height, &state.stitched_rgba)?;
        Ok((width, height, png))
    }

    pub fn cancel(&self) {
        let mut session = {
            let mut guard = self.active.lock();
            guard.take()
        };
        if let Some(ref mut s) = session {
            s.stop_flag.store(true, Ordering::SeqCst);
            if let Some(worker) = s.worker.take() {
                let _ = worker.join();
            }
        }
    }

    fn read_status(&self, s: &ActiveScrollSession) -> ScrollSessionStatus {
        let state = s.canvas.lock();
        ScrollSessionStatus {
            session_id: s.id.clone(),
            is_running: !s.stop_flag.load(Ordering::Relaxed),
            auto_scroll: s.auto_scroll_flag.load(Ordering::Relaxed),
            rect: s.rect,
            stitched_width: state.width as u32,
            stitched_height: state.height as u32,
            frame_count: state.frame_count,
            reached_bottom: state.reached_bottom,
        }
    }
}

fn run_scroll_capture_loop(
    capturer: PersistentRegionCapturer,
    rect: Rect,
    stop_flag: Arc<AtomicBool>,
    auto_scroll_flag: Arc<AtomicBool>,
    canvas: Arc<Mutex<ScrollCanvasState>>,
) {
    let mut current_frame = Vec::new();
    let mut last_auto_scroll = Instant::now();
    let mut stagnant_auto_ticks: usize = 0;

    while !stop_flag.load(Ordering::Relaxed) {
        let is_auto = auto_scroll_flag.load(Ordering::Relaxed);
        if is_auto && last_auto_scroll.elapsed() >= Duration::from_millis(320) {
            inject_scroll_down(rect);
            last_auto_scroll = Instant::now();
            // 给网页/客户端平滑滚动留出短暂渲染稳定时间
            thread::sleep(Duration::from_millis(160));
        } else {
            thread::sleep(Duration::from_millis(85));
        }

        if stop_flag.load(Ordering::Relaxed) {
            break;
        }

        if capturer.capture_rgba(&mut current_frame).is_err() {
            continue;
        }

        let mut state = canvas.lock();
        if state.height >= MAX_STITCHED_HEIGHT {
            state.reached_bottom = true;
            auto_scroll_flag.store(false, Ordering::Relaxed);
            continue;
        }

        if current_frame == state.last_frame {
            if is_auto {
                stagnant_auto_ticks += 1;
                if stagnant_auto_ticks >= 4 {
                    state.reached_bottom = true;
                    auto_scroll_flag.store(false, Ordering::Relaxed);
                }
            }
            continue;
        }

        // 检测动态滚动后的纵向像素偏移量 dy（自动屏蔽顶部与底部固定栏）
        let stitch_result = match_and_append_frame(&mut state, &current_frame);
        if stitch_result {
            stagnant_auto_ticks = 0;
        } else if is_auto {
            stagnant_auto_ticks += 1;
            if stagnant_auto_ticks >= 5 {
                state.reached_bottom = true;
                auto_scroll_flag.store(false, Ordering::Relaxed);
            }
        }
    }
}

/// 在两帧之间定位垂直滚动位移 dy 并拼接新增的底部画面
/// NOTE: 先通过逐行差异识别吸顶导航栏与吸底工具栏，再基于动态区域做粗定位 + 精验证匹配，
/// 有效避免固定悬浮条干扰长截图拼接。
fn match_and_append_frame(state: &mut ScrollCanvasState, curr: &[u8]) -> bool {
    let w = state.width;
    let h = state.frame_height;
    let stride = w * 4;

    // 1. 识别顶部与底部静止不变的行（固定顶栏/底栏）
    let mut top_static = 0usize;
    let max_static = h / 3;
    while top_static < max_static && rows_almost_equal(&state.last_frame, curr, top_static, w) {
        top_static += 1;
    }

    let mut bottom_static = 0usize;
    while bottom_static < max_static
        && rows_almost_equal(&state.last_frame, curr, h - 1 - bottom_static, w)
    {
        bottom_static += 1;
    }

    if state.frame_count == 1 {
        state.top_fixed_rows = top_static;
        state.bottom_fixed_rows = bottom_static;
    } else {
        state.top_fixed_rows = state.top_fixed_rows.min(top_static);
        state.bottom_fixed_rows = state.bottom_fixed_rows.min(bottom_static);
    }

    let dyn_top = state.top_fixed_rows;
    let dyn_bottom = h.saturating_sub(state.bottom_fixed_rows);
    if dyn_bottom <= dyn_top + 32 {
        return false;
    }
    let dyn_h = dyn_bottom - dyn_top;

    // 2. 在动态区域底部取一条模板带（高度约为动态区 22%，最多 64px），在当前帧向上搜索匹配
    let band_h = (dyn_h / 4).clamp(20, 64);
    let template_y_in_prev = dyn_bottom - band_h;

    let min_shift = 6usize;
    let max_shift = (dyn_h.saturating_sub(band_h + 4)).min((h * 85) / 100);
    if max_shift <= min_shift {
        return false;
    }

    // 计算行特征以快速筛选候选偏移
    let mut best_dy: Option<usize> = None;
    let mut best_score = f64::MAX;

    // 步长 2 像素粗搜，再在局部 +-2 像素精搜
    let col_step = (w / 48).max(2);
    let mut candidates: Vec<(usize, f64)> = Vec::new();

    let mut dy = min_shift;
    while dy <= max_shift {
        let curr_start_y = template_y_in_prev.saturating_sub(dy);
        if curr_start_y < dyn_top {
            break;
        }
        let err = band_sad_error(
            &state.last_frame,
            template_y_in_prev,
            curr,
            curr_start_y,
            band_h,
            w,
            col_step,
            2,
        );
        candidates.push((dy, err));
        dy += 2;
    }

    candidates.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal));

    for &(cand_dy, _) in candidates.iter().take(4) {
        let start = cand_dy.saturating_sub(2).max(min_shift);
        let end = (cand_dy + 2).min(max_shift);
        for refined_dy in start..=end {
            let curr_start_y = template_y_in_prev.saturating_sub(refined_dy);
            if curr_start_y < dyn_top {
                continue;
            }
            let err = band_sad_error(
                &state.last_frame,
                template_y_in_prev,
                curr,
                curr_start_y,
                band_h,
                w,
                (w / 96).max(1),
                1,
            );
            if err < best_score {
                best_score = err;
                best_dy = Some(refined_dy);
            }
        }
    }

    // 平均每像素 RGB 差异低于阈值（14.0 / 255）才认为可靠匹配
    let matched_dy = match best_dy {
        Some(shift) if best_score < 14.0 => shift,
        _ => return false,
    };

    // 3. 把新增的 matched_dy 行拼接到主图（保留原始固定底栏位置并向后平移覆盖）
    let keep_height = state.height.saturating_sub(state.bottom_fixed_rows);
    let append_src_start = dyn_bottom - matched_dy;
    let new_total_height = keep_height + matched_dy + state.bottom_fixed_rows;

    state.stitched_rgba.truncate(keep_height * stride);

    // 接缝处 4 行线性羽化融合，消除抗锯齿微差
    let feather_rows = 4usize.min(matched_dy).min(keep_height);
    if feather_rows > 0 && append_src_start >= feather_rows {
        let seam_base = (keep_height - feather_rows) * stride;
        let src_seam_base = (append_src_start - feather_rows) * stride;
        for r in 0..feather_rows {
            let alpha = (r + 1) as f32 / (feather_rows + 1) as f32;
            let inv = 1.0 - alpha;
            let d_off = seam_base + r * stride;
            let s_off = src_seam_base + r * stride;
            for i in 0..stride {
                let a = state.stitched_rgba[d_off + i] as f32;
                let b = curr[s_off + i] as f32;
                state.stitched_rgba[d_off + i] = (a * inv + b * alpha).round() as u8;
            }
        }
    }

    // 追加新增内容行 + 当前帧底部固定栏
    let append_slice = &curr[append_src_start * stride..h * stride];
    state.stitched_rgba.extend_from_slice(append_slice);

    state.height = new_total_height;
    state.last_frame.copy_from_slice(curr);
    state.frame_count += 1;
    true
}

fn rows_almost_equal(a: &[u8], b: &[u8], row: usize, width: usize) -> bool {
    let base = row * width * 4;
    let step = (width / 64).max(1);
    let mut diff_sum: u64 = 0;
    let mut samples: u64 = 0;

    let mut x = 0;
    while x < width {
        let i = base + x * 4;
        diff_sum += (a[i].abs_diff(b[i]) as u64)
            + (a[i + 1].abs_diff(b[i + 1]) as u64)
            + (a[i + 2].abs_diff(b[i + 2]) as u64);
        samples += 3;
        x += step;
    }

    samples > 0 && (diff_sum as f64 / samples as f64) < 2.2
}

#[allow(clippy::too_many_arguments)]
fn band_sad_error(
    prev: &[u8],
    prev_y: usize,
    curr: &[u8],
    curr_y: usize,
    band_h: usize,
    width: usize,
    col_step: usize,
    row_step: usize,
) -> f64 {
    let mut total_diff: u64 = 0;
    let mut count: u64 = 0;

    let mut r = 0;
    while r < band_h {
        let p_row = (prev_y + r) * width * 4;
        let c_row = (curr_y + r) * width * 4;
        let mut x = 0;
        while x < width {
            let pi = p_row + x * 4;
            let ci = c_row + x * 4;
            total_diff += (prev[pi].abs_diff(curr[ci]) as u64)
                + (prev[pi + 1].abs_diff(curr[ci + 1]) as u64)
                + (prev[pi + 2].abs_diff(curr[ci + 2]) as u64);
            count += 3;
            x += col_step;
        }
        r += row_step;
    }

    if count == 0 {
        f64::MAX
    } else {
        total_diff as f64 / count as f64
    }
}

/// 向目标选区中心注入向下滚动鼠标滚轮事件
#[cfg(windows)]
fn inject_scroll_down(rect: Rect) {
    let cx = rect.x + rect.width / 2;
    let cy = rect.y + rect.height / 2;
    unsafe {
        let _ = SetCursorPos(cx, cy);
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    // -360 相当于连续向下滚动 3 格（WHEEL_DELTA = 120）
                    mouseData: (-360i32) as u32,
                    dwFlags: MOUSEEVENTF_WHEEL,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        SendInput(&[input], size_of::<INPUT>() as i32);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造带顶部固定栏、底部固定栏及可滚动独特纹理内容的合成帧，验证滚动拼接偏移检测精度
    fn make_synthetic_frame(width: usize, height: usize, scroll_offset: usize) -> Vec<u8> {
        let mut buf = vec![255u8; width * height * 4];
        for y in 0..height {
            for x in 0..width {
                let idx = (y * width + x) * 4;
                if y < 20 {
                    // 顶部固定导航栏
                    buf[idx] = 30;
                    buf[idx + 1] = 40;
                    buf[idx + 2] = 60;
                } else if y >= height - 20 {
                    // 底部固定状态栏
                    buf[idx] = 45;
                    buf[idx + 1] = 55;
                    buf[idx + 2] = 75;
                } else {
                    // 随内容行号唯一变化的伪文本条纹
                    let content_y = y + scroll_offset;
                    let band = (content_y / 12) * 37 + (x / 8) * 13;
                    buf[idx] = ((content_y * 7 + band) % 251) as u8;
                    buf[idx + 1] = ((content_y * 11 + x * 3) % 241) as u8;
                    buf[idx + 2] = ((content_y * 5 + band * 2) % 233) as u8;
                }
            }
        }
        buf
    }

    #[test]
    fn test_match_and_append_frame_with_sticky_bars() {
        let w = 160;
        let h = 240;
        let frame1 = make_synthetic_frame(w, h, 0);
        let frame2 = make_synthetic_frame(w, h, 48);

        let mut state = ScrollCanvasState {
            width: w,
            height: h,
            stitched_rgba: frame1.clone(),
            last_frame: frame1,
            frame_height: h,
            top_fixed_rows: 0,
            bottom_fixed_rows: 0,
            frame_count: 1,
            reached_bottom: false,
        };

        let matched = match_and_append_frame(&mut state, &frame2);
        assert!(matched, "应当成功匹配 48px 纵向滚动位移");
        assert_eq!(state.height, h + 48);
        assert_eq!(state.top_fixed_rows, 20);
        assert_eq!(state.bottom_fixed_rows, 20);
        assert_eq!(state.frame_count, 2);
    }
}

