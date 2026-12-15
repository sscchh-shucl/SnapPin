# 构建 SnapPin Windows Release 客户端并封装为简体中文 NSIS 安装包
param(
    [switch]$NoBundle
)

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

Write-Host '1/2 正在构建 React + TypeScript 生产前端...' -ForegroundColor Cyan
npm run build

if ($NoBundle) {
    Write-Host '2/2 正在编译独立 Release 可执行文件...' -ForegroundColor Cyan
    & .\node_modules\.bin\tauri.cmd build --no-bundle
} else {
    Write-Host '2/2 正在编译 Release 并封装 Windows 简体中文安装包 (NSIS)...' -ForegroundColor Cyan
    & .\node_modules\.bin\tauri.cmd build --bundles nsis
}

Write-Host '打包完成！安装包位于 src-tauri\target\release\bundle\nsis\ 下。' -ForegroundColor Green
