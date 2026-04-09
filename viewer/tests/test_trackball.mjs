/**
 * test_trackball.mjs — 10 tests for trackball.js (turntable model)
 *
 * Run: node viewer/tests/test_trackball.mjs
 */

import { quat, mat4, vec3 } from '../node_modules/gl-matrix/esm/index.js';
import { createTrackball } from '../src/3d/trackball.js';

let passed = 0;
let failed = 0;

function assert(condition, msg) {
  if (condition) {
    passed++;
    console.log(`  [PASS] ${msg}`);
  } else {
    failed++;
    console.log(`  [FAIL] ${msg}`);
  }
}

function approx(a, b, eps = 1e-4) {
  return Math.abs(a - b) < eps;
}

function vecApprox(a, b, eps = 1e-4) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!approx(a[i], b[i], eps)) return false;
  }
  return true;
}

function mat4Determinant(m) {
  return mat4.determinant(m);
}

console.log('=== trackball.js tests (turntable) ===\n');

// ── Test 1: Horizontal drag → Y-axis rotation, determinant ~1.0 ──
{
  console.log('Test 1: Horizontal drag → Y-axis rotation, determinant ~1.0');
  const tb = createTrackball(320, 320);
  tb.beginRotate(160, 160);  // center
  tb.rotate(220, 160);         // drag right (horizontal)
  tb.endRotate();
  const m = tb.getRotationMatrix();
  const det = mat4Determinant(m);
  // Y-axis rotation: m[0] (cos), m[8] (sin) should change, m[5] stays ~1
  assert(approx(det, 1.0, 0.01) && approx(m[5], 1.0, 0.1),
    `horizontal drag → Y-rotation, det=${det.toFixed(6)}, m[5]=${m[5].toFixed(4)}`);
}

// ── Test 2: Click-without-move → no change ──
{
  console.log('Test 2: Click-without-move → no change');
  const tb = createTrackball(320, 320);
  const before = tb.getRotationMatrix();
  tb.beginRotate(160, 160);
  tb.rotate(160, 160);  // same point
  tb.endRotate();
  const after = tb.getRotationMatrix();
  assert(vecApprox(Array.from(before), Array.from(after)),
    'click without move → no change in rotation matrix');
}

// ── Test 3: Determinant stability after 200 random drags ──
{
  console.log('Test 3: Determinant stability after 200 random drags');
  const tb = createTrackball(320, 320);
  let stable = true;
  for (let i = 0; i < 200; i++) {
    const x1 = Math.random() * 320;
    const y1 = Math.random() * 320;
    const x2 = Math.random() * 320;
    const y2 = Math.random() * 320;
    tb.beginRotate(x1, y1);
    tb.rotate(x2, y2);
    tb.endRotate();
    const det = mat4Determinant(tb.getRotationMatrix());
    if (!approx(det, 1.0, 0.01)) {
      stable = false;
      break;
    }
  }
  assert(stable, 'determinant stays ~1.0 after 200 random drags');
}

// ── Test 4: Scroll out → zoom decreases ──
{
  console.log('Test 4: Scroll out → zoom decreases');
  const tb = createTrackball(320, 320);
  const before = tb.getZoom();
  tb.zoom(100);  // positive delta = zoom out
  const after = tb.getZoom();
  assert(after < before,
    `scroll out: before=${before.toFixed(4)}, after=${after.toFixed(4)}`);
}

// ── Test 5: Extreme zoom → clamps ──
{
  console.log('Test 5: Extreme zoom → clamps');
  const tb = createTrackball(320, 320);
  // Zoom way in
  for (let i = 0; i < 10000; i++) tb.zoom(-100);
  const zoomIn = tb.getZoom();
  assert(zoomIn <= 10.0, `extreme zoom in clamped to <=10.0, got ${zoomIn.toFixed(4)}`);

  // Zoom way out
  for (let i = 0; i < 20000; i++) tb.zoom(100);
  const zoomOut = tb.getZoom();
  assert(zoomOut >= 0.1, `extreme zoom out clamped to >=0.1, got ${zoomOut.toFixed(4)}`);
}

// ── Test 6: Pan drag → accumulates, zoom-relative ──
{
  console.log('Test 6: Pan drag → accumulates, zoom-relative');
  const tb = createTrackball(320, 320);
  tb.beginPan(160, 160);
  tb.pan(200, 160);  // drag right 40px
  tb.endPan();
  const p1 = tb.getPan();

  tb.beginPan(160, 160);
  tb.pan(200, 160);  // drag right again
  tb.endPan();
  const p2 = tb.getPan();

  assert(p2[0] > p1[0] && p1[0] > 0,
    `pan accumulates: p1=[${p1.map(x=>x.toFixed(4))}], p2=[${p2.map(x=>x.toFixed(4))}]`);
}

// ── Test 7: Pan clamp → extreme drag clamped ──
{
  console.log('Test 7: Pan clamp → extreme drag clamped');
  const tb = createTrackball(320, 320);
  tb.beginPan(160, 160);
  tb.pan(100000, -100000);  // extreme drag
  tb.endPan();
  const p = tb.getPan();
  assert(Math.abs(p[0]) <= 3.0 && Math.abs(p[1]) <= 3.0,
    `pan clamped to [-3,3], got [${p.map(x=>x.toFixed(4))}]`);
}

// ── Test 8: reset + setOrientation ──
{
  console.log('Test 8: reset + setOrientation');
  const tb = createTrackball(320, 320);

  // Apply some rotation
  tb.beginRotate(160, 160);
  tb.rotate(200, 200);
  tb.endRotate();
  tb.zoom(-200);
  tb.beginPan(100, 100);
  tb.pan(200, 200);
  tb.endPan();

  // Reset
  tb.reset();
  const m = tb.getRotationMatrix();
  const identity = mat4.create();
  assert(vecApprox(Array.from(m), Array.from(identity)),
    'reset → identity rotation');

  assert(approx(tb.getZoom(), 1.0),
    `reset → zoom=1.0, got ${tb.getZoom().toFixed(4)}`);

  const p = tb.getPan();
  assert(approx(p[0], 0) && approx(p[1], 0),
    `reset → pan=[0,0], got [${p.map(x=>x.toFixed(4))}]`);

  // setOrientation
  const q90y = quat.create();
  quat.rotateY(q90y, q90y, Math.PI / 2);
  tb.setOrientation(q90y);
  const mAfter = tb.getRotationMatrix();
  // After 90° Y rotation: m[0]≈0 (cos90), m[8]≈-1 or m[2]≈1
  const det = mat4Determinant(mAfter);
  assert(approx(det, 1.0, 0.01) && !approx(mAfter[0], 1.0, 0.1),
    `setOrientation(90°Y) applied, det=${det.toFixed(4)}, m[0]=${mAfter[0].toFixed(4)}`);
}

// ── Test 9: NaN poisoning → no state corruption ──
{
  console.log('Test 9: NaN poisoning → no state corruption');
  const tb = createTrackball(320, 320);
  const before = tb.getRotationMatrix();

  // Feed NaN to every public method that accepts numeric input
  tb.beginRotate(NaN, 100);
  tb.rotate(NaN, 100);
  tb.endRotate();
  tb.zoom(NaN);
  tb.beginPan(NaN, 100);
  tb.pan(NaN, 100);
  tb.endPan();
  tb.setOrientation([NaN, 0, 0, 1]);
  tb.resize(NaN, 320);

  const after = tb.getRotationMatrix();
  const zoomAfter = tb.getZoom();
  const panAfter = tb.getPan();
  const noNaN = Array.from(after).every(Number.isFinite)
    && Number.isFinite(zoomAfter)
    && panAfter.every(Number.isFinite);
  const unchanged = vecApprox(Array.from(before), Array.from(after));
  assert(noNaN && unchanged && approx(zoomAfter, 1.0) && approx(panAfter[0], 0) && approx(panAfter[1], 0),
    `NaN inputs produce no state change and no NaN in outputs`);
}

// ── Test 10: Zoom negative factor guard ──
{
  console.log('Test 10: Zoom negative factor guard (delta=2000)');
  const tb = createTrackball(320, 320);
  // delta=2000 → factor = max(1 - 2000*0.001, 0.01) = max(-1.0, 0.01) = 0.01 → zoom = 1.0 * 0.01 = 0.01 → clamped to 0.1
  tb.zoom(2000);
  const z = tb.getZoom();
  assert(z > 0 && z >= 0.1, `zoom stays positive after huge delta, got ${z.toFixed(6)}`);
}

// ── Summary ──
console.log(`\n=== ${passed}/${passed + failed} tests passed ===`);
if (failed > 0) process.exit(1);
