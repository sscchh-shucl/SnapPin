// 在 Windows 发布构建中隐藏额外控制台黑窗
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    snappin_lib::run()
}
