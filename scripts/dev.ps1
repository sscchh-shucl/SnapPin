# 启动 SnapPin 桌面开发热重载模式（自动兼容 MSVC 与便携 w64devkit GNU 工具链）
$ErrorActionPreference = 'Stop'

$w64Bin = Join-Path $env:USERPROFILE '.w64devkit\w64devkit\bin'
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'

if (Test-Path $cargoBin) {
    $env:PATH = "$cargoBin;$env:PATH"
}

if (Test-Path $w64Bin) {
    $env:PATH = "$w64Bin;$env:PATH"
    $env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
}

Write-Host '正在启动 SnapPin 桌面端开发模式（启动后驻留右下角托盘，按 Alt+A 截屏）...' -ForegroundColor Cyan
& .\node_modules\.bin\tauri.cmd dev
