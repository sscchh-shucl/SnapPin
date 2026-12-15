export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * 以 O(1) 复杂度直接从原始 RGBA 像素数组读取指定物理坐标的颜色
 */
export function samplePixelColor(
  rgba: Uint8ClampedArray | null,
  width: number,
  height: number,
  x: number,
  y: number,
): RgbaColor {
  if (!rgba || width <= 0 || height <= 0) {
    return { r: 0, g: 0, b: 0, a: 255 };
  }
  const cx = Math.max(0, Math.min(width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(height - 1, Math.round(y)));
  const idx = (cy * width + cx) * 4;
  return {
    r: rgba[idx] ?? 0,
    g: rgba[idx + 1] ?? 0,
    b: rgba[idx + 2] ?? 0,
    a: rgba[idx + 3] ?? 255,
  };
}

export function rgbToHex({ r, g, b }: RgbaColor): string {
  const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function formatRgb({ r, g, b }: RgbaColor): string {
  return `RGB(${r}, ${g}, ${b})`;
}

export function rgbToHsl({ r, g, b }: RgbaColor): string {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }

  return `HSL(${Math.round(h * 360)}°, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`;
}
