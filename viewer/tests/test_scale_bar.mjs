/**
 * Tests for scale-bar.js — Scale Bar Logic
 *
 * Run: node viewer/tests/test_scale_bar.mjs
 */

import { pickNiceNumber, isUncalibrated } from '../src/scale-bar.js';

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

console.log('\n=== scale-bar.js tests ===\n');

// ----------------------------------------------------------------
// pickNiceNumber tests
// ----------------------------------------------------------------

{
  const n = pickNiceNumber(0.3);
  check('pickNiceNumber(0.3) → 0.2',
    n === 0.2,
    `got ${n}`);
}

{
  const n = pickNiceNumber(75);
  check('pickNiceNumber(75) → 50',
    n === 50,
    `got ${n}`);
}

{
  const n = pickNiceNumber(3.2);
  check('pickNiceNumber(3.2) → 2',
    n === 2,
    `got ${n}`);
}

{
  const n = pickNiceNumber(100);
  check('pickNiceNumber(100) → 100',
    n === 100,
    `got ${n}`);
}

{
  const n = pickNiceNumber(1);
  check('pickNiceNumber(1) → 1',
    n === 1,
    `got ${n}`);
}

{
  const n = pickNiceNumber(0.05);
  check('pickNiceNumber(0.05) → 0.1 (minimum)',
    n === 0.1,
    `got ${n}`);
}

{
  const n = pickNiceNumber(5000);
  check('pickNiceNumber(5000) → 5000',
    n === 5000,
    `got ${n}`);
}

{
  const n = pickNiceNumber(7500);
  check('pickNiceNumber(7500) → 5000',
    n === 5000,
    `got ${n}`);
}

{
  const n = pickNiceNumber(0);
  check('pickNiceNumber(0) → 0.1 (minimum for invalid)',
    n === 0.1,
    `got ${n}`);
}

{
  const n = pickNiceNumber(-5);
  check('pickNiceNumber(-5) → 0.1 (minimum for negative)',
    n === 0.1,
    `got ${n}`);
}

{
  const n = pickNiceNumber(Infinity);
  check('pickNiceNumber(Infinity) → 0.1 (minimum for Infinity)',
    n === 0.1,
    `got ${n}`);
}

// ----------------------------------------------------------------
// Scale bar width computation at various zoom levels
// ----------------------------------------------------------------

{
  // Simulate: 1024px wide image, pixel size = 1 um, viewport = 800px
  const fullResW = 1024;
  const pixelSizeUm = 1.0;
  const vpWidth = 800;
  const targetBarWidthPx = 120;

  function computeBarWidth(zoom) {
    const physicalPerScreenPx = (fullResW * pixelSizeUm) / (vpWidth * zoom);
    const targetPhysical = physicalPerScreenPx * targetBarWidthPx;
    const niceValue = pickNiceNumber(targetPhysical);
    const barWidthPx = niceValue / physicalPerScreenPx;
    return { niceValue, barWidthPx: Math.round(barWidthPx) };
  }

  const z1 = computeBarWidth(1);
  check('scale bar at zoom=1',
    z1.niceValue > 0 && z1.barWidthPx > 0 && z1.barWidthPx <= 200,
    `nice=${z1.niceValue} um, bar=${z1.barWidthPx}px`);

  const z2 = computeBarWidth(2);
  check('scale bar at zoom=2 → smaller physical value',
    z2.niceValue <= z1.niceValue,
    `zoom=2: nice=${z2.niceValue} um (vs zoom=1: ${z1.niceValue} um)`);

  const z05 = computeBarWidth(0.5);
  check('scale bar at zoom=0.5 → larger physical value',
    z05.niceValue >= z1.niceValue,
    `zoom=0.5: nice=${z05.niceValue} um (vs zoom=1: ${z1.niceValue} um)`);

  const z10 = computeBarWidth(10);
  check('scale bar at zoom=10 → still valid',
    z10.niceValue > 0 && z10.barWidthPx > 0,
    `zoom=10: nice=${z10.niceValue} um, bar=${z10.barWidthPx}px`);
}

// ----------------------------------------------------------------
// isUncalibrated tests
// ----------------------------------------------------------------

{
  const result = isUncalibrated([1, 1, 1, 1, 1]);
  check('isUncalibrated([1,1,1,1,1]) → true (all spatial dims = 1.0)',
    result === true,
    `got ${result}`);
}

{
  const result = isUncalibrated([1, 1, 2, 0.3, 0.3]);
  check('isUncalibrated([1,1,2,0.3,0.3]) → false (Z=2, XY calibrated)',
    result === false,
    `got ${result}`);
}

{
  const result = isUncalibrated(null);
  check('isUncalibrated(null) → true',
    result === true,
    `got ${result}`);
}

{
  const result = isUncalibrated([1, 1, 1, 0.3, 0.3]);
  check('isUncalibrated([1,1,1,0.3,0.3]) → false (only Z=1.0, XY calibrated)',
    result === false,
    `got ${result}`);
}

{
  const result = isUncalibrated(undefined);
  check('isUncalibrated(undefined) → true',
    result === true,
    `got ${result}`);
}

{
  const result = isUncalibrated([1, 1, 1]);
  check('isUncalibrated([1,1,1]) → true (array too short)',
    result === true,
    `got ${result}`);
}

// Test: scale bar label shows "uncalibrated" when voxelSize is null
// We simulate the update() logic inline since createScaleBar needs a DOM.
{
  // isUncalibrated(null) should be true, so the bar would show "uncalibrated"
  const uncalibrated = isUncalibrated(null);
  check('scale bar shows "uncalibrated" path when voxelSize is null',
    uncalibrated === true,
    `isUncalibrated(null)=${uncalibrated} → update() would set label to "uncalibrated"`);
}

{
  // isUncalibrated([1,1,1,1,1]) should be true (ome-zarr defaults)
  const uncalibrated = isUncalibrated([1, 1, 1, 1, 1]);
  check('scale bar shows "uncalibrated" path when voxelSize all-ones (ome-zarr default)',
    uncalibrated === true,
    `isUncalibrated([1,1,1,1,1])=${uncalibrated} → update() would set label to "uncalibrated"`);
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------

console.log(`\n--- Scale-bar tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
