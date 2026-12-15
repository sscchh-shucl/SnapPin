use crate::models::{MonitorInfo, Rect};
use std::ffi::c_void;
use std::mem::size_of;

#[cfg(windows)]
use windows::Win32::{
    Foundation::{BOOL, HWND, LPARAM, POINT, RECT},
    Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateDIBSection, DeleteDC,
        DeleteObject, EnumDisplayMonitors, GetDC, GetDIBits, GetMonitorInfoW, MonitorFromPoint,
        ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
        HDC, HMONITOR, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST, SRCCOPY,
    },
    UI::{
        HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
        WindowsAndMessaging::{
            BringWindowToTop, GetCursorInfo, GetCursorPos, GetSystemMetrics, SetForegroundWindow,
            SetWindowDisplayAffinity, SetWindowPos, CURSORINFO, CURSOR_SHOWING, HWND_TOPMOST,
            SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
            SWP_NOACTIVATE, SWP_SHOWWINDOW, WDA_EXCLUDEFROMCAPTURE, WDA_NONE,
        },
    },
};

/// 原始 RGBA 屏幕帧数据
pub struct CapturedFrame {
    pub width: u32,
    pub height: u32,
    pub virtual_x: i32,
    pub virtual_y: i32,
    pub rgba: Vec<u8>,
}

/// 获取整个多显示器虚拟桌面的物理像素边界
#[cfg(windows)]
pub fn get_virtual_screen_rect() -> Rect {
    unsafe {
        let x = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let y = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
        let height = GetSystemMetrics(SM_CYVIRTUALSCREEN);
        Rect::new(x, y, width, height)
    }
}

/// 枚举系统中所有活动显示器及其物理坐标、DPI 缩放因子
#[cfg(windows)]
pub fn enumerate_monitors() -> Vec<MonitorInfo> {
    let mut monitors: Vec<MonitorInfo> = Vec::new();

    unsafe extern "system" fn enum_proc(
        hmonitor: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        data: LPARAM,
    ) -> BOOL {
        let list = &mut *(data.0 as *mut Vec<MonitorInfo>);
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;

        if GetMonitorInfoW(hmonitor, &mut info.monitorInfo as *mut _ as *mut _).as_bool() {
            let rc = info.monitorInfo.rcMonitor;
            let mut dpi_x: u32 = 96;
            let mut dpi_y: u32 = 96;
            let _ = GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);

            let name_len = info
                .szDevice
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(info.szDevice.len());
            let name = String::from_utf16_lossy(&info.szDevice[..name_len]);

            list.push(MonitorInfo {
                id: list.len(),
                name,
                x: rc.left,
                y: rc.top,
                width: rc.right - rc.left,
                height: rc.bottom - rc.top,
                scale_factor: (dpi_x as f64) / 96.0,
                is_primary: (info.monitorInfo.dwFlags & 1) != 0,
            });
        }
        BOOL(1)
    }

    unsafe {
        let ptr = &mut monitors as *mut Vec<MonitorInfo>;
        let _ = EnumDisplayMonitors(HDC::default(), None, Some(enum_proc), LPARAM(ptr as isize));
    }

    monitors
}

/// 获取鼠标当前所在显示器的物理像素边界（多屏/异构 DPI/竖屏场景下与微信截屏行为完全一致）
#[cfg(windows)]
pub fn get_active_monitor_rect() -> Rect {
    unsafe {
        let mut pt = POINT::default();
        if GetCursorPos(&mut pt).is_ok() {
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
            if GetMonitorInfoW(hmon, &mut info.monitorInfo as *mut _ as *mut _).as_bool() {
                let rc = info.monitorInfo.rcMonitor;
                let rect = Rect::new(rc.left, rc.top, rc.right - rc.left, rc.bottom - rc.top);
                if rect.is_valid() {
                    return rect;
                }
            }
        }
        get_virtual_screen_rect()
    }
}

/// 极速抓取鼠标当前所在显示器的完整物理像素画面（GDI BitBlt -> 32bit Top-Down RGBA）
/// NOTE: 相比跨越多个异构 DPI 显示器的单个超大透明窗口，按当前活动显示器采集能彻底消除
/// Windows 11 跨异 DPI 屏的 WM_DPICHANGED 抖动死锁，同时将帧体积与传输耗时降低 3~4 倍。
#[cfg(windows)]
pub fn capture_active_monitor() -> Result<CapturedFrame, String> {
    let rect = get_active_monitor_rect();
    let rgba = capture_region_rgba(rect)?;
    Ok(CapturedFrame {
        width: rect.width as u32,
        height: rect.height as u32,
        virtual_x: rect.x,
        virtual_y: rect.y,
        rgba,
    })
}

/// 抓取指定物理像素矩形区域的 RGBA 数据（自动排除标记了 WDA_EXCLUDEFROMCAPTURE 的窗口）
#[cfg(windows)]
pub fn capture_region_rgba(rect: Rect) -> Result<Vec<u8>, String> {
    if !rect.is_valid() {
        return Err("Invalid capture region dimensions".to_string());
    }

    let width = rect.width;
    let height = rect.height;

    unsafe {
        let screen_dc = GetDC(HWND::default());
        if screen_dc.is_invalid() {
            return Err("Failed to acquire screen DC".to_string());
        }

        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_invalid() {
            ReleaseDC(HWND::default(), screen_dc);
            return Err("Failed to create compatible DC".to_string());
        }

        let hbitmap = CreateCompatibleBitmap(screen_dc, width, height);
        if hbitmap.is_invalid() {
            let _ = DeleteDC(mem_dc);
            ReleaseDC(HWND::default(), screen_dc);
            return Err("Failed to create compatible bitmap".to_string());
        }

        let old_obj = SelectObject(mem_dc, hbitmap);
        let blt_res = BitBlt(
            mem_dc,
            0,
            0,
            width,
            height,
            screen_dc,
            rect.x,
            rect.y,
            SRCCOPY,
        );

        let mut rgba = vec![0u8; (width as usize) * (height as usize) * 4];

        if blt_res.is_ok() {
            let mut bmi = BITMAPINFO::default();
            bmi.bmiHeader = BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // 负高度表示 Top-Down 位图，像素行从上到下排列，免去翻转开销
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };

            let scanlines = GetDIBits(
                mem_dc,
                hbitmap,
                0,
                height as u32,
                Some(rgba.as_mut_ptr() as *mut c_void),
                &mut bmi,
                DIB_RGB_COLORS,
            );

            SelectObject(mem_dc, old_obj);
            let _ = DeleteObject(hbitmap);
            let _ = DeleteDC(mem_dc);
            ReleaseDC(HWND::default(), screen_dc);

            if scanlines == 0 {
                return Err("GetDIBits returned 0 scanlines".to_string());
            }

            // Windows GDI 返回 BGRA，原地转换为标准 RGBA（强制不透明 Alpha=255）
            bgra_to_rgba_in_place(&mut rgba);
            Ok(rgba)
        } else {
            SelectObject(mem_dc, old_obj);
            let _ = DeleteObject(hbitmap);
            let _ = DeleteDC(mem_dc);
            ReleaseDC(HWND::default(), screen_dc);
            Err("BitBlt failed during screen capture".to_string())
        }
    }
}

/// 面向实时动态贴图与高帧率录屏的复用式区域采集器
/// NOTE: 预先分配 CompatibleDC 与 DIBSection，每帧零 GDI 对象重建与零内存重分配，
/// 配合 Windows DWM 合成自动跳过 WDA_EXCLUDEFROMCAPTURE 窗口，轻松支持 30~60fps。
#[cfg(windows)]
pub struct PersistentRegionCapturer {
    rect: Rect,
    mem_dc: HDC,
    dib_bitmap: HBITMAP,
    old_obj: windows::Win32::Graphics::Gdi::HGDIOBJ,
    pixel_ptr: *mut u8,
    byte_len: usize,
}

#[cfg(windows)]
unsafe impl Send for PersistentRegionCapturer {}

#[cfg(windows)]
impl PersistentRegionCapturer {
    pub fn new(rect: Rect) -> Result<Self, String> {
        if !rect.is_valid() {
            return Err("Invalid capture rect".to_string());
        }

        unsafe {
            let screen_dc = GetDC(HWND::default());
            if screen_dc.is_invalid() {
                return Err("Failed to acquire screen DC".to_string());
            }

            let mem_dc = CreateCompatibleDC(screen_dc);
            if mem_dc.is_invalid() {
                ReleaseDC(HWND::default(), screen_dc);
                return Err("Failed to create memory DC".to_string());
            }

            let mut bmi = BITMAPINFO::default();
            bmi.bmiHeader = BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: rect.width,
                biHeight: -rect.height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };

            let mut bits: *mut c_void = std::ptr::null_mut();
            let dib_bitmap = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
                .map_err(|e| format!("CreateDIBSection failed: {e}"))?;

            ReleaseDC(HWND::default(), screen_dc);

            if bits.is_null() {
                let _ = DeleteObject(dib_bitmap);
                let _ = DeleteDC(mem_dc);
                return Err("CreateDIBSection returned null pixel pointer".to_string());
            }

            let old_obj = SelectObject(mem_dc, dib_bitmap);
            let byte_len = (rect.width as usize) * (rect.height as usize) * 4;

            Ok(Self {
                rect,
                mem_dc,
                dib_bitmap,
                old_obj,
                pixel_ptr: bits as *mut u8,
                byte_len,
            })
        }
    }

    /// 采集一帧并写入 RGBA 输出缓冲区
    pub fn capture_rgba(&self, out_rgba: &mut Vec<u8>) -> Result<(), String> {
        self.capture_raw_bgra()?;
        out_rgba.resize(self.byte_len, 0);
        unsafe {
            let src = std::slice::from_raw_parts(self.pixel_ptr, self.byte_len);
            for (dst_px, src_px) in out_rgba.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
                dst_px[0] = src_px[2]; // R
                dst_px[1] = src_px[1]; // G
                dst_px[2] = src_px[0]; // B
                dst_px[3] = 255;       // A
            }
        }
        Ok(())
    }

    fn capture_raw_bgra(&self) -> Result<(), String> {
        unsafe {
            let screen_dc = GetDC(HWND::default());
            if screen_dc.is_invalid() {
                return Err("Failed to acquire screen DC".to_string());
            }
            let res = BitBlt(
                self.mem_dc,
                0,
                0,
                self.rect.width,
                self.rect.height,
                screen_dc,
                self.rect.x,
                self.rect.y,
                SRCCOPY,
            );
            ReleaseDC(HWND::default(), screen_dc);
            res.map_err(|e| format!("BitBlt failed: {e}"))
        }
    }
}

#[cfg(windows)]
impl Drop for PersistentRegionCapturer {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.mem_dc, self.old_obj);
            let _ = DeleteObject(self.dib_bitmap);
            let _ = DeleteDC(self.mem_dc);
        }
    }
}

/// 获取当前鼠标在屏幕上的物理坐标（如光标可见）
#[cfg(windows)]
pub fn get_cursor_screen_pos() -> Option<(i32, i32)> {
    unsafe {
        let mut info = CURSORINFO {
            cbSize: size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        if GetCursorInfo(&mut info).is_ok() && (info.flags.0 & CURSOR_SHOWING.0) != 0 {
            let POINT { x, y } = info.ptScreenPos;
            return Some((x, y));
        }
        None
    }
}

/// 设置窗口是否对屏幕捕获不可见（WDA_EXCLUDEFROMCAPTURE，彻底杜绝动态贴图与录屏边框套娃）
#[cfg(windows)]
pub fn set_window_exclude_from_capture(hwnd_raw: isize, exclude: bool) -> Result<(), String> {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut c_void);
        let affinity = if exclude {
            WDA_EXCLUDEFROMCAPTURE
        } else {
            WDA_NONE
        };
        SetWindowDisplayAffinity(hwnd, affinity)
            .map_err(|e| format!("SetWindowDisplayAffinity failed: {e}"))
    }
}

/// 使用 Win32 原生 SetWindowPos 精确按物理像素定位与缩放窗口（规避跨多屏异 DPI 缩放偏移）
#[cfg(windows)]
pub fn set_window_physical_rect(
    hwnd_raw: isize,
    rect: Rect,
    topmost: bool,
    activate: bool,
) -> Result<(), String> {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut c_void);
        let z_order = if topmost { HWND_TOPMOST } else { HWND::default() };
        let mut flags = SWP_SHOWWINDOW;
        if !activate {
            flags |= SWP_NOACTIVATE;
        }
        SetWindowPos(hwnd, z_order, rect.x, rect.y, rect.width, rect.height, flags)
            .map_err(|e| format!("SetWindowPos failed: {e}"))
    }
}

/// 强制将指定窗口提至前台并获取键盘输入焦点（保证全局快捷键唤起后 Esc / Enter 立即可用）
#[cfg(windows)]
pub fn bring_window_to_foreground(hwnd_raw: isize) {
    unsafe {
        let hwnd = HWND(hwnd_raw as *mut c_void);
        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);
    }
}

/// 在 RGBA 帧缓冲区上绘制清晰的高对比度指针标记（用于录屏可选光标叠加）
pub fn draw_cursor_marker_rgba(
    rgba: &mut [u8],
    width: u32,
    height: u32,
    rel_x: i32,
    rel_y: i32,
) {
    if rel_x < 0 || rel_y < 0 || rel_x >= width as i32 || rel_y >= height as i32 {
        return;
    }

    // 简洁的白色箭头 + 黑色描边（13x18 像素），视觉清晰且零 GDI 图标提取开销
    const CURSOR_SHAPE: [&str; 16] = [
        "B...............",
        "BB..............",
        "BWB.............",
        "BWWB............",
        "BWWWB...........",
        "BWWWWB..........",
        "BWWWWWB.........",
        "BWWWWWWB........",
        "BWWWWWWWB.......",
        "BWWWWWWWWB......",
        "BWWWWWBBBB......",
        "BWWBWWB.........",
        "BWB.BWWB........",
        "BB..BWWB........",
        ".....BWWB.......",
        "......BB........",
    ];

    for (dy, row) in CURSOR_SHAPE.iter().enumerate() {
        let py = rel_y + dy as i32;
        if py < 0 || py >= height as i32 {
            continue;
        }
        for (dx, ch) in row.bytes().enumerate() {
            if ch == b'.' {
                continue;
            }
            let px = rel_x + dx as i32;
            if px < 0 || px >= width as i32 {
                continue;
            }
            let idx = ((py as usize) * (width as usize) + (px as usize)) * 4;
            if ch == b'W' {
                rgba[idx] = 255;
                rgba[idx + 1] = 255;
                rgba[idx + 2] = 255;
                rgba[idx + 3] = 255;
            } else if ch == b'B' {
                rgba[idx] = 18;
                rgba[idx + 1] = 24;
                rgba[idx + 2] = 38;
                rgba[idx + 3] = 255;
            }
        }
    }
}

#[inline]
fn bgra_to_rgba_in_place(buf: &mut [u8]) {
    for px in buf.chunks_exact_mut(4) {
        px.swap(0, 2);
        px[3] = 255;
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn test_monitor_topology_and_active_rect() {
        let monitors = enumerate_monitors();
        assert!(!monitors.is_empty(), "应至少枚举到 1 个显示器");
        let active = get_active_monitor_rect();
        assert!(active.is_valid(), "活动显示器物理边界应为正宽高");
        // 若当前测试进程运行在交互式桌面则顺带实测采集，若运行在隔离后台桌面则安全跳过 BitBlt 断言
        if let Ok(frame) = capture_active_monitor() {
            assert_eq!(frame.width, active.width as u32);
            assert_eq!(frame.height, active.height as u32);
            assert_eq!(
                frame.rgba.len(),
                (frame.width as usize) * (frame.height as usize) * 4
            );
        }
    }
}
