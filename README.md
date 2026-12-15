# SnapPin — 面向 Windows 的实时截图、贴图、录屏与离线 OCR 工具

SnapPin 是一款结合 **微信 PC 截屏操作习惯** 与 **PixPin 进阶效率能力** 的轻量级 Windows 桌面工具，采用 **Tauri 2（Rust 原生底层 + React + TypeScript）** 架构，安装包仅约 `2.7 MiB`，闲置内存约 `26 MB`。

[下载 Windows x64 安装包（v0.1.0）](https://github.com/sscchh-shucl/SnapPin/releases/download/v0.1.0/SnapPin_0.1.0_x64-setup.exe) · [查看所有版本](https://github.com/sscchh-shucl/SnapPin/releases)

## 核心功能

- **微信同款极速截屏与智能选区**
  - 常驻系统托盘（左键单击直接截屏，右键打开菜单），默认全局截屏热键为微信同款 **`Alt+A`**（支持在设置中自定义）。
  - **多屏/异构 DPI 精准适配**：按鼠标当前所在显示器精准采集（支持竖屏、横屏、高分屏混合布局），零跨屏缩放错位，二进制零拷贝传输画面。
  - 自动探测可见顶层窗口与内部子面板（自动过滤 UWP 不可见壳窗口与阴影边），悬停绿色边框吸附、单击即选。
  - **微信完整交互体验**：
    - 微信经典 `#07C160` 绿框 + 8 向绿芯白边控制方点、左上角黑底尺寸条；
    - 框选与微调 8 个边角时全程跟随像素级放大镜（默认显示 `RGB`，`Shift` 切 `HEX/HSL`，`C` 键一键取色）；
    - 双击选区内部 / `Enter` / `Ctrl+C` 直接复制到剪贴板并完成；
    - 无选区右键退出、选区外右键取消重选、选区内右键弹出微信快捷菜单；方向键 `1px / 10px` 精调选区，`Ctrl+A` 全屏选区。
- **实时矢量标注引擎**
  - 浅色清爽悬浮工具栏按微信顺序排布：矩形、椭圆、箭头、画笔、马赛克/毛玻璃模糊、文字、序号圆标（①②③）、荧光高亮笔；支持**二次点击当前标注工具取消激活**、小/中/大三档圆点粗细、微信经典 6 色板以及画笔/马赛克实时圆形笔刷预览。
  - 矢量对象支持二次拖动、删除与无限撤销/重做（`Ctrl+Z` / `Ctrl+Y`），并以 `CF_DIB + PNG` 双格式写入 Windows 剪贴板。
- **静态悬浮贴图（Pin）**
  - 截屏后按 `F3` 将选区 1:1 像素无缝悬浮置顶；全局 `F3` 可直接将剪贴板图片贴出。
  - 支持滚轮缩放、`Ctrl+滚轮` 调透明度、双击缩略图/关闭、翻转/旋转 90°、二次涂鸦、鼠标点击穿透、历史贴图恢复及一键隐藏/显示全部贴图。
- **离线 OCR 提取文字与二维码识别**
  - 原生调用 Windows 离线 `Windows.Media.Ocr` WinRT 引擎与纯 Rust 二维码解码器，在截屏与贴图上直接划词复制文字，无需额外下载大模型。
- **实时动态贴图（Live Pin）**
  - 框选任意屏幕区域生成 30~60 FPS 置顶实时镜像窗口，启用 `WDA_EXCLUDEFROMCAPTURE` 彻底杜绝递归套娃重影，支持暂停、缩放、透明度与一键定格。
- **区域实时录屏（GIF / MP4）**
  - 镂空红色穿透边框绝不入镜，可选录制光标；内置纯 Rust 高质量 GIF 编码器（自动合并静止帧）及 Windows 原生 Media Foundation 硬件加速 H.264 MP4 编码器。
- **滚动长截图**
  - 支持手动滚动与自动向下滚动双模式，自动屏蔽吸顶/吸底固定栏并羽化无缝拼接，侧边栏实时预览长图进度。

## 默认快捷键

| 快捷键 | 作用域 | 功能说明 |
| :--- | :--- | :--- |
| `Alt+A` | 全局 | 启动截屏（截屏态再次按下可直接退出，可在设置中自定义） |
| `F3` | 全局 / 截屏中 | 剪贴板图片贴图 / 将当前选区转为悬浮贴图 |
| `Shift+F3` | 全局 | 一键隐藏 / 显示全部贴图（并取消鼠标穿透） |
| `Ctrl+Shift+F3` | 全局 | 恢复最近关闭的贴图 |
| `C` / `Shift` | 截屏无选区时 | 复制像素色值 / 切换 `RGB`、`HEX`、`HSL` 格式 |
| `Enter` / `Ctrl+C` / 双击选区 | 截屏有选区时 | 复制截图到剪贴板并完成 |
| `Ctrl+S` | 截屏 / 贴图 | 另存为 PNG / JPG / WebP 文件 |
| `Ctrl+Z` / `Ctrl+Y` | 截屏标注 | 撤销 / 重做 |
| `右键` | 截屏中 | 无选区退出；选区外取消重选；选区内打开快捷菜单 |
| `滚轮` / `Ctrl+滚轮` | 贴图窗口 | 无级缩放 / 调节透明度 |

## 项目结构

```text
├── .github/workflows/release.yml  # GitHub Actions 自动测试与 Windows 安装包发布
├── scripts/                       # Windows 一键开发与打包脚本 (dev.ps1 / build.ps1)
├── src/                           # React 18 + TypeScript + Vite 前端
│   ├── app/                       # 多窗口路由分发
│   ├── components/                # 截屏叠加层、放大镜、工具栏、贴图、动态镜像、录屏、长截图、设置
│   ├── core/                      # 矢量标注引擎、坐标映射、颜色采样
│   ├── hooks/                     # 状态与撤销重做栈 Hook
│   └── services/                  # Tauri 2 强类型 IPC 桥接
└── src-tauri/                     # Rust + Tauri 2 + Windows 原生底层
    ├── capabilities/              # Tauri 2 窗口权限声明
    ├── icons/                     # 应用 PNG / ICO 图标资源
    └── src/
        ├── commands/              # Tauri IPC 命令层
        ├── models/                # 共享数据结构与设置模型
        └── services/              # 屏采、识窗、剪贴板、OCR、贴图、录屏、长截图拼接
```

## 开发与构建

### 环境依赖（Windows 10/11）

- Node.js `>= 20`
- Rust `stable`（推荐 MSVC 工具链 + Visual Studio C++ Build Tools，或便携 `w64devkit` + GNU 工具链）
- Microsoft Edge WebView2 Runtime（Windows 11 已自带）

### 本地命令

```powershell
# 安装前端依赖
npm install

# 启动桌面开发热重载模式
.\scripts\dev.ps1

# 仅构建前端
npm run build

# 运行 Rust 单元测试
cd src-tauri; cargo test

# 编译 Release 并封装简体中文 Windows 安装包 (NSIS)
.\scripts\build.ps1
```

## 自动发布（GitHub Actions）

项目已内置 [.github/workflows/release.yml](.github/workflows/release.yml)：推送 `v*` 标签（如 `git tag v0.1.0 && git push origin v0.1.0`）后会自动在云端构建并发布 `SnapPin_*_x64-setup.exe` 到 GitHub Releases。

## 开源协议

基于 [MIT License](LICENSE) 开源。
