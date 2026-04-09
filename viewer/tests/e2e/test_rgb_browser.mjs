/**
 * Playwright-based browser test for RGB viewer.
 *
 * Prerequisites:
 *   npm install playwright (or npx playwright install)
 *   Data server on localhost:9090 (large RGB dataset)
 *   Vite dev server on localhost:5173
 *
 * Run:
 *   npx playwright test viewer/tests/e2e/test_rgb_browser.mjs
 *   — or —
 *   node viewer/tests/e2e/test_rgb_browser.mjs
 */

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.log('[SKIP] Playwright not installed. Run: npm install playwright');
  console.log('       Use test_rgb_browser_sim.mjs for a fetch-based alternative.');
  process.exit(0);
}

const VIEWER_URL = 'http://localhost:5173/';
const TIMEOUT = 15_000;

let passed = 0, failed = 0;
function check(name, condition, detail) {
  if (condition) { console.log(`[PASS] ${name}${detail ? ' — ' + detail : ''}`); passed++; }
  else           { console.log(`[FAIL] ${name}${detail ? ' — ' + detail : ''}`); failed++; }
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    // Navigate to viewer
    await page.goto(VIEWER_URL, { timeout: TIMEOUT });
    check('Page loads', true, VIEWER_URL);

    // Wait for OSD to initialise (canvas appears)
    await page.waitForSelector('canvas', { timeout: 10_000 });
    check('Canvas element exists', true);

    // Allow tiles to load
    await page.waitForTimeout(5000);

    // Verify viewer div
    const viewerDiv = await page.$('#viewer');
    check('Viewer div exists', !!viewerDiv);

    // Verify canvas dimensions
    const canvasInfo = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      return c ? { w: c.width, h: c.height } : null;
    });
    check('Canvas has non-zero size',
      canvasInfo && canvasInfo.w > 0 && canvasInfo.h > 0,
      canvasInfo ? `${canvasInfo.w}x${canvasInfo.h}` : 'no canvas');

    // Take screenshot
    await page.screenshot({ path: '/tmp/rgb_viewer_screenshot.png', fullPage: true });
    console.log('[INFO] Screenshot saved to /tmp/rgb_viewer_screenshot.png');

    // Pixel sampling from canvas
    const pixelData = await page.evaluate(() => {
      const c = document.querySelector('canvas');
      if (!c) return null;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      // Sample left-center (should be reddish) and center (should be mixed)
      const leftPx = ctx.getImageData(10, Math.floor(c.height / 2), 1, 1).data;
      const centerPx = ctx.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
      return {
        left: Array.from(leftPx),
        center: Array.from(centerPx),
      };
    });

    if (pixelData) {
      // For the RGB gradient dataset, left side has high R values
      check('Left pixel has R component',
        pixelData.left[0] > 0 || pixelData.center[0] > 0,
        `left RGBA=${pixelData.left}, center RGBA=${pixelData.center}`);
    } else {
      check('Pixel sampling', false, 'could not read canvas pixels');
    }

  } finally {
    await browser.close();
  }
}

try {
  await run();
} catch (err) {
  console.error('[ERROR]', err.message);
  failed++;
}

console.log(`\n=== Playwright Browser Tests: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
