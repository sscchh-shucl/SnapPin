import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  exportSelectionToPngBytes,
  hitTestAnnotations,
  moveAnnotation,
  renderAnnotation,
} from '@/core/annotation-engine';
import { formatRgb, rgbToHex, rgbToHsl, samplePixelColor } from '@/core/color-utils';
import {
  applySelectionHandleDrag,
  bitmapRectToCss,
  clientToBitmapPoint,
  getCursorForHandle,
  hitTestDetectedWindow,
  hitTestSelectionHandle,
  monitorAt,
  normalizeRect,
} from '@/core/coordinate-mapper';
import { useAnnotations } from '@/hooks/useAnnotations';
import {
  closeCaptureOverlay,
  copyImageBytes,
  copyText,
  createLivePin,
  createStaticPin,
  getCaptureFrame,
  getCaptureMeta,
  getSettings,
  onCaptureClosed,
  onCaptureReady,
  recognizeImageOcr,
  saveImageWithDialog,
  startRecording,
  startScrollCapture,
} from '@/services/tauri-bridge';
import type {
  AnnotationItem,
  AppSettings,
  CaptureSessionMeta,
  DetectedWindow,
  OcrResult,
  Point,
  RecordingFormat,
  Rect,
  SelectionHandle,
} from '@/types';
import { AnnotationToolbar } from '@/components/AnnotationToolbar/AnnotationToolbar';
import { Magnifier, type ColorFormatMode } from '@/components/Magnifier/Magnifier';
import { OcrSelectionLayer } from '@/components/OcrSelectionLayer/OcrSelectionLayer';

interface TextDraft {
  x: number;
  y: number;
  text: string;
}

interface ContextMenuState {
  x: number;
  y: number;
}

type InteractionMode =
  | { kind: 'idle' }
  | { kind: 'creating-selection'; start: Point }
  | { kind: 'adjusting-selection'; handle: SelectionHandle; start: Point; origin: Rect }
  | { kind: 'drawing-annotation'; item: AnnotationItem }
  | { kind: 'moving-annotation'; id: string; start: Point; originItem: AnnotationItem };

/**
 * 微信 PC 同款截屏交互叠加层：
 * - 微信经典 #07C160 绿框与 8 向控制方点、自动吸附窗口/子面板
 * - 框选及拖拽调整边角时全程跟随像素放大镜与 RGB/HEX 取色
 * - 选区内双击/回车直接复制完成，选区外右键取消重选，选区内右键弹出快捷菜单，无选区右键退出
 * - 支持微信全套标注工具（二次点击取消）、离线 OCR 提取文字、长截图、贴图、实时动态贴图与区域录屏
 */
export const CaptureOverlay: React.FC = () => {
  const [meta, setMeta] = useState<CaptureSessionMeta | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [selection, setSelection] = useState<Rect | null>(null);
  const [hoveredWin, setHoveredWin] = useState<DetectedWindow | null>(null);
  const [mouseClient, setMouseClient] = useState<Point>({ x: -999, y: -999 });
  const [mousePixel, setMousePixel] = useState<Point>({ x: 0, y: 0 });
  const [cursorCss, setCursorCss] = useState<string>('crosshair');
  const [colorMode, setColorMode] = useState<ColorFormatMode>('rgb');
  const [isAdjustingEdge, setIsAdjustingEdge] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [draftAnnotation, setDraftAnnotation] = useState<AnnotationItem | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [ocrResult, setOcrResult] = useState<OcrResult | null>(null);
  const [isOcrLoading, setIsOcrLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });

  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rgbaRef = useRef<Uint8ClampedArray | null>(null);
  const interactionRef = useRef<InteractionMode>({ kind: 'idle' });
  const toastTimerRef = useRef<number | null>(null);
  const lastSessionIdRef = useRef<string | null>(null);
  const mouseRafRef = useRef<number | null>(null);
  const pendingMouseRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const ann = useAnnotations();
  const { resetAll } = ann;

  const showToast = useCallback((message: string, duration = 1800) => {
    setToast(message);
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), duration);
  }, []);

  const resetOverlayState = useCallback(() => {
    lastSessionIdRef.current = null;
    rgbaRef.current = null;
    // 隐藏窗口不会销毁 WebView，清空尺寸以释放两张全屏位图的像素缓冲。
    if (sourceCanvasRef.current) sourceCanvasRef.current.width = 0;
    if (displayCanvasRef.current) displayCanvasRef.current.width = 0;
    sourceCanvasRef.current = null;
    if (mouseRafRef.current !== null) cancelAnimationFrame(mouseRafRef.current);
    mouseRafRef.current = null;
    pendingMouseRef.current = null;
    setMouseClient({ x: -999, y: -999 });
    setTextDraft(null);
    setOcrResult(null);
    setContextMenu(null);
    setSelection(null);
    setHoveredWin(null);
    setMeta(null);
    setDraftAnnotation(null);
    interactionRef.current = { kind: 'idle' };
    resetAll();
  }, [resetAll]);

  const resetAndHideOverlay = useCallback(async () => {
    resetOverlayState();
    await closeCaptureOverlay();
  }, [resetOverlayState]);

  const loadSession = useCallback(
    async (incomingMeta: CaptureSessionMeta) => {
      // 按 sessionId 去重，严防重复拉取同一帧造成主线程阻塞
      if (lastSessionIdRef.current === incomingMeta.sessionId) {
        return;
      }
      lastSessionIdRef.current = incomingMeta.sessionId;

      try {
        const buffer = await getCaptureFrame();
        if (lastSessionIdRef.current !== incomingMeta.sessionId) return;
        const rgba = new Uint8ClampedArray(buffer);
        const expectedBytes = incomingMeta.width * incomingMeta.height * 4;
        if (rgba.byteLength !== expectedBytes) {
          throw new Error(
            `像素缓冲尺寸不匹配（期望 ${expectedBytes}，实际 ${rgba.byteLength}）`,
          );
        }
        rgbaRef.current = rgba;

        let sourceCanvas = sourceCanvasRef.current;
        if (!sourceCanvas) {
          sourceCanvas = document.createElement('canvas');
          sourceCanvasRef.current = sourceCanvas;
        }
        sourceCanvas.width = incomingMeta.width;
        sourceCanvas.height = incomingMeta.height;
        const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
        if (srcCtx) {
          const imageData = new ImageData(rgba, incomingMeta.width, incomingMeta.height);
          srcCtx.putImageData(imageData, 0, 0);
        }

        setSelection(null);
        setContextMenu(null);
        setIsAdjustingEdge(false);
        setDraftAnnotation(null);
        setTextDraft(null);
        setOcrResult(null);
        setIsOcrLoading(false);
        resetAll();
        interactionRef.current = { kind: 'idle' };
        setViewport({ width: window.innerWidth, height: window.innerHeight });
        const { cursor, virtualX, virtualY, width, height, windows } = incomingMeta;
        // 大图传输期间鼠标可能已经移到另一块屏幕，优先使用最新的移动事件。
        const pending = pendingMouseRef.current;
        const initial = pending
          ? clientToBitmapPoint(pending.clientX, pending.clientY, window.innerWidth, window.innerHeight, width, height)
          : { x: (cursor?.[0] ?? 0) - virtualX, y: (cursor?.[1] ?? 0) - virtualY };
        setMousePixel(initial);
        setMouseClient({ x: initial.x * window.innerWidth / width, y: initial.y * window.innerHeight / height });
        setHoveredWin(hitTestDetectedWindow(initial, windows, width, height));
        setMeta(incomingMeta);
      } catch (err) {
        if (lastSessionIdRef.current !== incomingMeta.sessionId) return;
        lastSessionIdRef.current = null;
        showToast(`读取截屏画面失败：${String(err)}`);
      }
    },
    [resetAll, showToast],
  );

  useEffect(() => {
    let unlistenReady: (() => void) | null = null;
    let unlistenClosed: (() => void) | null = null;
    let disposed = false;

    getSettings()
      .then((s) => {
        if (!disposed) setSettings(s);
      })
      .catch(() => {});

    onCaptureReady((incoming) => {
      if (!disposed) {
        void loadSession(incoming);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenReady = fn;
      }
    });

    onCaptureClosed(() => {
      if (!disposed) {
        resetOverlayState();
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlistenClosed = fn;
      }
    });

    getCaptureMeta()
      .then((existing) => {
        if (!disposed && existing) {
          void loadSession(existing);
        }
      })
      .catch(() => {});

    const handleResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', handleResize);
    return () => {
      disposed = true;
      window.removeEventListener('resize', handleResize);
      if (unlistenReady) unlistenReady();
      if (unlistenClosed) unlistenClosed();
      if (mouseRafRef.current !== null) {
        cancelAnimationFrame(mouseRafRef.current);
      }
    };
  }, [loadSession, resetOverlayState]);

  // 核心 2D 重绘：底图 + 暗色遮罩 + 微信绿选区边框 + 8 向微信绿方点手柄 + 矢量标注
  useEffect(() => {
    const canvas = displayCanvasRef.current;
    const source = sourceCanvasRef.current;
    if (!canvas || !source || !meta) return;

    if (canvas.width !== meta.width || canvas.height !== meta.height) {
      canvas.width = meta.width;
      canvas.height = meta.height;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, meta.width, meta.height);
    ctx.drawImage(source, 0, 0);

    // 微信风格 42% 均匀暗色遮罩
    const activeRect = selection ?? hoveredWin?.rect ?? null;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    if (activeRect && activeRect.width > 0 && activeRect.height > 0) {
      const { x, y, width, height } = activeRect;
      ctx.fillRect(0, 0, meta.width, y);
      ctx.fillRect(0, y + height, meta.width, meta.height - (y + height));
      ctx.fillRect(0, y, x, height);
      ctx.fillRect(x + width, y, meta.width - (x + width), height);
    } else {
      ctx.fillRect(0, 0, meta.width, meta.height);
    }

    // 选区内绘制全部矢量标注
    if (selection && selection.width > 0 && selection.height > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(selection.x, selection.y, selection.width, selection.height);
      ctx.clip();

      for (const item of ann.items) {
        renderAnnotation(ctx, item, source, ann.activeTool === 'select' && item.id === ann.selectedId);
      }
      if (draftAnnotation) {
        renderAnnotation(ctx, draftAnnotation, source, false);
      }
      ctx.restore();
    }

    const scaleX = meta.width / Math.max(1, viewport.width);
    const borderPx = Math.max(1.5, 2 * scaleX);

    if (selection && selection.width > 0 && selection.height > 0) {
      ctx.strokeStyle = '#07c160';
      ctx.lineWidth = borderPx;
      ctx.strokeRect(selection.x, selection.y, selection.width, selection.height);

      // 微信经典 8 向实心绿点白边控制方点
      const half = Math.max(3.5, 3.8 * scaleX);
      const pts: Point[] = [
        { x: selection.x, y: selection.y },
        { x: selection.x + selection.width / 2, y: selection.y },
        { x: selection.x + selection.width, y: selection.y },
        { x: selection.x + selection.width, y: selection.y + selection.height / 2 },
        { x: selection.x + selection.width, y: selection.y + selection.height },
        { x: selection.x + selection.width / 2, y: selection.y + selection.height },
        { x: selection.x, y: selection.y + selection.height },
        { x: selection.x, y: selection.y + selection.height / 2 },
      ];
      for (const pt of pts) {
        ctx.fillStyle = '#07c160';
        ctx.fillRect(pt.x - half, pt.y - half, half * 2, half * 2);
        ctx.lineWidth = Math.max(1.2, 1.4 * scaleX);
        ctx.strokeStyle = '#ffffff';
        ctx.strokeRect(pt.x - half, pt.y - half, half * 2, half * 2);
      }
    } else if (hoveredWin) {
      const hr = hoveredWin.rect;
      ctx.strokeStyle = '#07c160';
      ctx.lineWidth = Math.max(2, 2.5 * scaleX);
      ctx.strokeRect(hr.x, hr.y, hr.width, hr.height);
    }
  }, [meta, selection, hoveredWin, ann.items, ann.selectedId, ann.activeTool, draftAnnotation, viewport]);

  const buildPendingTextItem = useCallback((): AnnotationItem | null => {
    if (!textDraft) return null;
    const trimmed = textDraft.text.trim();
    if (!trimmed) return null;
    return {
      id: crypto.randomUUID(),
      type: 'text',
      x: textDraft.x,
      y: textDraft.y,
      text: trimmed,
      color: ann.style.color,
      strokeWidth: ann.style.strokeWidth,
      fontSize: ann.style.fontSize,
      withBackground: ann.style.textWithBackground,
    };
  }, [ann.style, textDraft]);

  const commitTextDraft = useCallback(() => {
    const item = buildPendingTextItem();
    if (item) {
      ann.addItem(item);
    }
    setTextDraft(null);
  }, [ann, buildPendingTextItem]);

  const handleCancel = useCallback(async () => {
    await resetAndHideOverlay();
  }, [resetAndHideOverlay]);

  const handleReselect = useCallback(() => {
    setContextMenu(null);
    setTextDraft(null);
    setOcrResult(null);
    setSelection(null);
    ann.resetAll();
  }, [ann]);

  const buildCurrentPng = useCallback(async (): Promise<Uint8Array | null> => {
    if (!sourceCanvasRef.current || !selection || selection.width < 2 || selection.height < 2) {
      return null;
    }
    // 同步合并尚未提交的文字草稿，避免 React 异步 setState 导致最后一条文字漏导出
    const pendingText = buildPendingTextItem();
    const finalItems = pendingText ? [...ann.items, pendingText] : ann.items;
    if (pendingText) {
      ann.addItem(pendingText);
    }
    setTextDraft(null);
    return exportSelectionToPngBytes(sourceCanvasRef.current, selection, finalItems);
  }, [ann, buildPendingTextItem, selection]);

  const handleCopy = useCallback(async () => {
    setContextMenu(null);
    try {
      const png = await buildCurrentPng();
      if (!png) return;
      await copyImageBytes(png);
      await resetAndHideOverlay();
    } catch (err) {
      showToast(`复制到剪贴板失败：${String(err)}`);
    }
  }, [buildCurrentPng, resetAndHideOverlay, showToast]);

  const handleSave = useCallback(async () => {
    setContextMenu(null);
    try {
      const png = await buildCurrentPng();
      if (!png) return;
      const savedPath = await saveImageWithDialog(png, `微信截图_${Date.now()}.png`);
      if (savedPath) {
        await resetAndHideOverlay();
      }
    } catch (err) {
      showToast(`保存截图失败：${String(err)}`);
    }
  }, [buildCurrentPng, resetAndHideOverlay, showToast]);

  const handleCreateStaticPin = useCallback(async () => {
    setContextMenu(null);
    if (!meta || !selection) return;
    try {
      const png = await buildCurrentPng();
      if (!png) return;
      const screenX = meta.virtualX + selection.x;
      const screenY = meta.virtualY + selection.y;
      await resetAndHideOverlay();
      await createStaticPin(png, screenX, screenY, selection.width, selection.height);
    } catch (err) {
      showToast(`创建贴图失败：${String(err)}`);
    }
  }, [buildCurrentPng, meta, resetAndHideOverlay, selection, showToast]);

  const handleCreateLivePin = useCallback(async () => {
    setContextMenu(null);
    if (!meta || !selection) return;
    try {
      const screenRect: Rect = {
        x: meta.virtualX + selection.x,
        y: meta.virtualY + selection.y,
        width: selection.width,
        height: selection.height,
      };
      await resetAndHideOverlay();
      await createLivePin(screenRect, settings?.livePinFps);
    } catch (err) {
      showToast(`创建实时动态贴图失败：${String(err)}`);
    }
  }, [meta, resetAndHideOverlay, selection, settings?.livePinFps, showToast]);

  const handleStartRecording = useCallback(
    async (format: RecordingFormat, fps: number, showCursor: boolean) => {
      setContextMenu(null);
      if (!meta || !selection) return;
      try {
        const screenRect: Rect = {
          x: meta.virtualX + selection.x,
          y: meta.virtualY + selection.y,
          width: selection.width,
          height: selection.height,
        };
        await resetAndHideOverlay();
        await startRecording({
          rect: screenRect,
          format,
          fps,
          showCursor,
        });
      } catch (err) {
        showToast(`启动区域录屏失败：${String(err)}`);
      }
    },
    [meta, resetAndHideOverlay, selection, showToast],
  );

  const handleStartScrollCapture = useCallback(async () => {
    setContextMenu(null);
    if (!meta || !selection) return;
    try {
      const screenRect: Rect = {
        x: meta.virtualX + selection.x,
        y: meta.virtualY + selection.y,
        width: selection.width,
        height: selection.height,
      };
      await resetAndHideOverlay();
      await startScrollCapture(screenRect, false);
    } catch (err) {
      showToast(`启动滚动长截图失败：${String(err)}`);
    }
  }, [meta, resetAndHideOverlay, selection, showToast]);

  const handleTriggerOcr = useCallback(async () => {
    setContextMenu(null);
    if (ocrResult) {
      setOcrResult(null);
      return;
    }
    try {
      const png = await buildCurrentPng();
      if (!png) return;
      setIsOcrLoading(true);
      showToast('正在提取图中文字与二维码...', 3000);
      const res = await recognizeImageOcr(png);
      setOcrResult(res);
      if (res.lines.length === 0 && res.qrCodes.length === 0) {
        showToast('未检测到可识别的文字或二维码');
      } else {
        showToast(
          `提取完成：${res.lines.length} 行文字${res.qrCodes.length > 0 ? `，${res.qrCodes.length} 个二维码` : ''}`,
        );
      }
    } catch (err) {
      showToast(`提取文字失败：${String(err)}`, 2800);
    } finally {
      setIsOcrLoading(false);
    }
  }, [buildCurrentPng, ocrResult, showToast]);

  // 键盘快捷键（完全对齐微信 PC 截屏习惯）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 输入法选词期间由输入法处理回车、Esc 等按键。
      if (e.isComposing || e.keyCode === 229) return;
      if (textDraft) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setTextDraft(null);
        } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commitTextDraft();
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (contextMenu) {
          setContextMenu(null);
        } else if (ocrResult) {
          setOcrResult(null);
        } else {
          void handleCancel();
        }
        return;
      }

      // Shift 切换放大镜取色格式（RGB -> HEX -> HSL）
      if (e.key === 'Shift' && (!selection || isAdjustingEdge)) {
        setColorMode((m) => (m === 'rgb' ? 'hex' : m === 'hex' ? 'hsl' : 'rgb'));
        return;
      }

      // C 键无选区时直接复制当前光标像素色值并退出（微信同款取色快捷键）
      if (e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey && !selection && meta) {
        e.preventDefault();
        const rgba = samplePixelColor(rgbaRef.current, meta.width, meta.height, mousePixel.x, mousePixel.y);
        const val =
          colorMode === 'rgb' ? formatRgb(rgba) : colorMode === 'hex' ? rgbToHex(rgba) : rgbToHsl(rgba);
        void copyText(val).then(() => {
          showToast(`已复制色值 ${val}`);
          setTimeout(() => void resetAndHideOverlay(), 350);
        });
        return;
      }

      // Ctrl+A 快速全选整个屏幕
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && meta && !ocrResult) {
        e.preventDefault();
        setSelection(monitorAt(meta, mousePixel));
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) ann.redo();
        else ann.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        ann.redo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selection && !ocrResult) {
        e.preventDefault();
        void handleCopy();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && selection) {
        e.preventDefault();
        void handleSave();
        return;
      }
      if (e.key === 'Enter' && selection) {
        e.preventDefault();
        void handleCopy();
        return;
      }
      if (e.key === 'F3' && selection) {
        e.preventDefault();
        void handleCreateStaticPin();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && ann.selectedId) {
        e.preventDefault();
        ann.deleteSelected();
        return;
      }

      // 方向键 1px / 10px 精调选区位置
      if (selection && meta && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        setSelection((prev) =>
          prev
            ? applySelectionHandleDrag(prev, 'move', dx, dy, meta.width, meta.height)
            : prev,
        );
        return;
      }

      if (selection && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const keyMap: Record<string, typeof ann.activeTool> = {
          r: 'rect',
          o: 'ellipse',
          a: 'arrow',
          p: 'pen',
          m: 'mosaic',
          b: 'blur',
          t: 'text',
          n: 'step',
          h: 'highlighter',
        };
        const mapped = keyMap[e.key.toLowerCase()];
        if (mapped) {
          ann.toggleTool(mapped);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    ann,
    colorMode,
    commitTextDraft,
    contextMenu,
    handleCancel,
    handleCopy,
    handleCreateStaticPin,
    handleSave,
    isAdjustingEdge,
    meta,
    mousePixel.x,
    mousePixel.y,
    ocrResult,
    resetAndHideOverlay,
    selection,
    showToast,
    textDraft,
  ]);

  const screenBounds = useCallback((point: Point) => {
    if (!meta) return { x: 0, y: 0, ...viewport };
    return bitmapRectToCss(monitorAt(meta, point), viewport.width, viewport.height, meta.width, meta.height);
  }, [meta, viewport]);

  // 鼠标按下交互分发（100% 复刻微信选区、右键菜单、重选与绘图手感）
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!meta) {
      if (e.button === 2) {
        e.preventDefault();
        void handleCancel();
      }
      return;
    }

    const pt = clientToBitmapPoint(
      e.clientX,
      e.clientY,
      viewport.width,
      viewport.height,
      meta.width,
      meta.height,
    );

    if (e.button === 2) {
      e.preventDefault();
      if (textDraft) {
        setTextDraft(null);
        return;
      }
      if (ocrResult) {
        setOcrResult(null);
        return;
      }
      if (!selection) {
        // 微信规则：未框选时右键直接退出截屏
        void handleCancel();
        return;
      }

      const insideSel =
        pt.x >= selection.x &&
        pt.x <= selection.x + selection.width &&
        pt.y >= selection.y &&
        pt.y <= selection.y + selection.height;

      if (insideSel) {
        // 微信规则：在选区内右键弹出清爽快捷菜单
        const bounds = screenBounds(pt);
        setContextMenu({
          x: Math.min(e.clientX, bounds.x + bounds.width - 176),
          y: Math.min(e.clientY, bounds.y + bounds.height - 230),
        });
      } else {
        // 微信规则：在选区外右键取消选区，立即重新选择
        handleReselect();
      }
      return;
    }

    if (e.button !== 0) return;

    if (contextMenu) {
      setContextMenu(null);
      return;
    }

    if (textDraft) {
      commitTextDraft();
      return;
    }

    if (!selection) {
      setIsAdjustingEdge(true);
      interactionRef.current = { kind: 'creating-selection', start: pt };
      return;
    }

    const scaleTol = Math.max(8, (10 * meta.width) / Math.max(1, viewport.width));
    const handle = hitTestSelectionHandle(pt, selection, scaleTol);

    if (handle && handle !== 'move') {
      setIsAdjustingEdge(true);
      interactionRef.current = {
        kind: 'adjusting-selection',
        handle,
        start: pt,
        origin: selection,
      };
      return;
    }

    const insideSelection = handle === 'move';
    if (insideSelection && ann.activeTool !== 'select') {
      if (ann.activeTool === 'text') {
        // 阻止画布在 mousedown 默认动作中夺回焦点，否则新建的输入框会立即失焦并提交空内容。
        e.preventDefault();
        setTextDraft({ x: pt.x, y: pt.y, text: '' });
        return;
      }
      if (ann.activeTool === 'step') {
        ann.addItem({
          id: crypto.randomUUID(),
          type: 'step',
          x: pt.x,
          y: pt.y,
          number: ann.nextStepNumber,
          radius: 14 + ann.style.strokeWidth,
          color: ann.style.color,
          strokeWidth: ann.style.strokeWidth,
        });
        return;
      }

      const id = crypto.randomUUID();
      let newItem: AnnotationItem;
      switch (ann.activeTool) {
        case 'rect':
          newItem = {
            id,
            type: 'rect',
            x: pt.x,
            y: pt.y,
            width: 0,
            height: 0,
            color: ann.style.color,
            strokeWidth: ann.style.strokeWidth,
            filled: ann.style.filled,
          };
          break;
        case 'ellipse':
          newItem = {
            id,
            type: 'ellipse',
            x: pt.x,
            y: pt.y,
            width: 0,
            height: 0,
            color: ann.style.color,
            strokeWidth: ann.style.strokeWidth,
            filled: ann.style.filled,
          };
          break;
        case 'arrow':
          newItem = {
            id,
            type: 'arrow',
            start: pt,
            end: pt,
            color: ann.style.color,
            strokeWidth: ann.style.strokeWidth,
          };
          break;
        case 'line':
          newItem = {
            id,
            type: 'line',
            start: pt,
            end: pt,
            color: ann.style.color,
            strokeWidth: ann.style.strokeWidth,
          };
          break;
        case 'pen':
        case 'highlighter':
          newItem = {
            id,
            type: ann.activeTool,
            points: [pt],
            color: ann.style.color,
            strokeWidth: ann.style.strokeWidth,
          };
          break;
        case 'mosaic':
        case 'blur':
          newItem = {
            id,
            type: ann.activeTool,
            points: [pt],
            color: ann.style.color,
            strokeWidth: ann.style.strokeWidth,
            blockSize: ann.style.mosaicBlockSize,
          };
          break;
      }

      setDraftAnnotation(newItem);
      interactionRef.current = { kind: 'drawing-annotation', item: newItem };
      return;
    }

    if (insideSelection) {
      const hitItem = hitTestAnnotations(pt, ann.items, scaleTol);
      if (hitItem) {
        ann.setSelectedId(hitItem.id);
        ann.pushSnapshotBeforeLiveEdit();
        interactionRef.current = {
          kind: 'moving-annotation',
          id: hitItem.id,
          start: pt,
          originItem: hitItem,
        };
      } else {
        ann.setSelectedId(null);
        interactionRef.current = {
          kind: 'adjusting-selection',
          handle: 'move',
          start: pt,
          origin: selection,
        };
      }
    }
  };

  const processPointerMove = useCallback(
    (clientX: number, clientY: number) => {
      if (!meta) return;
      setMouseClient({ x: clientX, y: clientY });
      const pt = clientToBitmapPoint(
        clientX,
        clientY,
        viewport.width,
        viewport.height,
        meta.width,
        meta.height,
      );
      setMousePixel(pt);

      const mode = interactionRef.current;

      if (mode.kind === 'creating-selection') {
        const nextRect = normalizeRect(mode.start, pt, meta.width, meta.height);
        if (nextRect.width >= 4 || nextRect.height >= 4) {
          setSelection(nextRect);
        }
        return;
      }

      if (mode.kind === 'adjusting-selection') {
        const dx = pt.x - mode.start.x;
        const dy = pt.y - mode.start.y;
        setSelection(
          applySelectionHandleDrag(mode.origin, mode.handle, dx, dy, meta.width, meta.height),
        );
        return;
      }

      if (mode.kind === 'drawing-annotation') {
        const cur = mode.item;
        let updated: AnnotationItem = cur;
        if (cur.type === 'rect' || cur.type === 'ellipse') {
          const rect = normalizeRect({ x: cur.x, y: cur.y }, pt, meta.width, meta.height);
          updated = {
            ...cur,
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          };
        } else if (cur.type === 'arrow' || cur.type === 'line') {
          updated = { ...cur, end: pt };
        } else if (
          cur.type === 'pen' ||
          cur.type === 'highlighter' ||
          cur.type === 'mosaic' ||
          cur.type === 'blur'
        ) {
          const last = cur.points[cur.points.length - 1];
          if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2.5) {
            updated = { ...cur, points: [...cur.points, pt] };
            mode.item = updated;
          }
        }
        setDraftAnnotation(updated);
        return;
      }

      if (mode.kind === 'moving-annotation') {
        const dx = pt.x - mode.start.x;
        const dy = pt.y - mode.start.y;
        ann.updateItemLive(moveAnnotation(mode.originItem, dx, dy));
        return;
      }

      if (!selection) {
        const hit = hitTestDetectedWindow(pt, meta.windows, meta.width, meta.height);
        // 仅在命中窗口边界真正变化时更新 state，消除 120Hz 全屏 4K Canvas 无意义重绘
        setHoveredWin((prev) => {
          if (
            prev?.hwnd === hit?.hwnd &&
            prev?.rect.x === hit?.rect.x &&
            prev?.rect.y === hit?.rect.y &&
            prev?.rect.width === hit?.rect.width &&
            prev?.rect.height === hit?.rect.height
          ) {
            return prev;
          }
          return hit;
        });
        setCursorCss('crosshair');
      } else {
        const scaleTol = Math.max(8, (10 * meta.width) / Math.max(1, viewport.width));
        const handle = hitTestSelectionHandle(pt, selection, scaleTol);
        if (handle && handle !== 'move') {
          setCursorCss(getCursorForHandle(handle));
        } else if (handle === 'move') {
          if (ann.activeTool === 'select') {
            setCursorCss('move');
          } else if (ann.activeTool === 'text') {
            setCursorCss('text');
          } else {
            setCursorCss('crosshair');
          }
        } else {
          setCursorCss('default');
        }
      }
    },
    [ann, meta, selection, viewport.height, viewport.width],
  );

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    pendingMouseRef.current = { clientX: e.clientX, clientY: e.clientY };
    if (mouseRafRef.current !== null) return;
    mouseRafRef.current = requestAnimationFrame(() => {
      mouseRafRef.current = null;
      const latest = pendingMouseRef.current;
      if (latest) {
        processPointerMove(latest.clientX, latest.clientY);
      }
    });
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    const mode = interactionRef.current;
    interactionRef.current = { kind: 'idle' };
    setIsAdjustingEdge(false);

    if (mode.kind === 'creating-selection' && meta) {
      // 快速跨屏拖选时，最后一次 mousemove 可能尚未绘制。
      const end = clientToBitmapPoint(e.clientX, e.clientY, viewport.width, viewport.height, meta.width, meta.height);
      const rect = normalizeRect(mode.start, end, meta.width, meta.height);
      const hit = hitTestDetectedWindow(end, meta.windows, meta.width, meta.height);
      setSelection(rect.width >= 4 || rect.height >= 4 ? rect : hit?.rect ?? null);
      return;
    }

    if (mode.kind === 'drawing-annotation' && draftAnnotation) {
      const isTiny =
        (draftAnnotation.type === 'rect' || draftAnnotation.type === 'ellipse') &&
        draftAnnotation.width < 4 &&
        draftAnnotation.height < 4;
      if (!isTiny) {
        ann.addItem(draftAnnotation);
      }
      setDraftAnnotation(null);
    }
  };

  const handleDoubleClick = () => {
    if (
      selection &&
      ann.activeTool === 'select' &&
      !ocrResult &&
      !contextMenu &&
      (settings?.autoCopyOnDoubleClick ?? true)
    ) {
      void handleCopy();
    }
  };

  const cssSelection = useMemo(() => {
    if (!selection || !meta) return null;
    return bitmapRectToCss(selection, viewport.width, viewport.height, meta.width, meta.height);
  }, [meta, selection, viewport.height, viewport.width]);

  // 微信风格工具栏定位：默认右对齐紧贴选区下方；底部不够翻至选区上方；上下都满屏时收入选区右下角内部
  const toolbarLayout = useMemo(() => {
    if (!cssSelection || !selection) return null;
    const bounds = screenBounds({
      x: selection.x + selection.width - 1,
      y: selection.y + selection.height - 1,
    });
    const estWidth = 620;
    const estHeight = 84;
    const margin = 8;
    const right = Math.min(bounds.x + bounds.width - margin, cssSelection.x + cssSelection.width);
    const bottom = Math.min(bounds.y + bounds.height, cssSelection.y + cssSelection.height);
    const x = Math.max(bounds.x + margin, right - estWidth);
    if (bounds.y + bounds.height - bottom >= estHeight + margin) {
      return { x, y: Math.max(bounds.y, bottom) + margin, placeAbove: false };
    }
    if (cssSelection.y - bounds.y >= estHeight + margin) {
      return { x, y: cssSelection.y - estHeight - margin, placeAbove: true };
    }
    return { x, y: Math.max(bounds.y + margin, bottom - estHeight - margin), placeAbove: true };
  }, [cssSelection, selection, screenBounds]);

  // 尺寸气泡定位：紧贴选区左上角上方，顶部空间不足时自动收入左上角内侧（与微信一致）
  const sizeBadgePos = useMemo(() => {
    if (!meta) return null;
    const target = cssSelection
      ? cssSelection
      : hoveredWin
        ? bitmapRectToCss(hoveredWin.rect, viewport.width, viewport.height, meta.width, meta.height)
        : null;
    if (!target) return null;
    const anchor = selection ?? hoveredWin?.rect;
    if (!anchor) return null;
    const bounds = screenBounds(anchor);
    const insideTop = target.y < bounds.y + 30;
    return {
      left: Math.max(bounds.x + 6, Math.min(target.x, bounds.x + bounds.width - 140)),
      top: Math.min(bounds.y + bounds.height - 30, insideTop ? Math.max(bounds.y, target.y) + 6 : target.y - 26),
    };
  }, [cssSelection, hoveredWin, meta, viewport.height, viewport.width, screenBounds, selection]);

  // 未选区时、拉框时以及拖动 8 向角点调整选区时均显示像素放大镜（微信同款）
  const showMagnifier =
    meta !== null && (!selection || isAdjustingEdge) && mouseClient.x >= 0;

  // 马赛克/模糊/画笔/荧光笔圆形笔刷大小预览环
  const brushPreviewDiameter = useMemo(() => {
    if (!selection || !meta || !cssSelection || ocrResult) return null;
    if (!['mosaic', 'blur', 'pen', 'highlighter'].includes(ann.activeTool)) return null;
    const inside =
      mouseClient.x >= cssSelection.x &&
      mouseClient.x <= cssSelection.x + cssSelection.width &&
      mouseClient.y >= cssSelection.y &&
      mouseClient.y <= cssSelection.y + cssSelection.height;
    if (!inside) return null;

    const cssScale = viewport.width / Math.max(1, meta.width);
    if (ann.activeTool === 'mosaic') return Math.max(12, ann.style.strokeWidth * 5 * cssScale);
    if (ann.activeTool === 'blur') return Math.max(14, ann.style.strokeWidth * 6 * cssScale);
    if (ann.activeTool === 'highlighter') return Math.max(14, ann.style.strokeWidth * 4 * cssScale);
    return Math.max(6, ann.style.strokeWidth * cssScale);
  }, [ann.activeTool, ann.style.strokeWidth, cssSelection, meta, mouseClient.x, mouseClient.y, ocrResult, selection, viewport.width]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        overflow: 'hidden',
        cursor: cursorCss,
      }}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onDoubleClick={handleDoubleClick}
    >
      <canvas
        ref={displayCanvasRef}
        style={{
          width: '100vw',
          height: '100vh',
          display: 'block',
        }}
      />

      {/* 微信同款黑底尺寸气泡 */}
      {meta && sizeBadgePos && (selection || hoveredWin) && (
        <div
          className="tabular-nums"
          style={{
            position: 'fixed',
            left: sizeBadgePos.left,
            top: sizeBadgePos.top,
            padding: '2px 8px',
            borderRadius: 3,
            background: 'rgba(18, 18, 18, 0.82)',
            color: '#ffffff',
            fontSize: 11.5,
            fontWeight: 500,
            pointerEvents: 'none',
            zIndex: 55,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span>
            {selection
              ? `${selection.width} × ${selection.height}`
              : `${hoveredWin!.rect.width} × ${hoveredWin!.rect.height}`}
          </span>
          {!selection && hoveredWin?.title && (
            <span
              style={{
                color: '#cbd5e1',
                maxWidth: 220,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {hoveredWin.title}
            </span>
          )}
        </div>
      )}

      {/* 画笔 / 马赛克实时圆形笔刷预览圈 */}
      {brushPreviewDiameter !== null && (
        <div
          style={{
            position: 'fixed',
            left: mouseClient.x - brushPreviewDiameter / 2,
            top: mouseClient.y - brushPreviewDiameter / 2,
            width: brushPreviewDiameter,
            height: brushPreviewDiameter,
            borderRadius: '50%',
            border: '1.5px solid #07c160',
            boxShadow: '0 0 0 1px rgba(255,255,255,0.85)',
            pointerEvents: 'none',
            zIndex: 62,
          }}
        />
      )}

      {/* 微信风格像素放大镜 */}
      {showMagnifier && meta && (
        <Magnifier
          rgba={rgbaRef.current}
          bitmapWidth={meta.width}
          bitmapHeight={meta.height}
          pixelX={mousePixel.x}
          pixelY={mousePixel.y}
          clientX={mouseClient.x}
          clientY={mouseClient.y}
          bounds={screenBounds(mousePixel)}
          colorMode={colorMode}
          activeSelection={selection}
        />
      )}

      {/* 微信原位文字输入框 */}
      {textDraft && meta && (
        <textarea
          autoFocus
          value={textDraft.text}
          placeholder="输入文字 (点击外部或 Ctrl+Enter 确认)"
          onChange={(e) => setTextDraft({ ...textDraft, text: e.target.value })}
          onBlur={commitTextDraft}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: (textDraft.x / meta.width) * viewport.width,
            top: (textDraft.y / meta.height) * viewport.height,
            minWidth: 160,
            minHeight: 34,
            padding: '4px 8px',
            borderRadius: 4,
            border: '1.5px dashed #07c160',
            background: ann.style.textWithBackground
              ? 'rgba(15, 23, 42, 0.85)'
              : 'rgba(0, 0, 0, 0.28)',
            color: ann.style.color,
            fontSize: (ann.style.fontSize / meta.height) * viewport.height,
            fontWeight: 600,
            outline: 'none',
            userSelect: 'text',
            resize: 'both',
            zIndex: 80,
          }}
        />
      )}

      {/* 选区内离线 OCR 划词选字层 */}
      {ocrResult && selection && cssSelection && (
        <div
          style={{
            position: 'fixed',
            left: cssSelection.x,
            top: cssSelection.y,
            width: cssSelection.width,
            height: cssSelection.height,
            zIndex: 58,
          }}
        >
          <OcrSelectionLayer
            result={ocrResult}
            imageWidth={selection.width}
            imageHeight={selection.height}
            onCopyText={(txt) => {
              void copyText(txt).then(() => showToast('已复制提取的文字'));
            }}
            onClose={() => setOcrResult(null)}
          />
        </div>
      )}

      {/* 微信风格悬浮主工具栏 */}
      {selection && toolbarLayout && selection.width >= 6 && selection.height >= 6 && !isAdjustingEdge && (
        <AnnotationToolbar
          x={toolbarLayout.x}
          y={toolbarLayout.y}
          placeAbove={toolbarLayout.placeAbove}
          activeTool={ann.activeTool}
          onToggleTool={(t) => {
            setOcrResult(null);
            ann.toggleTool(t);
          }}
          onSelectTool={(t) => {
            setOcrResult(null);
            ann.setActiveTool(t);
          }}
          style={ann.style}
          onUpdateStyle={ann.updateStyle}
          canUndo={ann.canUndo}
          canRedo={ann.canRedo}
          onUndo={ann.undo}
          onRedo={ann.redo}
          isOcrLoading={isOcrLoading}
          ocrActive={ocrResult !== null}
          onTriggerOcr={() => void handleTriggerOcr()}
          onStartScrollCapture={() => void handleStartScrollCapture()}
          onCreateLivePin={() => void handleCreateLivePin()}
          onStartRecording={(fmt, fps, showCursor) =>
            void handleStartRecording(fmt, fps, showCursor)
          }
          onCreateStaticPin={() => void handleCreateStaticPin()}
          onSave={() => void handleSave()}
          onCopy={() => void handleCopy()}
          onCancel={() => void handleCancel()}
        />
      )}

      {/* 微信选区内右键快捷菜单 */}
      {contextMenu && (
        <div
          className="wechat-panel"
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: contextMenu.x,
            top: contextMenu.y,
            width: 164,
            borderRadius: 6,
            padding: 4,
            zIndex: 92,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <WeChatMenuRow label="完成截屏" shortcut="Enter" accent onClick={() => void handleCopy()} />
          <WeChatMenuRow label="另存为..." shortcut="Ctrl+S" onClick={() => void handleSave()} />
          <WeChatMenuRow label="提取图中文字" onClick={() => void handleTriggerOcr()} />
          <WeChatMenuRow label="钉在桌面 (贴图)" shortcut="F3" onClick={() => void handleCreateStaticPin()} />
          <WeChatMenuRow label="实时动态贴图" onClick={() => void handleCreateLivePin()} />
          <div style={{ height: 1, background: 'rgba(0,0,0,0.09)', margin: '2px 4px' }} />
          <WeChatMenuRow label="重新选择区域" onClick={handleReselect} />
          <WeChatMenuRow label="退出截屏" shortcut="Esc" danger onClick={() => void handleCancel()} />
        </div>
      )}

      {toast && <div className="floating-toast">{toast}</div>}
    </div>
  );
};

interface WeChatMenuRowProps {
  label: string;
  shortcut?: string;
  accent?: boolean;
  danger?: boolean;
  onClick: () => void;
}

const WeChatMenuRow: React.FC<WeChatMenuRowProps> = ({
  label,
  shortcut,
  accent,
  danger,
  onClick,
}) => (
  <button
    type="button"
    onClick={onClick}
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      width: '100%',
      padding: '6px 9px',
      borderRadius: 4,
      fontSize: 12,
      fontWeight: accent ? 600 : 400,
      color: accent ? '#07c160' : danger ? '#fa5151' : '#222222',
      textAlign: 'left',
    }}
    onMouseEnter={(e) => {
      e.currentTarget.style.background = danger
        ? 'rgba(250, 81, 81, 0.1)'
        : accent
          ? 'rgba(7, 193, 96, 0.12)'
          : 'rgba(0, 0, 0, 0.06)';
    }}
    onMouseLeave={(e) => {
      e.currentTarget.style.background = 'transparent';
    }}
  >
    <span>{label}</span>
    {shortcut && <span style={{ fontSize: 10.5, color: '#888888' }}>{shortcut}</span>}
  </button>
);
