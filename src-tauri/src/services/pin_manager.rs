use crate::models::{LivePinMeta, PinWindowMeta, Rect};
use crate::services::screen_capture::PersistentRegionCapturer;
use parking_lot::Mutex;
use std::collections::{HashMap, VecDeque};

/// 单个静态贴图的内存存储条目
pub struct StaticPinEntry {
    pub meta: PinWindowMeta,
    pub png_bytes: Vec<u8>,
}

/// 实时动态贴图运行时会话（持有复用式高速区域采集器）
pub struct LivePinEntry {
    pub meta: LivePinMeta,
    pub capturer: Mutex<PersistentRegionCapturer>,
}

/// 统一管理所有静态贴图、已关闭贴图历史栈及实时动态贴图
pub struct PinManager {
    pub active_pins: HashMap<String, StaticPinEntry>,
    pub closed_history: VecDeque<StaticPinEntry>,
    pub pins_hidden: bool,
    pub live_pins: HashMap<String, LivePinEntry>,
}

const MAX_PIN_HISTORY: usize = 15;

impl PinManager {
    pub fn new() -> Self {
        Self {
            active_pins: HashMap::new(),
            closed_history: VecDeque::with_capacity(MAX_PIN_HISTORY),
            pins_hidden: false,
            live_pins: HashMap::new(),
        }
    }

    /// 注册新的静态贴图
    pub fn insert_static_pin(&mut self, meta: PinWindowMeta, png_bytes: Vec<u8>) {
        let id = meta.id.clone();
        self.active_pins.insert(id, StaticPinEntry { meta, png_bytes });
    }

    /// 更新现有静态贴图的图像内容（例如在贴图上二次涂鸦或翻转后保存）
    pub fn update_static_pin_image(
        &mut self,
        id: &str,
        width: u32,
        height: u32,
        png_bytes: Vec<u8>,
    ) -> Result<PinWindowMeta, String> {
        let entry = self
            .active_pins
            .get_mut(id)
            .ok_or_else(|| format!("Static pin {id} not found"))?;
        entry.meta.width = width;
        entry.meta.height = height;
        entry.png_bytes = png_bytes;
        Ok(entry.meta.clone())
    }

    /// 关闭贴图并将其压入历史记录栈，支持快捷键恢复
    pub fn archive_static_pin(&mut self, id: &str) {
        if let Some(entry) = self.active_pins.remove(id) {
            if self.closed_history.len() >= MAX_PIN_HISTORY {
                self.closed_history.pop_front();
            }
            self.closed_history.push_back(entry);
        }
    }

    /// 弹出最近关闭的一张贴图用于恢复
    pub fn pop_last_closed_pin(&mut self) -> Option<StaticPinEntry> {
        self.closed_history.pop_back()
    }

    /// 创建实时动态贴图会话
    pub fn create_live_pin(&mut self, id: String, source_rect: Rect, fps: u32) -> Result<LivePinMeta, String> {
        let capturer = PersistentRegionCapturer::new(source_rect)?;
        let meta = LivePinMeta {
            id: id.clone(),
            source_rect,
            fps: fps.clamp(10, 60),
            paused: false,
            opacity: 1.0,
        };
        self.live_pins.insert(
            id,
            LivePinEntry {
                meta: meta.clone(),
                capturer: Mutex::new(capturer),
            },
        );
        Ok(meta)
    }

    /// 采集实时动态贴图的最新一帧 RGBA 字节流
    pub fn capture_live_frame(&self, id: &str) -> Result<Vec<u8>, String> {
        let entry = self
            .live_pins
            .get(id)
            .ok_or_else(|| format!("Live pin {id} not found"))?;
        let mut buf = Vec::new();
        let capturer = entry.capturer.lock();
        capturer.capture_rgba(&mut buf)?;
        Ok(buf)
    }

    /// 切换实时动态贴图暂停/继续状态
    pub fn toggle_live_pause(&mut self, id: &str) -> Result<bool, String> {
        let entry = self
            .live_pins
            .get_mut(id)
            .ok_or_else(|| format!("Live pin {id} not found"))?;
        entry.meta.paused = !entry.meta.paused;
        Ok(entry.meta.paused)
    }

    /// 销毁实时动态贴图
    pub fn remove_live_pin(&mut self, id: &str) {
        self.live_pins.remove(id);
    }
}
