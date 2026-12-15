import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import type {
  AppSettings,
  CaptureSessionMeta,
  LivePinMeta,
  OcrResult,
  PinWindowMeta,
  RecordingConfig,
  RecordingStatus,
  Rect,
  ScrollSessionStatus,
} from '@/types';

/**
 * 触发新一轮全屏截屏（后端异步采集并广播 capture:ready）
 */
export async function triggerCapture(): Promise<void> {
  await invoke('trigger_capture');
}

/**
 * 拉取当前截屏会话元数据
 */
export async function getCaptureMeta(): Promise<CaptureSessionMeta | null> {
  return invoke<CaptureSessionMeta | null>('get_capture_meta');
}

/**
 * 以零 Base64 二进制流读取当前截屏 RGBA 像素缓冲
 */
export async function getCaptureFrame(): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('get_capture_frame');
}

/**
 * 隐藏截屏叠加层并释放大图内存
 */
export async function closeCaptureOverlay(): Promise<void> {
  await invoke('close_capture_overlay');
}

/**
 * 将 PNG 字节数组复制到 Windows 剪贴板（双格式 CF_DIB + PNG）
 */
export async function copyImageBytes(pngBytes: Uint8Array): Promise<void> {
  await invoke('copy_image_bytes', { pngBytes: Array.from(pngBytes) });
}

/**
 * 将文本写入 Windows 剪贴板
 */
export async function copyText(text: string): Promise<void> {
  await invoke('copy_text', { text });
}

/**
 * 保存图片到指定路径或默认截图目录
 */
export async function saveImageBytes(
  pngBytes: Uint8Array,
  filePath?: string | null,
): Promise<string> {
  return invoke<string>('save_image_bytes', {
    pngBytes: Array.from(pngBytes),
    filePath: filePath ?? null,
  });
}

/**
 * 弹出系统另存为对话框并保存截图
 */
export async function saveImageWithDialog(
  pngBytes: Uint8Array,
  defaultName = 'SnapPin.png',
): Promise<string | null> {
  const chosenPath = await save({
    defaultPath: defaultName,
    filters: [
      { name: 'PNG 图像', extensions: ['png'] },
      { name: 'JPEG 图像', extensions: ['jpg', 'jpeg'] },
      { name: 'WebP 图像', extensions: ['webp'] },
    ],
  });
  if (!chosenPath) {
    return null;
  }
  return saveImageBytes(pngBytes, chosenPath);
}

/**
 * 创建静态悬浮贴图窗口
 */
export async function createStaticPin(
  pngBytes: Uint8Array,
  screenX: number,
  screenY: number,
  width: number,
  height: number,
): Promise<PinWindowMeta> {
  return invoke<PinWindowMeta>('create_static_pin', {
    pngBytes: Array.from(pngBytes),
    screenX: Math.round(screenX),
    screenY: Math.round(screenY),
    width: Math.round(width),
    height: Math.round(height),
  });
}

export async function getPinMeta(id: string): Promise<PinWindowMeta | null> {
  return invoke<PinWindowMeta | null>('get_pin_meta', { id });
}

export async function getPinImage(id: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('get_pin_image', { id });
}

export async function updatePinImage(
  id: string,
  width: number,
  height: number,
  pngBytes: Uint8Array,
): Promise<PinWindowMeta> {
  return invoke<PinWindowMeta>('update_pin_image', {
    id,
    width: Math.round(width),
    height: Math.round(height),
    pngBytes: Array.from(pngBytes),
  });
}

export async function closePin(id: string): Promise<void> {
  await invoke('close_pin', { id });
}

export async function restoreLastPin(): Promise<PinWindowMeta | null> {
  return invoke<PinWindowMeta | null>('restore_last_pin');
}

export async function toggleAllPins(): Promise<boolean> {
  return invoke<boolean>('toggle_all_pins');
}

export async function setPinClickThrough(id: string, enabled: boolean): Promise<void> {
  await invoke('set_pin_click_through', { id, enabled });
}

export async function setPinPhysicalBounds(
  label: string,
  x: number,
  y: number,
  width: number,
  height: number,
): Promise<void> {
  await invoke('set_pin_physical_bounds', {
    label,
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  });
}

export async function getWindowPhysicalBounds(label: string): Promise<Rect> {
  return invoke<Rect>('get_window_physical_bounds', { label });
}

/**
 * 创建实时动态贴图（镜像屏幕指定区域）
 */
export async function createLivePin(sourceRect: Rect, fps?: number): Promise<LivePinMeta> {
  return invoke<LivePinMeta>('create_live_pin', {
    sourceRect,
    fps: fps ?? null,
  });
}

export async function getLivePinMeta(id: string): Promise<LivePinMeta | null> {
  return invoke<LivePinMeta | null>('get_live_pin_meta', { id });
}

export async function getLiveFrame(id: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('get_live_frame', { id });
}

export async function toggleLivePinPause(id: string): Promise<boolean> {
  return invoke<boolean>('toggle_live_pin_pause', { id });
}

export async function snapshotLivePin(id: string, pinAsStatic: boolean): Promise<void> {
  await invoke('snapshot_live_pin', { id, pinAsStatic });
}

export async function closeLivePin(id: string): Promise<void> {
  await invoke('close_live_pin', { id });
}

/**
 * 调用 Windows 原生离线 OCR 与二维码识别
 */
export async function recognizeImageOcr(pngBytes: Uint8Array): Promise<OcrResult> {
  return invoke<OcrResult>('recognize_image_ocr', {
    pngBytes: Array.from(pngBytes),
  });
}

/**
 * 区域实时录屏控制接口
 */
export async function startRecording(config: RecordingConfig): Promise<RecordingStatus> {
  return invoke<RecordingStatus>('start_recording', { config });
}

export async function pauseRecording(): Promise<RecordingStatus> {
  return invoke<RecordingStatus>('pause_recording');
}

export async function resumeRecording(): Promise<RecordingStatus> {
  return invoke<RecordingStatus>('resume_recording');
}

export async function getRecordingStatus(): Promise<RecordingStatus | null> {
  return invoke<RecordingStatus | null>('get_recording_status');
}

export async function stopRecording(): Promise<string> {
  return invoke<string>('stop_recording');
}

export async function cancelRecording(): Promise<void> {
  await invoke('cancel_recording');
}

/**
 * 滚动长截图控制接口
 */
export async function startScrollCapture(
  rect: Rect,
  autoScroll = false,
): Promise<ScrollSessionStatus> {
  return invoke<ScrollSessionStatus>('start_scroll_capture', { rect, autoScroll });
}

export async function toggleScrollAuto(enabled: boolean): Promise<ScrollSessionStatus> {
  return invoke<ScrollSessionStatus>('toggle_scroll_auto', { enabled });
}

export async function getScrollStatus(): Promise<ScrollSessionStatus | null> {
  return invoke<ScrollSessionStatus | null>('get_scroll_status');
}

export async function getScrollPreview(): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('get_scroll_preview');
}

export async function finishScrollCapture(
  action: 'copy' | 'pin' | 'save',
): Promise<string> {
  return invoke<string>('finish_scroll_capture', { action });
}

export async function cancelScrollCapture(): Promise<void> {
  await invoke('cancel_scroll_capture');
}

/**
 * 设置管理接口
 */
export async function getSettings(): Promise<AppSettings> {
  return invoke<AppSettings>('get_settings');
}

export async function saveSettings(settings: AppSettings): Promise<AppSettings> {
  return invoke<AppSettings>('save_settings', { settings });
}

export async function openSettingsWindow(): Promise<void> {
  await invoke('open_settings_window');
}

/**
 * 监听截屏就绪事件
 */
export async function onCaptureReady(
  handler: (meta: CaptureSessionMeta) => void,
): Promise<UnlistenFn> {
  return listen<CaptureSessionMeta>('capture:ready', (event) => {
    handler(event.payload);
  });
}

export async function onCaptureClosed(handler: () => void): Promise<UnlistenFn> {
  return listen('capture:closed', () => {
    handler();
  });
}
