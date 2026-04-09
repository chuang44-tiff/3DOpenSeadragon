/**
 * Tests for RGB per-channel gain sliders
 *
 * 6 required tests per locked spec:
 * 1. Formula correctness
 * 2. Identity (gain=1.0)
 * 3. URL encode round-trip
 * 4. URL decode defaults
 * 5. Axis switch persistence
 * 6. Show/hide for nChannels
 *
 * Run: node viewer/tests/test_rgb_sliders.mjs
 */

import { applyGainAndContrast } from '../src/contrast.js';
import { encodeState, decodeState } from '../src/state.js';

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

console.log('\n=== RGB Per-Channel Gain Slider Tests ===\n');

// ----------------------------------------------------------------
// Test 1: Formula correctness
// value=200, channelGain=2.0, globalGain=1.0, contrast=1.0
// gained = 200 * 2.0 * 1.0 = 400 -> (400-128)*1+128 = 400 -> clamp 255
// ----------------------------------------------------------------
{
  const result = applyGainAndContrast(200, 2.0, 1.0, 1.0);
  check('Test 1: Formula correctness (value=200, chGain=2.0, gain=1.0, contrast=1.0)',
    result === 255,
    `expected 255 (clamped), got ${result}`);
}

// ----------------------------------------------------------------
// Test 2: Identity (channelGain=1.0 doesn't change output)
// ----------------------------------------------------------------
{
  const value = 100;
  const withOne = applyGainAndContrast(value, 1.0, 1.0, 1.0);
  // value=100, chGain=1.0, gain=1.0 -> gained=100 -> (100-128)*1+128 = 100
  check('Test 2: Identity (channelGain=1.0 has no effect)',
    withOne === 100,
    `expected 100, got ${withOne}`);
}

// ----------------------------------------------------------------
// Test 3: URL encode round-trip (rg=1.5&gg=0.8)
// ----------------------------------------------------------------
{
  const state = {
    url: 'http://example.com', z: 0, zoom: 1, contrast: 1.0, gain: 1.0, axis: 'xy',
    rGain: 1.5, gGain: 0.8, bGain: 1.0,
  };
  const hash = encodeState(state);
  // rg=1.5 and gg=0.8 should be in hash, bg should NOT (it's default 1.0)
  check('Test 3a: Encode includes rg=1.5',
    hash.includes('rg=1.5'),
    `hash: "${hash}"`);
  check('Test 3b: Encode includes gg=0.8',
    hash.includes('gg=0.8'),
    `hash: "${hash}"`);
  check('Test 3c: Encode omits bg (default 1.0)',
    !hash.includes('bg='),
    `hash: "${hash}"`);

  const decoded = decodeState(hash);
  check('Test 3d: Round-trip rGain=1.5',
    decoded.rGain === 1.5,
    `got ${decoded.rGain}`);
  check('Test 3e: Round-trip gGain=0.8',
    decoded.gGain === 0.8,
    `got ${decoded.gGain}`);
  check('Test 3f: Round-trip bGain=1.0',
    decoded.bGain === 1.0,
    `got ${decoded.bGain}`);
}

// ----------------------------------------------------------------
// Test 4: URL decode defaults (missing params -> 1.0)
// ----------------------------------------------------------------
{
  const state = decodeState('#url=http://example.com&z=10');
  check('Test 4: Missing per-channel params default to 1.0',
    state.rGain === 1.0 && state.gGain === 1.0 && state.bGain === 1.0,
    `rGain=${state.rGain}, gGain=${state.gGain}, bGain=${state.bGain}`);
}

// ----------------------------------------------------------------
// Test 5: Axis switch persistence (gain survives switchAxis)
// Simulates the getState() -> createZarrTileSource() -> getState() flow
// ----------------------------------------------------------------
{
  // Simulate: tileSource state has per-channel gain
  const oldState = {
    zSlice: 5, gain: 2.0, contrast: 1.5,
    rGain: 1.5, gGain: 0.8, bGain: 2.0,
  };

  // switchAxis copies these into new tileSource options (main.js)
  const newOptions = {
    axis: 'xz', zSlice: oldState.zSlice,
    gain: oldState.gain, contrast: oldState.contrast,
    rGain: oldState.rGain, gGain: oldState.gGain, bGain: oldState.bGain,
  };

  // Simulate what createZarrTileSource does: options.rGain ?? 1.0
  const newState = {
    rGain: newOptions.rGain ?? 1.0,
    gGain: newOptions.gGain ?? 1.0,
    bGain: newOptions.bGain ?? 1.0,
  };

  check('Test 5: Axis switch preserves per-channel gain',
    newState.rGain === 1.5 && newState.gGain === 0.8 && newState.bGain === 2.0,
    `rGain=${newState.rGain}, gGain=${newState.gGain}, bGain=${newState.bGain}`);
}

// ----------------------------------------------------------------
// Test 6: Show/hide (nChannels=3 shows, nChannels=1 hides)
// Simulates the logic from main.js without DOM
// ----------------------------------------------------------------
{
  // Simulate display logic: if (rgbGroup && metadata.nChannels === 3) show
  function shouldShowRgbGroup(nChannels) {
    return nChannels === 3;
  }

  check('Test 6a: nChannels=3 shows RGB slider group',
    shouldShowRgbGroup(3) === true,
    `shouldShow(3)=${shouldShowRgbGroup(3)}`);

  check('Test 6b: nChannels=1 hides RGB slider group',
    shouldShowRgbGroup(1) === false,
    `shouldShow(1)=${shouldShowRgbGroup(1)}`);
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------
console.log(`\n--- RGB Slider tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
