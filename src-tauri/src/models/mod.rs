use serde::{Deserialize, Serialize};

/// 通用整数矩形区域（单位：物理像素）
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }

    pub fn right(&self) -> i32 {
        self.x + self.width
    }

    pub fn bottom(&self) -> i32 {
        self.y + self.height
    }

    pub fn is_valid(&self) -> bool {
        self.width > 0 && self.height > 0
    }
}

/// 单个显示器拓扑与 DPI 信息
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: usize,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub scale_factor: f64,
    pub is_primary: bool,
}

/// 屏幕探测到的可见窗口/控件边界（坐标相对于截屏原图左上角）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedWindow {
    pub hwnd: isize,
    pub title: String,
    pub class_name: String,
    pub rect: Rect,
    pub z_order: usize,
    pub is_child: bool,
}

/// 单次截屏会话元数据
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSessionMeta {
    pub session_id: String,
    pub width: u32,
    pub height: u32,
    pub virtual_x: i32,
    pub virtual_y: i32,
    pub cursor: Option<(i32, i32)>,
    pub monitors: Vec<MonitorInfo>,
    pub windows: Vec<DetectedWindow>,
    pub timestamp_ms: i64,
}

/// 静态悬浮贴图元数据
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinWindowMeta {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub screen_x: i32,
    pub screen_y: i32,
    pub opacity: f64,
    pub click_through: bool,
    pub created_at: i64,
}

/// 实时动态贴图元数据
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LivePinMeta {
    pub id: String,
    pub source_rect: Rect,
    pub fps: u32,
    pub paused: bool,
    pub opacity: f64,
}

/// 录屏输出格式
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RecordingFormat {
    Gif,
    Mp4,
}

/// 启动区域录屏的配置参数
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingConfig {
    pub rect: Rect,
    pub format: RecordingFormat,
    pub fps: u32,
    pub show_cursor: bool,
    pub output_path: Option<String>,
}

/// 录屏实时状态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    pub recording_id: String,
    pub is_recording: bool,
    pub is_paused: bool,
    pub format: RecordingFormat,
    pub fps: u32,
    pub elapsed_ms: u64,
    pub frame_count: u64,
    pub rect: Rect,
    pub output_path: String,
}

/// OCR 识别的单个词/字符块
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrWord {
    pub text: String,
    pub rect: Rect,
}

/// OCR 识别的行结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub text: String,
    pub words: Vec<OcrWord>,
    pub rect: Rect,
}

/// OCR 与二维码综合识别结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrResult {
    pub full_text: String,
    pub lines: Vec<OcrLine>,
    pub qr_codes: Vec<String>,
    pub language: String,
}

/// 滚动长截图会话状态
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrollSessionStatus {
    pub session_id: String,
    pub is_running: bool,
    pub auto_scroll: bool,
    pub rect: Rect,
    pub stitched_width: u32,
    pub stitched_height: u32,
    pub frame_count: usize,
    pub reached_bottom: bool,
}

/// 贴图双击行为偏好
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PinDoubleClickAction {
    Thumbnail,
    Close,
    CopyAndClose,
}

/// 应用持久化配置
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub capture_shortcut: String,
    pub pin_clipboard_shortcut: String,
    pub toggle_pins_shortcut: String,
    pub restore_pin_shortcut: String,
    pub default_save_dir: String,
    pub image_format: String,
    pub jpeg_quality: u8,
    pub auto_copy_on_double_click: bool,
    pub pin_double_click_action: PinDoubleClickAction,
    pub recording_fps: u32,
    pub recording_format: RecordingFormat,
    pub live_pin_fps: u32,
    pub launch_at_startup: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        let default_dir = dirs::picture_dir()
            .unwrap_or_else(|| std::env::temp_dir())
            .join("SnapPin")
            .to_string_lossy()
            .to_string();

        Self {
            capture_shortcut: "Alt+A".to_string(),
            pin_clipboard_shortcut: "F3".to_string(),
            toggle_pins_shortcut: "Shift+F3".to_string(),
            restore_pin_shortcut: "Ctrl+Shift+F3".to_string(),
            default_save_dir: default_dir,
            image_format: "png".to_string(),
            jpeg_quality: 92,
            auto_copy_on_double_click: true,
            pin_double_click_action: PinDoubleClickAction::Thumbnail,
            recording_fps: 24,
            recording_format: RecordingFormat::Gif,
            live_pin_fps: 30,
            launch_at_startup: false,
        }
    }
}
