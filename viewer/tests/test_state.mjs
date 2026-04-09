/**
 * Tests for state.js — URL Hash State Management
 *
 * Run: node viewer/tests/test_state.mjs
 */

import { encodeState, decodeState, clampZ, initStateSync } from '../src/state.js';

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

console.log('\n=== state.js tests ===\n');

// ----------------------------------------------------------------
// encodeState tests
// ----------------------------------------------------------------

{
  // All defaults → minimal hash (just url or #)
  const hash = encodeState({ url: '', z: 0, zoom: 1, gain: 1.0, axis: 'xy' });
  check('encodeState: all defaults → minimal hash',
    hash === '#',
    `got: "${hash}"`);
}

{
  // With a URL only (all other defaults)
  const hash = encodeState({ url: 'http://localhost:9090', z: 0, zoom: 1, gain: 1.0, axis: 'xy' });
  check('encodeState: url only → contains url=',
    hash.includes('url=') && !hash.includes('z=') && !hash.includes('zoom='),
    `got: "${hash}"`);
}

{
  // Non-default values → all params present
  const hash = encodeState({ url: 'http://example.com/data', z: 25, zoom: 2.5, gain: 2.0, axis: 'xz', black: 30, white: 200 });
  check('encodeState: non-defaults → all params',
    hash.includes('url=') && hash.includes('z=25') && hash.includes('zoom=2.5') &&
    hash.includes('gain=2') && hash.includes('axis=xz') && hash.includes('bk=30') && hash.includes('wt=200'),
    `got: "${hash}"`);
}

{
  // z=0 is default, should NOT appear in hash
  const hash = encodeState({ url: 'http://example.com', z: 0, zoom: 2, gain: 1.0, axis: 'xy' });
  check('encodeState: z=0 (default) omitted',
    !hash.includes('z=') && hash.includes('zoom=2'),
    `got: "${hash}"`);
}

{
  // gain=1.0 is default, should NOT appear
  const hash = encodeState({ url: 'http://example.com', z: 5, zoom: 1, gain: 1.0, axis: 'xy' });
  check('encodeState: gain=1.0 (default) omitted',
    !hash.includes('gain=') && hash.includes('z=5'),
    `got: "${hash}"`);
}

// ----------------------------------------------------------------
// decodeState tests
// ----------------------------------------------------------------

{
  // Empty hash → all defaults
  const state = decodeState('');
  check('decodeState: empty hash → defaults',
    state.url === '' && state.z === 0 && state.zoom === 1 &&
    state.gain === 1.0 && state.axis === 'xy' && state.black === 0 && state.white === 255,
    `z=${state.z}, zoom=${state.zoom}, gain=${state.gain}, black=${state.black}`);
}

{
  // Just "#" → all defaults
  const state = decodeState('#');
  check('decodeState: bare "#" → defaults',
    state.z === 0 && state.zoom === 1 && state.gain === 1.0,
    `z=${state.z}`);
}

{
  // Parse a full hash
  const state = decodeState('#url=http://example.com&z=25&zoom=2.5&gain=2.0&axis=xz&bk=30&wt=200');
  check('decodeState: full hash → correct values',
    state.url === 'http://example.com' && state.z === 25 && state.zoom === 2.5 &&
    state.gain === 2.0 && state.axis === 'xz' && state.black === 30 && state.white === 200,
    `url=${state.url}, z=${state.z}, zoom=${state.zoom}, gain=${state.gain}, axis=${state.axis}, black=${state.black}`);
}

{
  // Missing params → defaults
  const state = decodeState('#url=http://example.com&z=10');
  check('decodeState: partial hash → defaults for missing',
    state.url === 'http://example.com' && state.z === 10 &&
    state.zoom === 1 && state.gain === 1.0 && state.axis === 'xy' && state.black === 0 && state.white === 255,
    `zoom=${state.zoom}, gain=${state.gain}, black=${state.black}`);
}

{
  // Invalid z (non-numeric) → default
  const state = decodeState('#url=http://x&z=abc');
  check('decodeState: invalid z → default',
    state.z === 0,
    `z=${state.z}`);
}

{
  // Legacy contrast= → warning, no contrast field in result
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const state = decodeState('#url=http://x&contrast=banana');
    check('decodeState: legacy contrast= triggers warning',
      warnings.some(w => w.includes('contrast')),
      `warnings: ${JSON.stringify(warnings)}`);
  } finally {
    console.warn = origWarn;
  }
}

{
  // Invalid axis → default
  const state = decodeState('#url=http://x&axis=zz');
  check('decodeState: invalid axis → default',
    state.axis === 'xy',
    `axis=${state.axis}`);
}

{
  // Infinity value → default
  const state = decodeState('#url=http://x&zoom=Infinity');
  check('decodeState: Infinity zoom → default',
    state.zoom === 1,
    `zoom=${state.zoom}`);
}

// ----------------------------------------------------------------
// Round-trip tests
// ----------------------------------------------------------------

{
  const original = { url: 'http://example.com/data', z: 25, zoom: 2.5, gain: 2.5, axis: 'xz', black: 20, white: 230 };
  const hash = encodeState(original);
  const decoded = decodeState(hash);
  check('round-trip: encode then decode = original',
    decoded.url === original.url && decoded.z === original.z &&
    decoded.zoom === original.zoom &&
    decoded.gain === original.gain && decoded.axis === original.axis &&
    decoded.black === original.black && decoded.white === original.white,
    `z=${decoded.z}, zoom=${decoded.zoom}, gain=${decoded.gain}, black=${decoded.black}`);
}

{
  // Round-trip with all defaults
  const original = { url: 'http://example.com', z: 0, zoom: 1, gain: 1.0, axis: 'xy', black: 0, white: 255 };
  const hash = encodeState(original);
  const decoded = decodeState(hash);
  check('round-trip: defaults encode/decode',
    decoded.url === original.url && decoded.z === 0 && decoded.zoom === 1 &&
    decoded.gain === 1.0 && decoded.axis === 'xy' && decoded.black === 0 && decoded.white === 255,
    `got hash="${hash}", z=${decoded.z}`);
}

{
  // Double encode produces same result
  const state = { url: 'http://example.com/data', z: 30, zoom: 3, gain: 3.0, axis: 'yz', black: 10, white: 240 };
  const hash1 = encodeState(state);
  const decoded = decodeState(hash1);
  const hash2 = encodeState(decoded);
  check('round-trip: double encode stable',
    hash1 === hash2,
    `hash1="${hash1}", hash2="${hash2}"`);
}

// ----------------------------------------------------------------
// clampZ tests (M7 regression)
// ----------------------------------------------------------------

{
  check('clampZ: within range unchanged',
    clampZ(25, 50) === 25,
    `got: ${clampZ(25, 50)}`);
}
{
  check('clampZ: above max clamped to max-1',
    clampZ(999, 50) === 49,
    `got: ${clampZ(999, 50)}`);
}
{
  check('clampZ: negative clamped to 0',
    clampZ(-5, 50) === 0,
    `got: ${clampZ(-5, 50)}`);
}
{
  check('clampZ: z=0 with maxZ=1 returns 0',
    clampZ(0, 1) === 0,
    `got: ${clampZ(0, 1)}`);
}
{
  check('clampZ: undefined maxZ returns input unchanged',
    clampZ(999, undefined) === 999,
    `got: ${clampZ(999, undefined)}`);
}

// ----------------------------------------------------------------
// initStateSync wiring test (H1 regression)
// ----------------------------------------------------------------

{
  const fakeViewer = {
    addHandler: () => {},
    viewport: { getZoom: () => 1, zoomTo: () => {} },
    world: { getItemAt: () => ({ reset() {} }) },
  };
  const fakeTsRef = {
    current: {
      getState: () => ({ zSlice: 5, gain: 2.0, rGain: 1.0, gGain: 1.0, bGain: 1.0,
                          black: 0, white: 255, rBlack: 0, rWhite: 255, gBlack: 0, gWhite: 255, bBlack: 0, bWhite: 255 }),
      setZ: () => {}, setGain: () => {},
      setChannelGain: () => {},
      setBlack: () => {}, setWhite: () => {},
      setChannelBlack: () => {}, setChannelWhite: () => {},
    },
  };

  const { syncToHash } = initStateSync(fakeViewer, fakeTsRef, {
    dataUrl: 'http://test',
    getMaxZ: () => 50,
  });

  check('initStateSync: returns syncToHash as function',
    typeof syncToHash === 'function',
    `got: ${typeof syncToHash}`);
}

// ----------------------------------------------------------------
// Default elision tests (audit fix issue 7)
// ----------------------------------------------------------------

{
  // axis='xy' is default and should NOT appear in hash
  const hash = encodeState({ url: 'http://example.com', z: 5, zoom: 1, gain: 1.0, axis: 'xy' });
  check('encodeState: axis=xy (default) omitted from hash',
    !hash.includes('axis='),
    `got: "${hash}"`);
}

{
  // black=0, white=255 are defaults and should NOT appear in hash
  const hash = encodeState({ url: 'http://example.com', z: 0, zoom: 2, gain: 1.0, axis: 'xy', black: 0, white: 255 });
  check('encodeState: black=0/white=255 (default) omitted from hash',
    !hash.includes('bk=') && !hash.includes('wt='),
    `got: "${hash}"`);
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------

console.log(`\n--- State tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
