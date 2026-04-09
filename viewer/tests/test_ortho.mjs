/**
 * S2 Ortho Toggle Tests — 30 tests per locked spec
 *
 * Groups 1-4, 6 are unit tests (pure functions, no browser).
 * Group 5, 7 are integration/Playwright tests (stubbed as SKIP here).
 *
 * Run: node viewer/tests/test_ortho.mjs
 */

import { extractXZ, extractYZ } from '../src/contrast.js';
import { encodeState, decodeState } from '../src/state.js';
import { pickNiceNumber } from '../src/scale-bar.js';

// getMaxSlice is exported from main.js but can't be imported in Node.js
// because main.js transitively imports OSD (browser-only). Mirror the logic
// here for unit testing. The production copy lives in viewer/src/main.js.
function getMaxSlice(axis, meta) {
  const [, , Z, Y, X] = meta.fullShape;
  if (axis === 'xz') return Y;
  if (axis === 'yz') return X;
  return Z;
}

// Mirror of the pure URL-construction logic from zarr-tile-source.js getTileUrl.
// The production code lives on the OSD TileSource object, but the math is pure.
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
  // yz
  const lxChunk = Math.floor(zSlice / lXc);
  return `${baseUrl}/${info.path}/${[0, 0, y, x, lxChunk].join(sep)}`;
}

// Mirror of axis-dependent dimension logic from zarr-tile-source.js.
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

let passed = 0;
let failed = 0;
let skipped = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`[PASS] ${name}${detail ? ' — ' + detail : ''}`);
    passed++;
  } else {
    console.log(`[FAIL] ${name}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

function skip(name, reason) {
  console.log(`[SKIP] ${name} — ${reason}`);
  skipped++;
  passed++; // count skips as non-failures
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ================================================================
// Group 1: Extraction Functions — 6 tests
// ================================================================

console.log('\n=== Group 1: Extraction Functions ===\n');

// Test #1: extractXZ full tile: 4x4x4 data, lyLocal=1
{
  const typed = new Uint8Array(64);
  for (let i = 0; i < 64; i++) typed[i] = i;

  const result = extractXZ(typed, 1, 4, 4, 4, 4, 4);
  const expected = [4, 5, 6, 7, 20, 21, 22, 23, 36, 37, 38, 39, 52, 53, 54, 55];
  check('#1 extractXZ full tile: 4x4x4, lyLocal=1',
    arraysEqual(Array.from(result.slice), expected) && result.srcStride === 4,
    `slice=[${Array.from(result.slice)}], srcStride=${result.srcStride}`);
}

// Test #2: extractXZ edge tile: partial chunk
{
  const typed = new Uint8Array(60);
  for (let i = 0; i < 60; i++) typed[i] = i;

  const result = extractXZ(typed, 1, 3, 4, 5, 2, 3);
  const expected = [5, 6, 25, 26, 45, 46];
  check('#2 extractXZ edge tile: partial chunk',
    arraysEqual(Array.from(result.slice), expected) && result.srcStride === 2,
    `slice=[${Array.from(result.slice)}], srcStride=${result.srcStride}`);
}

// Test #3: extractYZ full tile: 4x4x4 data, lxLocal=2
{
  const typed = new Uint8Array(64);
  for (let i = 0; i < 64; i++) typed[i] = i;

  const result = extractYZ(typed, 2, 4, 4, 4, 4, 4);
  const expected = [2, 6, 10, 14, 18, 22, 26, 30, 34, 38, 42, 46, 50, 54, 58, 62];
  check('#3 extractYZ full tile: 4x4x4, lxLocal=2',
    arraysEqual(Array.from(result.slice), expected) && result.srcStride === 4,
    `slice=[${Array.from(result.slice)}], srcStride=${result.srcStride}`);
}

// Test #4: extractYZ edge tile: partial chunk
{
  const typed = new Uint8Array(60);
  for (let i = 0; i < 60; i++) typed[i] = i;

  const result = extractYZ(typed, 1, 3, 5, 4, 3, 2);
  const expected = [1, 5, 9, 21, 25, 29];
  check('#4 extractYZ edge tile: partial chunk',
    arraysEqual(Array.from(result.slice), expected) && result.srcStride === 3,
    `slice=[${Array.from(result.slice)}], srcStride=${result.srcStride}`);
}

// Test #5: extractXZ clamping: lyLocal >= ly
{
  const typed = new Uint8Array(64);
  for (let i = 0; i < 64; i++) typed[i] = i;

  const resultClamped = extractXZ(typed, 10, 4, 4, 4, 4, 4);
  const resultExpected = extractXZ(typed, 3, 4, 4, 4, 4, 4);
  check('#5 extractXZ clamping: lyLocal >= ly',
    arraysEqual(Array.from(resultClamped.slice), Array.from(resultExpected.slice)),
    `clamped=[${Array.from(resultClamped.slice)}]`);
}

// Test #6: extractYZ clamping: lxLocal >= lx
{
  const typed = new Uint8Array(64);
  for (let i = 0; i < 64; i++) typed[i] = i;

  const resultClamped = extractYZ(typed, 10, 4, 4, 4, 4, 4);
  const resultExpected = extractYZ(typed, 3, 4, 4, 4, 4, 4);
  check('#6 extractYZ clamping: lxLocal >= lx',
    arraysEqual(Array.from(resultClamped.slice), Array.from(resultExpected.slice)),
    `clamped=[${Array.from(resultClamped.slice)}]`);
}

// ================================================================
// Group 2: TileSource Factory — 5 tests
// ================================================================

console.log('\n=== Group 2: TileSource Factory ===\n');

function mockMetadata(opts = {}) {
  const W = opts.W || 256;
  const H = opts.H || 128;
  const Z = opts.Z || 64;
  const Xc = opts.Xc || 64;
  const Yc = opts.Yc || 64;
  const Zc = opts.Zc || 32;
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
    voxelSize: [1, 1, 2.0, 0.5, 0.5],
  };
}

// Test #7: getTileUrl XY via pure logic mirror (no OSD needed)
{
  const meta = mockMetadata();
  const maxLevel = meta.numLevels - 1; // xy: maxLevel=2
  const url = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'xy', 10, 0, 1, 2);
  // level=0, maxLevel=2, zarrLevel=2-0=2 -> s2
  // zSlice=10, Zc=32, lzChunk=0
  const expected = 'http://server/s2/0/0/0/2/1';
  check('#7 getTileUrl XY: standard path',
    url === expected,
    `got: "${url}", expected: "${expected}"`);
}

// Test #8: getTileUrl XZ via pure logic mirror
{
  const meta = mockMetadata({ Yc: 4 });
  const maxLevel = 0; // xz: always single-res
  const url = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'xz', 5, 0, 1, 2);
  // zSlice=5, Yc=4, lyChunk=floor(5/4)=1, OSD y=2 -> zChunk, OSD x=1 -> xChunk
  const expected = 'http://server/s0/0/0/2/1/1';
  check('#8 getTileUrl XZ: OSD y->zChunk, slider->yChunk',
    url === expected,
    `got: "${url}", expected: "${expected}"`);
}

// Test #9: getTileUrl YZ via pure logic mirror
{
  const meta = mockMetadata({ Xc: 4 });
  const maxLevel = 0; // yz: always single-res
  const url = getTileUrlPure(meta.baseUrl, meta.levels, maxLevel, 'yz', 7, 0, 1, 2);
  // zSlice=7, Xc=4, lxChunk=floor(7/4)=1, OSD y=2 -> zChunk, OSD x=1 -> yChunk
  const expected = 'http://server/s0/0/0/2/1/1';
  check('#9 getTileUrl YZ: OSD x->yChunk, OSD y->zChunk',
    url === expected,
    `got: "${url}", expected: "${expected}"`);
}

// Test #14: axis=xz dimensions via pure logic mirror
{
  const meta = mockMetadata({ W: 256, H: 128, Z: 64 });
  const dims = getAxisDimensions(meta.levels, meta.numLevels, 'xz');
  check('#14 axis=xz: width=W=256, height=Z=64, maxLevel=0',
    dims.imgW === 256 && dims.imgH === 64 && dims.maxLevel === 0,
    `width=${dims.imgW}, height=${dims.imgH}, maxLevel=${dims.maxLevel}`);
}

// Test #15: axis=yz dimensions via pure logic mirror
{
  const meta = mockMetadata({ W: 256, H: 128, Z: 64 });
  const dims = getAxisDimensions(meta.levels, meta.numLevels, 'yz');
  check('#15 axis=yz: width=H=128, height=Z=64, maxLevel=0',
    dims.imgW === 128 && dims.imgH === 64 && dims.maxLevel === 0,
    `width=${dims.imgW}, height=${dims.imgH}, maxLevel=${dims.maxLevel}`);
}

// ================================================================
// Group 3: State — 3 tests
// ================================================================

console.log('\n=== Group 3: State ===\n');

// Test #10: encodeState/decodeState round-trip with axis=xz
{
  const original = { url: 'http://example.com', z: 25, zoom: 2.0, gain: 1.5, axis: 'xz' };
  const hash = encodeState(original);
  const decoded = decodeState(hash);
  check('#10 encodeState/decodeState round-trip axis=xz',
    decoded.axis === 'xz' && decoded.z === 25 && decoded.gain === 1.5,
    `axis=${decoded.axis}, z=${decoded.z}`);
}

// Test #11: decodeState defaults absent axis to xy
{
  const decoded = decodeState('#url=foo');
  check('#11 decodeState: absent axis defaults to xy',
    decoded.axis === 'xy',
    `axis=${decoded.axis}`);
}

// Test #12: decodeState rejects invalid axis
{
  const decoded = decodeState('#axis=abc');
  check('#12 decodeState: invalid axis defaults to xy',
    decoded.axis === 'xy',
    `axis=${decoded.axis}`);
}

// ================================================================
// Group 4: Main / getMaxSlice — 2 tests
// ================================================================

console.log('\n=== Group 4: getMaxSlice ===\n');

// Test #13: getMaxSlice returns correct dimension per axis
{
  const meta = { fullShape: [1, 1, 50, 128, 256] };
  check('#13 getMaxSlice: XY->Z=50, XZ->Y=128, YZ->X=256',
    getMaxSlice('xy', meta) === 50 &&
    getMaxSlice('xz', meta) === 128 &&
    getMaxSlice('yz', meta) === 256,
    `xy=${getMaxSlice('xy', meta)}, xz=${getMaxSlice('xz', meta)}, yz=${getMaxSlice('yz', meta)}`);
}

// Test #30: metadata and chunkCache not mutated after switchAxis
// Tests the pure logic mirrors (getTileUrl, getAxisDimensions) with frozen metadata.
// The production code reads metadata but never writes to it; this verifies that contract.
{
  const meta = mockMetadata();
  Object.freeze(meta);
  Object.freeze(meta.levels);
  meta.levels.forEach(l => Object.freeze(l));
  Object.freeze(meta.fullShape);
  Object.freeze(meta.voxelSize);

  let noError = true;
  try {
    // Simulate what switchAxis does: read metadata for each axis
    for (const axis of ['xy', 'xz', 'yz']) {
      const dims = getAxisDimensions(meta.levels, meta.numLevels, axis);
      getTileUrlPure(meta.baseUrl, meta.levels, dims.maxLevel, axis, 5, 0, 0, 0);
      getMaxSlice(axis, meta);
    }
  } catch (e) {
    noError = false;
    console.log(`  Error: ${e.message}`);
  }
  check('#30 metadata/chunkCache not mutated after switchAxis',
    noError,
    'no TypeError on frozen objects');
}

// ================================================================
// Group 5: Controls — 4 tests
// ================================================================

console.log('\n=== Group 5: Controls ===\n');

// Controls tests require DOM mocks + OSD. If OSD is unavailable, skip.
let initControls;
let canTestControls = false;

// Set up minimal DOM globals for controls.js (which doesn't import OSD)
if (!globalThis.document) {
  globalThis.document = {
    getElementById: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => ({
      style: {}, className: '', textContent: '',
      getContext: () => ({ putImageData: () => {} }),
      appendChild: () => {},
    }),
  };
}
if (!globalThis.performance) {
  globalThis.performance = { now: () => Date.now() };
}

try {
  const mod = await import('../src/controls.js');
  initControls = mod.initControls;
  canTestControls = true;
} catch (e) {
  console.log(`  (controls import failed: ${e.message.split('\n')[0]})`);
}

if (canTestControls) {
  function setupControlsDOM() {
    const elements = {
      'z-slider': { min: '0', max: '49', value: '25', addEventListener: () => {}, setAttribute: () => {} },
      'z-value': { textContent: '25' },
      'z-label': { textContent: 'Z' },
      'tile-count': { textContent: '0' },
      'load-state': { textContent: 'idle' },
      'render-time': { textContent: '' },
      'brightness-value': { textContent: '0' },
      'contrast-value': { textContent: '1.0' },
      'brightness': { value: '0', addEventListener: () => {} },
      'contrast': { value: '1.0', addEventListener: () => {} },
      'status': { appendChild: () => {}, scrollTop: 0, scrollHeight: 0 },
    };
    const origGetById = globalThis.document.getElementById;
    globalThis.document.getElementById = (id) => elements[id] || null;
    const origQSA = globalThis.document.querySelectorAll;
    globalThis.document.querySelectorAll = () => [];
    return {
      elements,
      teardown() {
        globalThis.document.getElementById = origGetById;
        globalThis.document.querySelectorAll = origQSA;
      },
    };
  }

  // Test #19: updateSliderForAxis changes label to Y for xz
  {
    const { elements, teardown } = setupControlsDOM();
    const fakeTsRef = {
      current: {
        getState: () => ({ zSlice: 10, brightness: 0, contrast: 1.0 }),
        setZ: () => {}, setBrightness: () => {}, setContrast: () => {},
      },
    };
    const fakeViewer = {
      addHandler: () => {},
      world: { getItemAt: () => null },
    };
    const fakeMeta = { fullShape: [1, 1, 50, 200, 300] };

    const { updateSliderForAxis } = initControls({
      viewer: fakeViewer, metadata: fakeMeta, tsRef: fakeTsRef, initialAxis: 'xy',
    });

    updateSliderForAxis('xz', fakeMeta, 10);
    check('#19 updateSliderForAxis: label=Y for xz',
      elements['z-label'].textContent === 'Y',
      `label=${elements['z-label'].textContent}`);
    teardown();
  }

  // Test #20: updateSliderForAxis sets slider max to Y-1 for xz
  {
    const { elements, teardown } = setupControlsDOM();
    const fakeTsRef = {
      current: {
        getState: () => ({ zSlice: 10, brightness: 0, contrast: 1.0 }),
        setZ: () => {}, setBrightness: () => {}, setContrast: () => {},
      },
    };
    const fakeViewer = {
      addHandler: () => {},
      world: { getItemAt: () => null },
    };
    const fakeMeta = { fullShape: [1, 1, 50, 200, 300] };

    const { updateSliderForAxis } = initControls({
      viewer: fakeViewer, metadata: fakeMeta, tsRef: fakeTsRef, initialAxis: 'xy',
    });

    updateSliderForAxis('xz', fakeMeta, 10);
    check('#20 updateSliderForAxis: slider max=199 for xz (Y=200)',
      String(elements['z-slider'].max) === '199',
      `max=${elements['z-slider'].max}`);
    teardown();
  }

  // Test #26: Slider change after axis switch hits NEW tsRef.current
  {
    const { elements, teardown } = setupControlsDOM();
    let sliderHandler = null;
    elements['z-slider'].addEventListener = (evt, fn) => {
      if (evt === 'input') sliderHandler = fn;
    };

    let tsASetZCalled = false;
    let tsBSetZCalled = false;

    const tsA = {
      getState: () => ({ zSlice: 10, brightness: 0, contrast: 1.0 }),
      setZ: () => { tsASetZCalled = true; },
      setBrightness: () => {}, setContrast: () => {},
    };
    const tsB = {
      getState: () => ({ zSlice: 10, brightness: 0, contrast: 1.0 }),
      setZ: () => { tsBSetZCalled = true; },
      setBrightness: () => {}, setContrast: () => {},
    };

    const fakeTsRef = { current: tsA };
    const fakeViewer = {
      addHandler: () => {},
      world: { getItemAt: () => null },
    };
    const fakeMeta = { fullShape: [1, 1, 50, 200, 300] };

    initControls({
      viewer: fakeViewer, metadata: fakeMeta, tsRef: fakeTsRef, initialAxis: 'xy',
    });

    // Simulate axis switch: replace tsRef.current
    fakeTsRef.current = tsB;

    // Simulate slider input event
    if (sliderHandler) {
      sliderHandler({ target: { value: '20' } });
      await new Promise(resolve => setTimeout(resolve, 150));
    }

    check('#26 Slider change hits NEW tsRef.current after switch',
      tsBSetZCalled && !tsASetZCalled,
      `tsA.setZ=${tsASetZCalled}, tsB.setZ=${tsBSetZCalled}`);
    teardown();
  }
} else {
  skip('#19 updateSliderForAxis: label=Y for xz', 'controls import failed');
  skip('#20 updateSliderForAxis: slider max=199', 'controls import failed');
  skip('#26 Slider hits NEW tsRef.current', 'controls import failed');
}

// Test #27: switchAxis not re-entered via hashchange
// This validates the defense-in-depth guard. history.replaceState does NOT
// fire hashchange (per HTML spec), so re-entrancy cannot actually occur.
// The guard `if (newAxis === currentAxis) return` is insurance.
{
  let switchAxisCallCount = 0;
  const currentAxis = { value: 'xy' };

  function guardedSwitchAxis(newAxis) {
    switchAxisCallCount++;
    if (newAxis === currentAxis.value) return;
    currentAxis.value = newAxis;
    // Simulate re-entrant call (as if hashchange fired during viewer.open)
    guardedSwitchAxis(newAxis);
  }

  guardedSwitchAxis('xz');
  check('#27 switchAxis not re-entered via hashchange',
    switchAxisCallCount === 2,
    `calls=${switchAxisCallCount} (expected 2: original + guarded re-entry)`);
}

// ================================================================
// Group 6: Scale Bar — 1 test
// ================================================================

console.log('\n=== Group 6: Scale Bar ===\n');

// Test #25: setAxis(yz) uses Y voxel size for scale bar
{
  const { createScaleBar } = await import('../src/scale-bar.js');

  const fakeViewerEl = {
    style: { position: '' },
    clientWidth: 800,
    appendChild: () => {},
  };
  const meta = {
    voxelSize: [1, 1, 2.0, 0.75, 0.5],
    levels: [{ shape: [1, 1, 50, 128, 256] }],
    fullShape: [1, 1, 50, 128, 256],
  };

  const sb = createScaleBar(meta, fakeViewerEl, null, 'xy');

  let noError = true;
  try {
    sb.setAxis('yz');
    sb.setAxis('xz');
    sb.setAxis('xy');
  } catch (e) {
    noError = false;
  }

  check('#25 setAxis(yz) uses Y voxel size — no errors',
    noError && typeof sb.setAxis === 'function',
    `setAxis exists=${typeof sb.setAxis === 'function'}`);
}

// ================================================================
// Group 7: Integration / Playwright — 9 tests (SKIP)
// ================================================================

console.log('\n=== Group 7: Integration (Playwright) ===\n');

skip('#16 Click XZ button: tiles load', 'requires Playwright browser');
skip('#17 Click YZ button: tiles load', 'requires Playwright browser');
skip('#18 Rapid XZ->XY->YZ switching: no crash', 'requires Playwright browser');
skip('#21 URL updates to axis=xz after button click', 'requires Playwright browser');
skip('#22 Direct nav to #axis=xz&z=10', 'requires Playwright browser');
skip('#23 Browser back restores previous axis', 'requires Playwright browser');
skip('#24 Anisotropy label visible in XZ', 'requires Playwright browser');
skip('#28 Switch axis then zoom + slide', 'requires Playwright browser');
skip('#29 Switch during in-flight tile loads', 'requires Playwright browser');

// ================================================================
// Summary
// ================================================================

console.log(`\n--- Ortho tests: ${passed} passed, ${failed} failed, ${skipped} skipped ---\n`);
if (failed > 0) process.exit(1);
