use crate::models::AppSettings;
use std::fs;
use std::path::PathBuf;

#[cfg(windows)]
use windows::{
    core::PCWSTR,
    Win32::System::Registry::{
        RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
        KEY_SET_VALUE, REG_SZ,
    },
};

/// 获取应用配置文件路径（%APPDATA%\SnapPin\settings.json）
pub fn settings_file_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| std::env::temp_dir())
        .join("SnapPin")
        .join("settings.json")
}

/// 加载持久化设置，若不存在或损坏则回退默认设置
pub fn load_settings() -> AppSettings {
    let path = settings_file_path();
    match fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str::<AppSettings>(&content).unwrap_or_default(),
        Err(_) => AppSettings::default(),
    }
}

/// 保存配置到磁盘并同步 Windows 开机自启注册表项
pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    let path = settings_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create config directory: {e}"))?;
    }

    // 确保默认截图保存目录存在
    if !settings.default_save_dir.trim().is_empty() {
        let _ = fs::create_dir_all(&settings.default_save_dir);
    }

    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Failed to write settings file: {e}"))?;

    let _ = apply_windows_autostart(settings.launch_at_startup);
    Ok(())
}

/// 通过 HKCU\Software\Microsoft\Windows\CurrentVersion\Run 管理开机自启
#[cfg(windows)]
pub fn apply_windows_autostart(enable: bool) -> Result<(), String> {
    let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0"
        .encode_utf16()
        .collect();
    let value_name: Vec<u16> = "SnapPin\0".encode_utf16().collect();

    unsafe {
        let mut hkey = HKEY::default();
        let open_res = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        );
        if open_res.is_err() {
            return Err("Failed to open Windows Run registry key".to_string());
        }

        let result = if enable {
            let exe_path = std::env::current_exe()
                .map_err(|e| format!("Failed to locate executable: {e}"))?;
            let command = format!("\"{}\"", exe_path.to_string_lossy());
            let wide: Vec<u16> = command.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes = std::slice::from_raw_parts(
                wide.as_ptr() as *const u8,
                wide.len() * std::mem::size_of::<u16>(),
            );
            RegSetValueExW(hkey, PCWSTR(value_name.as_ptr()), 0, REG_SZ, Some(bytes))
                .ok()
                .map_err(|e| format!("RegSetValueExW failed: {e}"))
        } else {
            let _ = RegDeleteValueW(hkey, PCWSTR(value_name.as_ptr()));
            Ok(())
        };

        let _ = RegCloseKey(hkey);
        result
    }
}
