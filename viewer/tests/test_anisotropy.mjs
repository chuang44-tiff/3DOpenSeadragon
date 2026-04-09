/**
 * Tests for anisotropy correction (V2 — TileSource imgH scaling)
 *
 * Run: node viewer/tests/test_anisotropy.mjs
 *
 * Tests 1-7: computeAnisotropyRatio pure function (still in main.js).
 * Tests 8-11: TileSource reported dimensions with anisotropyRatio option.
 *
 * main.js and zarr-tile-source.js transitively import OSD (browser-only),
 * so we mirror the pure dimension logic here for unit testing.
 * The production copies live in viewer/src/main.js and viewer/src/zarr-tile-source.js.
 */

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`[PASS] ${name}${detail ? ' — ' + detail : ''}`);
    passed++;
  } else {
    console.log(`[FAIL] ${name}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

// ----------------------------------------------------------------
// Mirror of computeAnisotropyRatio from main.js
// ----------------------------------------------------------------

const MAX_ANISOTROPY_RATIO = 100;

function computeAnisotropyRatio(axis, voxelSize) {
  if (axis === 'xy') return 1.0;
  if (!Array.isArray(voxelSize) || voxelSize.length < 5) return 1.0;

  const [, , Z, Y, X] = voxelSize;

  let voxelH, voxelV;
  if (axis === 'xz') {
    voxelH = X;
    voxelV = Z;
  } else {          // yz
    voxelH = Y;
    voxelV = Z;
  }

  if (!isFinite(voxelH) || !isFinite(voxelV) || voxelH <= 0 || voxelV <= 0) return 1.0;

  const ratio = voxelV / voxelH;
  if (!isFinite(ratio) || ratio <= 0) return 1.0;

  return Math.max(1.0, Math.min(ratio, MAX_ANISOTROPY_RATIO));
}

// ----------------------------------------------------------------
// Mirror of axis-dimension + anisotropy logic from zarr-tile-source.js
// ----------------------------------------------------------------

function computeAxisDimensions(levels, numLevels, axis, anisotropyRatio) {
  const [, , Z, H, W] = levels[0].shape;
  const [, , Zc, Yc, Xc] = levels[0].chunks;

  let imgW, imgH, tilW, tilH;
  if (axis === 'xy') {
    imgW = W;  imgH = H;  tilW = Xc; tilH = Yc;
  } else if (axis === 'xz') {
    imgW = W;  imgH = Z;  tilW = Xc; tilH = Zc;
  } else /* yz */ {
    imgW = H;  imgH = Z;  tilW = Yc; tilH = Zc;
  }

  // Apply anisotropy ratio to XZ/YZ (mirrors zarr-tile-source.js)
  if (axis === 'xz' || axis === 'yz') {
    const ratio = anisotropyRatio || 1.0;
    if (ratio !== 1.0) {
      imgH = Math.round(imgH * ratio);
      tilH = Math.round(tilH * ratio);
    }
  }

  const maxLevel = (axis === 'xy') ? numLevels - 1 : 0;
  return { imgW, imgH, tilW, tilH, maxLevel };
}

console.log('\n=== anisotropy tests ===\n');

// ----------------------------------------------------------------
// Group 1: computeAnisotropyRatio (pure function, 7 tests)
// ----------------------------------------------------------------

{
  const r = computeAnisotropyRatio('xy', [1, 1, 5.0, 0.5, 0.5]);
  check('computeAnisotropyRatio -- XY always returns 1.0',
    r === 1.0,
    `got ${r}`);
}

{
  const r = computeAnisotropyRatio('xz', [1, 1, 3, 0.3, 0.3]);
  check('computeAnisotropyRatio -- XZ with Z=3, X=0.3 returns 10.0',
    r === 10.0,
    `got ${r}`);
}

{
  const r = computeAnisotropyRatio('yz', [1, 1, 3, 0.3, 0.3]);
  check('computeAnisotropyRatio -- YZ with Z=3, Y=0.3 returns 10.0',
    r === 10.0,
    `got ${r}`);
}

{
  const r = computeAnisotropyRatio('xz', undefined);
  check('computeAnisotropyRatio -- undefined voxelSize returns 1.0',
    r === 1.0,
    `got ${r}`);
}

{
  const r = computeAnisotropyRatio('xz', [1, 1, 5.0, 0.5, 0]);
  check('computeAnisotropyRatio -- zero denominator returns 1.0',
    r === 1.0,
    `got ${r}`);
}

{
  const r = computeAnisotropyRatio('xz', [1, 1, 100, 0.5, 0.5]);
  check('computeAnisotropyRatio -- ratio clamped at 100',
    r === 100,
    `got ${r}`);
}

{
  const r = computeAnisotropyRatio('xz', [1, 1, 0.5, 0.5, 0.5]);
  check('computeAnisotropyRatio -- isotropic voxels return 1.0',
    r === 1.0,
    `got ${r}`);
}

// ----------------------------------------------------------------
// Group 2: TileSource dimension scaling with anisotropyRatio (4 tests)
// ----------------------------------------------------------------

// Test data: shape [1, 1, Z=50, H=256, W=512], chunks [1, 1, 64, 64, 64]
const testLevels = [{
  shape: [1, 1, 50, 256, 512],
  chunks: [1, 1, 64, 64, 64],
  path: 's0',
  dimensionSeparator: '/',
  compressor: null,
  dtype: '|u1',
}];
const testNumLevels = 1;

{
  // Test 8: XZ with ratio=29.7 → imgH = round(Z * ratio) = round(50 * 29.7) = 1485
  const ratio = 29.7;
  const { imgH } = computeAxisDimensions(testLevels, testNumLevels, 'xz', ratio);
  const expected = Math.round(50 * ratio);  // 1485
  check('XZ TileSource with ratio=29.7 reports imgH = Z * ratio',
    imgH === expected,
    `got imgH=${imgH}, expected ${expected}`);
}

{
  // Test 9: XZ with ratio=1.0 → imgH = Z = 50 (no change)
  const ratio = 1.0;
  const { imgH } = computeAxisDimensions(testLevels, testNumLevels, 'xz', ratio);
  check('XZ TileSource with ratio=1.0 reports imgH = Z (no change)',
    imgH === 50,
    `got imgH=${imgH}, expected 50`);
}

{
  // Test 10: YZ with ratio=10.0 → imgH = round(Z * 10) = 500
  const ratio = 10.0;
  const { imgH } = computeAxisDimensions(testLevels, testNumLevels, 'yz', ratio);
  const expected = Math.round(50 * ratio);  // 500
  check('YZ TileSource with ratio=10.0 reports imgH = Z * ratio',
    imgH === expected,
    `got imgH=${imgH}, expected ${expected}`);
}

{
  // Test 11: XY ignores ratio → imgH = H = 256 regardless of ratio
  const ratio = 29.7;  // passed but should be ignored for XY
  const { imgH } = computeAxisDimensions(testLevels, testNumLevels, 'xy', ratio);
  check('XY TileSource ignores anisotropyRatio: imgH = H',
    imgH === 256,
    `got imgH=${imgH}, expected 256`);
}

// ----------------------------------------------------------------
// Group 3: Edge-case and regression tests (5 additional tests)
// ----------------------------------------------------------------

{
  // Test 12: ratio=100 (max cap from computeAnisotropyRatio) — imgH = Z * 100
  // Verifies computeAxisDimensions handles max-clamped ratio without overflow
  const ratio = 100;
  const { imgH } = computeAxisDimensions(testLevels, testNumLevels, 'xz', ratio);
  const expected = Math.round(50 * 100); // 5000
  check('XZ TileSource with ratio=100 (max cap) reports imgH = Z * 100 = 5000',
    imgH === expected,
    `got imgH=${imgH}, expected ${expected}`);
}

{
  // Test 13: tilH (tile height) is also scaled and rounded correctly
  // shape has Zc=64, ratio=29.7 → tilH = round(64 * 29.7) = 1901
  const ratio = 29.7;
  const { tilH } = computeAxisDimensions(testLevels, testNumLevels, 'xz', ratio);
  const expected = Math.round(64 * ratio);  // 1901
  check('XZ TileSource tilH is rounded correctly: round(Zc * ratio)',
    tilH === expected,
    `got tilH=${tilH}, expected ${expected}`);
}

{
  // Test 14: YZ tilH is also scaled and rounded (Zc=64 same as XZ)
  const ratio = 10.0;
  const { tilH } = computeAxisDimensions(testLevels, testNumLevels, 'yz', ratio);
  const expected = Math.round(64 * 10.0);  // 640
  check('YZ TileSource tilH is rounded correctly: round(Zc * ratio)',
    tilH === expected,
    `got tilH=${tilH}, expected ${expected}`);
}

{
  // Test 15: XY tilH is NOT scaled (ratio ignored for XY)
  const ratio = 29.7;
  const { tilH } = computeAxisDimensions(testLevels, testNumLevels, 'xy', ratio);
  check('XY TileSource tilH is NOT scaled by anisotropyRatio: tilH = Yc',
    tilH === 64,
    `got tilH=${tilH}, expected 64`);
}

{
  // Test 16: ratio < 1.0 now applies scaling (Z is shorter than XY — compress imgH)
  // computeAnisotropyRatio returns Math.max(1.0, ...) so this path is only reached
  // by direct pass, but the production code correctly handles it for completeness.
  const ratio = 0.5;
  const { imgH, tilH } = computeAxisDimensions(testLevels, testNumLevels, 'xz', ratio);
  const expectedImgH = Math.round(50 * 0.5);  // 25
  const expectedTilH = Math.round(64 * 0.5);  // 32
  check('XZ TileSource with ratio<1.0: imgH and tilH scaled down',
    imgH === expectedImgH && tilH === expectedTilH,
    `got imgH=${imgH}, tilH=${tilH}; expected imgH=${expectedImgH}, tilH=${expectedTilH}`);
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------
console.log(`\nTotal: ${passed + failed}  Passed: ${passed}  Failed: ${failed}`);
if (failed > 0) process.exit(1);
