use crate::models::{AppSettings, CaptureSessionMeta};
use crate::services::{
    pin_manager::PinManager, recorder_service::RecorderService,
    screen_capture::CapturedFrame, scroll_stitcher::ScrollStitcherService, settings_service,
};
use parking_lot::RwLock;
use std::sync::atomic::AtomicBool;

/// 截屏会话运行时缓存
pub struct CaptureCache {
    pub meta: CaptureSessionMeta,
    pub frame: CapturedFrame,
}

/// 全局应用共享状态（通过 Tauri State 注入各命令层）
pub struct AppState {
    pub current_capture: RwLock<Option<CaptureCache>>,
    /// 防止连按快捷键导致并发重入截屏采集
    pub is_capturing: AtomicBool,
    pub pin_manager: RwLock<PinManager>,
    pub recorder: RecorderService,
    pub scroll_stitcher: ScrollStitcherService,
    pub settings: RwLock<AppSettings>,
    /// 仅当用户通过托盘点击“退出”时置为 true，避免关闭子窗口导致常驻托盘退出
    pub allow_exit: AtomicBool,
}

impl AppState {
    pub fn new() -> Self {
        let settings = settings_service::load_settings();
        Self {
            current_capture: RwLock::new(None),
            is_capturing: AtomicBool::new(false),
            pin_manager: RwLock::new(PinManager::new()),
            recorder: RecorderService::new(),
            scroll_stitcher: ScrollStitcherService::new(),
            settings: RwLock::new(settings),
            allow_exit: AtomicBool::new(false),
        }
    }
}
