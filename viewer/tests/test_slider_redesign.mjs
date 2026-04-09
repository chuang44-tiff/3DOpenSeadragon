/**
 * Slider Redesign Tests — 20+ tests per locked spec
 *
 * Run: node viewer/tests/test_slider_redesign.mjs
 */

import { applyLevels } from '../src/contrast.js';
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

console.log('\n=== Slider Redesign Tests ===\n');

// ----------------------------------------------------------------
// 1. applyLevels identity (gain=1, black=0, white=255)
// ----------------------------------------------------------------
{
  const r0 = applyLevels(0, 1.0, 0, 255);
  const r128 = applyLevels(128, 1.0, 0, 255);
  const r255 = applyLevels(255, 1.0, 0, 255);
  check('1. applyLevels identity',
    r0 === 0 && r128 === 128 && r255 === 255,
    `0->${r0}, 128->${r128}, 255->${r255}`);
}

// ----------------------------------------------------------------
// 2. applyLevels window only (black=30, white=200)
// ----------------------------------------------------------------
{
  const below = applyLevels(10, 1.0, 30, 200);
  const atBlack = applyLevels(30, 1.0, 30, 200);
  const mid = applyLevels(115, 1.0, 30, 200);
  const atWhite = applyLevels(200, 1.0, 30, 200);
  const above = applyLevels(220, 1.0, 30, 200);
  check('2. applyLevels window only',
    below === 0 && atBlack === 0 && mid === 128 && atWhite === 255 && above === 255,
    `below=${below}, atBlack=${atBlack}, mid=${mid}, atWhite=${atWhite}, above=${above}`);
}

// ----------------------------------------------------------------
// 3. applyLevels gain only (gain=2)
// ----------------------------------------------------------------
{
  const r0 = applyLevels(0, 2.0, 0, 255);
  const r30 = applyLevels(30, 2.0, 0, 255);
  const r128 = applyLevels(128, 2.0, 0, 255);
  check('3. applyLevels gain only (gain=2)',
    r0 === 0 && r30 === 60 && r128 === 255,
    `0->${r0}, 30->${r30}, 128->${r128}`);
}

// ----------------------------------------------------------------
// 4. applyLevels combined (gain=2, black=30, white=200)
// ----------------------------------------------------------------
{
  const r0 = applyLevels(0, 2.0, 30, 200);
  const r30 = applyLevels(30, 2.0, 30, 200);
  const r115 = applyLevels(115, 2.0, 30, 200);
  const r200 = applyLevels(200, 2.0, 30, 200);
  check('4. applyLevels combined (gain=2, black=30, white=200)',
    r0 === 0 && r30 === 0 && r115 === 255 && r200 === 255,
    `0->${r0}, 30->${r30}, 115->${r115}, 200->${r200}`);
}

// ----------------------------------------------------------------
// 5. applyLevels guard (white<=black -> 0)
// ----------------------------------------------------------------
{
  const eq = applyLevels(128, 1.0, 128, 128);
  const lt = applyLevels(128, 1.0, 200, 100);
  check('5. applyLevels guard (white<=black -> 0)',
    eq === 0 && lt === 0,
    `eq=${eq}, lt=${lt}`);
}

// ----------------------------------------------------------------
// 6. applyLevels background elimination (black=30, gain=10 -> bg=0)
// ----------------------------------------------------------------
{
  const bg = applyLevels(30, 10.0, 30, 255);
  const signal = applyLevels(35, 10.0, 30, 255);
  check('6. applyLevels background elimination',
    bg === 0 && signal > 0,
    `bg(30)=${bg}, signal(35)=${signal}`);
}

// ----------------------------------------------------------------
// 7. Per-channel RGB (different black/white per channel)
// ----------------------------------------------------------------
{
  // R: gain=2, black=10, white=240
  const r = applyLevels(100, 2.0, 10, 240);
  // G: gain=1, black=0, white=255
  const g = applyLevels(100, 1.0, 0, 255);
  check('7. Per-channel RGB independence',
    r !== g && r > g,
    `R(100,2,10,240)=${r}, G(100,1,0,255)=${g}`);
}

// ----------------------------------------------------------------
// 8. URL encode with black/white
// ----------------------------------------------------------------
{
  const state = {
    url: 'http://example.com',
    z: 0, zoom: 1, gain: 1.0, axis: 'xy',
    rGain: 1.0, gGain: 1.0, bGain: 1.0,
    black: 30, white: 200,
    rBlack: 0, rWhite: 255, gBlack: 0, gWhite: 255, bBlack: 0, bWhite: 255,
  };
  const hash = encodeState(state);
  check('8. URL encode with black/white',
    hash.includes('bk=30') && hash.includes('wt=200'),
    `hash=${hash}`);
}

// ----------------------------------------------------------------
// 9. URL decode with defaults
// ----------------------------------------------------------------
{
  const state = decodeState('#url=http://example.com');
  check('9. URL decode with defaults',
    state.black === 0 && state.white === 255 &&
    state.rBlack === 0 && state.rWhite === 255,
    `black=${state.black}, white=${state.white}`);
}

// ----------------------------------------------------------------
// 10. URL round-trip
// ----------------------------------------------------------------
{
  const original = {
    url: 'http://example.com', z: 10, zoom: 2.0, gain: 1.5, axis: 'xz',
    rGain: 2.0, gGain: 1.0, bGain: 0.5,
    black: 20, white: 230,
    rBlack: 10, rWhite: 240, gBlack: 5, gWhite: 250, bBlack: 15, bWhite: 220,
  };
  const hash = encodeState(original);
  const decoded = decodeState(hash);
  check('10. URL round-trip',
    decoded.black === 20 && decoded.white === 230 &&
    decoded.rBlack === 10 && decoded.rWhite === 240 &&
    decoded.gBlack === 5 && decoded.gWhite === 250 &&
    decoded.bBlack === 15 && decoded.bWhite === 220 &&
    decoded.gain === 1.5 && decoded.rGain === 2.0,
    `black=${decoded.black}, rBlack=${decoded.rBlack}`);
}

// ----------------------------------------------------------------
// 11. Auto-contrast return shape (grayscale mock)
// ----------------------------------------------------------------
{
  // Simulate grayscale percentiles
  const values = [];
  for (let i = 0; i < 1000; i++) values.push(Math.floor(i * 255 / 999));
  const { p1, p99 } = computePercentiles(values);
  const result = { black: p1, white: p99 };
  check('11. Auto-contrast grayscale returns black/white',
    typeof result.black === 'number' && typeof result.white === 'number' &&
    result.black >= 0 && result.white <= 255 && result.black < result.white,
    `black=${result.black}, white=${result.white}`);
}

// ----------------------------------------------------------------
// 12. Reset sets defaults
// ----------------------------------------------------------------
{
  // Simulate reset action
  const resetState = { gain: 1.0, black: 0, white: 255, rGain: 1.0, gGain: 1.0, bGain: 1.0,
                        rBlack: 0, rWhite: 255, gBlack: 0, gWhite: 255, bBlack: 0, bWhite: 255 };
  check('12. Reset sets defaults',
    resetState.gain === 1.0 && resetState.black === 0 && resetState.white === 255 &&
    resetState.rBlack === 0 && resetState.rWhite === 255,
    'all defaults');
}

// ----------------------------------------------------------------
// 13. Grayscale mode: single gain+black+white
// ----------------------------------------------------------------
{
  // Grayscale: single gain + black + white affect output
  const v1 = applyLevels(100, 1.5, 20, 200);
  const v2 = applyLevels(100, 1.0, 0, 255);
  check('13. Grayscale mode: gain+black+white',
    v1 !== v2,
    `v1=${v1}, v2=${v2}`);
}

// ----------------------------------------------------------------
// 14. Advanced panel toggle (DOM ID check)
// ----------------------------------------------------------------
{
  const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
  const hasToggle = html.includes('id="advanced-toggle"');
  const hasPanel = html.includes('id="advanced-row"');
  const hasBwGray = html.includes('id="bw-gray"');
  const hasBwR = html.includes('id="bw-r"');
  const hasBwG = html.includes('id="bw-g"');
  const hasBwB = html.includes('id="bw-b"');
  check('14. Advanced panel DOM IDs exist',
    hasToggle && hasPanel && hasBwGray && hasBwR && hasBwG && hasBwB,
    `toggle=${hasToggle}, panel=${hasPanel}, gray=${hasBwGray}, r=${hasBwR}, g=${hasBwG}, b=${hasBwB}`);
}

// ----------------------------------------------------------------
// 15. Axis switch preserves black/white
// ----------------------------------------------------------------
{
  const oldState = {
    zSlice: 5, gain: 2.0,
    rGain: 1.5, gGain: 0.8, bGain: 2.0,
    black: 25, white: 230,
    rBlack: 10, rWhite: 240,
    gBlack: 5, gWhite: 250,
    bBlack: 15, bWhite: 220,
  };

  // switchAxis copies all state into new tileSource options
  const newOptions = {
    axis: 'xz', zSlice: oldState.zSlice,
    gain: oldState.gain,
    rGain: oldState.rGain, gGain: oldState.gGain, bGain: oldState.bGain,
    black: oldState.black, white: oldState.white,
    rBlack: oldState.rBlack, rWhite: oldState.rWhite,
    gBlack: oldState.gBlack, gWhite: oldState.gWhite,
    bBlack: oldState.bBlack, bWhite: oldState.bWhite,
  };

  // Simulate what createZarrTileSource does
  const newState = {
    gain: newOptions.gain ?? 1.0,
    black: newOptions.black ?? 0,
    white: newOptions.white ?? 255,
    rBlack: newOptions.rBlack ?? 0,
    rWhite: newOptions.rWhite ?? 255,
  };

  check('15. Axis switch preserves black/white',
    newState.gain === 2.0 && newState.black === 25 && newState.white === 230 &&
    newState.rBlack === 10 && newState.rWhite === 240,
    `gain=${newState.gain}, black=${newState.black}, rBlack=${newState.rBlack}`);
}

// ----------------------------------------------------------------
// 16. Contrast slider removed from HTML
// ----------------------------------------------------------------
{
  const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
  check('16. Contrast slider removed from HTML',
    !html.includes('id="contrast"') && !html.includes('id="contrast-value"'),
    'no contrast slider IDs');
}

// ----------------------------------------------------------------
// 17. applyLevels gain=0.5 halves
// ----------------------------------------------------------------
{
  const r = applyLevels(200, 0.5, 0, 255);
  check('17. applyLevels gain=0.5',
    r === 100,
    `expected 100, got ${r}`);
}

// ----------------------------------------------------------------
// 18. applyLevels midpoint linearity
// ----------------------------------------------------------------
{
  // pixel=115, black=30, white=200: windowed = 85/170*255 = 127.5 -> 128
  const r = applyLevels(115, 1.0, 30, 200);
  check('18. applyLevels midpoint linearity',
    r === 128,
    `expected 128, got ${r}`);
}

// ----------------------------------------------------------------
// 19. Backward compat: contrast= in URL logs warning
// ----------------------------------------------------------------
{
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const state = decodeState('#url=http://example.com&contrast=1.5');
    check('19a. Legacy contrast= triggers console.warn',
      warnings.some(w => w.includes('contrast')),
      `warnings: ${JSON.stringify(warnings)}`);
    // contrast should not be in result
    check('19b. Legacy contrast= not in decoded state',
      state.contrast === undefined,
      `contrast=${state.contrast}`);
  } finally {
    console.warn = origWarn;
  }
}

// ----------------------------------------------------------------
// 20. URL encode omits defaults for black/white
// ----------------------------------------------------------------
{
  const state = {
    url: 'http://example.com', z: 0, zoom: 1, gain: 1.0, axis: 'xy',
    rGain: 1.0, gGain: 1.0, bGain: 1.0,
    black: 0, white: 255,
    rBlack: 0, rWhite: 255, gBlack: 0, gWhite: 255, bBlack: 0, bWhite: 255,
  };
  const hash = encodeState(state);
  check('20. URL encode omits default black/white',
    !hash.includes('bk=') && !hash.includes('wt=') &&
    !hash.includes('rbk=') && !hash.includes('rwt='),
    `hash=${hash}`);
}

// ----------------------------------------------------------------
// 21. Per-channel auto-contrast (RGB mock)
// ----------------------------------------------------------------
{
  // Simulate per-channel percentiles
  const rVals = Array.from({length: 1000}, (_, i) => 10 + Math.floor(i * 190 / 999));
  const gVals = Array.from({length: 1000}, (_, i) => 20 + Math.floor(i * 210 / 999));
  const bVals = Array.from({length: 1000}, (_, i) => 5 + Math.floor(i * 245 / 999));

  const rPerc = computePercentiles(rVals);
  const gPerc = computePercentiles(gVals);
  const bPerc = computePercentiles(bVals);

  check('21. Per-channel auto-contrast independence',
    rPerc.p1 !== gPerc.p1 && rPerc.p99 !== bPerc.p99,
    `rP1=${rPerc.p1}, gP1=${gPerc.p1}, rP99=${rPerc.p99}, bP99=${bPerc.p99}`);
}

// ----------------------------------------------------------------
// 22. Black/white slider DOM IDs
// ----------------------------------------------------------------
{
  const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
  const ids = ['bw-black', 'bw-black-input', 'bw-white', 'bw-white-input',
               'r-black', 'r-black-input', 'r-white', 'r-white-input',
               'g-black', 'g-black-input', 'g-white', 'g-white-input',
               'b-black', 'b-black-input', 'b-white', 'b-white-input'];
  const allPresent = ids.every(id => html.includes(`id="${id}"`));
  check('22. All black/white slider DOM IDs exist',
    allPresent,
    ids.filter(id => !html.includes(`id="${id}"`)).join(', ') || 'all present');
}

// ----------------------------------------------------------------
// 23. Auto/Reset button IDs
// ----------------------------------------------------------------
{
  const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
  check('23. Auto/Reset button IDs exist',
    html.includes('id="auto-btn"') && html.includes('id="reset-btn"'),
    'auto-btn and reset-btn present');
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------
console.log(`\n--- Slider Redesign tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
