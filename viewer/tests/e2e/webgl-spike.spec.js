import { test, expect } from '@playwright/test';

test('WebGL2 spike: all 5 capabilities pass', async ({ page }) => {
  await page.goto('/spike/webgl3d-spike.html');
  // Wait for #summary — populated AFTER all 5 tests complete, eliminating race condition
  // where .test-result elements exist but still show "Running..." text.
  await page.waitForSelector('#summary', { timeout: 10000 });
  // Check all results are PASS
  const results = await page.$$eval('.test-result', els =>
    els.map(el => ({ name: el.dataset.test, pass: el.textContent.includes('PASS') }))
  );
  // C3 fix: proposal says 6 tests but implementation has 5; context creation is not a
  // discrete test — if WebGL2 context creation fails, all 5 tests fail implicitly.
  expect(results.length).toBe(5);
  for (const r of results) {
    expect(r.pass, `${r.name} should PASS`).toBe(true);
  }
  // M3 fix: assert MAX_3D_TEXTURE_SIZE >= 256 directly from the DOM detail element
  const detail4 = await page.textContent('#detail-4');
  const match = detail4.match(/MAX_3D_TEXTURE_SIZE\s*=\s*(\d+)/);
  expect(match, 'MAX_3D_TEXTURE_SIZE value must be present in #detail-4').toBeTruthy();
  const maxTextureSize = parseInt(match[1], 10);
  expect(maxTextureSize, `MAX_3D_TEXTURE_SIZE must be >= 256, got ${maxTextureSize}`).toBeGreaterThanOrEqual(256);
});
