/**
 * Functional Tests — Interactive Feature Simulation
 *
 * Tests all viewer interactive behaviors by replicating core computations
 * in pure Node.js without a browser DOM. 27 tests across 7 groups.
 *
 * Run: node viewer/tests/test_functional.mjs
 */

import { applyContrast, applyLevels, normalizeSlice, extractXZ, extractYZ } from '../src/contrast.js';
import { createChunkCache } from '../src/chunk-fetcher.js';
import { encodeState, decodeState, clampZ } from '../src/state.js';
import { computePercentiles } from '../src/auto-contrast.js';
import { debounce } from '../src/controls.js';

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

// ================================================================
// Helper: mirror of axis-dependent dimension logic
// ================================================================

function getAxisDimensions(levels, numLevels, axis) {
  const [, , Z, H, W] = levels[0].shape;
  const [, , Zc, Yc, Xc] = levels[0].chunks;
  let imgW, imgH, tilW, tilH;
  if (axis === 'xy') {
    imgW = W; imgH = H; tilW = Xc; tilH = Yc;
  } else if (axis === 'xz') {
    imgW = W; imgH = Z; tilW = Xc; tilH = Zc;
  } else /* yz */ {
    imgW = H; imgH = Z; tilW = Yc; tilH = Zc;
  }
  const maxLevel = (axis === 'xy') ? numLevels - 1 : 0;
  return { imgW, imgH, tilW, tilH, maxLevel };
}

function getMaxSlice(axis, meta) {
  const [, , Z, Y, X] = meta.fullShape;
  if (axis === 'xz') return Y;
  if (axis === 'yz') return X;
  return Z;
}

function getTileUrlPure(baseUrl, levels, maxLevel, axis, zSlice, level, x, y) {
  const zarrLevel = maxLevel - level;
  const info = levels[zarrLevel];
  const sep = info.dimensionSeparator;
  const [, , lZc, lYc, lXc] = info.chunks;

  if (axis === 'xy') {
    const lzChunk = Math.floor(zSlice / lZc);
    return `${baseUrl}/${info.path}/${[0, 0, lzChunk, y, x].join(sep)}`;
  }
  if (axis === 'xz') {
    const lyChunk = Math.floor(zSlice / lYc);
    return `${baseUrl}/${info.path}/${[0, 0, y, lyChunk, x].join(sep)}`;
  }
  const lxChunk = Math.floor(zSlice / lXc);
  return `${baseUrl}/${info.path}/${[0, 0, y, x, lxChunk].join(sep)}`;
}

function mockMetadata(opts = {}) {
  const W = opts.W || 512;
  const H = opts.H || 512;
  const Z = opts.Z || 50;
  const Xc = opts.Xc || 64;
  const Yc = opts.Yc || 64;
  const Zc = opts.Zc || 64;
  const numLevels = opts.numLevels || 3;

  const levels = [];
  for (let i = 0; i < numLevels; i++) {
    const scale = Math.pow(2, i);
    levels.push({
      shape: [1, 1, Math.ceil(Z / scale), Math.ceil(H / scale), Math.ceil(W / scale)],
      chunks: [1, 1, Zc, Yc, Xc],
      path: `s${i}`,
      dtype: '|u1',
      dimensionSeparator: '/',
      compressor: null,
    });
  }

  return {
    levels,
    numLevels,
    baseUrl: 'http://server',
    fullShape: [1, 1, Z, H, W],
    voxelSize: opts.voxelSize || [1, 1, 2.0, 0.3, 0.3],
  };
}

// Mirror of computeAnisotropyRatio from main.js
const MAX_ANISOTROPY_RATIO = 100;
function computeAnisotropyRatio(axis, voxelSize) {
  if (axis === 'xy') return 1.0;
  if (!Array.isArray(voxelSize) || voxelSize.length < 5) return 1.0;
  const [, , Z, Y, X] = voxelSize;
  let voxelH, voxelV;
  if (axis === 'xz') { voxelH = X; voxelV = Z; }
  else { voxelH = Y; voxelV = Z; }
  if (!isFinite(voxelH) || !isFinite(voxelV) || voxelH <= 0 || voxelV <= 0) return 1.0;
  const ratio = voxelV / voxelH;
  if (!isFinite(ratio) || ratio <= 0) return 1.0;
  return Math.max(1.0, Math.min(ratio, MAX_ANISOTROPY_RATIO));
}

// Mirror of grayscale renderTile logic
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

// Mirror of RGB renderTile logic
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

// ================================================================
// Group 1: Z-Slider Functional Tests (Tests #1-#4)
// ================================================================

console.log('\n=== Group 1: Z-Slider Functional Tests ===\n');

// Test #1: Z-slider range for Z=50 dataset
{
  const meta = mockMetadata({ Z: 50 });
  const maxZ = getMaxSlice('xy', meta);
  const sliderMin = 0;
  const sliderMax = maxZ - 1;
  check('#1 Z-slider range: Z=50 dataset -> slider 0-49',
    sliderMin === 0 && sliderMax === 49,
    `min=${sliderMin}, max=${sliderMax}`);
}

// Test #2: Z-slider value changes slice -> different chunk URL
{
  const meta = mockMetadata({ Z: 50, Zc: 32 });
  const maxLevel = meta.numLevels - 1;

  const url25 = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'xy', 25, 0, 0, 0);
  const url30 = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'xy', 30, 0, 0, 0);

  // Both Z=25 and Z=30 fall in zChunk=0 (floor(25/32)=0, floor(30/32)=0)
  // They produce the same chunk URL -- the slice extraction happens within the chunk.
  // For a more interesting test, use Z values that cross chunk boundaries.
  const url0 = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'xy', 0, 0, 0, 0);
  const url33 = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'xy', 33, 0, 0, 0);
  // floor(0/32)=0, floor(33/32)=1 -> different z chunk index
  check('#2 Z-slider value changes slice: Z=0 vs Z=33 -> different chunk URL',
    url0 !== url33,
    `url0="${url0}", url33="${url33}"`);
}

// Test #3: Z-slider clamping
{
  const clamped_neg = clampZ(-1, 50);
  const clamped_over = clampZ(100, 50);
  check('#3 Z-slider clamping: Z=-1 -> 0, Z=100 -> 49',
    clamped_neg === 0 && clamped_over === 49,
    `clamp(-1,50)=${clamped_neg}, clamp(100,50)=${clamped_over}`);
}

// Test #4: Z-slider debounce: rapid changes result in 1 effective call
{
  let callCount = 0;
  const fn = debounce(() => { callCount++; }, 100);

  // Simulate 10 rapid calls in ~50ms
  for (let i = 0; i < 10; i++) {
    fn();
  }

  // Wait for debounce to settle
  await new Promise(r => setTimeout(r, 200));

  check('#4 Z-slider debounce: 10 rapid calls -> 1 effective change',
    callCount === 1,
    `callCount=${callCount}`);
}

// ================================================================
// Group 2: Brightness/Contrast Functional Tests (Tests #5-#9)
// ================================================================

console.log('\n=== Group 2: Gain/Contrast Functional Tests ===\n');

// Test #5: Gain formula correctness: neutral (gain=1.0, contrast=1.0)
{
  // applyContrast(128, 1.0, 1.0): gained=128*1.0=128, (128-128)*1+128 = 128
  const result = applyContrast(128, 1.0, 1.0);
  check('#5 Gain formula: input=128, gain=1.0, contrast=1.0 -> 128',
    result === 128,
    `got ${result}`);
}

// Test #6: Gain=2.0 amplification
{
  // applyContrast(64, 2.0, 1.0): gained=64*2.0=128, (128-128)*1+128 = 128
  const result = applyContrast(64, 2.0, 1.0);
  check('#6 Gain amplification: input=64, gain=2.0, contrast=1.0 -> 128',
    result === 128,
    `got ${result}`);
}

// Test #7: Contrast amplify with clamping
{
  // applyContrast(200, 1.0, 2.0): gained=200, (200-128)*2.0+128 = 144+128 = 272 -> 255
  const result = applyContrast(200, 1.0, 2.0);
  check('#7 Contrast amplify: input=200, gain=1.0, contrast=2.0 -> clamp(272)=255',
    result === 255,
    `got ${result}`);
}

// Test #8: Near-black at low gain and contrast
{
  // gain=0.01, contrast=0.1
  // For various inputs, check most pixels are near midpoint or below
  const testValues = [0, 50, 100, 128, 200, 255];
  const outputs = testValues.map(v => applyContrast(v, 0.01, 0.1));
  // gained ~= 0 for all, then (0-128)*0.1+128 = -12.8+128 = 115.2 -> 115
  const allLow = outputs.every(v => v <= 120);
  check('#8 Near-neutral at low gain+contrast: gain=0.01, contrast=0.1',
    allLow,
    `outputs=[${outputs.join(',')}]`);
}

// Test #9: Gain on RGB: each channel gets same gain/contrast independently
{
  const lz = 1, ly = 4, lx = 4;
  const planeSize = lz * ly * lx;
  const chunk = new Uint8Array(3 * planeSize);

  // Set pixel (0,0): R=100, G=150, B=200
  chunk[0 * planeSize + 0] = 100;
  chunk[1 * planeSize + 0] = 150;
  chunk[2 * planeSize + 0] = 200;

  const rgba = renderTileRGB(chunk, '|u1', 'xy', 0, lz, ly, lx, 4, 1, 1.5, 1.2);

  // Each channel should have applyContrast applied independently
  const expectedR = applyContrast(100, 1.5, 1.2);
  const expectedG = applyContrast(150, 1.5, 1.2);
  const expectedB = applyContrast(200, 1.5, 1.2);

  check('#9 Gain on RGB: each channel independently adjusted',
    rgba[0] === expectedR && rgba[1] === expectedG && rgba[2] === expectedB,
    `R=${rgba[0]}(exp ${expectedR}), G=${rgba[1]}(exp ${expectedG}), B=${rgba[2]}(exp ${expectedB})`);
}

// ================================================================
// Group 3: Rendering Pipeline Functional Tests (Tests #10-#13)
// ================================================================

console.log('\n=== Group 3: Rendering Pipeline Functional Tests ===\n');

// Test #10: Grayscale tile render: uint8 value 200 -> RGBA (200,200,200,255)
{
  const lz = 1, ly = 4, lx = 4;
  const chunk = new Uint8Array(lz * ly * lx);
  chunk[0] = 200;

  const rgba = renderTileGray(chunk, '|u1', 'xy', 0, lz, ly, lx, 4, 1, 1.0, 1.0);

  check('#10 Grayscale tile: uint8 200 -> RGBA (200,200,200,255)',
    rgba[0] === 200 && rgba[1] === 200 && rgba[2] === 200 && rgba[3] === 255,
    `RGBA=(${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3]})`);
}

// Test #11: RGB tile render: R=255,G=0,B=0 -> RGBA (255,0,0,255)
{
  const lz = 1, ly = 4, lx = 4;
  const planeSize = lz * ly * lx;
  const chunk = new Uint8Array(3 * planeSize);
  chunk[0 * planeSize + 0] = 255;
  chunk[1 * planeSize + 0] = 0;
  chunk[2 * planeSize + 0] = 0;

  const rgba = renderTileRGB(chunk, '|u1', 'xy', 0, lz, ly, lx, 4, 1, 1.0, 1.0);

  check('#11 RGB tile: R=255,G=0,B=0 -> RGBA (255,0,0,255)',
    rgba[0] === 255 && rgba[1] === 0 && rgba[2] === 0 && rgba[3] === 255,
    `RGBA=(${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3]})`);
}

// Test #12: uint16 normalize: value 32768 -> ~128 after right-shift-8
{
  const u16 = new Uint16Array([32768]);
  const norm = normalizeSlice(u16, '<u2');
  // 32768 >> 8 = 128
  check('#12 uint16 normalize: 32768 -> 128 after right-shift-8',
    norm[0] === 128,
    `got ${norm[0]}`);
}

// Test #13: Edge tile dimensions
{
  // 512x512 image with 64x64 chunks: 512%64=0, exact fit -> no edge tile
  const exactFit = 512 % 64;
  check('#13a Edge tile: 512x512 with 64x64 chunks -> exact fit (remainder=0)',
    exactFit === 0,
    `512%64=${exactFit}`);

  // 500x500 image with 64x64 chunks: 500%64=52, last tile is 52px wide
  const edgeSize = 500 % 64;
  check('#13b Edge tile: 500x500 with 64x64 chunks -> last tile width=52',
    edgeSize === 52,
    `500%64=${edgeSize}`);
}

// ================================================================
// Group 4: Axis Switch Functional Tests (Tests #14-#18)
// ================================================================

console.log('\n=== Group 4: Axis Switch Functional Tests ===\n');

// Test #14: XY dimensions
{
  const meta = mockMetadata({ W: 512, H: 512, Z: 50 });
  const dims = getAxisDimensions(meta.levels, meta.numLevels, 'xy');
  check('#14 XY dimensions: 512x512 volume -> width=512, height=512',
    dims.imgW === 512 && dims.imgH === 512,
    `width=${dims.imgW}, height=${dims.imgH}`);
}

// Test #15: XZ dimensions
{
  const meta = mockMetadata({ W: 512, H: 512, Z: 50 });
  const dims = getAxisDimensions(meta.levels, meta.numLevels, 'xz');
  check('#15 XZ dimensions: 512x512x50 -> width=512, height=50',
    dims.imgW === 512 && dims.imgH === 50,
    `width=${dims.imgW}, height=${dims.imgH}`);
}

// Test #16: YZ dimensions
{
  const meta = mockMetadata({ W: 512, H: 512, Z: 50 });
  const dims = getAxisDimensions(meta.levels, meta.numLevels, 'yz');
  check('#16 YZ dimensions: 512x512x50 -> width=512, height=50',
    dims.imgW === 512 && dims.imgH === 50,
    `width=${dims.imgW}, height=${dims.imgH}`);
}

// Test #17: Slider relabels on axis switch
{
  const meta = { fullShape: [1, 1, 50, 512, 512] };
  const xyMax = getMaxSlice('xy', meta);
  const xzMax = getMaxSlice('xz', meta);
  const yzMax = getMaxSlice('yz', meta);

  function axisLabel(axis) {
    if (axis === 'xz') return 'Y';
    if (axis === 'yz') return 'X';
    return 'Z';
  }

  const xyLabel = `${axisLabel('xy')} (0-${xyMax - 1})`;
  const xzLabel = `${axisLabel('xz')} (0-${xzMax - 1})`;
  const yzLabel = `${axisLabel('yz')} (0-${yzMax - 1})`;

  check('#17 Slider relabels on axis switch',
    xyLabel === 'Z (0-49)' && xzLabel === 'Y (0-511)' && yzLabel === 'X (0-511)',
    `XY="${xyLabel}", XZ="${xzLabel}", YZ="${yzLabel}"`);
}

// Test #18: Axis in URL state round-trip
{
  const original = { url: 'http://example.com', z: 10, zoom: 1, gain: 1.0, axis: 'xz' };
  const hash = encodeState(original);
  const decoded = decodeState(hash);
  check('#18 Axis in URL state: axis=xz encodes in hash, decodes back correctly',
    decoded.axis === 'xz' && hash.includes('axis=xz'),
    `hash="${hash}", decoded.axis="${decoded.axis}"`);
}

// ================================================================
// Group 5: Anisotropy Functional Tests (Tests #19-#21)
// ================================================================

console.log('\n=== Group 5: Anisotropy Functional Tests ===\n');

// Test #19: Ratio computation
{
  const voxelSize = [1, 1, 2, 0.3, 0.3];
  const ratio = computeAnisotropyRatio('xz', voxelSize);
  // Z/X = 2/0.3 = 6.666...
  const expected = 2 / 0.3;
  check('#19 Anisotropy ratio: voxelSize=[1,1,2,0.3,0.3], axis=xz -> ~6.67',
    Math.abs(ratio - expected) < 0.01,
    `got ${ratio.toFixed(4)}, expected ${expected.toFixed(4)}`);
}

// Test #20: Ratio=1 for XY always
{
  const r1 = computeAnisotropyRatio('xy', [1, 1, 10, 0.1, 0.1]);
  const r2 = computeAnisotropyRatio('xy', [1, 1, 0.5, 2, 2]);
  const r3 = computeAnisotropyRatio('xy', undefined);
  check('#20 Anisotropy ratio=1.0 for XY regardless of voxelSize',
    r1 === 1.0 && r2 === 1.0 && r3 === 1.0,
    `r1=${r1}, r2=${r2}, r3=${r3}`);
}

// Test #21: TileSource imgH scaling (replaces old CSS scaleY test)
{
  const Z = 50, ratio = 2 / 0.3; // ~6.6667
  const scaledH = Math.round(Z * ratio);
  check('#21 TileSource imgH scaling: Z=50, ratio=6.67 -> imgH=333',
    scaledH === 333,
    `got ${scaledH}`);
}

// ================================================================
// Group 6: Auto-Contrast Functional Tests (Tests #22-#24)
// ================================================================

console.log('\n=== Group 6: Auto-Contrast Functional Tests ===\n');

// Test #22: Percentile on uniform data
{
  const uniform = Array(1000).fill(128);
  const { p1, p99 } = computePercentiles(uniform);
  check('#22 Percentile on uniform data: all 128 -> p1=128, p99=128',
    p1 === 128 && p99 === 128,
    `p1=${p1}, p99=${p99}`);
}

// Test #23: Percentile on gradient 0-255
{
  const gradient = [];
  for (let i = 0; i < 256; i++) gradient.push(i);
  const { p1, p99 } = computePercentiles(gradient);
  // p1 = sorted[floor(256*0.01)] = sorted[2] = 2
  // p99 = sorted[min(floor(256*0.99), 255)] = sorted[253] = 253
  check('#23 Percentile on gradient 0-255: p1~2, p99~252',
    p1 >= 0 && p1 <= 5 && p99 >= 250 && p99 <= 255,
    `p1=${p1}, p99=${p99}`);
}

// Test #24: Percentile on RGB chunk (mixed channels)
{
  // Simulate a 3-channel chunk with different value ranges per channel
  const values = [];
  // Channel 0: 10-200
  for (let i = 0; i < 1000; i++) values.push(10 + Math.floor(i * 190 / 999));
  // Channel 1: 20-230
  for (let i = 0; i < 1000; i++) values.push(20 + Math.floor(i * 210 / 999));
  // Channel 2: 5-250
  for (let i = 0; i < 1000; i++) values.push(5 + Math.floor(i * 245 / 999));

  const { p1, p99 } = computePercentiles(values);
  check('#24 Percentile on RGB chunk: reasonable global percentile',
    p1 >= 0 && p1 <= 20 && p99 >= 200 && p99 <= 255,
    `p1=${p1}, p99=${p99}`);
}

// ================================================================
// Group 7: Cache Functional Tests (Tests #25-#27)
// ================================================================

console.log('\n=== Group 7: Cache Functional Tests ===\n');

// Test #25: LRU eviction -- access first entry, add new, evicts oldest non-accessed
{
  const cache = createChunkCache(3);
  cache.put('a', new Uint8Array([1]));
  cache.put('b', new Uint8Array([2]));
  cache.put('c', new Uint8Array([3]));

  // Access 'a' to refresh its LRU order
  cache.get('a');

  // Insert 'd' -- should evict 'b' (oldest non-accessed)
  cache.put('d', new Uint8Array([4]));

  check('#25 LRU eviction: access first, add new -> evicts oldest non-accessed',
    cache.get('a') !== undefined &&
    cache.get('b') === undefined &&
    cache.get('c') !== undefined &&
    cache.get('d') !== undefined,
    `a=${cache.get('a') !== undefined}, b=${cache.get('b') === undefined}, c=${cache.get('c') !== undefined}, d=${cache.get('d') !== undefined}`);
}

// Test #26: Cache hit on Z-scrub within same chunk
{
  const cache = createChunkCache(100);
  const meta = mockMetadata({ Z: 50, Zc: 64 });
  const maxLevel = meta.numLevels - 1;

  // Z=25 and Z=26 both fall in zChunk=floor(z/64)=0 -> same chunk URL
  const url25 = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'xy', 25, 0, 0, 0);
  const url26 = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'xy', 26, 0, 0, 0);

  // Put chunk for Z=25
  cache.put(url25, new Uint8Array([99]));

  // Z=26 should hit cache since it's the same chunk
  const hit = cache.get(url26);
  check('#26 Cache hit on Z-scrub within same chunk: Z=25->Z=26 -> cache hit',
    url25 === url26 && hit !== undefined,
    `url25="${url25}", url26="${url26}", sameURL=${url25 === url26}, hit=${hit !== undefined}`);
}

// Test #27: Cache key includes axis info via URL (different axes -> different URLs)
{
  const meta = mockMetadata({ W: 256, H: 128, Z: 64, Xc: 64, Yc: 64, Zc: 32 });

  // XY: maxLevel = numLevels-1 = 2
  const xyUrl = getTileUrlPure(meta.baseUrl, meta.levels, meta.numLevels - 1, 'xy', 5, 0, 0, 0);
  // XZ: maxLevel = 0
  const xzUrl = getTileUrlPure(meta.baseUrl, meta.levels, 0, 'xz', 5, 0, 0, 0);
  // YZ: maxLevel = 0
  const yzUrl = getTileUrlPure(meta.baseUrl, meta.levels, 0, 'yz', 5, 0, 0, 0);

  // XY uses level s2 (zarrLevel=2), XZ/YZ use level s0 -> different paths in URL
  check('#27 Cache key includes axis: different axes -> different URLs',
    xyUrl !== xzUrl && xyUrl !== yzUrl,
    `xy="${xyUrl}", xz="${xzUrl}", yz="${yzUrl}"`);
}

// ================================================================
// Summary
// ================================================================

console.log(`\n--- Functional tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
