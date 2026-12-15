import React, { useEffect, useRef } from 'react';
import { formatRgb, rgbToHex, rgbToHsl, samplePixelColor } from '@/core/color-utils';
import type { Rect } from '@/types';

export type ColorFormatMode = 'rgb' | 'hex' | 'hsl';

interface MagnifierProps {
  rgba: Uint8ClampedArray | null;
  bitmapWidth: number;
  bitmapHeight: number;
  pixelX: number;
  pixelY: number;
  clientX: number;
  clientY: number;
  viewportWidth: number;
  viewportHeight: number;
  colorMode: ColorFormatMode;
  activeSelection?: Rect | null;
}

const GRID_X = 15;
const GRID_Y = 11;
const CELL_PX = 9;
const CANVAS_W = GRID_X * CELL_PX;
const CANVAS_H = GRID_Y * CELL_PX;
const PANEL_W = CANVAS_W + 2;
const PANEL_H = CANVAS_H + 64;

/**
 * 微信 PC 风格实时像素放大镜：上方高倍网格 + 微信绿十字准星，下方黑底显示像素尺寸 / 坐标 / RGB 色值
 */
export const Magnifier: React.FC<MagnifierProps> = ({
  rgba,
  bitmapWidth,
  bitmapHeight,
  pixelX,
  pixelY,
  clientX,
  clientY,
  viewportWidth,
  viewportHeight,
  colorMode,
  activeSelection,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const centerColor = samplePixelColor(rgba, bitmapWidth, bitmapHeight, pixelX, pixelY);
  const colorLabel =
    colorMode === 'rgb'
      ? formatRgb(centerColor)
      : colorMode === 'hex'
        ? rgbToHex(centerColor)
        : rgbToHsl(centerColor);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !rgba) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const halfX = Math.floor(GRID_X / 2);
    const halfY = Math.floor(GRID_Y / 2);
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);

    for (let dy = -halfY; dy <= halfY; dy++) {
      for (let dx = -halfX; dx <= halfX; dx++) {
        const sx = pixelX + dx;
        const sy = pixelY + dy;
        const gx = (dx + halfX) * CELL_PX;
        const gy = (dy + halfY) * CELL_PX;

        if (sx < 0 || sy < 0 || sx >= bitmapWidth || sy >= bitmapHeight) {
          ctx.fillStyle = '#111111';
        } else {
          const idx = (sy * bitmapWidth + sx) * 4;
          ctx.fillStyle = `rgb(${rgba[idx]}, ${rgba[idx + 1]}, ${rgba[idx + 2]})`;
        }
        ctx.fillRect(gx, gy, CELL_PX, CELL_PX);
      }
    }

    // 淡色像素分割线
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    for (let i = 1; i < GRID_X; i++) {
      const p = i * CELL_PX + 0.5;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, CANVAS_H);
      ctx.stroke();
    }
    for (let j = 1; j < GRID_Y; j++) {
      const p = j * CELL_PX + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(CANVAS_W, p);
      ctx.stroke();
    }

    // 微信经典绿色十字准星带
    const cxStart = halfX * CELL_PX;
    const cyStart = halfY * CELL_PX;
    ctx.fillStyle = 'rgba(7, 193, 96, 0.34)';
    ctx.fillRect(cxStart, 0, CELL_PX, CANVAS_H);
    ctx.fillRect(0, cyStart, CANVAS_W, CELL_PX);

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(cxStart + 1, cyStart + 1, CELL_PX - 2, CELL_PX - 2);
    ctx.strokeStyle = '#07c160';
    ctx.lineWidth = 1;
    ctx.strokeRect(cxStart, cyStart, CELL_PX, CELL_PX);
  }, [rgba, bitmapWidth, bitmapHeight, pixelX, pixelY]);

  const offset = 18;
  const left =
    clientX + offset + PANEL_W > viewportWidth
      ? Math.max(6, clientX - offset - PANEL_W)
      : clientX + offset;
  const top =
    clientY + offset + PANEL_H > viewportHeight
      ? Math.max(6, clientY - offset - PANEL_H)
      : clientY + offset;

  return (
    <div
      style={{
        position: 'fixed',
        left,
        top,
        width: PANEL_W,
        background: 'rgba(24, 24, 24, 0.92)',
        border: '1px solid rgba(255, 255, 255, 0.22)',
        borderRadius: 4,
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.42)',
        overflow: 'hidden',
        pointerEvents: 'none',
        zIndex: 65,
      }}
    >
      <canvas
        ref={canvasRef}
        width={CANVAS_W}
        height={CANVAS_H}
        style={{ display: 'block', imageRendering: 'pixelated' }}
      />
      <div
        className="tabular-nums"
        style={{
          padding: '5px 7px 6px',
          fontSize: 11,
          lineHeight: 1.45,
          color: '#f5f5f5',
          background: 'rgba(18, 18, 18, 0.96)',
          borderTop: '1px solid rgba(255, 255, 255, 0.12)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', color: '#d4d4d4' }}>
          <span>
            {activeSelection && activeSelection.width > 0
              ? `${activeSelection.width} × ${activeSelection.height}`
              : `POS: (${pixelX}, ${pixelY})`}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 1 }}>
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: 2,
              background: rgbToHex(centerColor),
              border: '1px solid rgba(255,255,255,0.45)',
              flexShrink: 0,
            }}
          />
          <span
            style={{
              fontFamily: 'var(--font-mono)',
              fontSize: 10.5,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {colorLabel}
          </span>
        </div>
        <div style={{ fontSize: 10, color: '#9ca3af', marginTop: 1 }}>
          按 C 复制色值 · Shift 切换
        </div>
      </div>
    </div>
  );
};
