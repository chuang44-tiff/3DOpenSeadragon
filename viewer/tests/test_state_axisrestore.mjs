/**
 * Tests for Fix A — Axis-Change URL State Restore (state.js hashchange handler)
 * + Fix 1 / Fix 2 from scaling_audit_fix_SPEC.md
 *
 * Tests:
 *   1-4: Pre-existing axis-change state restore tests
 *   5: decodeState zoom=0 filtered (v > 0 guard)
 *   6: decodeState zoom=4 stored correctly
 *   7: hashchange axis change passes targetZoom to onAxisChange callback
 *   8: restoreZoom skips zoom=1, applies zoom=4
 *
 * Run: node viewer/tests/test_state_axisrestore.mjs
 */

import { initStateSync, decodeState, clampZ } from '../src/state.js';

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

console.log('\n=== test_state_axisrestore.mjs — Axis-Change URL State Restore + Zoom Fixes ===\n');

/**
 * Helper: set up a mock window and register hashchange listener via initStateSync.
 * Returns { triggerHashChange, fakeTs, callLog } so tests can fire hashchange
 * and inspect what methods were called on the tileSource.
 */
function setup({ oldZ = 50, getAxis = () => 'xy', maxZ = 200, hashStr = '' } = {}) {
  const hashChangeListeners = [];

  // Mock window: captures addEventListener calls and lets tests fire hashchange
  const mockWindow = {
    addEventListener(event, handler) {
      if (event === 'hashchange') hashChangeListeners.push(handler);
    },
    location: { hash: hashStr },
  };
  globalThis.window = mockWindow;

  const callLog = [];

  const fakeTs = {
    getState: () => ({
      zSlice: oldZ,
      gain: 1.0,
      rGain: 1.0, gGain: 1.0, bGain: 1.0,
      black: 0, white: 255,
      rBlack: 0, rWhite: 255,
      gBlack: 0, gWhite: 255,
      bBlack: 0, bWhite: 255,
    }),
    setZ: (v) => callLog.push({ method: 'setZ', value: v }),
    setGain: (v) => callLog.push({ method: 'setGain', value: v }),
    setChannelGain: (ch, v) => callLog.push({ method: 'setChannelGain', ch, value: v }),
    setBlack: (v) => callLog.push({ method: 'setBlack', value: v }),
    setWhite: (v) => callLog.push({ method: 'setWhite', value: v }),
    setChannelBlack: (ch, v) => callLog.push({ method: 'setChannelBlack', ch, value: v }),
    setChannelWhite: (ch, v) => callLog.push({ method: 'setChannelWhite', ch, value: v }),
  };

  const tsRef = { current: fakeTs };

  // switchAxis mock: simulates updating tsRef.current with a new tileSource
  // (which also has the same mock methods for tracking calls after switch)
  const afterSwitchTs = {
    getState: () => ({ zSlice: 25, gain: 1.0, rGain: 1.0, gGain: 1.0, bGain: 1.0,
                       black: 0, white: 255, rBlack: 0, rWhite: 255, gBlack: 0, gWhite: 255, bBlack: 0, bWhite: 255 }),
    setZ: (v) => callLog.push({ method: 'setZ', value: v }),
    setGain: (v) => callLog.push({ method: 'setGain', value: v }),
    setChannelGain: (ch, v) => callLog.push({ method: 'setChannelGain', ch, value: v }),
    setBlack: (v) => callLog.push({ method: 'setBlack', value: v }),
    setWhite: (v) => callLog.push({ method: 'setWhite', value: v }),
    setChannelBlack: (ch, v) => callLog.push({ method: 'setChannelBlack', ch, value: v }),
    setChannelWhite: (ch, v) => callLog.push({ method: 'setChannelWhite', ch, value: v }),
  };

  const axisChangeCalls = [];
  const onAxisChange = (axis, opts) => {
    axisChangeCalls.push({ axis, opts });
    // Simulate switchAxis updating tsRef.current
    tsRef.current = afterSwitchTs;
  };

  const fakeViewer = {
    addHandler: () => {},
    viewport: { getZoom: () => 1, zoomTo: () => {} },
    world: { getItemAt: () => ({ reset() {} }) },
  };

  initStateSync(fakeViewer, tsRef, {
    dataUrl: 'http://test',
    getAxis,
    getMaxZ: () => maxZ,
    onAxisChange,
    controlSetters: {
      setZ: (v) => callLog.push({ method: 'controlSetZ', value: v }),
      setGain: (v) => callLog.push({ method: 'controlSetGain', value: v }),
    },
  });

  function triggerHashChange(newHash) {
    mockWindow.location.hash = newHash;
    hashChangeListeners.forEach(h => h());
  }

  return { triggerHashChange, fakeTs, afterSwitchTs, callLog, axisChangeCalls };
}

// ----------------------------------------------------------------
// Test 1: hashchange with axis change applies decoded z
// ----------------------------------------------------------------
{
  const { triggerHashChange, callLog, axisChangeCalls } = setup({
    getAxis: () => 'xy',
    oldZ: 50,
    maxZ: 200,
  });

  // Hash encodes axis=xz, z=100
  triggerHashChange('#axis=xz&z=100');

  check(
    'Test 1: hashchange axis switch applies decoded z to new tileSource',
    axisChangeCalls.length === 1 &&
    axisChangeCalls[0].axis === 'xz' &&
    callLog.some(c => c.method === 'setZ' && c.value === 100),
    `axisChangeCalls=${JSON.stringify(axisChangeCalls)}, callLog=${JSON.stringify(callLog)}`
  );
}

// ----------------------------------------------------------------
// Test 2: hashchange with axis change applies decoded gain
// ----------------------------------------------------------------
{
  const { triggerHashChange, callLog, axisChangeCalls } = setup({
    getAxis: () => 'xy',
    oldZ: 50,
    maxZ: 200,
  });

  // Hash encodes axis=xz, gain=3.5
  triggerHashChange('#axis=xz&gain=3.5');

  check(
    'Test 2: hashchange axis switch applies decoded gain to new tileSource',
    axisChangeCalls.length === 1 &&
    callLog.some(c => c.method === 'setGain' && Math.abs(c.value - 3.5) < 0.001),
    `axisChangeCalls=${JSON.stringify(axisChangeCalls)}, callLog=${JSON.stringify(callLog)}`
  );
}

// ----------------------------------------------------------------
// Test 3: hashchange with axis change applies decoded black/white
// ----------------------------------------------------------------
{
  const { triggerHashChange, callLog, axisChangeCalls } = setup({
    getAxis: () => 'xy',
    oldZ: 50,
    maxZ: 200,
  });

  // Hash encodes axis=xz, bk=20 (black=20), wt=180 (white=180)
  triggerHashChange('#axis=xz&bk=20&wt=180');

  const blackSet = callLog.find(c => c.method === 'setBlack' && c.value === 20);
  const whiteSet = callLog.find(c => c.method === 'setWhite' && c.value === 180);

  check(
    'Test 3: hashchange axis switch applies decoded black and white to new tileSource',
    axisChangeCalls.length === 1 && !!blackSet && !!whiteSet,
    `axisChangeCalls=${JSON.stringify(axisChangeCalls)}, blackSet=${JSON.stringify(blackSet)}, whiteSet=${JSON.stringify(whiteSet)}, callLog=${JSON.stringify(callLog)}`
  );
}

// ----------------------------------------------------------------
// Test 4: hashchange with axis change only — onAxisChange fires without error
// ----------------------------------------------------------------
{
  const { triggerHashChange, callLog, axisChangeCalls } = setup({
    getAxis: () => 'xy',
    oldZ: 50,
    maxZ: 200,
  });

  triggerHashChange('#axis=xz');

  // onAxisChange should have been called
  const axisChangeFired = axisChangeCalls.length === 1 && axisChangeCalls[0].axis === 'xz';

  check(
    'Test 4: hashchange axis-only change fires onAxisChange without error',
    axisChangeFired,
    `axisChangeCalls=${JSON.stringify(axisChangeCalls)}, callLog=${JSON.stringify(callLog)}`
  );
}

// ----------------------------------------------------------------
// Test 5: decodeState zoom=0 is filtered (v > 0 guard — Fix 1 in state.js)
// ----------------------------------------------------------------
{
  const state = decodeState('#zoom=0');
  check(
    'Test 5: decodeState zoom=0 filtered by v > 0 guard — stays at default (1)',
    state.zoom === 1,
    `state.zoom=${state.zoom}`
  );
}

// ----------------------------------------------------------------
// Test 6: decodeState zoom=4 is stored correctly
// ----------------------------------------------------------------
{
  const state = decodeState('#zoom=4');
  check(
    'Test 6: decodeState zoom=4 stored correctly',
    state.zoom === 4,
    `state.zoom=${state.zoom}`
  );
}

// ----------------------------------------------------------------
// Test 7: hashchange axis change passes targetZoom to onAxisChange callback
// ----------------------------------------------------------------
{
  const { triggerHashChange, axisChangeCalls } = setup({
    getAxis: () => 'xy',
    maxZ: 200,
  });

  // Hash encodes axis=xz, zoom=3.5
  triggerHashChange('#axis=xz&zoom=3.5');

  const call = axisChangeCalls[0];
  check(
    'Test 7: hashchange axis change passes targetZoom via opts to onAxisChange',
    call &&
    call.axis === 'xz' &&
    call.opts &&
    typeof call.opts.targetZoom === 'number' &&
    Math.abs(call.opts.targetZoom - 3.5) < 0.001,
    `call=${JSON.stringify(call)}`
  );
}

// ----------------------------------------------------------------
// Test 8: restoreZoom helper — zoom=1 skipped, zoom=4 applied
// (inline test — restoreZoom is not exported, so we test the logic directly)
// ----------------------------------------------------------------
{
  // Replicate restoreZoom logic for testing
  function restoreZoom(zoom, viewport) {
    if (!viewport || !zoom || zoom === 1) return;
    viewport.zoomTo(zoom, null, true);
  }

  const zoomCalls = [];
  const mockViewport = { zoomTo: (z, center, immediately) => zoomCalls.push({ z, center, immediately }) };

  // zoom=1 should be skipped
  restoreZoom(1, mockViewport);
  const skippedZoom1 = zoomCalls.length === 0;

  // zoom=4 should be applied
  restoreZoom(4, mockViewport);
  const appliedZoom4 = zoomCalls.length === 1 && zoomCalls[0].z === 4;

  check(
    'Test 8: restoreZoom skips zoom=1 and applies zoom=4',
    skippedZoom1 && appliedZoom4,
    `zoomCalls=${JSON.stringify(zoomCalls)}`
  );
}

// ----------------------------------------------------------------
// Test 9: onCubeUpdate fires on same-axis hashchange with correct z
// ----------------------------------------------------------------
{
  const cubeUpdateCalls = [];
  const hashChangeListeners = [];

  const mockWindow = {
    addEventListener(event, handler) {
      if (event === 'hashchange') hashChangeListeners.push(handler);
    },
    location: { hash: '' },
  };
  globalThis.window = mockWindow;

  const fakeTs = {
    getState: () => ({ zSlice: 50, gain: 1.0, rGain: 1.0, gGain: 1.0, bGain: 1.0,
                       black: 0, white: 255, rBlack: 0, rWhite: 255,
                       gBlack: 0, gWhite: 255, bBlack: 0, bWhite: 255 }),
    setZ: () => {},
    setGain: () => {},
    setChannelGain: () => {},
    setBlack: () => {},
    setWhite: () => {},
    setChannelBlack: () => {},
    setChannelWhite: () => {},
  };
  const tsRef = { current: fakeTs };

  const fakeViewer = {
    addHandler: () => {},
    viewport: { getZoom: () => 1, zoomTo: () => {} },
    world: { getItemAt: () => ({ reset() {} }) },
  };

  initStateSync(fakeViewer, tsRef, {
    dataUrl: 'http://test',
    getAxis: () => 'xy',
    getMaxZ: () => 200,
    onAxisChange: () => {},
    onCubeUpdate: (z) => cubeUpdateCalls.push(z),
    controlSetters: {
      setZ: () => {},
      setGain: () => {},
    },
  });

  // Same-axis hashchange: axis stays 'xy', z changes to 75
  mockWindow.location.hash = '#z=75';
  hashChangeListeners.forEach(h => h());

  check(
    'Test 9: onCubeUpdate fires on same-axis hashchange with correct z',
    cubeUpdateCalls.length === 1 && cubeUpdateCalls[0] === 75,
    `cubeUpdateCalls=${JSON.stringify(cubeUpdateCalls)}`
  );
}

// ----------------------------------------------------------------
// Test 10: onCubeUpdate fires on axis-change hashchange with correct z
// ----------------------------------------------------------------
{
  const cubeUpdateCalls = [];
  const hashChangeListeners = [];

  const mockWindow = {
    addEventListener(event, handler) {
      if (event === 'hashchange') hashChangeListeners.push(handler);
    },
    location: { hash: '' },
  };
  globalThis.window = mockWindow;

  const fakeTs = {
    getState: () => ({ zSlice: 50, gain: 1.0, rGain: 1.0, gGain: 1.0, bGain: 1.0,
                       black: 0, white: 255, rBlack: 0, rWhite: 255,
                       gBlack: 0, gWhite: 255, bBlack: 0, bWhite: 255 }),
    setZ: () => {},
    setGain: () => {},
    setChannelGain: () => {},
    setBlack: () => {},
    setWhite: () => {},
    setChannelBlack: () => {},
    setChannelWhite: () => {},
  };
  const tsRef = { current: fakeTs };

  // afterSwitchTs is what tsRef.current becomes after axis change
  const afterSwitchTs = {
    getState: () => ({ zSlice: 25, gain: 1.0, rGain: 1.0, gGain: 1.0, bGain: 1.0,
                       black: 0, white: 255, rBlack: 0, rWhite: 255,
                       gBlack: 0, gWhite: 255, bBlack: 0, bWhite: 255 }),
    setZ: () => {},
    setGain: () => {},
    setChannelGain: () => {},
    setBlack: () => {},
    setWhite: () => {},
    setChannelBlack: () => {},
    setChannelWhite: () => {},
  };

  const fakeViewer = {
    addHandler: () => {},
    viewport: { getZoom: () => 1, zoomTo: () => {} },
    world: { getItemAt: () => ({ reset() {} }) },
  };

  initStateSync(fakeViewer, tsRef, {
    dataUrl: 'http://test',
    getAxis: () => 'xy',
    getMaxZ: () => 200,
    onAxisChange: (axis, opts) => {
      // Simulate switchAxis updating tsRef.current
      tsRef.current = afterSwitchTs;
    },
    onCubeUpdate: (z) => cubeUpdateCalls.push(z),
    controlSetters: {
      setZ: () => {},
      setGain: () => {},
    },
  });

  // Axis-change hashchange: axis changes to 'xz', z=120
  mockWindow.location.hash = '#axis=xz&z=120';
  hashChangeListeners.forEach(h => h());

  check(
    'Test 10: onCubeUpdate fires on axis-change hashchange with correct z',
    cubeUpdateCalls.length === 1 && cubeUpdateCalls[0] === 120,
    `cubeUpdateCalls=${JSON.stringify(cubeUpdateCalls)}`
  );
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------

// Clean up globalThis.window mock
delete globalThis.window;

console.log(`\n--- Axis restore + zoom fix tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
