import React, { useEffect, useState } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { Pause, Play, Square, X } from 'lucide-react';
import {
  cancelRecording,
  getRecordingStatus,
  pauseRecording,
  resumeRecording,
  stopRecording,
} from '@/services/tauri-bridge';
import type { RecordingStatus } from '@/types';

function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const tenths = Math.floor((ms % 1000) / 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

/**
 * 悬浮区域录屏控制条：展示实时计时、帧数、格式、暂停/继续与停止编码
 */
export const RecorderHud: React.FC = () => {
  const [status, setStatus] = useState<RecordingStatus | null>(null);
  const [isEncoding, setIsEncoding] = useState(false);

  useEffect(() => {
    const poll = () => {
      getRecordingStatus()
        .then((s) => {
          if (s) setStatus(s);
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 180);
    return () => window.clearInterval(timer);
  }, []);

  const handleTogglePause = async () => {
    if (!status || isEncoding) return;
    const next = status.isPaused ? await resumeRecording() : await pauseRecording();
    setStatus(next);
  };

  const handleStop = async () => {
    if (isEncoding) return;
    setIsEncoding(true);
    try {
      await stopRecording();
    } catch {
      setIsEncoding(false);
    }
  };

  return (
    <div
      className="glass-panel"
      onMouseDown={(e) => {
        if (e.button === 0 && e.target === e.currentTarget) {
          void getCurrentWebviewWindow().startDragging();
        }
      }}
      style={{
        position: 'fixed',
        inset: 3,
        borderRadius: 999,
        padding: '0 12px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        cursor: 'grab',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, pointerEvents: 'none' }}>
        <span
          style={{
            width: 9,
            height: 9,
            borderRadius: '50%',
            background: isEncoding
              ? '#38bdf8'
              : status?.isPaused
                ? '#f59e0b'
                : '#f43f5e',
            animation: status?.isPaused || isEncoding ? 'none' : 'pulseDot 1s infinite',
          }}
        />
        <span
          className="tabular-nums"
          style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 13 }}
        >
          {isEncoding ? '编码中...' : formatElapsed(status?.elapsedMs ?? 0)}
        </span>
        <span
          style={{
            padding: '1px 6px',
            borderRadius: 4,
            background: 'rgba(255,255,255,0.1)',
            fontSize: 10,
            fontWeight: 700,
            color: 'var(--accent)',
          }}
        >
          {(status?.format ?? 'gif').toUpperCase()}
        </span>
        <span className="tabular-nums" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
          {status?.frameCount ?? 0} 帧
        </span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <button
          type="button"
          className="tool-btn"
          style={{ width: 28, height: 28 }}
          disabled={isEncoding}
          title={status?.isPaused ? '继续录制' : '暂停录制'}
          onClick={() => void handleTogglePause()}
        >
          {status?.isPaused ? <Play size={14} color="#34d399" /> : <Pause size={14} />}
        </button>

        <button
          type="button"
          disabled={isEncoding}
          title="停止并保存录屏"
          onClick={() => void handleStop()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 28,
            padding: '0 10px',
            borderRadius: 999,
            background: '#f43f5e',
            color: '#fff',
            fontWeight: 600,
            fontSize: 12,
          }}
        >
          <Square size={11} fill="#fff" />
          停止
        </button>

        <button
          type="button"
          className="tool-btn danger"
          style={{ width: 26, height: 26 }}
          disabled={isEncoding}
          title="取消并丢弃录屏"
          onClick={() => void cancelRecording()}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
};
