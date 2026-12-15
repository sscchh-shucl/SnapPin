import React, { useEffect, useRef, useState } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { Copy, Download, Pause, Pin, Play, X } from 'lucide-react';
import {
  cancelScrollCapture,
  finishScrollCapture,
  getScrollPreview,
  getScrollStatus,
  toggleScrollAuto,
} from '@/services/tauri-bridge';
import type { ScrollSessionStatus } from '@/types';

/**
 * 滚动长截图侧边实时拼接预览窗：展示拼接缩略图、自动/手动滚动切换及完成输出动作
 */
export const ScrollHud: React.FC = () => {
  const [status, setStatus] = useState<ScrollSessionStatus | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const previewScrollRef = useRef<HTMLDivElement | null>(null);
  const lastFrameCountRef = useRef(0);

  useEffect(() => {
    let alive = true;
    let currentObjUrl: string | null = null;

    const refresh = async () => {
      try {
        const s = await getScrollStatus();
        if (!alive || !s) return;
        setStatus(s);

        if (s.frameCount !== lastFrameCountRef.current || !currentObjUrl) {
          lastFrameCountRef.current = s.frameCount;
          const buf = await getScrollPreview();
          if (!alive) return;
          const nextUrl = URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
          if (currentObjUrl) URL.revokeObjectURL(currentObjUrl);
          currentObjUrl = nextUrl;
          setPreviewUrl(nextUrl);

          // 拼接增长后自动滚至最底部，让用户实时看到最新衔接效果
          requestAnimationFrame(() => {
            if (previewScrollRef.current) {
              previewScrollRef.current.scrollTop = previewScrollRef.current.scrollHeight;
            }
          });
        }
      } catch {
        // 忽略单次轮询失败
      }
    };

    void refresh();
    const timer = window.setInterval(() => void refresh(), 280);
    return () => {
      alive = false;
      window.clearInterval(timer);
      if (currentObjUrl) URL.revokeObjectURL(currentObjUrl);
    };
  }, []);

  const handleToggleAuto = async () => {
    if (!status) return;
    const next = await toggleScrollAuto(!status.autoScroll);
    setStatus(next);
  };

  const handleFinish = async (action: 'copy' | 'pin' | 'save') => {
    if (busy) return;
    setBusy(true);
    try {
      await finishScrollCapture(action);
    } catch {
      setBusy(false);
    }
  };

  return (
    <div
      className="glass-panel"
      style={{
        position: 'fixed',
        inset: 4,
        borderRadius: 12,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* 标题栏（可拖动） */}
      <div
        onMouseDown={(e) => {
          if (e.button === 0) void getCurrentWebviewWindow().startDragging();
        }}
        style={{
          padding: '10px 12px',
          borderBottom: '1px solid var(--border-subtle)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: 'grab',
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 13 }}>滚动长截图</div>
          <div className="tabular-nums" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
            {status
              ? `${status.stitchedWidth} × ${status.stitchedHeight} px · ${status.frameCount} 段`
              : '正在准备...'}
          </div>
        </div>
        <button
          type="button"
          className="tool-btn danger"
          style={{ width: 24, height: 24 }}
          title="取消长截图"
          onClick={() => void cancelScrollCapture()}
        >
          <X size={14} />
        </button>
      </div>

      {/* 提示信息 */}
      <div
        style={{
          padding: '6px 12px',
          fontSize: 11,
          color: status?.reachedBottom ? '#34d399' : 'var(--accent)',
          background: 'rgba(56, 189, 248, 0.08)',
          borderBottom: '1px solid var(--border-subtle)',
        }}
      >
        {status?.reachedBottom
          ? '已检测到页面底部，可以点击下方完成导出'
          : status?.autoScroll
            ? '自动向下滚动拼接中...'
            : '请手动向下滚动目标窗口，或开启自动滚动'}
      </div>

      {/* 实时长图缩略预览区 */}
      <div
        ref={previewScrollRef}
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: 10,
          background: 'rgba(8, 12, 22, 0.55)',
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'flex-start',
        }}
      >
        {previewUrl ? (
          <img
            src={previewUrl}
            alt="长截图实时预览"
            style={{
              width: '100%',
              height: 'auto',
              borderRadius: 6,
              border: '1px solid rgba(255,255,255,0.14)',
              display: 'block',
            }}
          />
        ) : (
          <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 40 }}>
            等待画面拼接...
          </div>
        )}
      </div>

      {/* 控制按钮区 */}
      <div
        style={{
          padding: 10,
          borderTop: '1px solid var(--border-subtle)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <button
          type="button"
          onClick={() => void handleToggleAuto()}
          style={{
            width: '100%',
            height: 32,
            borderRadius: 8,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            fontSize: 12,
            fontWeight: 600,
            background: status?.autoScroll
              ? 'rgba(245, 158, 11, 0.22)'
              : 'rgba(56, 189, 248, 0.2)',
            color: status?.autoScroll ? '#fbbf24' : '#38bdf8',
          }}
        >
          {status?.autoScroll ? <Pause size={14} /> : <Play size={14} />}
          {status?.autoScroll ? '暂停自动滚动' : '开启自动向下滚动'}
        </button>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleFinish('copy')}
            style={{
              height: 32,
              borderRadius: 7,
              background: 'var(--accent-strong)',
              color: '#fff',
              fontSize: 12,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
            }}
          >
            <Copy size={13} />
            复制
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleFinish('pin')}
            style={{
              height: 32,
              borderRadius: 7,
              background: 'rgba(255,255,255,0.1)',
              color: 'var(--text-primary)',
              fontSize: 12,
              fontWeight: 500,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
            }}
          >
            <Pin size={13} color="#38bdf8" />
            贴图
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleFinish('save')}
            style={{
              height: 32,
              borderRadius: 7,
              background: 'rgba(255,255,255,0.1)',
              color: 'var(--text-primary)',
              fontSize: 12,
              fontWeight: 500,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
            }}
          >
            <Download size={13} />
            保存
          </button>
        </div>
      </div>
    </div>
  );
};
