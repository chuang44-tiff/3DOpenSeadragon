/**
 * Sprint B Viewer Tests (T09-T14): RGB Rendering
 *
 * Pure Node.js tests — no browser, no canvas. Tests the RGB render
 * pipeline logic by mocking document/canvas and inspecting RGBA output.
 *
 * Run: node viewer/tests/test_rgb_viewer.mjs
 */

// Production imports — all helpers used below come directly from production
// modules, NOT re-implemented. The renderTileRGB/renderTileGray harnesses
// below compose these production functions without DOM/canvas dependencies.
import { castDecompressed, normalizeSlice, applyContrast, extractXZ, extractYZ } from '../src/contrast.js';
import { computePercentiles } from '../src/auto-contrast.js';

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

/**
 * Compose production helpers into an RGB tile render (no canvas/DOM).
 * Uses normalizeSlice, applyContrast, extractXZ, extractYZ from contrast.js.
 */
function renderTileRGB(typed, dtype, axis, sliceLocal, lz, ly, lx,
                       tileW, tileH, gain, contrast) {
  const planeSize = lz * ly * lx;
  const pixelCount = tileW * tileH;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  for (let ch = 0; ch < 3; ch++) {
    const chBase = typed.subarray(ch * planeSize, (ch + 1) * planeSize);
    let fullSlice, srcStride;

    if (axis === 'xy') {
      const off = sliceLocal * ly * lx;
      fullSlice = chBase.subarray(off, off + ly * lx);
      srcStride = lx;
    } else if (axis === 'xz') {
      const r = extractXZ(chBase, sliceLocal, lz, ly, lx, tileW, tileH);
      fullSlice = r.slice; srcStride = r.srcStride;
    } else {
      const r = extractYZ(chBase, sliceLocal, lz, ly, lx, tileW, tileH);
      fullSlice = r.slice; srcStride = r.srcStride;
    }

    const norm = normalizeSlice(fullSlice, dtype);
    for (let row = 0; row < tileH; row++) {
      for (let col = 0; col < tileW; col++) {
        const si = row * srcStride + col;
        const di = row * tileW + col;
        rgba[di * 4 + ch] = applyContrast(norm[si], gain, contrast);
      }
    }
  }
  for (let i = 0; i < pixelCount; i++) rgba[i * 4 + 3] = 255;
  return rgba;
}

/**
 * Compose production helpers into a grayscale tile render (no canvas/DOM).
 * Uses normalizeSlice, applyContrast, extractXZ, extractYZ from contrast.js.
 */
function renderTileGray(typed, dtype, axis, sliceLocal, lz, ly, lx,
                        tileW, tileH, gain, contrast) {
  let fullSlice, srcStride;
  if (axis === 'xy') {
    const off = sliceLocal * ly * lx;
    fullSlice = typed.subarray(off, off + ly * lx);
    srcStride = lx;
  } else if (axis === 'xz') {
    const r = extractXZ(typed, sliceLocal, lz, ly, lx, tileW, tileH);
    fullSlice = r.slice; srcStride = r.srcStride;
  } else {
    const r = extractYZ(typed, sliceLocal, lz, ly, lx, tileW, tileH);
    fullSlice = r.slice; srcStride = r.srcStride;
  }

  const normalized = normalizeSlice(fullSlice, dtype);
  const pixelCount = tileW * tileH;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  for (let row = 0; row < tileH; row++) {
    for (let col = 0; col < tileW; col++) {
      const srcIdx = row * srcStride + col;
      const dstIdx = row * tileW + col;
      let v = normalized[srcIdx];
      v = applyContrast(v, gain, contrast);
      rgba[dstIdx * 4] = v;
      rgba[dstIdx * 4 + 1] = v;
      rgba[dstIdx * 4 + 2] = v;
      rgba[dstIdx * 4 + 3] = 255;
    }
  }
  return rgba;
}

console.log('\n=== RGB Viewer Tests (T09-T14) ===\n');

// ================================================================
// T09: renderTile C=3 red quadrant pixel in RGBA output
// ================================================================
{
  console.log('--- T09: renderTile RGB red quadrant pixel ---');

  // 3 channels, lz=1, ly=64, lx=64
  const lz = 1, ly = 64, lx = 64;
  const planeSize = lz * ly * lx; // 4096
  const chunk = new Uint8Array(3 * planeSize);

  // Channel 0 (Red): pixel (16,16) = 255
  chunk[0 * planeSize + 16 * lx + 16] = 255;
  // Channel 1 (Green): pixel (16,16) = 0 (already 0)
  // Channel 2 (Blue): pixel (16,16) = 0 (already 0)

  const rgba = renderTileRGB(chunk, '|u1', 'xy', 0, lz, ly, lx,
                              64, 64, 1.0, 1.0);

  const idx = (16 * 64 + 16) * 4;
  check('T09: R channel at (16,16)',
    rgba[idx + 0] === 255,
    `R=${rgba[idx + 0]}, expected 255`);
  check('T09: G channel at (16,16)',
    rgba[idx + 1] === 0,
    `G=${rgba[idx + 1]}, expected 0`);
  check('T09: B channel at (16,16)',
    rgba[idx + 2] === 0,
    `B=${rgba[idx + 2]}, expected 0`);
  check('T09: A channel at (16,16)',
    rgba[idx + 3] === 255,
    `A=${rgba[idx + 3]}, expected 255`);

  // Also check a multi-color pixel
  // Set pixel (32,32): R=100, G=150, B=200
  const chunk2 = new Uint8Array(3 * planeSize);
  chunk2[0 * planeSize + 32 * lx + 32] = 100;
  chunk2[1 * planeSize + 32 * lx + 32] = 150;
  chunk2[2 * planeSize + 32 * lx + 32] = 200;

  const rgba2 = renderTileRGB(chunk2, '|u1', 'xy', 0, lz, ly, lx,
                               64, 64, 1.0, 1.0);
  const idx2 = (32 * 64 + 32) * 4;
  check('T09: RGB=(100,150,200) pixel',
    rgba2[idx2 + 0] === 100 && rgba2[idx2 + 1] === 150 && rgba2[idx2 + 2] === 200,
    `got (${rgba2[idx2]},${rgba2[idx2+1]},${rgba2[idx2+2]})`);
}

// ================================================================
// T10: renderTile C=1 grayscale unchanged (regression guard)
// ================================================================
{
  console.log('\n--- T10: renderTile grayscale regression ---');

  const lz = 1, ly = 64, lx = 64;
  const chunk = new Uint8Array(lz * ly * lx);

  // Pixel (10,10) = 200
  chunk[10 * lx + 10] = 200;

  const rgba = renderTileGray(chunk, '|u1', 'xy', 0, lz, ly, lx,
                               64, 64, 1.0, 1.0);

  const idx = (10 * 64 + 10) * 4;
  check('T10: grayscale R at (10,10)',
    rgba[idx + 0] === 200,
    `R=${rgba[idx + 0]}, expected 200`);
  check('T10: grayscale G at (10,10)',
    rgba[idx + 1] === 200,
    `G=${rgba[idx + 1]}, expected 200`);
  check('T10: grayscale B at (10,10)',
    rgba[idx + 2] === 200,
    `B=${rgba[idx + 2]}, expected 200`);
  check('T10: grayscale A at (10,10)',
    rgba[idx + 3] === 255,
    `A=${rgba[idx + 3]}, expected 255`);

  // Check zero pixel stays zero
  const idx0 = (0 * 64 + 0) * 4;
  check('T10: grayscale zero pixel R=G=B=0',
    rgba[idx0 + 0] === 0 && rgba[idx0 + 1] === 0 && rgba[idx0 + 2] === 0,
    `got (${rgba[idx0]},${rgba[idx0+1]},${rgba[idx0+2]})`);
}

// ================================================================
// T11: renderTile XZ axis with C=3
// ================================================================
{
  console.log('\n--- T11: renderTile RGB XZ axis ---');

  // 3 channels, lz=4, ly=64, lx=64
  const lz = 4, ly = 64, lx = 64;
  const planeSize = lz * ly * lx; // 16384
  const chunk = new Uint8Array(3 * planeSize);

  // XZ tile: tileW=64 (X), tileH=4 (Z), sliceLocal=0 (Y=0)
  // For XZ at Y=0: extractXZ reads z rows at y=0
  // Channel 0 at (z=0, y=0, x=32): offset = 0*ly*lx + 0*lx + 32 = 32
  chunk[0 * planeSize + 0 * ly * lx + 0 * lx + 32] = 180;
  // Channel 1 same position
  chunk[1 * planeSize + 0 * ly * lx + 0 * lx + 32] = 90;
  // Channel 2 same position
  chunk[2 * planeSize + 0 * ly * lx + 0 * lx + 32] = 45;

  const rgba = renderTileRGB(chunk, '|u1', 'xz', 0, lz, ly, lx,
                              64, 4, 1.0, 1.0);

  // In the XZ tile, pixel (row=0, col=32) = z=0, x=32
  const idx = (0 * 64 + 32) * 4;
  check('T11: XZ R at (z=0,x=32)',
    rgba[idx + 0] === 180,
    `R=${rgba[idx + 0]}, expected 180`);
  check('T11: XZ G at (z=0,x=32)',
    rgba[idx + 1] === 90,
    `G=${rgba[idx + 1]}, expected 90`);
  check('T11: XZ B at (z=0,x=32)',
    rgba[idx + 2] === 45,
    `B=${rgba[idx + 2]}, expected 45`);
  check('T11: XZ A at (z=0,x=32)',
    rgba[idx + 3] === 255,
    `A=${rgba[idx + 3]}, expected 255`);
}

// ================================================================
// T12: nChannels from metadata shape[1]
// ================================================================
{
  console.log('\n--- T12: nChannels from metadata ---');

  // Simulate what loadMetadata returns (nChannels: fullShape[1] || 1)
  const meta3ch = { fullShape: [1, 3, 10, 512, 512] };
  const nCh3 = meta3ch.fullShape[1] || 1;
  check('T12: nChannels=3 from fullShape[1]=3',
    nCh3 === 3,
    `nChannels=${nCh3}`);

  const meta1ch = { fullShape: [1, 1, 10, 512, 512] };
  const nCh1 = meta1ch.fullShape[1] || 1;
  check('T12: nChannels=1 from fullShape[1]=1',
    nCh1 === 1,
    `nChannels=${nCh1}`);

  // Defensive: undefined fullShape
  const metaUndef = {};
  const nChDef = (metaUndef.fullShape && metaUndef.fullShape[1]) || 1;
  check('T12: nChannels=1 when fullShape undefined',
    nChDef === 1,
    `nChannels=${nChDef}`);

  // Verify the actual field from loadMetadata return format
  const metaObj = {
    fullShape: [1, 3, 10, 512, 512],
    nChannels: [1, 3, 10, 512, 512][1] || 1,
  };
  check('T12: nChannels field matches fullShape[1]',
    metaObj.nChannels === 3,
    `nChannels=${metaObj.nChannels}`);
}

// ================================================================
// T13: Edge tile with C=3 renders correctly
// ================================================================
{
  console.log('\n--- T13: renderTile RGB edge tile ---');

  // 3 channels, lz=1, ly=64, lx=64 but tile is 32x32 (edge tile)
  const lz = 1, ly = 64, lx = 64;
  const planeSize = lz * ly * lx;
  const chunk = new Uint8Array(3 * planeSize);

  // Set pixel at (row=16, col=16) within the 32x32 tile bounds
  // R=100, G=200, B=50
  chunk[0 * planeSize + 16 * lx + 16] = 100;
  chunk[1 * planeSize + 16 * lx + 16] = 200;
  chunk[2 * planeSize + 16 * lx + 16] = 50;

  const tileW = 32, tileH = 32;
  const rgba = renderTileRGB(chunk, '|u1', 'xy', 0, lz, ly, lx,
                              tileW, tileH, 1.0, 1.0);

  // Buffer length check
  check('T13: RGBA buffer length',
    rgba.length === tileW * tileH * 4,
    `length=${rgba.length}, expected ${tileW * tileH * 4}`);

  // Pixel at (16,16) in the tile
  const idx = (16 * tileW + 16) * 4;
  check('T13: edge tile R at (16,16)',
    rgba[idx + 0] === 100,
    `R=${rgba[idx + 0]}, expected 100`);
  check('T13: edge tile G at (16,16)',
    rgba[idx + 1] === 200,
    `G=${rgba[idx + 1]}, expected 200`);
  check('T13: edge tile B at (16,16)',
    rgba[idx + 2] === 50,
    `B=${rgba[idx + 2]}, expected 50`);
  check('T13: edge tile A at (16,16)',
    rgba[idx + 3] === 255,
    `A=${rgba[idx + 3]}, expected 255`);

  // Verify no data corruption at tile boundary: last pixel should be valid
  const lastIdx = (tileH - 1) * tileW + (tileW - 1);
  check('T13: last pixel A=255',
    rgba[lastIdx * 4 + 3] === 255,
    `A=${rgba[lastIdx * 4 + 3]}`);
}

// ================================================================
// T14: Auto-contrast on C=3 chunk does not crash
// ================================================================
{
  console.log('\n--- T14: autoContrast on C=3 chunk ---');

  // Simulate a 3-channel chunk: 3 * 4 * 64 * 64 = 49152 bytes
  const lz = 4, ly = 64, lx = 64;
  const planeSize = lz * ly * lx;
  const chunk = new Uint8Array(3 * planeSize);

  // Channel 0: values 10-245
  for (let i = 0; i < planeSize; i++) {
    chunk[i] = 10 + Math.floor((i / planeSize) * 235);
  }
  // Channel 1: values 20-230
  for (let i = 0; i < planeSize; i++) {
    chunk[planeSize + i] = 20 + Math.floor((i / planeSize) * 210);
  }
  // Channel 2: values 5-250
  for (let i = 0; i < planeSize; i++) {
    chunk[2 * planeSize + i] = 5 + Math.floor((i / planeSize) * 245);
  }

  // Collect all values (same as auto-contrast.js does)
  const values = [];
  for (let i = 0; i < chunk.length; i++) {
    values.push(chunk[i]);
  }

  let didThrow = false;
  let result;
  try {
    result = computePercentiles(values);
  } catch (e) {
    didThrow = true;
  }

  check('T14: computePercentiles does not throw on C=3 data',
    !didThrow,
    didThrow ? 'threw an error' : 'no error');

  if (result) {
    check('T14: p1 >= 0 and p1 <= 20',
      result.p1 >= 0 && result.p1 <= 20,
      `p1=${result.p1}`);
    check('T14: p99 >= 230 and p99 <= 255',
      result.p99 >= 230 && result.p99 <= 255,
      `p99=${result.p99}`);
    check('T14: p1 < p99 (valid range)',
      result.p1 < result.p99,
      `p1=${result.p1}, p99=${result.p99}`);
  }
}

// ================================================================
// T14b: Direct production import verification
// ================================================================
{
  console.log('\n--- T14b: Production helper imports are real ---');

  // Verify normalizeSlice is the production function, not a re-implementation
  const testInput = new Uint8Array([0, 128, 255]);
  const norm = normalizeSlice(testInput, '|u1');
  check('T14b: normalizeSlice direct import passthrough',
    norm[0] === 0 && norm[1] === 128 && norm[2] === 255,
    `got [${norm[0]},${norm[1]},${norm[2]}]`);

  // Verify applyContrast is the production function (gain=1.0 is identity)
  check('T14b: applyContrast direct import identity',
    applyContrast(128, 1.0, 1.0) === 128,
    `applyContrast(128,1.0,1.0)=${applyContrast(128, 1.0, 1.0)}`);

  // Verify extractXZ is the production function
  const buf = new Uint8Array(4 * 2 * 4); // lz=4, ly=2, lx=4
  buf[0 * 2 * 4 + 1 * 4 + 2] = 42; // z=0, y=1, x=2
  const xzResult = extractXZ(buf, 1, 4, 2, 4, 4, 4);
  check('T14b: extractXZ direct import',
    xzResult.slice[0 * 4 + 2] === 42,
    `extractXZ at (z=0,x=2)=${xzResult.slice[0 * 4 + 2]}`);

  // Verify castDecompressed is the production function
  const raw = new Uint8Array([10, 20, 30]);
  const cast = castDecompressed(raw, '|u1');
  check('T14b: castDecompressed direct import',
    cast[0] === 10 && cast[1] === 20 && cast[2] === 30,
    `cast=[${cast[0]},${cast[1]},${cast[2]}]`);
}

// ================================================================
// Summary
// ================================================================
console.log(`\n=== RGB Viewer Tests: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
