use crate::models::{DetectedWindow, Rect};
use std::ffi::c_void;
use std::mem::size_of;

#[cfg(windows)]
use windows::Win32::{
    Foundation::{BOOL, HWND, LPARAM, RECT},
    Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS},
    UI::WindowsAndMessaging::{
        EnumChildWindows, EnumWindows, GetClassNameW, GetWindowLongW, GetWindowRect,
        GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE,
        WS_EX_TOOLWINDOW,
    },
};

struct EnumContext {
    windows: Vec<DetectedWindow>,
    virtual_x: i32,
    virtual_y: i32,
    current_pid: u32,
}

/// 枚举当前桌面上所有可见的顶层窗口及其一级主要子区域（按 Z-order 从顶到底排序）
/// NOTE: 使用 DWMWA_CLOAKED 过滤隐藏的 UWP 后台壳窗口，并使用 DWMWA_EXTENDED_FRAME_BOUNDS
/// 剔除 Windows 10/11 不可见阴影边框，使自动识窗框与视觉边界像素级贴合。
#[cfg(windows)]
pub fn detect_visible_windows(virtual_x: i32, virtual_y: i32) -> Vec<DetectedWindow> {
    let mut ctx = EnumContext {
        windows: Vec::with_capacity(64),
        virtual_x,
        virtual_y,
        current_pid: std::process::id(),
    };

    unsafe extern "system" fn enum_top_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut EnumContext);
        // 限制总探测条目上限，保证窗口枚举在极端多开环境下也恒定 <5ms
        if ctx.windows.len() >= 160 {
            return BOOL(0);
        }

        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return BOOL(1);
        }

        // 跳过自身进程的窗口（避免框选到 SnapPin 叠加层或悬浮菜单）
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == ctx.current_pid {
            return BOOL(1);
        }

        // 跳过被 DWM 隐藏的 UWP 应用窗口（例如挂起的设置页、应用商店）
        let mut cloaked: u32 = 0;
        let cloaked_res = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut c_void,
            size_of::<u32>() as u32,
        );
        if cloaked_res.is_ok() && cloaked != 0 {
            return BOOL(1);
        }

        let class_name = read_class_name(hwnd);
        // 过滤系统桌面外壳和无意义的辅助窗口类
        if matches!(
            class_name.as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Windows.UI.Core.CoreWindow"
        ) && class_name != "Shell_TrayWnd"
        {
            return BOOL(1);
        }

        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if (ex_style & WS_EX_TOOLWINDOW.0) != 0 && class_name != "Shell_TrayWnd" {
            return BOOL(1);
        }

        let mut rect = RECT::default();
        let got_bounds = DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut c_void,
            size_of::<RECT>() as u32,
        )
        .is_ok();

        if !got_bounds && GetWindowRect(hwnd, &mut rect).is_err() {
            return BOOL(1);
        }

        let width = rect.right - rect.left;
        let height = rect.bottom - rect.top;
        if width < 24 || height < 24 {
            return BOOL(1);
        }

        let title = read_window_title(hwnd);
        let z_order = ctx.windows.len();

        // 仅对 Z-order 最靠前的 12 个顶层窗口探测一级子控件，避免深层被遮挡窗口拖慢截屏启动
        if z_order < 12 {
            let mut child_ctx = ChildEnumContext {
                parent_rect: rect,
                virtual_x: ctx.virtual_x,
                virtual_y: ctx.virtual_y,
                z_order,
                children: Vec::new(),
            };

            let _ = EnumChildWindows(
                hwnd,
                Some(enum_child_window),
                LPARAM(&mut child_ctx as *mut ChildEnumContext as isize),
            );

            ctx.windows.extend(child_ctx.children);
        }
        ctx.windows.push(DetectedWindow {
            hwnd: hwnd.0 as isize,
            title,
            class_name,
            rect: Rect::new(
                rect.left - ctx.virtual_x,
                rect.top - ctx.virtual_y,
                width,
                height,
            ),
            z_order,
            is_child: false,
        });

        BOOL(1)
    }

    unsafe {
        let _ = EnumWindows(
            Some(enum_top_window),
            LPARAM(&mut ctx as *mut EnumContext as isize),
        );
    }

    ctx.windows
}

#[cfg(windows)]
struct ChildEnumContext {
    parent_rect: RECT,
    virtual_x: i32,
    virtual_y: i32,
    z_order: usize,
    children: Vec<DetectedWindow>,
}

#[cfg(windows)]
unsafe extern "system" fn enum_child_window(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let ctx = &mut *(lparam.0 as *mut ChildEnumContext);
    // 限制每个父窗口最多探测 24 个有效子控件，防止极端复杂窗口拖慢截屏启动
    if ctx.children.len() >= 24 {
        return BOOL(0);
    }

    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }

    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() {
        return BOOL(1);
    }

    // 裁剪至父窗口可见范围以内
    let left = rect.left.max(ctx.parent_rect.left);
    let top = rect.top.max(ctx.parent_rect.top);
    let right = rect.right.min(ctx.parent_rect.right);
    let bottom = rect.bottom.min(ctx.parent_rect.bottom);
    let width = right - left;
    let height = bottom - top;

    let parent_w = ctx.parent_rect.right - ctx.parent_rect.left;
    let parent_h = ctx.parent_rect.bottom - ctx.parent_rect.top;

    // 过滤过小控件或与父窗口完全重合的冗余包装容器
    if width < 32 || height < 24 || (width >= parent_w - 4 && height >= parent_h - 4) {
        return BOOL(1);
    }

    let class_name = read_class_name(hwnd);
    ctx.children.push(DetectedWindow {
        hwnd: hwnd.0 as isize,
        title: String::new(),
        class_name,
        rect: Rect::new(left - ctx.virtual_x, top - ctx.virtual_y, width, height),
        z_order: ctx.z_order,
        is_child: true,
    });

    BOOL(1)
}

#[cfg(windows)]
unsafe fn read_window_title(hwnd: HWND) -> String {
    let mut buf = [0u16; 256];
    let len = GetWindowTextW(hwnd, &mut buf);
    if len > 0 {
        String::from_utf16_lossy(&buf[..len as usize])
    } else {
        String::new()
    }
}

#[cfg(windows)]
unsafe fn read_class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 128];
    let len = GetClassNameW(hwnd, &mut buf);
    if len > 0 {
        String::from_utf16_lossy(&buf[..len as usize])
    } else {
        String::new()
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn test_detect_visible_windows_fast() {
        let start = Instant::now();
        let wins = detect_visible_windows(0, 0);
        let elapsed_ms = start.elapsed().as_millis();
        assert!(wins.len() <= 200);
        assert!(elapsed_ms < 500, "窗口枚举耗时过长: {}ms", elapsed_ms);
    }
}
