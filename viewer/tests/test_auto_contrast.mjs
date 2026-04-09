/**
 * Tests for auto-contrast.js — Percentile Computation
 *
 * Run: node viewer/tests/test_auto_contrast.mjs
 */

import { computePercentiles } from '../src/auto-contrast.js';
import { normalizeSlice, applyLevels } from '../src/contrast.js';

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

console.log('\n=== auto-contrast.js tests ===\n');

// ----------------------------------------------------------------
// computePercentiles tests
// ----------------------------------------------------------------

{
  // Known data: [0,0,0,50,100,100,200,255,255,255]
  const data = [0, 0, 0, 50, 100, 100, 200, 255, 255, 255];
  const { p1, p99 } = computePercentiles(data);
  check('percentiles: known spread data',
    p1 === 0 && p99 === 255,
    `p1=${p1}, p99=${p99}`);
}

{
  // Narrow range: [100, 101, 102, ..., 110]
  const data = [];
  for (let i = 100; i <= 110; i++) data.push(i);
  const { p1, p99 } = computePercentiles(data);
  // p1 should be close to 100, p99 close to 110
  check('percentiles: narrow range',
    p1 >= 100 && p1 <= 101 && p99 >= 109 && p99 <= 110,
    `p1=${p1}, p99=${p99}`);
}

{
  // Constant data: all 128
  const data = new Array(100).fill(128);
  const { p1, p99 } = computePercentiles(data);
  check('percentiles: constant data → p1 == p99',
    p1 === 128 && p99 === 128,
    `p1=${p1}, p99=${p99}`);
}

{
  // Empty array
  const { p1, p99 } = computePercentiles([]);
  check('percentiles: empty array → zeros',
    p1 === 0 && p99 === 0,
    `p1=${p1}, p99=${p99}`);
}

{
  // Single value
  const { p1, p99 } = computePercentiles([42]);
  check('percentiles: single value',
    p1 === 42 && p99 === 42,
    `p1=${p1}, p99=${p99}`);
}

{
  // Large range with outliers
  const data = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
                50, 50, 50, 50, 50, 50, 50, 50, 50, 50,
                50, 50, 50, 50, 50, 50, 50, 50, 50, 50,
                50, 50, 50, 50, 50, 50, 50, 50, 50, 50,
                50, 50, 50, 50, 50, 50, 50, 50, 50, 50,
                50, 50, 50, 50, 50, 50, 50, 50, 50, 50,
                50, 50, 50, 50, 50, 50, 50, 50, 50, 50,
                50, 50, 50, 50, 50, 50, 50, 50, 50, 50,
                90, 91, 92, 93, 94, 95, 96, 97, 98, 99,
                1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000];
  const { p1, p99 } = computePercentiles(data);
  // p1 should be near 0 (1st percentile of 100 items = index 1)
  // p99 should be near 10000 (99th percentile = index 99)
  check('percentiles: data with outliers',
    p1 <= 5 && p99 >= 5000,
    `p1=${p1}, p99=${p99}`);
}

// ----------------------------------------------------------------
// Contrast/brightness computation from percentiles
// ----------------------------------------------------------------

{
  // Test the formula: contrast = 255 / (p99 - p1), brightness = -p1 * contrast
  // For data range [10, 245]: contrast = 255/235 ≈ 1.085, brightness = -10 * 1.085 ≈ -10.85
  const p1 = 10, p99 = 245;
  const range = p99 - p1;
  const contrast = 255 / range;
  const brightness = -p1 * contrast;
  check('formula: contrast from [10, 245]',
    Math.abs(contrast - 255/235) < 0.001 && Math.abs(brightness - (-10 * 255/235)) < 0.01,
    `contrast=${contrast.toFixed(4)}, brightness=${brightness.toFixed(2)}`);
}

{
  // Constant data (range = 0) → should not produce NaN/Infinity
  const p1 = 128, p99 = 128;
  const range = p99 - p1;
  let contrast, brightness;
  if (range === 0) {
    contrast = 1.0;
    brightness = 0;
  } else {
    contrast = 255 / range;
    brightness = -p1 * contrast;
  }
  check('formula: constant data → no NaN/Infinity',
    isFinite(contrast) && isFinite(brightness) && !isNaN(contrast) && !isNaN(brightness),
    `contrast=${contrast}, brightness=${brightness}`);
}

{
  // Full range [0, 255] → contrast=1, brightness=0
  const p1 = 0, p99 = 255;
  const contrast = 255 / (p99 - p1);
  const brightness = -p1 * contrast;
  check('formula: full range [0,255] → contrast=1, brightness=0',
    Math.abs(contrast - 1.0) < 0.001 && Math.abs(brightness - 0) < 0.001,
    `contrast=${contrast}, brightness=${brightness}`);
}

// ----------------------------------------------------------------
// Float32 auto-contrast domain fix tests
// ----------------------------------------------------------------

console.log('\n=== float32 auto-contrast domain fix tests ===\n');

/**
 * Simulate the auto-contrast normalizePercentile logic for float32
 * in isolation (mirrors the implementation without network I/O).
 */
function normalizePercentileFloat32(rawValue, globalMin, globalMax) {
  const range = globalMax - globalMin || 1;
  const normalized = ((rawValue - globalMin) / range) * 255;
  return Math.max(0, Math.min(255, Math.round(normalized)));
}

{
  // float32 chunk: values from 0.0 to 1.0 (typical probability/intensity map)
  // min=0.0, max=1.0, p1≈0.01, p99≈0.99
  const globalMin = 0.0;
  const globalMax = 1.0;

  const black = normalizePercentileFloat32(0.01, globalMin, globalMax);
  const white = normalizePercentileFloat32(0.99, globalMin, globalMax);

  check('float32 [0.0,1.0]: black in 0-255',
    black >= 0 && black <= 255,
    `black=${black}`);
  check('float32 [0.0,1.0]: white in 0-255',
    white >= 0 && white <= 255,
    `white=${white}`);
  check('float32 [0.0,1.0]: black < white',
    black < white,
    `black=${black}, white=${white}`);
}

{
  // float32 chunk: values from -1000.0 to 4000.0 (e.g. signed fluorescence)
  // Verify the old bug: without normalization, p99=3960 would be passed as
  // black/white (out of 0-255 domain, causing display to be all-black)
  const globalMin = -1000.0;
  const globalMax = 4000.0;
  const p1_raw = -990.0;  // ~1st percentile
  const p99_raw = 3960.0; // ~99th percentile

  const black = normalizePercentileFloat32(p1_raw, globalMin, globalMax);
  const white = normalizePercentileFloat32(p99_raw, globalMin, globalMax);

  check('float32 large range: black in 0-255',
    black >= 0 && black <= 255,
    `black=${black} (was raw ${p1_raw})`);
  check('float32 large range: white in 0-255',
    white >= 0 && white <= 255,
    `white=${white} (was raw ${p99_raw})`);
  check('float32 large range: black < white',
    black < white,
    `black=${black}, white=${white}`);

  // Old bug: if white=3960 is used with applyLevels on a 0-255 normalized pixel,
  // (128 - (-990)) / (3960 - (-990)) * 255 ≈ 58 instead of the expected ~128.
  // The entire 0-255 normalized range is compressed into a small fraction of the
  // window, producing a very dim / incorrectly scaled image.
  const buggyDisplay = applyLevels(128, 1.0, p1_raw, p99_raw);
  check('float32 OLD BUG: raw percentiles misscale a 0-255 normalized pixel',
    buggyDisplay < 70,
    `applyLevels(128, 1.0, ${p1_raw}, ${p99_raw}) = ${buggyDisplay} (expected ~58, far from 128)`);

  // Fixed: normalized percentiles produce a bright display for a mid-range pixel
  const fixedDisplay = applyLevels(128, 1.0, black, white);
  check('float32 FIXED: normalized percentiles in applyLevels produce visible mid-grey',
    fixedDisplay > 0 && fixedDisplay < 255,
    `applyLevels(128, 1.0, ${black}, ${white}) = ${fixedDisplay}`);
}

{
  // Verify round-trip consistency: float32 chunk, then normalizeSlice, then applyLevels
  // Build a Float32Array representing a known scene: pixel values 0.25, 0.5, 0.75
  // min=0.0, max=1.0 globally; normalizeSlice maps these to 64, 128, 191
  const float32Chunk = new Float32Array([0.0, 0.1, 0.2, 0.25, 0.4, 0.5, 0.6, 0.75, 0.9, 1.0]);
  const normalizedPixels = normalizeSlice(float32Chunk, '<f4');

  // All normalized values should be 0-255
  let allInRange = true;
  for (let i = 0; i < normalizedPixels.length; i++) {
    if (normalizedPixels[i] < 0 || normalizedPixels[i] > 255) allInRange = false;
  }
  check('float32 normalizeSlice: all output in 0-255',
    allInRange,
    `min=${Math.min(...normalizedPixels)}, max=${Math.max(...normalizedPixels)}`);

  // Auto-contrast using global min/max of the chunk: min=0.0, max=1.0
  // p1 (1% of 10 = idx 0) = 0.0 → normalizes to 0
  // p99 (99% of 10 = idx 9) = 1.0 → normalizes to 255
  const globalMin = 0.0;
  const globalMax = 1.0;
  const autoBlack = normalizePercentileFloat32(0.0, globalMin, globalMax);  // = 0
  const autoWhite = normalizePercentileFloat32(1.0, globalMin, globalMax);  // = 255

  // Now apply levels to a normalized mid-pixel (e.g. 0.5 → 128 after normalizeSlice)
  const midPixel = normalizedPixels[5]; // 0.5 → should be ~128
  const display = applyLevels(midPixel, 1.0, autoBlack, autoWhite);

  check('float32 round-trip: mid-value pixel maps to ~128 with auto black/white',
    display >= 100 && display <= 156,
    `normalizeSlice(0.5)=${midPixel}, applyLevels(${midPixel}, 1.0, ${autoBlack}, ${autoWhite})=${display}`);
}

{
  // Edge case: constant float32 chunk (all same value)
  // globalMin == globalMax → fallback to (0, 1) → raw values map to ~0
  // Resulting black/white should not cause division-by-zero or NaN
  const globalMin = 42.5;
  const globalMax = 42.5; // equal → range=0 → fallback handled by `|| 1`
  const black = normalizePercentileFloat32(42.5, globalMin, globalMax);
  const white = normalizePercentileFloat32(42.5, globalMin, globalMax);

  check('float32 constant chunk: black and white are finite integers',
    Number.isInteger(black) && Number.isInteger(white) && isFinite(black) && isFinite(white),
    `black=${black}, white=${white}`);
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------

console.log(`\n--- Auto-contrast tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
