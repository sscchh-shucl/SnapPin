import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { Camera, Pause, Pin, Play, X } from 'lucide-react';
import {
  closeLivePin,
  getLiveFrame,
  getLivePinMeta,
  getWindowPhysicalBounds,
  setPinPhysicalBounds,
  snapshotLivePin,
  toggleLivePinPause,
} from '@/services/tauri-bridge';
import type { LivePinMeta } from '@/types';

interface LivePinViewerProps {
  liveId: string;
}

/**
 * 实时动态贴图窗口：以 30~60fps 实时镜像屏幕指定区域，天然排除自身采集防递归套娃
 */
export const LivePinViewer: React.FC<LivePinViewerProps> = ({ liveId }) => {
  const [meta, setMeta] = useState<LivePinMeta | null>(null);
  const [paused, setPaused] = useState(false);
  const [opacity, setOpacity] = useState(1);
  const [scale, setScale] = useState(1);
  const [hovered, setHovered] = useState(false);
  const [actualFps, setActualFps] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pausedRef = useRef(false);
  const inFlightRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const label = `live-${liveId}`;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 1500);
  }, []);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    getLivePinMeta(liveId)
      .then((loaded) => {
        if (loaded) {
          setMeta(loaded);
          setPaused(loaded.paused);
          setOpacity(loaded.opacity);
        }
      })
      .catch((err) => showToast(`初始化动态贴图失败：${String(err)}`));
  }, [liveId, showToast]);

  // 驱动实时画面拉取与 Canvas 绘制循环（按目标 FPS 节流，严格防止 IPC 堆积）
  useEffect(() => {
    if (!meta) return;
    let alive = true;
    const width = meta.sourceRect.width;
    const height = meta.sourceRect.height;
    const frameIntervalMs = 1000 / Math.max(10, meta.fps);

    let framesThisSec = 0;
    let lastFpsStamp = performance.now();
    let timerId: number | null = null;

    const tick = async () => {
      if (!alive) return;
      const start = performance.now();

      if (!pausedRef.current && !inFlightRef.current) {
        inFlightRef.current = true;
        try {
          const buf = await getLiveFrame(liveId);
          if (alive && canvasRef.current && buf.byteLength === width * height * 4) {
            const ctx = canvasRef.current.getContext('2d');
            if (ctx) {
              const imgData = new ImageData(new Uint8ClampedArray(buf), width, height);
              ctx.putImageData(imgData, 0, 0);
            }
            framesThisSec += 1;
            const now = performance.now();
            if (now - lastFpsStamp >= 1000) {
              setActualFps(Math.round((framesThisSec * 1000) / (now - lastFpsStamp)));
              framesThisSec = 0;
              lastFpsStamp = now;
            }
          }
        } catch {
          // 忽略单帧采集瞬断
        } finally {
          inFlightRef.current = false;
        }
      }

      if (!alive) return;
      const elapsed = performance.now() - start;
      const delay = Math.max(4, frameIntervalMs - elapsed);
      timerId = window.setTimeout(() => void tick(), delay);
    };

    void tick();

    return () => {
      alive = false;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [liveId, meta]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void closeLivePin(liveId);
      } else if (e.key === ' ') {
        e.preventDefault();
        void toggleLivePinPause(liveId).then(setPaused);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [liveId]);

  const handleWheel = useCallback(
    async (e: React.WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey) {
        const delta = e.deltaY < 0 ? 0.08 : -0.08;
        setOpacity((prev) => {
          const next = Math.max(0.15, Math.min(1, Number((prev + delta).toFixed(2))));
          showToast(`透明度 ${Math.round(next * 100)}%`);
          return next;
        });
        return;
      }
      if (!meta) return;
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const nextScale = Math.max(0.25, Math.min(4, scale * factor));
      const nextW = Math.max(80, Math.round(meta.sourceRect.width * nextScale));
      const nextH = Math.max(60, Math.round(meta.sourceRect.height * nextScale));
      try {
        const cur = await getWindowPhysicalBounds(label);
        await setPinPhysicalBounds(
          label,
          cur.x + (cur.width - nextW) / 2,
          cur.y + (cur.height - nextH) / 2,
          nextW,
          nextH,
        );
        setScale(nextScale);
      } catch {
        // 忽略
      }
    },
    [label, meta, scale, showToast],
  );

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onMouseDown={(e) => {
        if (e.button === 0) {
          void getCurrentWebviewWindow().startDragging();
        }
      }}
      onWheel={(e) => void handleWheel(e)}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: 'fixed',
        inset: 0,
        opacity,
        background: '#080c14',
        border: paused
          ? '2px solid rgba(245, 158, 11, 0.9)'
          : hovered
            ? '2px solid rgba(52, 211, 153, 0.95)'
            : '1.5px solid rgba(52, 211, 153, 0.5)',
        borderRadius: 6,
        overflow: 'hidden',
        cursor: 'grab',
      }}
    >
      {meta && (
        <canvas
          ref={canvasRef}
          width={meta.sourceRect.width}
          height={meta.sourceRect.height}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            display: 'block',
          }}
        />
      )}

      {/* 左上角实时 LIVE 状态徽标 */}
      <div
        className="glass-panel tabular-nums"
        style={{
          position: 'absolute',
          top: 6,
          left: 6,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '2px 8px',
          borderRadius: 999,
          fontSize: 10,
          fontWeight: 700,
          pointerEvents: 'none',
          opacity: hovered || paused ? 1 : 0.72,
          transition: 'opacity 0.15s ease',
        }}
      >
        <span
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: paused ? '#f59e0b' : '#34d399',
            animation: paused ? 'none' : 'pulseDot 1.3s infinite',
          }}
        />
        <span style={{ color: paused ? '#fbbf24' : '#6ee7b7' }}>
          {paused ? '已暂停' : `LIVE ${actualFps}fps`}
        </span>
      </div>

      {/* 悬停右上角实时操作控制条 */}
      {hovered && (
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
          }}
        >
          <button
            type="button"
            className="tool-btn"
            style={{ width: 24, height: 24 }}
            title={paused ? '继续实时刷新 (Space)' : '暂停画面 (Space)'}
            onClick={() => void toggleLivePinPause(liveId).then(setPaused)}
          >
            {paused ? <Play size={13} color="#34d399" /> : <Pause size={13} color="#fbbf24" />}
          </button>
          <button
            type="button"
            className="tool-btn"
            style={{ width: 24, height: 24 }}
            title="定格当前帧并复制到剪贴板"
            onClick={() =>
              void snapshotLivePin(liveId, false).then(() => showToast('当前画面已复制到剪贴板'))
            }
          >
            <Camera size={13} />
          </button>
          <button
            type="button"
            className="tool-btn"
            style={{ width: 24, height: 24 }}
            title="定格为独立静态贴图"
            onClick={() =>
              void snapshotLivePin(liveId, true).then(() => showToast('已定格为静态贴图'))
            }
          >
            <Pin size={13} color="#38bdf8" />
          </button>
          <button
            type="button"
            className="tool-btn danger"
            style={{ width: 24, height: 24 }}
            title="关闭动态贴图 (Esc)"
            onClick={() => void closeLivePin(liveId)}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {toast && <div className="floating-toast">{toast}</div>}
    </div>
  );
};
