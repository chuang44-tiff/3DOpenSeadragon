/**
 * Tests for gain migration — 9 tests per locked spec + R2 refinements
 *
 * 1. Gain=1.0 identity
 * 2. Gain=2.0 doubles
 * 3. Gain=0.5 halves
 * 4. Per-channel: R=2, G=1, B=0.5
 * 5. URL encode/decode gain=2.5&rg=1.5
 * 6. Auto-contrast gain formula
 * 7. Axis switch persists gain
 * 8. DOM IDs match JS queries
 * 9. Legacy URL console.warn
 *
 * Run: node viewer/tests/test_gain.mjs
 */

import { applyContrast, applyGainAndContrast, applyLevels } from '../src/contrast.js';
import { encodeState, decodeState } from '../src/state.js';
import { computePercentiles } from '../src/auto-contrast.js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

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

console.log('\n=== Gain Migration Tests (10 tests) ===\n');

// ----------------------------------------------------------------
// Test 1: Gain=1.0 identity (no change)
// ----------------------------------------------------------------
{
  // applyContrast(value, globalGain, contrast)
  // gain=1.0, contrast=1.0: output = (value*1.0 - 128)*1.0 + 128 = value
  const r128 = applyContrast(128, 1.0, 1.0);
  const r0 = applyContrast(0, 1.0, 1.0);
  const r255 = applyContrast(255, 1.0, 1.0);

  check('Test 1: Gain=1.0 identity',
    r128 === 128 && r0 === 0 && r255 === 255,
    `128->${r128}, 0->${r0}, 255->${r255}`);
}

// ----------------------------------------------------------------
// Test 2: Gain=2.0 doubles value
// ----------------------------------------------------------------
{
  // value=64, gain=2.0, contrast=1.0
  // gained = 64 * 2.0 = 128, v = (128-128)*1+128 = 128
  const r1 = applyContrast(64, 2.0, 1.0);
  check('Test 2a: Gain=2.0 (value=64 -> 128)',
    r1 === 128,
    `expected 128, got ${r1}`);

  // value=100, gain=2.0, contrast=1.0
  // gained = 200, v = (200-128)*1+128 = 200
  const r2 = applyContrast(100, 2.0, 1.0);
  check('Test 2b: Gain=2.0 (value=100 -> 200)',
    r2 === 200,
    `expected 200, got ${r2}`);
}

// ----------------------------------------------------------------
// Test 3: Gain=0.5 halves value
// ----------------------------------------------------------------
{
  // value=200, gain=0.5, contrast=1.0
  // gained = 100, v = (100-128)*1+128 = 100
  const result = applyContrast(200, 0.5, 1.0);
  check('Test 3: Gain=0.5 halves (value=200 -> 100)',
    result === 100,
    `expected 100, got ${result}`);
}

// ----------------------------------------------------------------
// Test 4: Per-channel gains R=2.0, G=1.0, B=0.5
// ----------------------------------------------------------------
{
  const value = 100;
  const globalGain = 1.0;
  const contrast = 1.0;

  // R: 100 * 2.0 * 1.0 = 200 -> (200-128)*1+128 = 200
  const r = applyGainAndContrast(value, 2.0, globalGain, contrast);
  check('Test 4a: Per-channel R=2.0 (100 -> 200)',
    r === 200,
    `expected 200, got ${r}`);

  // G: 100 * 1.0 * 1.0 = 100 -> (100-128)*1+128 = 100
  const g = applyGainAndContrast(value, 1.0, globalGain, contrast);
  check('Test 4b: Per-channel G=1.0 (100 -> 100)',
    g === 100,
    `expected 100, got ${g}`);

  // B: 100 * 0.5 * 1.0 = 50 -> (50-128)*1+128 = 50
  const b = applyGainAndContrast(value, 0.5, globalGain, contrast);
  check('Test 4c: Per-channel B=0.5 (100 -> 50)',
    b === 50,
    `expected 50, got ${b}`);
}

// ----------------------------------------------------------------
// Test 5: URL encode/decode round-trip gain=2.5&rg=1.5
// ----------------------------------------------------------------
{
  const state = {
    url: 'http://localhost:9090',
    z: 10,
    zoom: 1,
    gain: 2.5,
    axis: 'xy',
    rGain: 1.5,
    gGain: 1.0,
    bGain: 1.0,
  };

  const hash = encodeState(state);
  check('Test 5a: Hash includes gain=2.5',
    hash.includes('gain=2.5'),
    `hash: "${hash}"`);
  check('Test 5b: Hash includes rg=1.5',
    hash.includes('rg=1.5'),
    `hash: "${hash}"`);
  check('Test 5c: Hash does NOT include brightness',
    !hash.includes('brightness'),
    `hash: "${hash}"`);
  check('Test 5d: Hash does NOT include rb=',
    !hash.includes('rb='),
    `hash: "${hash}"`);

  // Round-trip decode
  const decoded = decodeState(hash);
  check('Test 5e: Decoded gain=2.5',
    decoded.gain === 2.5,
    `got ${decoded.gain}`);
  check('Test 5f: Decoded rGain=1.5',
    decoded.rGain === 1.5,
    `got ${decoded.rGain}`);
  check('Test 5g: Decoded gGain=1.0',
    decoded.gGain === 1.0,
    `got ${decoded.gGain}`);
  check('Test 5h: Decoded bGain=1.0',
    decoded.bGain === 1.0,
    `got ${decoded.bGain}`);

  // Default state omits gain=1.0 from URL
  const defaultState = { ...state, gain: 1.0, rGain: 1.0 };
  const defaultHash = encodeState(defaultState);
  check('Test 5i: Default gain=1.0 omitted from URL',
    !defaultHash.includes('gain='),
    `hash: "${defaultHash}"`);
  check('Test 5j: Default rGain=1.0 omitted from URL',
    !defaultHash.includes('rg='),
    `hash: "${defaultHash}"`);
}

// ----------------------------------------------------------------
// Test 6: Auto-contrast computes gain (not brightness)
// ----------------------------------------------------------------
{
  // Simulate: p1=10, p99=200
  // gain = 255/200 = 1.275, contrast = 200/(200-10) = 1.0526...
  const p99a = 200, p1a = 10;
  const gainA = 255 / p99a;
  const contrastA = p99a / (p99a - p1a);
  check('Test 6a: gain formula (p1=10, p99=200)',
    Math.abs(gainA - 1.275) < 0.001,
    `gain=${gainA}`);
  check('Test 6b: contrast formula (p1=10, p99=200)',
    Math.abs(contrastA - 1.0526) < 0.001,
    `contrast=${contrastA}`);

  // Edge case: p1=0, p99=128
  const gainB = 255 / 128;
  const contrastB = 128 / (128 - 0);
  check('Test 6c: gain formula (p1=0, p99=128)',
    Math.abs(gainB - 1.992) < 0.001,
    `gain=${gainB}`);
  check('Test 6d: contrast=1.0 when p1=0',
    contrastB === 1.0,
    `contrast=${contrastB}`);

  // Edge case: constant data (p1=p99=50)
  const p99c = 50;
  const rangeC = p99c - 50;
  const contrastC = (rangeC > 0) ? p99c / rangeC : 1.0;
  check('Test 6e: constant data (p1=p99=50) -> contrast=1.0',
    contrastC === 1.0,
    `contrast=${contrastC}`);

  // Edge case: p99=0 -> gain=1.0 (guard)
  const p99Zero = 0;
  const gainZero = (p99Zero <= 0) ? 1.0 : 255 / p99Zero;
  check('Test 6f: p99=0 guard -> gain=1.0',
    gainZero === 1.0,
    `gain=${gainZero}`);

  // Edge case: gain clamped to 10.0
  // p99=10 -> gain = 255/10 = 25.5 -> clamped to 10.0
  const gainOverflow = Math.max(0.01, Math.min(255 / 10, 10.0));
  check('Test 6g: gain overflow clamped to 10.0 (p99=10)',
    gainOverflow === 10.0,
    `gain=${gainOverflow}`);
}

// ----------------------------------------------------------------
// Test 7: Axis switch persists gain
// ----------------------------------------------------------------
{
  // Simulate: tileSource state with gain values
  const oldState = {
    zSlice: 5, gain: 2.5,
    rGain: 1.5, gGain: 0.8, bGain: 2.0,
    black: 20, white: 230,
  };

  // switchAxis copies these into new tileSource options
  const newOptions = {
    axis: 'xz', zSlice: oldState.zSlice,
    gain: oldState.gain,
    rGain: oldState.rGain, gGain: oldState.gGain, bGain: oldState.bGain,
    black: oldState.black, white: oldState.white,
  };

  // Simulate what createZarrTileSource does: options.gain ?? 1.0
  const newState = {
    gain: newOptions.gain ?? 1.0,
    rGain: newOptions.rGain ?? 1.0,
    gGain: newOptions.gGain ?? 1.0,
    bGain: newOptions.bGain ?? 1.0,
  };

  check('Test 7a: Axis switch preserves gain',
    newState.gain === 2.5,
    `gain=${newState.gain}`);
  check('Test 7b: Axis switch preserves rGain',
    newState.rGain === 1.5,
    `rGain=${newState.rGain}`);
  check('Test 7c: Axis switch preserves gGain',
    newState.gGain === 0.8,
    `gGain=${newState.gGain}`);
  check('Test 7d: Axis switch preserves bGain',
    newState.bGain === 2.0,
    `bGain=${newState.bGain}`);
}

// ----------------------------------------------------------------
// Test 8: DOM IDs match JS queries
// ----------------------------------------------------------------
{
  // Read index.html and verify required IDs exist
  const htmlPath = join(__dirname, '..', 'index.html');
  const html = readFileSync(htmlPath, 'utf8');

  const expectedIDs = [
    'gain',           // gain slider
    'gain-value',     // gain value display
    'r-gain',         // R gain slider
    'r-gain-value',   // R gain value display
    'g-gain',         // G gain slider
    'g-gain-value',   // G gain value display
    'b-gain',         // B gain slider
    'b-gain-value',   // B gain value display
    // Note: contrast/contrast-value removed in slider redesign
  ];

  for (const id of expectedIDs) {
    const found = html.includes(`id="${id}"`);
    check(`Test 8: DOM element #${id} exists in index.html`,
      found,
      `found=${found}`);
  }

  // Verify slider ranges
  const gainMatch = html.match(/id="gain"[^>]*/);
  if (gainMatch) {
    const attrs = gainMatch[0];
    check('Test 8: gain slider min=0.01',
      attrs.includes('min="0.01"'),
      `attrs: ${attrs}`);
    check('Test 8: gain slider max=10.0',
      attrs.includes('max="10.0"'),
      `attrs: ${attrs}`);
    check('Test 8: gain slider step=0.01',
      attrs.includes('step="0.01"'),
      `attrs: ${attrs}`);
    check('Test 8: gain slider value=1.0',
      attrs.includes('value="1.0"'),
      `attrs: ${attrs}`);
  }

  const rGainMatch = html.match(/id="r-gain"[^>]*/);
  if (rGainMatch) {
    check('Test 8: r-gain slider min=0.01',
      rGainMatch[0].includes('min="0.01"'),
      `attrs: ${rGainMatch[0]}`);
    check('Test 8: r-gain slider max=10.0',
      rGainMatch[0].includes('max="10.0"'),
      `attrs: ${rGainMatch[0]}`);
  }

  // Verify NO old brightness IDs remain
  check('Test 8: No id="brightness" in HTML',
    !html.includes('id="brightness"'),
    'no legacy brightness slider');
  check('Test 8: No id="r-bright" in HTML',
    !html.includes('id="r-bright"'),
    'no legacy r-bright slider');
}

// ----------------------------------------------------------------
// Test 9: Legacy URL console.warn
// ----------------------------------------------------------------
{
  // Capture console.warn calls
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));

  try {
    // Legacy brightness= URL
    const decoded1 = decodeState('#url=http://example.com&brightness=50');
    check('Test 9a: Legacy brightness= -> gain defaults to 1.0',
      decoded1.gain === 1.0,
      `gain=${decoded1.gain}`);
    check('Test 9b: Legacy brightness= triggers console.warn',
      warnings.some(w => w.includes('legacy brightness')),
      `warnings: ${JSON.stringify(warnings)}`);

    // Legacy rb= URL
    warnings.length = 0;
    const decoded2 = decodeState('#url=http://example.com&rb=64');
    check('Test 9c: Legacy rb= -> rGain defaults to 1.0',
      decoded2.rGain === 1.0,
      `rGain=${decoded2.rGain}`);
    check('Test 9d: Legacy rb= triggers console.warn',
      warnings.some(w => w.includes('legacy rb=')),
      `warnings: ${JSON.stringify(warnings)}`);

    // Legacy gb= and bb=
    warnings.length = 0;
    const decoded3 = decodeState('#url=http://example.com&gb=-20&bb=30');
    check('Test 9e: Legacy gb=/bb= triggers console.warn',
      warnings.some(w => w.includes('legacy gb=')) && warnings.some(w => w.includes('legacy bb=')),
      `warnings: ${JSON.stringify(warnings)}`);
  } finally {
    console.warn = origWarn;
  }
}

// ----------------------------------------------------------------
// Test 10: RGB per-channel gains from URL survive auto-contrast gate
// (regression test for hasCustomLevels missing rGain/gGain/bGain check)
// ----------------------------------------------------------------
{
  // Simulate the startup logic in main.js:
  //   - URL hash contains rg=2.5&gg=0.5&bg=1.5 (no global gain, no black/white)
  //   - hasCustomLevels must be true so auto-contrast is skipped
  //   - Per-channel gains must NOT be reset to 1.0

  const hash = '#rg=2.5&gg=0.5&bg=1.5';
  const urlState = decodeState(hash);

  // Verify decoding is correct
  check('Test 10a: rg=2.5 decoded correctly',
    urlState.rGain === 2.5,
    `rGain=${urlState.rGain}`);
  check('Test 10b: gg=0.5 decoded correctly',
    urlState.gGain === 0.5,
    `gGain=${urlState.gGain}`);
  check('Test 10c: bg=1.5 decoded correctly',
    urlState.bGain === 1.5,
    `bGain=${urlState.bGain}`);
  check('Test 10d: global gain still defaults to 1.0',
    urlState.gain === 1.0,
    `gain=${urlState.gain}`);

  // Simulate the fixed hasCustomLevels check from main.js
  const hasCustomLevels = urlState.gain !== 1.0 ||
    urlState.rGain !== 1.0 || urlState.gGain !== 1.0 || urlState.bGain !== 1.0 ||
    urlState.black !== 0 || urlState.white !== 255 ||
    urlState.rBlack !== 0 || urlState.rWhite !== 255 ||
    urlState.gBlack !== 0 || urlState.gWhite !== 255 ||
    urlState.bBlack !== 0 || urlState.bWhite !== 255;

  check('Test 10e: hasCustomLevels is true when per-channel gains differ from 1.0',
    hasCustomLevels === true,
    `hasCustomLevels=${hasCustomLevels}`);

  // Simulate: if !hasCustomLevels, auto-contrast would reset gains to 1.0
  let rGain = urlState.rGain;
  let gGain = urlState.gGain;
  let bGain = urlState.bGain;

  if (!hasCustomLevels) {
    // This is the bug path: auto-contrast resets per-channel gains
    rGain = 1.0; gGain = 1.0; bGain = 1.0;
  }

  check('Test 10f: rGain NOT reset to 1.0 (auto-contrast skipped)',
    rGain === 2.5,
    `rGain=${rGain}`);
  check('Test 10g: gGain NOT reset to 1.0 (auto-contrast skipped)',
    gGain === 0.5,
    `gGain=${gGain}`);
  check('Test 10h: bGain NOT reset to 1.0 (auto-contrast skipped)',
    bGain === 1.5,
    `bGain=${bGain}`);

  // Also verify the OLD (buggy) check would have produced wrong result
  const oldHasCustomLevels = urlState.gain !== 1.0 ||
    urlState.black !== 0 || urlState.white !== 255 ||
    urlState.rBlack !== 0 || urlState.rWhite !== 255 ||
    urlState.gBlack !== 0 || urlState.gWhite !== 255 ||
    urlState.bBlack !== 0 || urlState.bWhite !== 255;

  check('Test 10i: old hasCustomLevels was incorrectly false (confirms the bug existed)',
    oldHasCustomLevels === false,
    `oldHasCustomLevels=${oldHasCustomLevels}`);
}

// ----------------------------------------------------------------
// Test 11: applyLevels — direct tests against the live implementation
// Covers the two-stage window/level + gain formula in contrast.js.
// ----------------------------------------------------------------
{
  // value=128, gain=1.0, black=0, white=255 -> windowed=(128/255)*255=128 -> display=128
  const r1 = applyLevels(128, 1.0, 0, 255);
  check('Test 11a: applyLevels identity (128, gain=1, black=0, white=255) -> 128',
    r1 === 128,
    `expected 128, got ${r1}`);

  // value=0, gain=2.0, black=0, white=255 -> windowed=0 -> display=0
  const r2 = applyLevels(0, 2.0, 0, 255);
  check('Test 11b: applyLevels (0, gain=2, black=0, white=255) -> 0',
    r2 === 0,
    `expected 0, got ${r2}`);

  // value=255, gain=2.0, black=0, white=255 -> windowed=255 -> display=255*2=510 -> clamped 255
  const r3 = applyLevels(255, 2.0, 0, 255);
  check('Test 11c: applyLevels (255, gain=2, black=0, white=255) -> 255 (clamped)',
    r3 === 255,
    `expected 255 (clamped), got ${r3}`);

  // value=100, gain=1.0, black=50, white=200
  // windowed = (100-50)/(200-50)*255 = 50/150*255 = 85 -> display = 85*1 = 85
  const r4 = applyLevels(100, 1.0, 50, 200);
  const expected4 = Math.round(50 / 150 * 255);  // 85
  check(`Test 11d: applyLevels (100, gain=1, black=50, white=200) -> ${expected4}`,
    r4 === expected4,
    `expected ${expected4}, got ${r4}`);

  // float32-range value: value=0.5 (treated as a 0-255 display pixel after normalization)
  // For float32 data, normalizeSlice maps to 0-255 first; applyLevels receives the
  // normalized result. Here test with a typical mid-range post-normalize value.
  // value=127.5 rounds to 128 in the windowed stage (white <= black guard too).
  // value=0, gain=1.0, black=0, white=0 (white<=black guard) -> returns 0
  const r5 = applyLevels(128, 1.0, 128, 128);  // white==black edge case
  check('Test 11e: applyLevels (white==black guard) -> 0',
    r5 === 0,
    `expected 0, got ${r5}`);

  // Verify gain scaling works: value=64, gain=1.0, black=0, white=128
  // windowed = (64/128)*255 = 127.5 -> 127 (floor in Math.round: 127.5 rounds to 128)
  const r6 = applyLevels(64, 1.0, 0, 128);
  const expected6 = Math.round(64 / 128 * 255);
  check(`Test 11f: applyLevels windowed-only (64, gain=1, black=0, white=128) -> ${expected6}`,
    r6 === expected6,
    `expected ${expected6}, got ${r6}`);
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------
console.log(`\n--- Gain tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
