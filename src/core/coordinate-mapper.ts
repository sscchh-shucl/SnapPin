import type { CaptureSessionMeta, DetectedWindow, Point, Rect, SelectionHandle } from '@/types';

/** 显示器坐标为桌面物理坐标，选区和光标使用相对于截图左上角的坐标。 */
export function monitorAt(meta: CaptureSessionMeta, point: Point): Rect {
  let nearest: Rect = { x: 0, y: 0, width: meta.width, height: meta.height };
  let minDistance = Infinity;
  for (const m of meta.monitors) {
    const x = m.x - meta.virtualX;
    const y = m.y - meta.virtualY;
    // 跨屏选区的锚点可能落在显示器间的空白区，此时取最近的可见屏幕。
    const dx = Math.max(x - point.x, 0, point.x - (x + m.width - 1));
    const dy = Math.max(y - point.y, 0, point.y - (y + m.height - 1));
    const distance = dx * dx + dy * dy;
    if (distance < minDistance) {
      nearest = { x, y, width: m.width, height: m.height };
      minDistance = distance;
    }
  }
  return nearest;
}

/**
 * 将鼠标 CSS 视口坐标精确转换为截屏位图物理像素坐标（兼容多屏混合 DPI）
 */
export function clientToBitmapPoint(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number,
  bitmapWidth: number,
  bitmapHeight: number,
): Point {
  if (viewportWidth <= 0 || viewportHeight <= 0) {
    return { x: 0, y: 0 };
  }
  const x = Math.round((clientX / viewportWidth) * bitmapWidth);
  const y = Math.round((clientY / viewportHeight) * bitmapHeight);
  return {
    x: Math.max(0, Math.min(bitmapWidth, x)),
    y: Math.max(0, Math.min(bitmapHeight, y)),
  };
}

/**
 * 将位图物理像素矩形映射为 CSS 视口矩形（供悬浮工具条、尺寸气泡、文字输入框定位）
 */
export function bitmapRectToCss(
  rect: Rect,
  viewportWidth: number,
  viewportHeight: number,
  bitmapWidth: number,
  bitmapHeight: number,
): Rect {
  if (bitmapWidth <= 0 || bitmapHeight <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const sx = viewportWidth / bitmapWidth;
  const sy = viewportHeight / bitmapHeight;
  return {
    x: rect.x * sx,
    y: rect.y * sy,
    width: rect.width * sx,
    height: rect.height * sy,
  };
}

/**
 * 规范化拖拽两点生成的矩形，并裁剪到画布合法范围以内
 */
export function normalizeRect(
  start: Point,
  end: Point,
  maxWidth: number,
  maxHeight: number,
): Rect {
  const x1 = Math.max(0, Math.min(maxWidth, Math.min(start.x, end.x)));
  const y1 = Math.max(0, Math.min(maxHeight, Math.min(start.y, end.y)));
  const x2 = Math.max(0, Math.min(maxWidth, Math.max(start.x, end.x)));
  const y2 = Math.max(0, Math.min(maxHeight, Math.max(start.y, end.y)));
  return {
    x: Math.round(x1),
    y: Math.round(y1),
    width: Math.round(x2 - x1),
    height: Math.round(y2 - y1),
  };
}

/**
 * 自动识窗命中测试：优先命中 Z-order 最靠前的顶层窗口内最精细的子面板
 */
export function hitTestDetectedWindow(
  point: Point,
  windows: DetectedWindow[],
  bitmapWidth: number,
  bitmapHeight: number,
): DetectedWindow | null {
  let topParentZ: number | null = null;

  for (const win of windows) {
    const r = win.rect;
    const inside =
      point.x >= r.x &&
      point.x <= r.x + r.width &&
      point.y >= r.y &&
      point.y <= r.y + r.height;
    if (!inside) {
      continue;
    }

    // 记录命中的最顶层窗口 zOrder，避免穿透到被遮挡的下层窗口
    if (topParentZ === null) {
      topParentZ = win.zOrder;
    }
    if (win.zOrder > topParentZ) {
      break;
    }

    const clipped: Rect = {
      x: Math.max(0, r.x),
      y: Math.max(0, r.y),
      width: Math.min(bitmapWidth, r.x + r.width) - Math.max(0, r.x),
      height: Math.min(bitmapHeight, r.y + r.height) - Math.max(0, r.y),
    };
    if (clipped.width > 8 && clipped.height > 8) {
      return { ...win, rect: clipped };
    }
  }

  return null;
}

/**
 * 检测鼠标是否命中选区的 8 个缩放控制点或选区内部移动热区
 */
export function hitTestSelectionHandle(
  point: Point,
  selection: Rect,
  tolerance: number,
): SelectionHandle | null {
  const left = selection.x;
  const right = selection.x + selection.width;
  const top = selection.y;
  const bottom = selection.y + selection.height;
  const midX = (left + right) / 2;
  const midY = (top + bottom) / 2;

  const handles: Array<{ handle: SelectionHandle; x: number; y: number }> = [
    { handle: 'nw', x: left, y: top },
    { handle: 'ne', x: right, y: top },
    { handle: 'se', x: right, y: bottom },
    { handle: 'sw', x: left, y: bottom },
    { handle: 'n', x: midX, y: top },
    { handle: 's', x: midX, y: bottom },
    { handle: 'w', x: left, y: midY },
    { handle: 'e', x: right, y: midY },
  ];

  for (const h of handles) {
    if (Math.abs(point.x - h.x) <= tolerance && Math.abs(point.y - h.y) <= tolerance) {
      return h.handle;
    }
  }

  // 边框边缘热区判定
  if (Math.abs(point.x - left) <= tolerance && point.y >= top && point.y <= bottom) {
    return 'w';
  }
  if (Math.abs(point.x - right) <= tolerance && point.y >= top && point.y <= bottom) {
    return 'e';
  }
  if (Math.abs(point.y - top) <= tolerance && point.x >= left && point.x <= right) {
    return 'n';
  }
  if (Math.abs(point.y - bottom) <= tolerance && point.x >= left && point.x <= right) {
    return 's';
  }

  if (point.x >= left && point.x <= right && point.y >= top && point.y <= bottom) {
    return 'move';
  }

  return null;
}

/**
 * 根据拖拽句柄增量计算更新后的选区矩形
 */
export function applySelectionHandleDrag(
  origin: Rect,
  handle: SelectionHandle,
  dx: number,
  dy: number,
  maxWidth: number,
  maxHeight: number,
): Rect {
  if (handle === 'move') {
    const nx = Math.max(0, Math.min(maxWidth - origin.width, origin.x + dx));
    const ny = Math.max(0, Math.min(maxHeight - origin.height, origin.y + dy));
    return {
      x: Math.round(nx),
      y: Math.round(ny),
      width: origin.width,
      height: origin.height,
    };
  }

  let left = origin.x;
  let right = origin.x + origin.width;
  let top = origin.y;
  let bottom = origin.y + origin.height;

  if (handle.includes('w')) left += dx;
  if (handle.includes('e')) right += dx;
  if (handle.includes('n')) top += dy;
  if (handle.includes('s')) bottom += dy;

  return normalizeRect({ x: left, y: top }, { x: right, y: bottom }, maxWidth, maxHeight);
}

export function getCursorForHandle(handle: SelectionHandle | null): string {
  switch (handle) {
    case 'nw':
    case 'se':
      return 'nwse-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
    case 'n':
    case 's':
      return 'ns-resize';
    case 'e':
    case 'w':
      return 'ew-resize';
    case 'move':
      return 'move';
    default:
      return 'crosshair';
  }
}
