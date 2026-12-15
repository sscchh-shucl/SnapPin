import React, { useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Circle,
  Download,
  Grid,
  Highlighter,
  Hash,
  Pencil,
  Pin,
  Radio,
  Redo2,
  ScanText,
  ScrollText,
  Square,
  Type,
  Undo2,
  Video,
  X,
} from 'lucide-react';
import type { AnnotationStyleState } from '@/hooks/useAnnotations';
import type { AnnotationTool, RecordingFormat } from '@/types';

// 微信 PC 版截屏经典 6 色板：红、黄、绿、蓝、黑、白
const WECHAT_COLORS = ['#fa5151', '#ffc300', '#07c160', '#10aeff', '#1a1a1a', '#ffffff'];
const STROKE_SIZES = [2, 4, 7];

interface AnnotationToolbarProps {
  x: number;
  y: number;
  placeAbove: boolean;
  activeTool: AnnotationTool;
  onToggleTool: (tool: AnnotationTool) => void;
  onSelectTool: (tool: AnnotationTool) => void;
  style: AnnotationStyleState;
  onUpdateStyle: (patch: Partial<AnnotationStyleState>) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  isOcrLoading: boolean;
  ocrActive: boolean;
  onTriggerOcr: () => void;
  onStartScrollCapture: () => void;
  onCreateLivePin: () => void;
  onStartRecording: (format: RecordingFormat, fps: number, showCursor: boolean) => void;
  onCreateStaticPin: () => void;
  onSave: () => void;
  onCopy: () => void;
  onCancel: () => void;
}

/**
 * 微信 PC 风格悬浮截屏工具栏：按钮顺序、浅色清爽卡片、三档圆点粗细、6 色板、
 * 工具二次点击取消激活以及右侧微信绿确认勾按钮均与微信体验一致，并无缝融合贴图/动态镜像/录屏/长截图能力
 */
export const AnnotationToolbar: React.FC<AnnotationToolbarProps> = ({
  x,
  y,
  placeAbove,
  activeTool,
  onToggleTool,
  onSelectTool,
  style,
  onUpdateStyle,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  isOcrLoading,
  ocrActive,
  onTriggerOcr,
  onStartScrollCapture,
  onCreateLivePin,
  onStartRecording,
  onCreateStaticPin,
  onSave,
  onCopy,
  onCancel,
}) => {
  const [showRecordMenu, setShowRecordMenu] = useState(false);
  const [recFormat, setRecFormat] = useState<RecordingFormat>('gif');
  const [recFps, setRecFps] = useState<number>(24);
  const [recShowCursor, setRecShowCursor] = useState<boolean>(true);

  const isMosaicGroup = activeTool === 'mosaic' || activeTool === 'blur';
  const isShapeTool = activeTool === 'rect' || activeTool === 'ellipse';
  const isTextTool = activeTool === 'text';
  const showStyleRow = activeTool !== 'select' && !showRecordMenu;

  const secondaryRow = showRecordMenu ? (
    <div
      className="wechat-panel"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '6px 10px',
        borderRadius: 6,
        fontSize: 12,
      }}
    >
      <span style={{ color: '#666', fontSize: 11 }}>录屏格式</span>
      <div style={{ display: 'flex', gap: 4 }}>
        {(['gif', 'mp4'] as RecordingFormat[]).map((fmt) => (
          <button
            key={fmt}
            type="button"
            onClick={() => setRecFormat(fmt)}
            style={{
              padding: '2px 8px',
              borderRadius: 4,
              fontSize: 11,
              fontWeight: 600,
              background: recFormat === fmt ? '#07c160' : 'rgba(0,0,0,0.06)',
              color: recFormat === fmt ? '#fff' : '#333',
            }}
          >
            {fmt.toUpperCase()}
          </button>
        ))}
      </div>

      <span style={{ color: '#666', fontSize: 11 }}>帧率</span>
      <div style={{ display: 'flex', gap: 4 }}>
        {[15, 24, 30].map((fps) => (
          <button
            key={fps}
            type="button"
            onClick={() => setRecFps(fps)}
            style={{
              padding: '2px 7px',
              borderRadius: 4,
              fontSize: 11,
              background: recFps === fps ? 'rgba(7,193,96,0.16)' : 'rgba(0,0,0,0.06)',
              color: recFps === fps ? '#07c160' : '#333',
              fontWeight: recFps === fps ? 600 : 400,
            }}
          >
            {fps}fps
          </button>
        ))}
      </div>

      <label
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          fontSize: 11,
          color: '#555',
          cursor: 'pointer',
        }}
      >
        <input
          type="checkbox"
          checked={recShowCursor}
          onChange={(e) => setRecShowCursor(e.target.checked)}
          style={{ accentColor: '#07c160' }}
        />
        录制光标
      </label>

      <button
        type="button"
        onClick={() => {
          setShowRecordMenu(false);
          onStartRecording(recFormat, recFps, recShowCursor);
        }}
        style={{
          padding: '4px 10px',
          borderRadius: 4,
          background: '#fa5151',
          color: '#fff',
          fontWeight: 600,
          fontSize: 11,
        }}
      >
        开始录制
      </button>
    </div>
  ) : showStyleRow ? (
    <div
      className="wechat-panel"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '5px 10px',
        borderRadius: 6,
      }}
    >
      {/* 微信三档圆点粗细（小 / 中 / 大） */}
      {!isTextTool && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
          {STROKE_SIZES.map((sz) => (
            <button
              key={sz}
              type="button"
              className={`wechat-tool-btn ${style.strokeWidth === sz ? 'active' : ''}`}
              style={{ width: 24, height: 24 }}
              title={sz === 2 ? '细' : sz === 4 ? '中' : '粗'}
              onClick={() => onUpdateStyle({ strokeWidth: sz })}
            >
              <span
                style={{
                  width: sz + 4,
                  height: sz + 4,
                  borderRadius: '50%',
                  background: style.strokeWidth === sz ? '#07c160' : '#444444',
                }}
              />
            </button>
          ))}
        </div>
      )}

      {/* 马赛克二级选项：切换经典马赛克 / 高斯模糊 + 强度（与微信完全一致） */}
      {isMosaicGroup && (
        <>
          <div className="wechat-divider" />
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              type="button"
              onClick={() => onSelectTool('mosaic')}
              style={{
                padding: '2px 8px',
                borderRadius: 4,
                fontSize: 11,
                fontWeight: activeTool === 'mosaic' ? 600 : 400,
                background: activeTool === 'mosaic' ? 'rgba(7,193,96,0.16)' : 'rgba(0,0,0,0.06)',
                color: activeTool === 'mosaic' ? '#07c160' : '#333',
              }}
            >
              像素马赛克
            </button>
            <button
              type="button"
              onClick={() => onSelectTool('blur')}
              style={{
                padding: '2px 8px',
                borderRadius: 4,
                fontSize: 11,
                fontWeight: activeTool === 'blur' ? 600 : 400,
                background: activeTool === 'blur' ? 'rgba(7,193,96,0.16)' : 'rgba(0,0,0,0.06)',
                color: activeTool === 'blur' ? '#07c160' : '#333',
              }}
            >
              毛玻璃模糊
            </button>
          </div>
          <div className="wechat-divider" />
          {[10, 14, 22].map((b) => (
            <button
              key={b}
              type="button"
              onClick={() => onUpdateStyle({ mosaicBlockSize: b })}
              style={{
                padding: '2px 7px',
                borderRadius: 4,
                fontSize: 11,
                background:
                  style.mosaicBlockSize === b ? 'rgba(7,193,96,0.16)' : 'rgba(0,0,0,0.06)',
                color: style.mosaicBlockSize === b ? '#07c160' : '#333',
              }}
            >
              {b === 10 ? '细格' : b === 14 ? '中格' : '粗格'}
            </button>
          ))}
        </>
      )}

      {/* 矩形/椭圆填充切换 */}
      {isShapeTool && (
        <>
          <div className="wechat-divider" />
          <button
            type="button"
            onClick={() => onUpdateStyle({ filled: !style.filled })}
            style={{
              padding: '2px 8px',
              borderRadius: 4,
              fontSize: 11,
              background: style.filled ? 'rgba(7,193,96,0.16)' : 'rgba(0,0,0,0.06)',
              color: style.filled ? '#07c160' : '#555',
            }}
          >
            {style.filled ? '半透明填充' : '仅边框'}
          </button>
        </>
      )}

      {/* 文字工具字号三档 + 底框开关 */}
      {isTextTool && (
        <>
          {[
            { label: '小', size: 16 },
            { label: '中', size: 22 },
            { label: '大', size: 30 },
          ].map((item) => (
            <button
              key={item.size}
              type="button"
              onClick={() => onUpdateStyle({ fontSize: item.size })}
              style={{
                padding: '2px 8px',
                borderRadius: 4,
                fontSize: 11,
                fontWeight: style.fontSize === item.size ? 600 : 400,
                background:
                  style.fontSize === item.size ? 'rgba(7,193,96,0.16)' : 'rgba(0,0,0,0.06)',
                color: style.fontSize === item.size ? '#07c160' : '#333',
              }}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => onUpdateStyle({ textWithBackground: !style.textWithBackground })}
            style={{
              padding: '2px 8px',
              borderRadius: 4,
              fontSize: 11,
              background: style.textWithBackground ? 'rgba(7,193,96,0.16)' : 'rgba(0,0,0,0.06)',
              color: style.textWithBackground ? '#07c160' : '#555',
            }}
          >
            深色底框
          </button>
        </>
      )}

      {/* 微信经典 6 色板 */}
      {!isMosaicGroup && (
        <>
          <div className="wechat-divider" />
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {WECHAT_COLORS.map((c) => {
              const selected = style.color.toLowerCase() === c.toLowerCase();
              return (
                <button
                  key={c}
                  type="button"
                  title={c}
                  onClick={() => onUpdateStyle({ color: c })}
                  style={{
                    width: 17,
                    height: 17,
                    borderRadius: 3,
                    background: c,
                    border: selected
                      ? '2px solid #07c160'
                      : c === '#ffffff'
                        ? '1px solid #cbd5e1'
                        : '1px solid rgba(0,0,0,0.16)',
                    boxShadow: selected ? '0 0 0 1px #ffffff inset' : 'none',
                    transform: selected ? 'scale(1.12)' : 'scale(1)',
                    transition: 'transform 0.1s ease',
                  }}
                />
              );
            })}
          </div>
        </>
      )}
    </div>
  ) : null;

  return (
    <div
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        left: x,
        top: y,
        zIndex: 75,
        display: 'flex',
        flexDirection: placeAbove ? 'column-reverse' : 'column',
        alignItems: 'flex-start',
        gap: 6,
      }}
    >
      {/* 微信主工具栏：严格沿用微信截屏按钮顺序 + 扩展实时工具 */}
      <div
        className="wechat-panel"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          padding: '4px 6px',
          borderRadius: 6,
        }}
      >
        <button
          type="button"
          className={`wechat-tool-btn ${activeTool === 'rect' ? 'active' : ''}`}
          title="矩形 (R，再次点击取消)"
          onClick={() => {
            setShowRecordMenu(false);
            onToggleTool('rect');
          }}
        >
          <Square size={16} />
        </button>

        <button
          type="button"
          className={`wechat-tool-btn ${activeTool === 'ellipse' ? 'active' : ''}`}
          title="椭圆 (O，再次点击取消)"
          onClick={() => {
            setShowRecordMenu(false);
            onToggleTool('ellipse');
          }}
        >
          <Circle size={16} />
        </button>

        <button
          type="button"
          className={`wechat-tool-btn ${activeTool === 'arrow' ? 'active' : ''}`}
          title="箭头 (A，再次点击取消)"
          onClick={() => {
            setShowRecordMenu(false);
            onToggleTool('arrow');
          }}
        >
          <ArrowUpRight size={17} />
        </button>

        <button
          type="button"
          className={`wechat-tool-btn ${activeTool === 'pen' ? 'active' : ''}`}
          title="画笔 (P，再次点击取消)"
          onClick={() => {
            setShowRecordMenu(false);
            onToggleTool('pen');
          }}
        >
          <Pencil size={15} />
        </button>

        <button
          type="button"
          className={`wechat-tool-btn ${isMosaicGroup ? 'active' : ''}`}
          title="马赛克 / 模糊 (M，再次点击取消)"
          onClick={() => {
            setShowRecordMenu(false);
            if (isMosaicGroup) onSelectTool('select');
            else onSelectTool('mosaic');
          }}
        >
          <Grid size={15} />
        </button>

        <button
          type="button"
          className={`wechat-tool-btn ${activeTool === 'text' ? 'active' : ''}`}
          title="文字 (T，再次点击取消)"
          onClick={() => {
            setShowRecordMenu(false);
            onToggleTool('text');
          }}
        >
          <Type size={16} />
        </button>

        <button
          type="button"
          className={`wechat-tool-btn ${activeTool === 'step' ? 'active' : ''}`}
          title="序号标号 ①②③ (N)"
          onClick={() => {
            setShowRecordMenu(false);
            onToggleTool('step');
          }}
        >
          <Hash size={15} />
        </button>

        <button
          type="button"
          className={`wechat-tool-btn ${activeTool === 'highlighter' ? 'active' : ''}`}
          title="荧光笔高亮 (H)"
          onClick={() => {
            setShowRecordMenu(false);
            onToggleTool('highlighter');
          }}
        >
          <Highlighter size={15} />
        </button>

        <div className="wechat-divider" />

        <button
          type="button"
          className="wechat-tool-btn"
          title="撤销 (Ctrl+Z)"
          disabled={!canUndo}
          onClick={onUndo}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          className="wechat-tool-btn"
          title="重做 (Ctrl+Y)"
          disabled={!canRedo}
          onClick={onRedo}
        >
          <Redo2 size={15} />
        </button>

        <div className="wechat-divider" />

        {/* 微信自带「提取文字」+ 滚动长截图 + 钉在桌面 + 实时动态贴图 + 区域录屏 */}
        <button
          type="button"
          className={`wechat-tool-btn ${ocrActive ? 'active' : ''}`}
          title="提取图中文字 / 二维码 (OCR)"
          disabled={isOcrLoading}
          onClick={onTriggerOcr}
        >
          <ScanText size={16} />
        </button>

        <button
          type="button"
          className="wechat-tool-btn"
          title="滚动长截图"
          onClick={onStartScrollCapture}
        >
          <ScrollText size={15} />
        </button>

        <button
          type="button"
          className="wechat-tool-btn"
          title="钉在桌面 (F3)"
          onClick={onCreateStaticPin}
        >
          <Pin size={15} />
        </button>

        <button
          type="button"
          className="wechat-tool-btn"
          title="实时动态贴图（实时监控该区域）"
          onClick={onCreateLivePin}
        >
          <Radio size={15} color="#07c160" />
        </button>

        <button
          type="button"
          className={`wechat-tool-btn ${showRecordMenu ? 'active' : ''}`}
          title="区域录屏 (GIF / MP4)"
          onClick={() => setShowRecordMenu((v) => !v)}
        >
          <Video size={16} color="#fa5151" />
        </button>

        <div className="wechat-divider" />

        {/* 微信最右侧经典三键：保存 / 取消 × / 绿色完成 ✓ */}
        <button
          type="button"
          className="wechat-tool-btn"
          title="另存为 (Ctrl+S)"
          onClick={onSave}
        >
          <Download size={16} />
        </button>

        <button
          type="button"
          className="wechat-tool-btn danger"
          title="退出截屏 (Esc)"
          onClick={onCancel}
        >
          <X size={17} />
        </button>

        <button
          type="button"
          className="wechat-tool-btn confirm"
          title="完成并复制到剪贴板 (Enter / 双击选区)"
          onClick={onCopy}
        >
          <Check size={16} strokeWidth={2.6} />
          完成
        </button>
      </div>

      {secondaryRow}
    </div>
  );
};
