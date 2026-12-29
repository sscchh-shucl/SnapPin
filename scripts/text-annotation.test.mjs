// Run after npm run build. Uses the installed Edge with a synthetic frame and no desktop access.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

test('text tool keeps focus and commits IME text to the exported image', async t => {
  const browser = await chromium.launch({ channel: 'msedge' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://localhost/**', route => {
    const file = new URL(route.request().url()).pathname;
    return route.fulfill({ path: path.join('dist', file) });
  });
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (cmd, args) => {
        if (cmd === 'get_capture_meta') return {
          width: 1280, height: 800, virtualX: 0, virtualY: 0, monitors: [], windows: [], sessionId: 'test',
        };
        if (cmd === 'get_capture_frame') return new Uint8Array(1280 * 800 * 4).fill(255).buffer;
        if (cmd === 'copy_image_bytes') window.exported = args.pngBytes;
      },
    };
  });
  await page.goto('http://localhost/index.html?view=capture');
  await page.waitForSelector('canvas[width="1280"]');
  await page.mouse.move(45, 70);
  await page.mouse.down();
  await page.mouse.move(1050, 550, { steps: 5 });
  await page.mouse.up();
  await page.locator('button[title^="文字 (T"]').click();
  await page.mouse.click(320, 240);
  const editor = page.locator('textarea');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'TEXTAREA');

  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', { text: 'zhong', selectionStart: 5, selectionEnd: 5 });
  await editor.dispatchEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true });
  await session.send('Input.insertText', { text: '中文' });
  await page.keyboard.press('Enter');
  await page.keyboard.type('SnapPin');
  assert.equal(await editor.inputValue(), '中文\nSnapPin');
  await page.keyboard.press('Control+Enter');
  await editor.waitFor({ state: 'detached' });

  // A single undo must remove the complete annotation, including both lines.
  const inkMatches = expected => {
    const ctx = document.querySelector('canvas').getContext('2d');
    return ctx.getImageData(320, 240, 110, 65).data.some(v => v < 200) === expected;
  };
  await page.waitForFunction(inkMatches, true);
  await page.keyboard.press('Control+z');
  await page.waitForFunction(inkMatches, false);
  await page.keyboard.press('Control+y');
  await page.waitForFunction(inkMatches, true);

  await page.mouse.click(620, 350);
  await page.keyboard.type('test');
  await page.mouse.click(500, 455);
  await editor.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+c');
  await page.waitForFunction(() => window.exported && document.querySelector('canvas').width === 0);
  const result = await page.evaluate(async () => {
    const image = await createImageBitmap(new Blob([new Uint8Array(window.exported)], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    // Coordinates relative to the selected rectangle.
    return [[275, 170], [275, 200], [575, 280]].map(([x, y]) =>
      ctx.getImageData(x, y, 80, 24).data.some(value => value < 200));
  });
  assert.deepEqual(result, [true, true, true]);
  assert.deepEqual(errors, []);
});
