import { test, expect } from '@playwright/test';

// ── Helpers ──

async function centerPixelR(page) {
  return page.evaluate(() => {
    const px = window.readPixelsRGBA();
    const idx = (160 * 320 + 160) * 4;
    return px[idx];
  });
}

async function cornerPixelR(page) {
  return page.evaluate(() => {
    const px = window.readPixelsRGBA();
    const idx = (5 * 320 + 5) * 4;
    return px[idx];
  });
}

async function centerBlockChanged(page, baseline) {
  return page.evaluate((bl) => {
    const px = window.readPixelsRGBA();
    for (let dy = 0; dy < 8; dy++) {
      for (let dx = 0; dx < 8; dx++) {
        const idx = ((156 + dy) * 320 + (156 + dx)) * 4;
        if (Math.abs(px[idx] - bl[dy * 8 + dx]) > 5) return true;
      }
    }
    return false;
  }, baseline);
}

async function captureBaseline(page) {
  return page.evaluate(() => {
    const px = window.readPixelsRGBA();
    const block = [];
    for (let dy = 0; dy < 8; dy++) {
      for (let dx = 0; dx < 8; dx++) {
        block.push(px[((156 + dy) * 320 + (156 + dx)) * 4]);
      }
    }
    return block;
  });
}

// ── Tests ──

test('MIP readback — gradient center and corner pixels', async ({ page }) => {
  await page.goto('/spike/webgl3d-mip-spike.html?dataset=gradient&dither=0');
  await page.waitForFunction(() => window._renderCount > 0, { timeout: 15000 });
  const center = await centerPixelR(page);
  expect(center).toBeGreaterThanOrEqual(29);
  expect(center).toBeLessThanOrEqual(33);
  const corner = await cornerPixelR(page);
  expect(corner).toBeLessThan(5);
});

test('MIP readback — gain=2 doubles output', async ({ page }) => {
  await page.goto('/spike/webgl3d-mip-spike.html?dataset=gradient&dither=0');
  await page.waitForFunction(() => window._renderCount > 0, { timeout: 15000 });
  const countBefore = await page.evaluate(() => window._renderCount);
  await page.evaluate(() => {
    document.getElementById('gain').value = '2.0';
    document.getElementById('gain').dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(c => window._renderCount > c, countBefore);
  const center = await centerPixelR(page);
  expect(center).toBeGreaterThanOrEqual(58);
  expect(center).toBeLessThanOrEqual(66);
});

test('Trackball interaction sequence', async ({ page }) => {
  // Use sphere dataset — gradient MIP is rotation-invariant (max z=31 from all angles)
  await page.goto('/spike/webgl3d-mip-spike.html?dataset=sphere&dither=0');
  await page.waitForFunction(() => window._renderCount > 0, { timeout: 15000 });
  const originalCenter = await centerPixelR(page);
  let baseline = await captureBaseline(page);

  // ROTATE
  let countBefore = await page.evaluate(() => window._renderCount);
  await page.mouse.move(160, 160);
  await page.mouse.down();
  await page.mouse.move(220, 100, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(c => window._renderCount > c, countBefore);
  expect(await centerBlockChanged(page, baseline)).toBe(true);

  // ZOOM (larger delta needed — small zoom on a centered sphere barely changes center pixels)
  baseline = await captureBaseline(page);
  countBefore = await page.evaluate(() => window._renderCount);
  await page.mouse.wheel(0, -500);
  await page.waitForFunction(c => window._renderCount > c, countBefore);
  expect(await centerBlockChanged(page, baseline)).toBe(true);

  // PAN
  baseline = await captureBaseline(page);
  countBefore = await page.evaluate(() => window._renderCount);
  await page.mouse.move(160, 160);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(200, 200, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await page.waitForFunction(c => window._renderCount > c, countBefore);
  expect(await centerBlockChanged(page, baseline)).toBe(true);

  // RESET
  countBefore = await page.evaluate(() => window._renderCount);
  await page.click('#reset-btn');
  await page.waitForFunction(c => window._renderCount > c, countBefore);
  const resetCenter = await centerPixelR(page);
  expect(Math.abs(resetCenter - originalCenter)).toBeLessThanOrEqual(2);
});

test('View presets — front vs side differ', async ({ page }) => {
  // Use mip_demo — sphere is radially symmetric so front/side MIP are identical
  await page.goto('/spike/webgl3d-mip-spike.html?dataset=mip_demo&dither=0');
  await page.waitForFunction(() => window._renderCount > 0, { timeout: 15000 });

  let countBefore = await page.evaluate(() => window._renderCount);
  await page.evaluate(() => window.setView('front'));
  await page.waitForFunction(c => window._renderCount > c, countBefore);
  const frontR = await centerPixelR(page);

  countBefore = await page.evaluate(() => window._renderCount);
  await page.evaluate(() => window.setView('side'));
  await page.waitForFunction(c => window._renderCount > c, countBefore);
  const sideR = await centerPixelR(page);

  expect(Math.abs(frontR - sideR) > 3 || frontR !== sideR).toBe(true);
});
