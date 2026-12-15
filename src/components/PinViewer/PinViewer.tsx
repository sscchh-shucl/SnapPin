import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import {
  Check,
  Copy,
  Download,
  FlipHorizontal2,
  FlipVertical2,
  Ghost,
  Pencil,
  RotateCw,
  ScanText,
  Undo2,
  X,
} from 'lucide-react';
import { OcrSelectionLayer } from '@/components/OcrSelectionLayer/OcrSelectionLayer';
import {
  closePin,
  copyImageBytes,
  copyText,
  getPinImage,
  getPinMeta,
  getSettings,
  getWindowPhysicalBounds,
  recognizeImageOcr,
  saveImageWithDialog,
  setPinClickThrough,
  setPinPhysicalBounds,
  updatePinImage,
} from '@/services/tauri-bridge';
import type { AppSettings, OcrResult, PinWindowMeta, Point } from '@/types';

interface ContextMenuState {
  x: number;
  y: number;
}

interface PinStroke {
  color: string;
  width: number;
  points: Point[];
}

interface PinViewerProps {
  pinId: string;
}

/**
 * 静态悬浮贴图窗口：支持拖拽、滚轮无级缩放、Ctrl+滚轮透明度、双击缩略图/关闭、
 * 离线 OCR 图片内划词复制、翻转/旋转、二次涂鸦标注与鼠标穿透
 */
export const PinViewer: React.FC<PinViewerProps> = ({ pinId }) => {
  const [meta, setMeta] = useState<PinWindowMeta | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState({ width: 1, height: 1 });
  const [scale, setScale] = useState(1);
  const [opacity, setOpacity] = useState(1);
  const [isThumbnail, setIsThumbnail] = useState(false);
  const [savedBoundsBeforeThumb, setSavedBoundsBeforeThumb] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [ocrResult, setOcrResult] = useState<OcrResult | null>(null);
  const [isOcrLoading, setIsOcrLoading] = useState(false);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [strokes, setStrokes] = useState<PinStroke[]>([]);
  const [penColor, setPenColor] = useState('#ef4444');
  const [toast, setToast] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);

  const pngBytesRef = useRef<Uint8Array | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingStrokeRef = useRef<PinStroke | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const label = `pin-${pinId}`;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 1600);
  }, []);

  // 加载贴图元数据与 PNG 二进制图像
  useEffect(() => {
    let revokedUrl: string | null = null;
    getSettings().then(setSettings).catch(() => {});

    Promise.all([getPinMeta(pinId), getPinImage(pinId)])
      .then(([loadedMeta, buf]) => {
        if (loadedMeta) {
          setMeta(loadedMeta);
          setOpacity(loadedMeta.opacity);
        }
        const bytes = new Uint8Array(buf);
        pngBytesRef.current = bytes;
        const blob = new Blob([bytes], { type: 'image/png' });
        const url = URL.createObjectURL(blob);
        revokedUrl = url;
        setImageUrl(url);
      })
      .catch((err) => showToast(`加载贴图失败：${String(err)}`));

    return () => {
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [pinId, showToast]);

  // 渲染二次涂鸦层
  const redrawAnnotateCanvas = useCallback(() => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const all = drawingStrokeRef.current ? [...strokes, drawingStrokeRef.current] : strokes;
    for (const s of all) {
      if (s.points.length === 0) continue;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i].x, s.points[i].y);
      }
      ctx.stroke();
      ctx.restore();
    }
  }, [strokes]);

  useEffect(() => {
    redrawAnnotateCanvas();
  }, [redrawAnnotateCanvas]);

  // 将当前变换（翻转/旋转）及涂鸦合成输出高清 PNG
  const buildCompositePng = useCallback(async (): Promise<Uint8Array> => {
    const img = imgRef.current;
    if (!img || (!flipH && !flipV && rotation === 0 && strokes.length === 0)) {
      return pngBytesRef.current ?? new Uint8Array();
    }

    const rotated = rotation % 180 !== 0;
    const outW = rotated ? naturalSize.height : naturalSize.width;
    const outH = rotated ? naturalSize.width : naturalSize.height;

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return pngBytesRef.current ?? new Uint8Array();

    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
    ctx.drawImage(img, -naturalSize.width / 2, -naturalSize.height / 2);
    ctx.restore();

    if (strokes.length > 0 && drawCanvasRef.current) {
      ctx.drawImage(drawCanvasRef.current, 0, 0, outW, outH);
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
    });
    return new Uint8Array(await blob.arrayBuffer());
  }, [flipH, flipV, naturalSize.height, naturalSize.width, rotation, strokes.length]);

  const handleCopyImage = useCallback(async () => {
    try {
      const png = await buildCompositePng();
      await copyImageBytes(png);
      showToast('已复制贴图到剪贴板');
    } catch (err) {
      showToast(`复制失败：${String(err)}`);
    }
  }, [buildCompositePng, showToast]);

  const handleSaveImage = useCallback(async () => {
    try {
      const png = await buildCompositePng();
      const path = await saveImageWithDialog(png, `SnapPin_Pin_${Date.now()}.png`);
      if (path) showToast('贴图已保存');
    } catch (err) {
      showToast(`保存失败：${String(err)}`);
    }
  }, [buildCompositePng, showToast]);

  const handleRunOcr = useCallback(async () => {
    setContextMenu(null);
    if (ocrResult) {
      setOcrResult(null);
      return;
    }
    try {
      setIsOcrLoading(true);
      showToast('正在离线识别贴图文字...');
      const png = await buildCompositePng();
      const res = await recognizeImageOcr(png);
      setOcrResult(res);
      if (res.lines.length === 0 && res.qrCodes.length === 0) {
        showToast('未检测到文字或二维码');
      } else {
        showToast(`识别出 ${res.lines.length} 行文字，可直接划选复制`);
      }
    } catch (err) {
      showToast(`OCR 失败：${String(err)}`);
    } finally {
      setIsOcrLoading(false);
    }
  }, [buildCompositePng, ocrResult, showToast]);

  const handleCommitAnnotations = useCallback(async () => {
    try {
      const png = await buildCompositePng();
      pngBytesRef.current = png;
      const rotated = rotation % 180 !== 0;
      const newW = rotated ? naturalSize.height : naturalSize.width;
      const newH = rotated ? naturalSize.width : naturalSize.height;
      await updatePinImage(pinId, newW, newH, png);
      const blob = new Blob([png.slice().buffer], { type: 'image/png' });
      const nextUrl = URL.createObjectURL(blob);
      setImageUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setStrokes([]);
      setFlipH(false);
      setFlipV(false);
      setRotation(0);
      setAnnotateMode(false);
      showToast('标注已应用到贴图');
    } catch (err) {
      showToast(`应用标注失败：${String(err)}`);
    }
  }, [buildCompositePng, naturalSize.height, naturalSize.width, pinId, rotation, showToast]);

  // 滚轮缩放与 Ctrl+滚轮透明度调节
  const handleWheel = useCallback(
    async (e: React.WheelEvent) => {
      e.preventDefault();
      setContextMenu(null);

      if (e.ctrlKey) {
        const delta = e.deltaY < 0 ? 0.08 : -0.08;
        setOpacity((prev) => {
          const next = Math.max(0.15, Math.min(1, Number((prev + delta).toFixed(2))));
          showToast(`透明度 ${Math.round(next * 100)}%`);
          return next;
        });
        return;
      }

      if (isThumbnail || !meta) return;

      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const nextScale = Math.max(0.2, Math.min(5.0, scale * factor));
      const baseW = rotation % 180 !== 0 ? meta.height : meta.width;
      const baseH = rotation % 180 !== 0 ? meta.width : meta.height;
      const nextW = Math.max(64, Math.round(baseW * nextScale));
      const nextH = Math.max(64, Math.round(baseH * nextScale));

      try {
        const cur = await getWindowPhysicalBounds(label);
        const cx = cur.x + cur.width / 2;
        const cy = cur.y + cur.height / 2;
        await setPinPhysicalBounds(label, cx - nextW / 2, cy - nextH / 2, nextW, nextH);
        setScale(nextScale);
        showToast(`${Math.round(nextScale * 100)}%`);
      } catch {
        // 忽略高频缩放竞态
      }
    },
    [isThumbnail, label, meta, rotation, scale, showToast],
  );

  // 缩略图模式切换（128×128 紧凑图标化）
  const toggleThumbnailMode = useCallback(async () => {
    try {
      const cur = await getWindowPhysicalBounds(label);
      if (!isThumbnail) {
        setSavedBoundsBeforeThumb({ width: cur.width, height: cur.height });
        await setPinPhysicalBounds(label, cur.x, cur.y, 128, 128);
        setIsThumbnail(true);
      } else {
        const targetW = savedBoundsBeforeThumb?.width ?? meta?.width ?? 400;
        const targetH = savedBoundsBeforeThumb?.height ?? meta?.height ?? 300;
        await setPinPhysicalBounds(label, cur.x, cur.y, targetW, targetH);
        setIsThumbnail(false);
      }
    } catch {
      // 忽略窗口查询错误
    }
  }, [isThumbnail, label, meta?.height, meta?.width, savedBoundsBeforeThumb]);

  const handleDoubleClick = useCallback(async () => {
    if (annotateMode || ocrResult) return;
    const action = settings?.pinDoubleClickAction ?? 'thumbnail';
    if (action === 'close') {
      await closePin(pinId);
    } else if (action === 'copyAndClose') {
      await handleCopyImage();
      await closePin(pinId);
    } else {
      await toggleThumbnailMode();
    }
  }, [annotateMode, handleCopyImage, ocrResult, pinId, settings?.pinDoubleClickAction, toggleThumbnailMode]);

  const handleResetScale = useCallback(async () => {
    if (!meta) return;
    setContextMenu(null);
    const cur = await getWindowPhysicalBounds(label);
    const baseW = rotation % 180 !== 0 ? meta.height : meta.width;
    const baseH = rotation % 180 !== 0 ? meta.width : meta.height;
    await setPinPhysicalBounds(label, cur.x, cur.y, baseW, baseH);
    setScale(1);
    setOpacity(1);
    setIsThumbnail(false);
  }, [label, meta, rotation]);

  const handleRotate90 = useCallback(async () => {
    setContextMenu(null);
    const nextRot = (rotation + 90) % 360;
    setRotation(nextRot);
    try {
      const cur = await getWindowPhysicalBounds(label);
      await setPinPhysicalBounds(label, cur.x, cur.y, cur.height, cur.width);
    } catch {
      // 忽略
    }
  }, [label, rotation]);

  const handleEnableClickThrough = useCallback(async () => {
    setContextMenu(null);
    setOpacity((prev) => Math.min(prev, 0.72));
    await setPinClickThrough(pinId, true);
  }, [pinId]);

  // 贴图键盘快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
        } else if (ocrResult) {
          setOcrResult(null);
        } else if (annotateMode) {
          setAnnotateMode(false);
          setStrokes([]);
        } else {
          void closePin(pinId);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !ocrResult) {
        e.preventDefault();
        void handleCopyImage();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveImage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [annotateMode, contextMenu, handleCopyImage, handleSaveImage, ocrResult, pinId]);

  // 左键拖动移动窗口（标注与 OCR 模式下屏蔽拖动）
  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button === 0 && contextMenu) {
      setContextMenu(null);
      return;
    }
    if (e.button !== 0 || ocrResult) return;

    if (annotateMode && drawCanvasRef.current) {
      const rect = drawCanvasRef.current.getBoundingClientRect();
      const pt: Point = {
        x: ((e.clientX - rect.left) / rect.width) * drawCanvasRef.current.width,
        y: ((e.clientY - rect.top) / rect.height) * drawCanvasRef.current.height,
      };
      drawingStrokeRef.current = { color: penColor, width: 4, points: [pt] };
      redrawAnnotateCanvas();
      return;
    }

    // 调用 Tauri 原生窗口拖拽，拖动延迟为零
    void getCurrentWebviewWindow().startDragging();
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!annotateMode || !drawingStrokeRef.current || !drawCanvasRef.current) return;
    const rect = drawCanvasRef.current.getBoundingClientRect();
    const pt: Point = {
      x: ((e.clientX - rect.left) / rect.width) * drawCanvasRef.current.width,
      y: ((e.clientY - rect.top) / rect.height) * drawCanvasRef.current.height,
    };
    drawingStrokeRef.current.points.push(pt);
    redrawAnnotateCanvas();
  };

  const handleMouseUp = () => {
    if (drawingStrokeRef.current) {
      const finished = drawingStrokeRef.current;
      drawingStrokeRef.current = null;
      setStrokes((prev) => [...prev, finished]);
    }
  };

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onDoubleClick={() => void handleDoubleClick()}
      onWheel={(e) => void handleWheel(e)}
      onContextMenu={(e) => {
        e.preventDefault();
        setContextMenu({
          x: Math.min(e.clientX, Math.max(8, window.innerWidth - 180)),
          y: Math.min(e.clientY, Math.max(8, window.innerHeight - 280)),
        });
      }}
      style={{
        position: 'fixed',
        inset: 0,
        opacity,
        border: hovered ? '2px solid rgba(56, 189, 248, 0.85)' : '1px solid rgba(255, 255, 255, 0.2)',
        borderRadius: isThumbnail ? 14 : 4,
        overflow: 'hidden',
        background: '#0b0f19',
        cursor: annotateMode ? 'crosshair' : ocrResult ? 'text' : 'grab',
        transition: 'border-color 0.12s ease',
      }}
    >
      {imageUrl && (
        <img
          ref={imgRef}
          src={imageUrl}
          alt="Pin"
          draggable={false}
          onLoad={(e) => {
            setNaturalSize({
              width: e.currentTarget.naturalWidth,
              height: e.currentTarget.naturalHeight,
            });
          }}
          style={{
            width: '100%',
            height: '100%',
            objectFit: isThumbnail ? 'cover' : 'contain',
            display: 'block',
            transform: `rotate(${rotation}deg) scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`,
          }}
        />
      )}

      {/* 贴图二次涂鸦画布 */}
      {annotateMode && (
        <canvas
          ref={drawCanvasRef}
          width={naturalSize.width}
          height={naturalSize.height}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            zIndex: 25,
          }}
        />
      )}

      {/* 贴图二次涂鸦迷你工具栏 */}
      {annotateMode && (
        <div
          className="glass-panel"
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            bottom: 8,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '4px 8px',
            borderRadius: 9,
            zIndex: 40,
          }}
        >
          {['#ef4444', '#f59e0b', '#22c55e', '#38bdf8', '#ffffff'].map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setPenColor(c)}
              style={{
                width: 15,
                height: 15,
                borderRadius: '50%',
                background: c,
                border: penColor === c ? '2px solid #38bdf8' : '1px solid rgba(255,255,255,0.4)',
              }}
            />
          ))}
          <button
            type="button"
            className="tool-btn"
            style={{ width: 24, height: 24 }}
            title="撤销上一笔"
            onClick={() => setStrokes((prev) => prev.slice(0, -1))}
          >
            <Undo2 size={13} />
          </button>
          <button
            type="button"
            className="tool-btn primary"
            style={{ width: 24, height: 24 }}
            title="应用涂鸦"
            onClick={() => void handleCommitAnnotations()}
          >
            <Check size={13} />
          </button>
          <button
            type="button"
            className="tool-btn danger"
            style={{ width: 24, height: 24 }}
            title="取消"
            onClick={() => {
              setAnnotateMode(false);
              setStrokes([]);
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* 悬停快捷浮标 */}
      {hovered && !annotateMode && !ocrResult && !isThumbnail && (
        <div
          className="glass-panel"
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'absolute',
            top: 6,
            right: 6,
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            padding: '2px 4px',
            borderRadius: 7,
            zIndex: 35,
          }}
        >
          <button
            type="button"
            className="tool-btn"
            style={{ width: 24, height: 24 }}
            title="离线 OCR 划词复制"
            disabled={isOcrLoading}
            onClick={() => void handleRunOcr()}
          >
            <ScanText size={13} />
          </button>
          <button
            type="button"
            className="tool-btn"
            style={{ width: 24, height: 24 }}
            title="涂鸦标注"
            onClick={() => setAnnotateMode(true)}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            className="tool-btn"
            style={{ width: 24, height: 24 }}
            title="复制图片 (Ctrl+C)"
            onClick={() => void handleCopyImage()}
          >
            <Copy size={13} />
          </button>
          <button
            type="button"
            className="tool-btn danger"
            style={{ width: 24, height: 24 }}
            title="关闭贴图 (Esc)"
            onClick={() => void closePin(pinId)}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* 贴图内离线 OCR 划词层 */}
      {ocrResult && (
        <OcrSelectionLayer
          result={ocrResult}
          imageWidth={naturalSize.width}
          imageHeight={naturalSize.height}
          onCopyText={(txt) => void copyText(txt).then(() => showToast('已复制识别文字'))}
          onClose={() => setOcrResult(null)}
        />
      )}

      {/* 自定义右键上下文菜单 */}
      {contextMenu && (
        <div
          className="glass-panel"
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: contextMenu.x,
            top: contextMenu.y,
            width: 172,
            borderRadius: 10,
            padding: 5,
            zIndex: 90,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <MenuAction icon={<Copy size={13} />} label="复制图片" shortcut="Ctrl+C" onClick={() => { setContextMenu(null); void handleCopyImage(); }} />
          <MenuAction icon={<Download size={13} />} label="另存为..." shortcut="Ctrl+S" onClick={() => { setContextMenu(null); void handleSaveImage(); }} />
          <MenuAction icon={<ScanText size={13} />} label={ocrResult ? '关闭 OCR' : '文字识别 OCR'} onClick={() => void handleRunOcr()} />
          <MenuAction icon={<Pencil size={13} />} label="涂鸦标注" onClick={() => { setContextMenu(null); setAnnotateMode(true); }} />
          <div style={{ height: 1, background: 'var(--border-subtle)', margin: '3px 4px' }} />
          <MenuAction icon={<FlipHorizontal2 size={13} />} label="水平翻转" onClick={() => { setContextMenu(null); setFlipH((v) => !v); }} />
          <MenuAction icon={<FlipVertical2 size={13} />} label="垂直翻转" onClick={() => { setContextMenu(null); setFlipV((v) => !v); }} />
          <MenuAction icon={<RotateCw size={13} />} label="顺时针旋转 90°" onClick={() => void handleRotate90()} />
          <MenuAction icon={<Ghost size={13} />} label="鼠标穿透" onClick={() => void handleEnableClickThrough()} />
          <MenuAction label="重置缩放与透明 (100%)" onClick={() => void handleResetScale()} />
          <div style={{ height: 1, background: 'var(--border-subtle)', margin: '3px 4px' }} />
          <MenuAction icon={<X size={13} />} label="关闭贴图" shortcut="Esc" danger onClick={() => void closePin(pinId)} />
        </div>
      )}

      {toast && <div className="floating-toast">{toast}</div>}
    </div>
  );
};

interface MenuActionProps {
  icon?: React.ReactNode;
  label: string;
  shortcut?: string;
  danger?: boolean;
  onClick: () => void;
}

const MenuAction: React.FC<MenuActionProps> = ({ icon, label, shortcut, danger, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      width: '100%',
      padding: '6px 8px',
      borderRadius: 6,
      fontSize: 12,
      color: danger ? '#fb7185' : 'var(--text-primary)',
      textAlign: 'left',
    }}
    onMouseEnter={(e) => {
      e.currentTarget.style.background = danger
        ? 'rgba(244, 63, 94, 0.16)'
        : 'rgba(255, 255, 255, 0.1)';
    }}
    onMouseLeave={(e) => {
      e.currentTarget.style.background = 'transparent';
    }}
  >
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
      {icon}
      {label}
    </span>
    {shortcut && <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{shortcut}</span>}
  </button>
);
