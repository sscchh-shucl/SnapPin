import type { AnnotationItem, Point, Rect } from '@/types';

/**
 * 将单个矢量标注渲染到 2D 画布（支持实时预览与 1:1 高清导出复用）
 * @param ctx 目标 CanvasRenderingContext2D
 * @param item 矢量标注对象
 * @param sourceCanvas 原始背景底图画布（供马赛克与模糊效果采样）
 * @param isSelected 是否处于选中高亮状态
 */
export function renderAnnotation(
  ctx: CanvasRenderingContext2D,
  item: AnnotationItem,
  sourceCanvas: HTMLCanvasElement | null,
  isSelected = false,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  switch (item.type) {
    case 'rect': {
      ctx.strokeStyle = item.color;
      ctx.fillStyle = item.color;
      ctx.lineWidth = item.strokeWidth;
      if (item.filled) {
        ctx.globalAlpha = 0.25;
        ctx.fillRect(item.x, item.y, item.width, item.height);
        ctx.globalAlpha = 1;
      }
      ctx.strokeRect(item.x, item.y, item.width, item.height);
      break;
    }

    case 'ellipse': {
      const cx = item.x + item.width / 2;
      const cy = item.y + item.height / 2;
      const rx = Math.abs(item.width) / 2;
      const ry = Math.abs(item.height) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      ctx.strokeStyle = item.color;
      ctx.fillStyle = item.color;
      ctx.lineWidth = item.strokeWidth;
      if (item.filled) {
        ctx.globalAlpha = 0.25;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.stroke();
      break;
    }

    case 'line': {
      ctx.beginPath();
      ctx.moveTo(item.start.x, item.start.y);
      ctx.lineTo(item.end.x, item.end.y);
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.strokeWidth;
      ctx.stroke();
      break;
    }

    case 'arrow': {
      drawTaperedArrow(ctx, item.start, item.end, item.color, item.strokeWidth);
      break;
    }

    case 'pen':
    case 'highlighter': {
      if (item.points.length === 0) break;
      ctx.beginPath();
      ctx.strokeStyle = item.color;
      if (item.type === 'highlighter') {
        ctx.globalAlpha = 0.36;
        ctx.lineWidth = Math.max(item.strokeWidth * 4, 14);
        ctx.lineCap = 'square';
      } else {
        ctx.lineWidth = item.strokeWidth;
      }
      drawSmoothPath(ctx, item.points);
      ctx.stroke();
      break;
    }

    case 'mosaic': {
      if (sourceCanvas && item.points.length > 0) {
        drawMosaicStroke(ctx, sourceCanvas, item.points, item.strokeWidth * 5, item.blockSize);
      }
      break;
    }

    case 'blur': {
      if (sourceCanvas && item.points.length > 0) {
        drawBlurStroke(ctx, sourceCanvas, item.points, item.strokeWidth * 6, item.blockSize);
      }
      break;
    }

    case 'text': {
      if (!item.text.trim()) break;
      const lines = item.text.split('\n');
      const lineHeight = item.fontSize * 1.32;
      ctx.font = `600 ${item.fontSize}px 'Segoe UI Variable', 'Microsoft YaHei UI', sans-serif`;
      ctx.textBaseline = 'top';

      let maxW = 0;
      for (const line of lines) {
        maxW = Math.max(maxW, ctx.measureText(line).width);
      }
      const totalH = lines.length * lineHeight;

      if (item.withBackground) {
        const padX = 10;
        const padY = 6;
        ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
        drawRoundedRectPath(
          ctx,
          item.x - padX,
          item.y - padY,
          maxW + padX * 2,
          totalH + padY * 2,
          8,
        );
        ctx.fill();
      } else {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 4;
        ctx.shadowOffsetY = 1;
      }

      ctx.fillStyle = item.color;
      lines.forEach((line, idx) => {
        ctx.fillText(line, item.x, item.y + idx * lineHeight);
      });
      break;
    }

    case 'step': {
      const r = item.radius;
      ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;

      ctx.beginPath();
      ctx.arc(item.x, item.y, r, 0, Math.PI * 2);
      ctx.fillStyle = item.color;
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = `700 ${Math.round(r * 1.15)}px 'Segoe UI Variable', sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(item.number), item.x, item.y + 1);
      break;
    }
  }

  if (isSelected) {
    const bounds = getAnnotationBounds(item);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#07c160';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(bounds.x - 6, bounds.y - 6, bounds.width + 12, bounds.height + 12);
  }

  ctx.restore();
}

/**
 * 绘制类似 PixPin / Snipaste 风格的锥形实心箭头，比普通细线箭头更具视觉焦点
 */
function drawTaperedArrow(
  ctx: CanvasRenderingContext2D,
  start: Point,
  end: Point,
  color: string,
  strokeWidth: number,
): void {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  if (length < 2) return;

  const angle = Math.atan2(dy, dx);
  const headLen = Math.min(length * 0.45, Math.max(16, strokeWidth * 4.8));
  const headWidth = Math.max(11, strokeWidth * 3.1);
  const shaftTailWidth = Math.max(1.2, strokeWidth * 0.42);
  const shaftNeckWidth = Math.max(2.6, strokeWidth * 1.15);

  ctx.save();
  ctx.translate(start.x, start.y);
  ctx.rotate(angle);

  ctx.beginPath();
  ctx.moveTo(0, -shaftTailWidth / 2);
  ctx.lineTo(length - headLen * 0.82, -shaftNeckWidth / 2);
  ctx.lineTo(length - headLen, -headWidth / 2);
  ctx.lineTo(length, 0);
  ctx.lineTo(length - headLen, headWidth / 2);
  ctx.lineTo(length - headLen * 0.82, shaftNeckWidth / 2);
  ctx.lineTo(0, shaftTailWidth / 2);
  ctx.closePath();

  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

/**
 * 二次贝塞尔中点平滑插值绘制手绘路径
 */
function drawSmoothPath(ctx: CanvasRenderingContext2D, points: Point[]): void {
  if (points.length === 1) {
    ctx.moveTo(points[0].x, points[0].y);
    ctx.lineTo(points[0].x + 0.1, points[0].y + 0.1);
    return;
  }
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length - 1; i++) {
    const midX = (points[i].x + points[i + 1].x) / 2;
    const midY = (points[i].y + points[i + 1].y) / 2;
    ctx.quadraticCurveTo(points[i].x, points[i].y, midX, midY);
  }
  const last = points[points.length - 1];
  ctx.lineTo(last.x, last.y);
}

/**
 * 局部马赛克涂抹：只对笔刷覆盖区域的边界盒执行像素块采样，确保 4K 画面实时 60fps
 */
function drawMosaicStroke(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  points: Point[],
  brushDiameter: number,
  blockSize: number,
): void {
  const radius = Math.max(8, brushDiameter / 2);
  const block = Math.max(6, Math.round(blockSize));
  const bounds = computePointsBounds(points, radius + block);
  const bx = Math.max(0, Math.floor(bounds.x));
  const by = Math.max(0, Math.floor(bounds.y));
  const bw = Math.min(sourceCanvas.width - bx, Math.ceil(bounds.width));
  const bh = Math.min(sourceCanvas.height - by, Math.ceil(bounds.height));
  if (bw <= 0 || bh <= 0) return;

  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return;

  const imgData = srcCtx.getImageData(bx, by, bw, bh);
  const data = imgData.data;

  // 在临时离屏小画布中生成像素块，再沿路径蒙版合成
  const off = document.createElement('canvas');
  off.width = bw;
  off.height = bh;
  const offCtx = off.getContext('2d');
  if (!offCtx) return;

  for (let y = 0; y < bh; y += block) {
    for (let x = 0; x < bw; x += block) {
      const sampleX = Math.min(bw - 1, x + Math.floor(block / 2));
      const sampleY = Math.min(bh - 1, y + Math.floor(block / 2));
      const idx = (sampleY * bw + sampleX) * 4;
      offCtx.fillStyle = `rgb(${data[idx]}, ${data[idx + 1]}, ${data[idx + 2]})`;
      offCtx.fillRect(x, y, block, block);
    }
  }

  // 使用 destination-in 蒙版裁剪为柔和圆头笔触形状
  const mask = document.createElement('canvas');
  mask.width = bw;
  mask.height = bh;
  const maskCtx = mask.getContext('2d');
  if (!maskCtx) return;

  maskCtx.drawImage(off, 0, 0);
  maskCtx.globalCompositeOperation = 'destination-in';
  maskCtx.strokeStyle = '#000000';
  maskCtx.lineWidth = radius * 2;
  maskCtx.lineCap = 'round';
  maskCtx.lineJoin = 'round';
  maskCtx.beginPath();
  const shifted = points.map((p) => ({ x: p.x - bx, y: p.y - by }));
  drawSmoothPath(maskCtx, shifted);
  maskCtx.stroke();

  ctx.drawImage(mask, bx, by);
}

/**
 * 局部高斯模糊涂抹（硬件加速 Canvas filter + 笔触蒙版）
 */
function drawBlurStroke(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  points: Point[],
  brushDiameter: number,
  strength: number,
): void {
  const radius = Math.max(10, brushDiameter / 2);
  const blurPx = Math.max(4, Math.round(strength * 0.75));
  const pad = radius + blurPx * 2;
  const bounds = computePointsBounds(points, pad);
  const bx = Math.max(0, Math.floor(bounds.x));
  const by = Math.max(0, Math.floor(bounds.y));
  const bw = Math.min(sourceCanvas.width - bx, Math.ceil(bounds.width));
  const bh = Math.min(sourceCanvas.height - by, Math.ceil(bounds.height));
  if (bw <= 0 || bh <= 0) return;

  const temp = document.createElement('canvas');
  temp.width = bw;
  temp.height = bh;
  const tCtx = temp.getContext('2d');
  if (!tCtx) return;

  tCtx.filter = `blur(${blurPx}px)`;
  tCtx.drawImage(sourceCanvas, bx, by, bw, bh, 0, 0, bw, bh);
  tCtx.filter = 'none';

  tCtx.globalCompositeOperation = 'destination-in';
  tCtx.strokeStyle = '#000000';
  tCtx.lineWidth = radius * 2;
  tCtx.lineCap = 'round';
  tCtx.lineJoin = 'round';
  tCtx.beginPath();
  const shifted = points.map((p) => ({ x: p.x - bx, y: p.y - by }));
  drawSmoothPath(tCtx, shifted);
  tCtx.stroke();

  ctx.drawImage(temp, bx, by);
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function computePointsBounds(points: Point[], pad: number): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return {
    x: minX - pad,
    y: minY - pad,
    width: maxX - minX + pad * 2,
    height: maxY - minY + pad * 2,
  };
}

/**
 * 计算任意标注对象的包围盒，用于选中高亮框与命中测试
 */
export function getAnnotationBounds(item: AnnotationItem): Rect {
  switch (item.type) {
    case 'rect':
    case 'ellipse':
      return {
        x: Math.min(item.x, item.x + item.width),
        y: Math.min(item.y, item.y + item.height),
        width: Math.abs(item.width),
        height: Math.abs(item.height),
      };
    case 'line':
    case 'arrow':
      return {
        x: Math.min(item.start.x, item.end.x),
        y: Math.min(item.start.y, item.end.y),
        width: Math.abs(item.end.x - item.start.x),
        height: Math.abs(item.end.y - item.start.y),
      };
    case 'pen':
    case 'highlighter':
    case 'mosaic':
    case 'blur':
      return computePointsBounds(item.points, Math.max(item.strokeWidth * 2, 8));
    case 'text': {
      const lines = item.text.split('\n');
      const maxChars = Math.max(...lines.map((l) => l.length), 1);
      return {
        x: item.x,
        y: item.y,
        width: maxChars * item.fontSize * 0.72 + 20,
        height: lines.length * item.fontSize * 1.35 + 8,
      };
    }
    case 'step':
      return {
        x: item.x - item.radius,
        y: item.y - item.radius,
        width: item.radius * 2,
        height: item.radius * 2,
      };
  }
}

/**
 * 命中测试（从最晚绘制的顶层对象反向查找）
 */
export function hitTestAnnotations(
  point: Point,
  items: AnnotationItem[],
  tolerance = 10,
): AnnotationItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const b = getAnnotationBounds(item);
    if (
      point.x >= b.x - tolerance &&
      point.x <= b.x + b.width + tolerance &&
      point.y >= b.y - tolerance &&
      point.y <= b.y + b.height + tolerance
    ) {
      return item;
    }
  }
  return null;
}

/**
 * 平移单个矢量标注（不可变返回新对象）
 */
export function moveAnnotation(item: AnnotationItem, dx: number, dy: number): AnnotationItem {
  switch (item.type) {
    case 'rect':
    case 'ellipse':
    case 'text':
    case 'step':
      return { ...item, x: item.x + dx, y: item.y + dy };
    case 'line':
    case 'arrow':
      return {
        ...item,
        start: { x: item.start.x + dx, y: item.start.y + dy },
        end: { x: item.end.x + dx, y: item.end.y + dy },
      };
    case 'pen':
    case 'highlighter':
    case 'mosaic':
    case 'blur':
      return {
        ...item,
        points: item.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      };
  }
}

/**
 * 将底图选区与全部矢量标注按 1:1 物理分辨率合成并导出为无损 PNG 二进制字节数组
 */
export async function exportSelectionToPngBytes(
  sourceCanvas: HTMLCanvasElement,
  selection: Rect,
  annotations: AnnotationItem[],
): Promise<Uint8Array> {
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(selection.width));
  out.height = Math.max(1, Math.round(selection.height));
  const ctx = out.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create offscreen 2D context for export');
  }

  // 1. 先绘制 1:1 物理原图选区
  ctx.drawImage(
    sourceCanvas,
    selection.x,
    selection.y,
    selection.width,
    selection.height,
    0,
    0,
    out.width,
    out.height,
  );

  // 2. 平移坐标系，将全屏坐标系下的标注精准叠加至导出区域
  ctx.save();
  ctx.translate(-selection.x, -selection.y);
  for (const item of annotations) {
    renderAnnotation(ctx, item, sourceCanvas, false);
  }
  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) => {
    out.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Canvas toBlob returned null'));
    }, 'image/png');
  });

  const buffer = await blob.arrayBuffer();
  return new Uint8Array(buffer);
}
