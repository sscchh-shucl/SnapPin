use crate::models::{RecordingConfig, RecordingFormat, RecordingStatus};
use crate::services::screen_capture::{
    draw_cursor_marker_rgba, get_cursor_screen_pos, PersistentRegionCapturer,
};
use chrono::Local;
use parking_lot::Mutex;
use std::fs::{self, File};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows::{
    core::PCWSTR,
    Win32::Media::MediaFoundation::{
        MFCreateMediaType, MFCreateMemoryBuffer, MFCreateSample, MFCreateSinkWriterFromURL,
        MFShutdown, MFStartup, MFVideoFormat_H264, MFVideoFormat_RGB32, MFMediaType_Video,
        MFVideoInterlace_Progressive, MFSTARTUP_NOSOCKET, MF_MT_AVG_BITRATE,
        MF_MT_DEFAULT_STRIDE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE,
        MF_MT_MAJOR_TYPE, MF_MT_PIXEL_ASPECT_RATIO, MF_MT_SUBTYPE, MF_VERSION,
    },
    Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED},
};

struct RawRecordedFrame {
    rgba: Vec<u8>,
    duration_ms: u32,
}

/// 正在进行的区域录屏会话句柄
pub struct ActiveRecording {
    pub id: String,
    pub config: RecordingConfig,
    pub output_path: String,
    pub stop_flag: Arc<AtomicBool>,
    pub cancel_flag: Arc<AtomicBool>,
    pub pause_flag: Arc<AtomicBool>,
    pub elapsed_ms: Arc<AtomicU64>,
    pub frame_count: Arc<AtomicU64>,
    pub worker: Option<JoinHandle<Result<String, String>>>,
}

/// 录屏服务：管理全局单一区域录制会话（支持 GIF 纯 Rust 量化编码与 Windows 原生 Media Foundation H.264 MP4）
pub struct RecorderService {
    active: Mutex<Option<ActiveRecording>>,
}

impl RecorderService {
    pub fn new() -> Self {
        Self {
            active: Mutex::new(None),
        }
    }

    /// 启动新的区域录屏线程
    pub fn start(&self, mut config: RecordingConfig, default_dir: &str) -> Result<RecordingStatus, String> {
        let mut guard = self.active.lock();
        if guard.is_some() {
            return Err("当前已有正在进行的录屏任务，请先停止后再开始新录制".to_string());
        }

        if !config.rect.is_valid() {
            return Err("录屏区域宽高必须大于 0".to_string());
        }

        // H.264 硬件编码器要求宽高为偶数，自动做 2 像素对齐
        if config.format == RecordingFormat::Mp4 {
            config.rect.width = (config.rect.width & !1).max(2);
            config.rect.height = (config.rect.height & !1).max(2);
        }

        let fps = config.fps.clamp(5, 60);
        config.fps = fps;

        let output_path = resolve_output_path(&config, default_dir)?;
        let id = uuid::Uuid::new_v4().to_string();

        let stop_flag = Arc::new(AtomicBool::new(false));
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let pause_flag = Arc::new(AtomicBool::new(false));
        let elapsed_ms = Arc::new(AtomicU64::new(0));
        let frame_count = Arc::new(AtomicU64::new(0));

        let status = RecordingStatus {
            recording_id: id.clone(),
            is_recording: true,
            is_paused: false,
            format: config.format,
            fps,
            elapsed_ms: 0,
            frame_count: 0,
            rect: config.rect,
            output_path: output_path.clone(),
        };

        let worker_cfg = config.clone();
        let worker_out = output_path.clone();
        let stop_c = Arc::clone(&stop_flag);
        let cancel_c = Arc::clone(&cancel_flag);
        let pause_c = Arc::clone(&pause_flag);
        let elapsed_c = Arc::clone(&elapsed_ms);
        let frames_c = Arc::clone(&frame_count);

        let worker = thread::spawn(move || {
            run_recording_loop(
                worker_cfg,
                worker_out,
                stop_c,
                cancel_c,
                pause_c,
                elapsed_c,
                frames_c,
            )
        });

        *guard = Some(ActiveRecording {
            id,
            config,
            output_path,
            stop_flag,
            cancel_flag,
            pause_flag,
            elapsed_ms,
            frame_count,
            worker: Some(worker),
        });

        Ok(status)
    }

    pub fn set_paused(&self, paused: bool) -> Result<RecordingStatus, String> {
        let guard = self.active.lock();
        let rec = guard
            .as_ref()
            .ok_or_else(|| "当前没有活动录屏".to_string())?;
        rec.pause_flag.store(paused, Ordering::Relaxed);
        Ok(self.build_status(rec))
    }

    pub fn status(&self) -> Option<RecordingStatus> {
        let guard = self.active.lock();
        guard.as_ref().map(|rec| self.build_status(rec))
    }

    /// 停止录屏并等待编码文件落盘完成，返回最终输出文件路径
    pub fn stop(&self) -> Result<String, String> {
        let mut rec = {
            let mut guard = self.active.lock();
            guard
                .take()
                .ok_or_else(|| "当前没有正在进行的录屏".to_string())?
        };
        rec.stop_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = rec.worker.take() {
            handle
                .join()
                .map_err(|_| "录屏编码线程异常中止".to_string())?
        } else {
            Ok(rec.output_path)
        }
    }

    /// 取消录屏并丢弃录制缓冲
    pub fn cancel(&self) -> Result<(), String> {
        let mut rec = {
            let mut guard = self.active.lock();
            guard.take()
        };
        if let Some(ref mut r) = rec {
            r.cancel_flag.store(true, Ordering::SeqCst);
            r.stop_flag.store(true, Ordering::SeqCst);
            if let Some(handle) = r.worker.take() {
                let _ = handle.join();
            }
            let _ = fs::remove_file(&r.output_path);
        }
        Ok(())
    }

    fn build_status(&self, rec: &ActiveRecording) -> RecordingStatus {
        RecordingStatus {
            recording_id: rec.id.clone(),
            is_recording: !rec.stop_flag.load(Ordering::Relaxed),
            is_paused: rec.pause_flag.load(Ordering::Relaxed),
            format: rec.config.format,
            fps: rec.config.fps,
            elapsed_ms: rec.elapsed_ms.load(Ordering::Relaxed),
            frame_count: rec.frame_count.load(Ordering::Relaxed),
            rect: rec.config.rect,
            output_path: rec.output_path.clone(),
        }
    }
}

fn resolve_output_path(config: &RecordingConfig, default_dir: &str) -> Result<String, String> {
    if let Some(ref custom) = config.output_path {
        if !custom.trim().is_empty() {
            let p = PathBuf::from(custom);
            if let Some(parent) = p.parent() {
                let _ = fs::create_dir_all(parent);
            }
            return Ok(custom.clone());
        }
    }

    let dir = if default_dir.trim().is_empty() {
        dirs::video_dir().unwrap_or_else(std::env::temp_dir)
    } else {
        PathBuf::from(default_dir)
    };
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建录屏输出目录: {e}"))?;

    let ext = match config.format {
        RecordingFormat::Gif => "gif",
        RecordingFormat::Mp4 => "mp4",
    };
    let filename = format!("SnapPin_Rec_{}.{}", Local::now().format("%Y%m%d_%H%M%S"), ext);
    Ok(dir.join(filename).to_string_lossy().to_string())
}

fn run_recording_loop(
    config: RecordingConfig,
    output_path: String,
    stop_flag: Arc<AtomicBool>,
    cancel_flag: Arc<AtomicBool>,
    pause_flag: Arc<AtomicBool>,
    elapsed_ms: Arc<AtomicU64>,
    frame_count: Arc<AtomicU64>,
) -> Result<String, String> {
    let capturer = PersistentRegionCapturer::new(config.rect)?;
    let frame_interval = Duration::from_micros(1_000_000 / (config.fps as u64));
    let width = config.rect.width as u32;
    let height = config.rect.height as u32;

    match config.format {
        RecordingFormat::Gif => record_gif_loop(
            &capturer,
            &config,
            &output_path,
            width,
            height,
            frame_interval,
            stop_flag,
            cancel_flag,
            pause_flag,
            elapsed_ms,
            frame_count,
        ),
        RecordingFormat::Mp4 => record_mp4_loop(
            &capturer,
            &config,
            &output_path,
            width,
            height,
            frame_interval,
            stop_flag,
            cancel_flag,
            pause_flag,
            elapsed_ms,
            frame_count,
        ),
    }
}

/// 录制并编码优化体积的 GIF（自动合并静止重复帧）
#[allow(clippy::too_many_arguments)]
fn record_gif_loop(
    capturer: &PersistentRegionCapturer,
    config: &RecordingConfig,
    output_path: &str,
    width: u32,
    height: u32,
    frame_interval: Duration,
    stop_flag: Arc<AtomicBool>,
    cancel_flag: Arc<AtomicBool>,
    pause_flag: Arc<AtomicBool>,
    elapsed_ms: Arc<AtomicU64>,
    frame_count: Arc<AtomicU64>,
) -> Result<String, String> {
    let mut frames: Vec<RawRecordedFrame> = Vec::new();
    let mut active_elapsed: u64 = 0;
    let mut last_tick = Instant::now();
    let step_ms = (1000 / config.fps).max(15);

    while !stop_flag.load(Ordering::Relaxed) {
        let iter_start = Instant::now();
        if pause_flag.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(40));
            last_tick = Instant::now();
            continue;
        }

        let mut rgba = Vec::new();
        if capturer.capture_rgba(&mut rgba).is_ok() {
            if config.show_cursor {
                if let Some((cx, cy)) = get_cursor_screen_pos() {
                    draw_cursor_marker_rgba(
                        &mut rgba,
                        width,
                        height,
                        cx - config.rect.x,
                        cy - config.rect.y,
                    );
                }
            }

            let delta_ms = last_tick.elapsed().as_millis().clamp(step_ms as u128, 250) as u32;
            last_tick = Instant::now();
            active_elapsed += delta_ms as u64;
            elapsed_ms.store(active_elapsed, Ordering::Relaxed);

            // 若与上一帧内容一致，合并延长上一帧停留时长以显著减小 GIF 体积
            let is_duplicate = frames
                .last()
                .map(|prev| prev.rgba == rgba && prev.duration_ms < 2000)
                .unwrap_or(false);

            if is_duplicate {
                if let Some(last) = frames.last_mut() {
                    last.duration_ms = last.duration_ms.saturating_add(delta_ms);
                }
            } else {
                frames.push(RawRecordedFrame {
                    rgba,
                    duration_ms: delta_ms,
                });
                frame_count.fetch_add(1, Ordering::Relaxed);
            }
        }

        let spent = iter_start.elapsed();
        if spent < frame_interval {
            thread::sleep(frame_interval - spent);
        }
    }

    if cancel_flag.load(Ordering::Relaxed) || frames.is_empty() {
        return Err("录屏已取消或未采集到有效画面".to_string());
    }

    let file = File::create(output_path).map_err(|e| format!("无法创建 GIF 文件: {e}"))?;
    let mut encoder = gif::Encoder::new(file, width as u16, height as u16, &[])
        .map_err(|e| format!("初始化 GIF 编码器失败: {e}"))?;
    encoder
        .set_repeat(gif::Repeat::Infinite)
        .map_err(|e| format!("设置 GIF 循环属性失败: {e}"))?;

    for mut recorded in frames {
        // speed=10 在色彩还原与编码速度间取得平衡，适合桌面文字和 UI 录屏
        let mut gif_frame = gif::Frame::from_rgba_speed(width as u16, height as u16, &mut recorded.rgba, 10);
        // GIF delay 单位为 10ms（百分之一秒）
        gif_frame.delay = ((recorded.duration_ms + 5) / 10).max(2) as u16;
        encoder
            .write_frame(&gif_frame)
            .map_err(|e| format!("写入 GIF 帧失败: {e}"))?;
    }

    Ok(output_path.to_string())
}

/// 使用 Windows 原生 Media Foundation 硬件/系统管线实时编码 H.264 MP4（零外置 ffmpeg 体积）
#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn record_mp4_loop(
    capturer: &PersistentRegionCapturer,
    config: &RecordingConfig,
    output_path: &str,
    width: u32,
    height: u32,
    frame_interval: Duration,
    stop_flag: Arc<AtomicBool>,
    cancel_flag: Arc<AtomicBool>,
    pause_flag: Arc<AtomicBool>,
    elapsed_ms: Arc<AtomicU64>,
    frame_count: Arc<AtomicU64>,
) -> Result<String, String> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET)
            .map_err(|e| format!("MFStartup 初始化失败: {e}"))?;
    }

    let res = record_mp4_inner(
        capturer,
        config,
        output_path,
        width,
        height,
        frame_interval,
        stop_flag,
        cancel_flag,
        pause_flag,
        elapsed_ms,
        frame_count,
    );

    unsafe {
        let _ = MFShutdown();
        CoUninitialize();
    }

    res
}

#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
fn record_mp4_inner(
    capturer: &PersistentRegionCapturer,
    config: &RecordingConfig,
    output_path: &str,
    width: u32,
    height: u32,
    frame_interval: Duration,
    stop_flag: Arc<AtomicBool>,
    cancel_flag: Arc<AtomicBool>,
    pause_flag: Arc<AtomicBool>,
    elapsed_ms: Arc<AtomicU64>,
    frame_count: Arc<AtomicU64>,
) -> Result<String, String> {
    let wide_path: Vec<u16> = output_path.encode_utf16().chain(std::iter::once(0)).collect();
    let fps = config.fps;
    let frame_size_packed = ((width as u64) << 32) | (height as u64);
    let frame_rate_packed = ((fps as u64) << 32) | 1u64;
    let par_packed = (1u64 << 32) | 1u64;
    let bitrate = ((width as u64 * height as u64 * fps as u64) / 8)
        .clamp(2_000_000, 18_000_000) as u32;

    unsafe {
        let writer = MFCreateSinkWriterFromURL(PCWSTR(wide_path.as_ptr()), None, None)
            .map_err(|e| format!("创建 Media Foundation SinkWriter 失败: {e}"))?;

        let out_type = MFCreateMediaType().map_err(|e| format!("创建输出 MediaType 失败: {e}"))?;
        out_type
            .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
            .map_err(|e| format!("设置输出主类型失败: {e}"))?;
        out_type
            .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)
            .map_err(|e| format!("设置 H.264 子类型失败: {e}"))?;
        out_type
            .SetUINT32(&MF_MT_AVG_BITRATE, bitrate)
            .map_err(|e| format!("设置码率失败: {e}"))?;
        out_type
            .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
            .map_err(|e| format!("设置逐行扫描失败: {e}"))?;
        out_type
            .SetUINT64(&MF_MT_FRAME_SIZE, frame_size_packed)
            .map_err(|e| format!("设置输出分辨率失败: {e}"))?;
        out_type
            .SetUINT64(&MF_MT_FRAME_RATE, frame_rate_packed)
            .map_err(|e| format!("设置输出帧率失败: {e}"))?;
        out_type
            .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, par_packed)
            .map_err(|e| format!("设置像素纵横比失败: {e}"))?;

        let stream_index = writer
            .AddStream(&out_type)
            .map_err(|e| format!("添加 H.264 视频流失败: {e}"))?;

        let in_type = MFCreateMediaType().map_err(|e| format!("创建输入 MediaType 失败: {e}"))?;
        in_type
            .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
            .map_err(|e| format!("设置输入主类型失败: {e}"))?;
        in_type
            .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)
            .map_err(|e| format!("设置输入 RGB32 子类型失败: {e}"))?;
        in_type
            .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
            .map_err(|e| format!("设置输入逐行模式失败: {e}"))?;
        in_type
            .SetUINT64(&MF_MT_FRAME_SIZE, frame_size_packed)
            .map_err(|e| format!("设置输入分辨率失败: {e}"))?;
        in_type
            .SetUINT64(&MF_MT_FRAME_RATE, frame_rate_packed)
            .map_err(|e| format!("设置输入帧率失败: {e}"))?;
        in_type
            .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, par_packed)
            .map_err(|e| format!("设置输入像素比失败: {e}"))?;
        in_type
            .SetUINT32(&MF_MT_DEFAULT_STRIDE, width * 4)
            .map_err(|e| format!("设置行步幅失败: {e}"))?;

        writer
            .SetInputMediaType(stream_index, &in_type, None)
            .map_err(|e| format!("绑定输入流格式失败: {e}"))?;

        writer
            .BeginWriting()
            .map_err(|e| format!("启动 MP4 写入管线失败: {e}"))?;

        let stride = (width as usize) * 4;
        let frame_bytes = stride * (height as usize);
        let frame_duration_100ns = 10_000_000i64 / (fps as i64);
        let mut pts_100ns: i64 = 0;
        let mut raw_rgba = Vec::with_capacity(frame_bytes);

        while !stop_flag.load(Ordering::Relaxed) {
            let iter_start = Instant::now();
            if pause_flag.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(40));
                continue;
            }

            if capturer.capture_rgba(&mut raw_rgba).is_ok() {
                if config.show_cursor {
                    if let Some((cx, cy)) = get_cursor_screen_pos() {
                        draw_cursor_marker_rgba(
                            &mut raw_rgba,
                            width,
                            height,
                            cx - config.rect.x,
                            cy - config.rect.y,
                        );
                    }
                }

                let media_buf = MFCreateMemoryBuffer(frame_bytes as u32)
                    .map_err(|e| format!("分配媒体缓冲区失败: {e}"))?;
                let mut dst_ptr: *mut u8 = std::ptr::null_mut();
                media_buf
                    .Lock(&mut dst_ptr, None, None)
                    .map_err(|e| format!("锁定媒体缓冲区失败: {e}"))?;

                // MFVideoFormat_RGB32 默认采用 Bottom-Up BGRA 内存布局，写入时翻转行并转 BGRA
                let dst_slice = std::slice::from_raw_parts_mut(dst_ptr, frame_bytes);
                for y in 0..(height as usize) {
                    let src_row = ((height as usize) - 1 - y) * stride;
                    let dst_row = y * stride;
                    for x in 0..(width as usize) {
                        let s = src_row + x * 4;
                        let d = dst_row + x * 4;
                        dst_slice[d] = raw_rgba[s + 2];
                        dst_slice[d + 1] = raw_rgba[s + 1];
                        dst_slice[d + 2] = raw_rgba[s];
                        dst_slice[d + 3] = 255;
                    }
                }

                let _ = media_buf.Unlock();
                let _ = media_buf.SetCurrentLength(frame_bytes as u32);

                let sample = MFCreateSample().map_err(|e| format!("创建视频 Sample 失败: {e}"))?;
                let _ = sample.AddBuffer(&media_buf);
                let _ = sample.SetSampleTime(pts_100ns);
                let _ = sample.SetSampleDuration(frame_duration_100ns);

                writer
                    .WriteSample(stream_index, &sample)
                    .map_err(|e| format!("写入 H.264 帧失败: {e}"))?;

                pts_100ns += frame_duration_100ns;
                let count = frame_count.fetch_add(1, Ordering::Relaxed) + 1;
                let active_elapsed_ms = (count * 1000) / (fps as u64);
                elapsed_ms.store(active_elapsed_ms, Ordering::Relaxed);
            }

            let spent = iter_start.elapsed();
            if spent < frame_interval {
                thread::sleep(frame_interval - spent);
            }
        }

        if cancel_flag.load(Ordering::Relaxed) {
            return Err("录屏已取消".to_string());
        }

        writer
            .Finalize()
            .map_err(|e| format!("封装 MP4 文件失败: {e}"))?;
    }

    Ok(output_path.to_string())
}
