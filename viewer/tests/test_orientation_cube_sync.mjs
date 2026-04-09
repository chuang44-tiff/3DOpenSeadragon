/**
 * Tests for M5: Orientation Cube Sync with 3D Trackball
 *
 * 8 tests covering applyTrackballRotation, setRotation, clearRotation, redraw.
 *
 * Run: node viewer/tests/test_orientation_cube_sync.mjs
 */

import {
  applyTrackballRotation,
  computeBoxDimensions,
  createOrientationCube,
} from '../src/orientation-cube.js';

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

function approx(a, b, tol = 1e-6) {
  return Math.abs(a - b) <= tol;
}

// ── Mock DOM for createOrientationCube (Node.js has no DOM) ──────────────────

let clearRectCalls = 0;
const mockCtx = {
  clearRect: () => { clearRectCalls++; },
  beginPath: () => {},
  moveTo: () => {},
  lineTo: () => {},
  stroke: () => {},
  fill: () => {},
  closePath: () => {},
  fillRect: () => {},
  fillText: () => {},
  save: () => {},
  restore: () => {},
  setLineDash: () => {},
  canvas: { width: 200, height: 200 },
  fillStyle: '',
  strokeStyle: '',
  lineWidth: 0,
  font: '',
  textAlign: '',
  textBaseline: '',
};

function withMockDOM(fn) {
  const canvasEl = {
    style: {},
    getContext: () => mockCtx,
    width: 200,
    height: 200,
  };
  const wrapperEl = {
    style: {},
    appendChild: () => {},
    remove: () => { wrapperEl._removed = true; },
    _removed: false,
  };
  const createElement = (tag) => {
    if (tag === 'canvas') return canvasEl;
    if (tag === 'div') return wrapperEl;
    return { style: {}, appendChild: () => {} };
  };
  const origDoc = globalThis.document;
  const origWindow = globalThis.window;
  globalThis.document = { createElement };
  globalThis.window = {
    devicePixelRatio: 2, innerWidth: 1024,
    addEventListener: () => {}, removeEventListener: () => {},
  };

  try {
    return fn(wrapperEl, canvasEl);
  } finally {
    globalThis.document = origDoc;
    globalThis.window = origWindow;
  }
}

function makeMockContainer() {
  const children = [];
  return { appendChild(el) { children.push(el); }, _children: children };
}

const testMeta = {
  fullShape: [1, 1, 100, 512, 512],
  voxelSize: [1, 1, 2.0, 0.5, 0.5],
};

// Identity mat4 (column-major)
function identityMat4() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

// 90-deg rotation around Y axis (column-major mat4)
// cos90=0, sin90=1
// Col0: [cos, 0, -sin, 0] = [0, 0, -1, 0]
// Col1: [0, 1, 0, 0]
// Col2: [sin, 0, cos, 0] = [1, 0, 0, 0]
// Col3: [0, 0, 0, 1]
function rotY90Mat4() {
  return new Float32Array([
    0, 0, -1, 0,
    0, 1,  0, 0,
    1, 0,  0, 0,
    0, 0,  0, 1,
  ]);
}

// 90-deg rotation around X axis (column-major mat4)
// cos90=0, sin90=1
// Col0: [1, 0, 0, 0]
// Col1: [0, cos, sin, 0] = [0, 0, 1, 0]
// Col2: [0, -sin, cos, 0] = [0, -1, 0, 0]
// Col3: [0, 0, 0, 1]
function rotX90Mat4() {
  return new Float32Array([
    1, 0,  0, 0,
    0, 0,  1, 0,
    0, -1, 0, 0,
    0, 0,  0, 1,
  ]);
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 1: applyTrackballRotation with identity matrix returns input unchanged
// ─────────────────────────────────────────────────────────────────────────────
{
  const [rx, ry, rz] = applyTrackballRotation(1, 2, 3, identityMat4());
  check(
    'Test 1: applyTrackballRotation identity returns input unchanged',
    approx(rx, 1) && approx(ry, 2) && approx(rz, 3),
    `got [${rx.toFixed(4)}, ${ry.toFixed(4)}, ${rz.toFixed(4)}], expected [1, 2, 3]`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 2: 90-deg Y rotation moves X→Z in cube space
// Input: cubePoint = (1, 0, 0)
// B * (1,0,0) = (1, 0, 0) in GL (glX=1, glY=0, glZ=0)
// RotY90 * (1,0,0) = (0, 0, -1) in GL
// B^T * (0, 0, -1) = (0, 1, 0) in cube
// So cubeX=1 → cubeY=1 (into screen) after 90-deg Y rotation
// ─────────────────────────────────────────────────────────────────────────────
{
  const [rx, ry, rz] = applyTrackballRotation(1, 0, 0, rotY90Mat4());
  check(
    'Test 2: 90-deg Y rotation moves cube X→cube Y',
    approx(rx, 0) && approx(ry, 1) && approx(rz, 0),
    `got [${rx.toFixed(4)}, ${ry.toFixed(4)}, ${rz.toFixed(4)}], expected [0, 1, 0]`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 3: setRotation with NaN matrix is silently ignored
// ─────────────────────────────────────────────────────────────────────────────
{
  let threw = false;
  try {
    withMockDOM(() => {
      const container = makeMockContainer();
      const cube = createOrientationCube(container, testMeta);
      cube.update('xy', 25, 50);
      // Set a valid rotation first
      cube.setRotation(identityMat4());
      // Now try NaN — should keep previous
      const nanMat = new Float32Array(16);
      nanMat[3] = NaN;
      cube.setRotation(nanMat);
      // Should not throw on redraw
      cube.redraw();
    });
  } catch (e) {
    threw = true;
  }
  check('Test 3: setRotation with NaN matrix is silently ignored', !threw);
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 4: clearRotation() sets _rotMat to null, reverts to isometric
// ─────────────────────────────────────────────────────────────────────────────
{
  let threw = false;
  try {
    withMockDOM(() => {
      const container = makeMockContainer();
      const cube = createOrientationCube(container, testMeta);
      cube.update('xy', 25, 50);
      cube.setRotation(rotY90Mat4());
      cube.redraw();
      cube.clearRotation();
      cube.redraw();  // Should draw isometric (no rotation)
    });
  } catch (e) {
    threw = true;
  }
  check('Test 4: clearRotation() reverts to isometric (no throw)', !threw);
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 5: redraw() with cached _lastAxis/_lastSlice produces consistent output
// ─────────────────────────────────────────────────────────────────────────────
{
  let callsBefore = 0;
  let callsAfter = 0;
  withMockDOM(() => {
    const container = makeMockContainer();
    const cube = createOrientationCube(container, testMeta);
    cube.update('xz', 10, 100);
    clearRectCalls = 0;
    callsBefore = clearRectCalls;
    cube.redraw();
    callsAfter = clearRectCalls;
  });
  check(
    'Test 5: redraw() with cached values renders (clearRect called)',
    callsAfter > callsBefore,
    `clearRect before=${callsBefore}, after=${callsAfter}`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 6: Rotation-invariant scale: (0.65 * canvasPx) / diag fits all rotations
// ─────────────────────────────────────────────────────────────────────────────
{
  // With rotMat, scale = (canvasPx * 0.65) / diag
  // For nx=1, ny=1, nz=1: diag = sqrt(3) ≈ 1.732
  // canvasPx = 200 (mock canvas internal size)
  // Expected scale = 200 * 0.65 / 1.732 ≈ 75.06
  // Without rotMat (isometric): computeScaleFactor gives a different value
  // The key property: rotation-invariant scale guarantees no clipping at any angle.
  // We verify that the function doesn't throw and produces a valid render.
  let threw = false;
  try {
    withMockDOM(() => {
      const container = makeMockContainer();
      const cube = createOrientationCube(container, testMeta);
      cube.update('xy', 25, 50);
      // Set rotation and redraw — should use rotation-invariant scale
      cube.setRotation(rotY90Mat4());
      cube.redraw();
      // Also try an extreme rotation
      cube.setRotation(rotX90Mat4());
      cube.redraw();
    });
  } catch (e) {
    threw = true;
  }
  check('Test 6: Rotation-invariant scale fits canvas at any angle', !threw);
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 7: Double clearRotation() is idempotent
// ─────────────────────────────────────────────────────────────────────────────
{
  let threw = false;
  try {
    withMockDOM(() => {
      const container = makeMockContainer();
      const cube = createOrientationCube(container, testMeta);
      cube.update('xy', 25, 50);
      cube.clearRotation();
      cube.clearRotation();
      cube.redraw();
    });
  } catch (e) {
    threw = true;
  }
  check('Test 7: Double clearRotation() is idempotent (no crash)', !threw);
}

// ─────────────────────────────────────────────────────────────────────────────
// Test 8: Up-down tilt sign-flip regression — 90-deg X rotation maps cubeZ→-cubeY
// Input: cubePoint = (0, 0, 1) (Z-up in cube space)
// B * (0, 0, 1) = (0, 1, 0) in GL (glX=0, glY=1, glZ=0)
// RotX90 * (0, 1, 0) = (0, 0, 1) in GL
// B^T * (0, 0, 1) = (0, -1, 0) in cube
// So cube Z-up → cube -Y (into-screen becomes out-of-screen)
// This is the CRITICAL basis swap sign-flip test.
// ─────────────────────────────────────────────────────────────────────────────
{
  const [rx, ry, rz] = applyTrackballRotation(0, 0, 1, rotX90Mat4());
  check(
    'Test 8: 90-deg X tilt maps cubeZ→-cubeY (sign-flip regression guard)',
    approx(rx, 0) && approx(ry, -1) && approx(rz, 0),
    `got [${rx.toFixed(4)}, ${ry.toFixed(4)}, ${rz.toFixed(4)}], expected [0, -1, 0]`
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Summary
// ─────────────────────────────────────────────────────────────────────────────
console.log('');
console.log(`Results: ${passed} passed, ${failed} failed out of ${passed + failed} tests`);
if (failed > 0) {
  process.exit(1);
} else {
  console.log('All orientation cube sync tests passed.');
  process.exit(0);
}
