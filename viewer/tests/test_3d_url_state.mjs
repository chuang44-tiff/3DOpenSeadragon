/**
 * test_3d_url_state.mjs — M9.5.1: 3D URL State Sharing tests
 *
 * Tests for encode/decode round-trip of 3D volume state (render mode,
 * composite opacity, invert, clip bounds) and volume-panel API surface.
 */

import { encodeState, decodeState } from '../src/state.js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    console.log(`  PASS: ${msg}`);
    passed++;
  } else {
    console.error(`  FAIL: ${msg}`);
    failed++;
  }
}

function assertClose(a, b, msg, tol = 0.001) {
  assert(Math.abs(a - b) < tol, `${msg} (got ${a}, expected ${b})`);
}

console.log('=== M9.5.1: 3D URL State Sharing Tests ===\n');

// ── Test 1: Round-trip encode → decode with non-default 3D values ──
console.log('Test 1: Round-trip encode/decode with 3D params');
{
  const input = {
    url: 'http://example.com/data.zarr',
    z: 25,
    renderMode: 2,    // Composite
    cop: 0.75,
    cinv: 1,
    cx0: 0.1, cx1: 0.9,
    cy0: 0.2, cy1: 0.8,
    cz0: 0.3, cz1: 0.7,
  };
  const hash = encodeState(input);
  const decoded = decodeState(hash);

  assert(decoded.renderMode === 2, 'renderMode round-trips as 2');
  assertClose(decoded.cop, 0.75, 'cop round-trips');
  assert(decoded.cinv === 1, 'cinv round-trips as 1');
  assertClose(decoded.cx0, 0.1, 'cx0 round-trips');
  assertClose(decoded.cx1, 0.9, 'cx1 round-trips');
  assertClose(decoded.cy0, 0.2, 'cy0 round-trips');
  assertClose(decoded.cy1, 0.8, 'cy1 round-trips');
  assertClose(decoded.cz0, 0.3, 'cz0 round-trips');
  assertClose(decoded.cz1, 0.7, 'cz1 round-trips');
}

// ── Test 2: Default values NOT encoded in hash (keeps URLs short) ──
console.log('\nTest 2: Default 3D values omitted from hash');
{
  const input = {
    url: 'http://example.com/data.zarr',
    renderMode: 1,    // default
    cop: 0.5,         // default
    cinv: 0,          // default
    cx0: 0, cx1: 1,   // defaults
    cy0: 0, cy1: 1,
    cz0: 0, cz1: 1,
  };
  const hash = encodeState(input);
  assert(!hash.includes('rm='), 'default renderMode not in hash');
  assert(!hash.includes('cop='), 'default cop not in hash');
  assert(!hash.includes('cinv='), 'default cinv not in hash');
  assert(!hash.includes('cx0='), 'default cx0 not in hash');
  assert(!hash.includes('cx1='), 'default cx1 not in hash');
  assert(!hash.includes('cy0='), 'default cy0 not in hash');
  assert(!hash.includes('cy1='), 'default cy1 not in hash');
  assert(!hash.includes('cz0='), 'default cz0 not in hash');
  assert(!hash.includes('cz1='), 'default cz1 not in hash');
}

// ── Test 3: Invalid values clamped ──
console.log('\nTest 3: Invalid values clamped');
{
  // rm=5 should fall back to default (1)
  const hash1 = '#rm=5';
  const d1 = decodeState(hash1);
  assert(d1.renderMode === 1, 'rm=5 falls back to default 1');

  // rm=-1 should fall back to default (1)
  const d1b = decodeState('#rm=-1');
  assert(d1b.renderMode === 1, 'rm=-1 falls back to default 1');

  // cop=2.0 clamped to 1.0
  const d2 = decodeState('#cop=2.0');
  assertClose(d2.cop, 1.0, 'cop=2.0 clamped to 1.0');

  // cop=-0.5 clamped to 0.0
  const d3 = decodeState('#cop=-0.5');
  assertClose(d3.cop, 0.0, 'cop=-0.5 clamped to 0.0');

  // cx0=1.5 clamped to 1.0
  const d4 = decodeState('#cx0=1.5');
  assertClose(d4.cx0, 1.0, 'cx0=1.5 clamped to 1.0');

  // cx1=-0.3 clamped to 0.0
  const d5 = decodeState('#cx1=-0.3');
  assertClose(d5.cx1, 0.0, 'cx1=-0.3 clamped to 0.0');
}

// ── Test 4: Backward compat — old URL without 3D keys returns defaults ──
console.log('\nTest 4: Backward compat — old URL without 3D params');
{
  const hash = '#url=http://example.com/data.zarr&z=25&gain=2.0';
  const d = decodeState(hash);
  assert(d.renderMode === 1, 'renderMode defaults to 1 (Solid)');
  assertClose(d.cop, 0.5, 'cop defaults to 0.5');
  assert(d.cinv === 0, 'cinv defaults to 0');
  assertClose(d.cx0, 0, 'cx0 defaults to 0');
  assertClose(d.cx1, 1, 'cx1 defaults to 1');
  assertClose(d.cy0, 0, 'cy0 defaults to 0');
  assertClose(d.cy1, 1, 'cy1 defaults to 1');
  assertClose(d.cz0, 0, 'cz0 defaults to 0');
  assertClose(d.cz1, 1, 'cz1 defaults to 1');
}

// ── Test 5: Clip ordering — cx0 > cx1 swaps ──
console.log('\nTest 5: Clip ordering — inverted min/max swaps');
{
  const d = decodeState('#cx0=0.8&cx1=0.2');
  assert(d.cx0 < d.cx1, `cx0 (${d.cx0}) < cx1 (${d.cx1}) after swap`);
  assertClose(d.cx0, 0.2, 'cx0 is the smaller value');
  assertClose(d.cx1, 0.8, 'cx1 is the larger value');

  const d2 = decodeState('#cy0=0.9&cy1=0.1');
  assert(d2.cy0 < d2.cy1, `cy0 (${d2.cy0}) < cy1 (${d2.cy1}) after swap`);

  const d3 = decodeState('#cz0=0.7&cz1=0.3');
  assert(d3.cz0 < d3.cz1, `cz0 (${d3.cz0}) < cz1 (${d3.cz1}) after swap`);
}

// ── Test 6: MIP mode (rm=0) round-trips correctly ──
console.log('\nTest 6: MIP mode (rm=0) round-trips');
{
  const hash = encodeState({ renderMode: 0 });
  const d = decodeState(hash);
  assert(d.renderMode === 0, 'renderMode 0 (MIP) round-trips');
  assert(hash.includes('rm=0'), 'rm=0 is encoded (non-default)');
}

// ── Test 7: volume-panel.js has getVolumeState and setVolumeState ──
console.log('\nTest 7: volume-panel.js exports getVolumeState and setVolumeState');
{
  const src = readFileSync(join(__dirname, '../src/3d/volume-panel.js'), 'utf-8');
  assert(src.includes('getVolumeState()'), 'getVolumeState method present');
  assert(src.includes('setVolumeState(s)'), 'setVolumeState method present');
  assert(src.includes('1.0 - _compositeCutoff'), 'getVolumeState converts cutoff to opacity');
  assert(src.includes('setRenderMode(s.renderMode)'), 'setVolumeState calls setRenderMode');
  assert(src.includes('_setOpacity(s.cop)'), 'setVolumeState calls _setOpacity');
  assert(src.includes('setClipXMin(s.cx0)'), 'setVolumeState calls setClipXMin');
  assert(src.includes('setClipZMax(s.cz1)'), 'setVolumeState calls setClipZMax');
}

// ── Test 8: state.js syncToHash merges 3D state via getVolumePanel ──
console.log('\nTest 8: state.js supports getVolumePanel option');
{
  const src = readFileSync(join(__dirname, '../src/state.js'), 'utf-8');
  assert(src.includes('getVolumePanel'), 'getVolumePanel option used in state.js');
  assert(src.includes('panel.getVolumeState'), 'syncToHash reads getVolumeState');
  assert(src.includes('panel.setVolumeState'), 'hashchange restores setVolumeState');
}

// ── Test 9: main.js wires getVolumePanel to stateOptions ──
console.log('\nTest 9: main.js wires getVolumePanel');
{
  const src = readFileSync(join(__dirname, '../src/main.js'), 'utf-8');
  assert(src.includes('getVolumePanel: () => panelRef'), 'getVolumePanel wired to panelRef');
  assert(src.includes('panelRef.setVolumeState'), 'main.js restores 3D state on panel open');
}

// ── Test 10: Non-finite clip values fall back to defaults ──
console.log('\nTest 10: Non-finite clip values fall back to defaults');
{
  const d = decodeState('#cx0=NaN&cx1=Infinity&cy0=abc');
  assertClose(d.cx0, 0, 'NaN cx0 falls back to default');
  assertClose(d.cx1, 1, 'Infinity cx1 clamped to 1');
  assertClose(d.cy0, 0, 'non-numeric cy0 falls back to default');
}

// ── Test 11: Partial 3D state in URL — missing keys get defaults ──
console.log('\nTest 11: Partial 3D state — missing keys get defaults');
{
  const d = decodeState('#rm=0&cop=0.3');
  assert(d.renderMode === 0, 'rm=0 decoded');
  assertClose(d.cop, 0.3, 'cop=0.3 decoded');
  assert(d.cinv === 0, 'cinv defaults to 0 when absent');
  assertClose(d.cx0, 0, 'cx0 defaults to 0 when absent');
  assertClose(d.cx1, 1, 'cx1 defaults to 1 when absent');
}

// ── Test 12: cinv only accepts '1', not truthy values ──
console.log('\nTest 12: cinv only accepts literal "1"');
{
  const d1 = decodeState('#cinv=1');
  assert(d1.cinv === 1, 'cinv=1 decoded as 1');

  const d2 = decodeState('#cinv=2');
  assert(d2.cinv === 0, 'cinv=2 falls back to 0');

  const d3 = decodeState('#cinv=true');
  assert(d3.cinv === 0, 'cinv=true falls back to 0');

  const d4 = decodeState('#cinv=0');
  assert(d4.cinv === 0, 'cinv=0 stays 0');
}

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
