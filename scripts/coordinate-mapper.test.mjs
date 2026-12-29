import test from 'node:test';
import assert from 'node:assert/strict';
import { monitorAt, clientToBitmapPoint, bitmapRectToCss, normalizeRect } from '../src/core/coordinate-mapper.ts';

const desktop = {
  virtualX: -3000, virtualY: -240, width: 5880, height: 2040,
  monitors: [
    { x: 0, y: 0, width: 2880, height: 1800, scaleFactor: 1.25 },
    { x: -1920, y: 0, width: 1920, height: 1080, scaleFactor: 1 },
    { x: -3000, y: -240, width: 1080, height: 1920, scaleFactor: 1 },
  ],
};

test('monitor boundaries use bitmap coordinates even with negative desktop origins', () => {
  const at = x => monitorAt(desktop, { x, y: 500 });
  assert.deepEqual(at(1079), { x: 0, y: 0, width: 1080, height: 1920 });
  assert.deepEqual(at(1080), { x: 1080, y: 240, width: 1920, height: 1080 });
  assert.equal(at(2999).x, 1080);
  assert.equal(at(3000).x, 3000);
  assert.equal(monitorAt(desktop, { x: 2990, y: 1600 }).x, 3000);
});

test('a drag across two displays preserves physical pixels at 125% zoom', () => {
  const size = [4704, 1632, desktop.width, desktop.height];
  const start = clientToBitmapPoint(2480, 400, ...size);
  const end = clientToBitmapPoint(2320, 480, ...size);
  const rect = normalizeRect(start, end, desktop.width, desktop.height);
  assert.deepEqual(rect, { x: 2900, y: 500, width: 200, height: 100 });
  assert.deepEqual(bitmapRectToCss(rect, ...size), { x: 2320, y: 400, width: 160, height: 80 });
  assert.equal(rect.x + desktop.virtualX, -100);
});

test('missing monitor information falls back to the captured bitmap', () => {
  assert.deepEqual(monitorAt({ ...desktop, monitors: [] }, { x: 3, y: 0 }),
    { x: 0, y: 0, width: 5880, height: 2040 });
});
