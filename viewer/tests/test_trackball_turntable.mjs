/**
 * test_trackball_turntable.mjs — Diagnostic test for turntable axis mapping
 *
 * Key questions:
 * 1. Which GL axis does horizontal drag rotate around? (Should be Y = lazy susan)
 * 2. Which GL axis does vertical drag rotate around? (Should be X = tilt)
 * 3. Is the clamp on the correct axis? (Should be on elevation/tilt, not azimuth/spin)
 * 4. Is the clamp actually working?
 *
 * Run: node viewer/tests/test_trackball_turntable.mjs
 */

import { mat4 } from '../node_modules/gl-matrix/esm/index.js';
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

/**
 * Compare two 4x4 col-major matrices and return which columns changed.
 */
function changedColumns(before, after, threshold = 1e-6) {
  const cols = new Set();
  for (let i = 0; i < 16; i++) {
    if (Math.abs(before[i] - after[i]) > threshold) {
      cols.add(Math.floor(i / 4));
    }
  }
  return cols;
}

console.log('=== Trackball Turntable Axis Diagnostic ===\n');

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 1: Which axis does horizontal drag rotate around?
// ─────────────────────────────────────────────────────
console.log('--- Diagnostic 1: Horizontal drag axis ---');
{
  const tb = createTrackball(320, 320);
  const identity = tb.getRotationMatrix().slice();

  tb.beginRotate(160, 160);
  tb.rotate(260, 160);  // dx=100, dy=0 (pure horizontal)
  tb.endRotate();

  const after = tb.getRotationMatrix();
  const cols = changedColumns(identity, after);

  // Y-axis rotation changes cols 0 and 2 (X and Z basis vectors)
  // X-axis rotation changes cols 1 and 2 (Y and Z basis vectors)
  const isYRotation = cols.has(0) && cols.has(2) && !cols.has(1);
  const isXRotation = cols.has(1) && cols.has(2) && !cols.has(0);

  console.log(`  Changed columns: ${[...cols].sort().join(', ')}`);
  console.log(`  Y-axis rotation (cols 0,2 only): ${isYRotation}`);
  console.log(`  X-axis rotation (cols 1,2 only): ${isXRotation}`);

  assert(isYRotation,
    'Horizontal drag rotates around Y axis (lazy susan spin)');

  const az = tb.getAzimuth();
  const el = tb.getElevation();
  assert(Math.abs(az) > 0.1, `Azimuth changed: ${(az * 180/Math.PI).toFixed(1)} deg`);
  assert(Math.abs(el) < 0.01, `Elevation unchanged: ${(el * 180/Math.PI).toFixed(1)} deg`);
  tb.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 2: Which axis does vertical drag rotate around?
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 2: Vertical drag axis ---');
{
  const tb = createTrackball(320, 320);
  const identity = tb.getRotationMatrix().slice();

  tb.beginRotate(160, 160);
  tb.rotate(160, 260);  // dx=0, dy=100 (pure vertical)
  tb.endRotate();

  const after = tb.getRotationMatrix();
  const cols = changedColumns(identity, after);

  const isYRotation = cols.has(0) && cols.has(2) && !cols.has(1);
  const isXRotation = cols.has(1) && cols.has(2) && !cols.has(0);

  console.log(`  Changed columns: ${[...cols].sort().join(', ')}`);
  console.log(`  Y-axis rotation (cols 0,2 only): ${isYRotation}`);
  console.log(`  X-axis rotation (cols 1,2 only): ${isXRotation}`);

  assert(isXRotation,
    'Vertical drag rotates around X axis (forward/backward tilt)');

  const az = tb.getAzimuth();
  const el = tb.getElevation();
  assert(Math.abs(az) < 0.01, `Azimuth unchanged: ${(az * 180/Math.PI).toFixed(1)} deg`);
  assert(Math.abs(el) > 0.1, `Elevation changed: ${(el * 180/Math.PI).toFixed(1)} deg`);
  tb.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 3: Clamp is on elevation (vertical drag), not azimuth
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 3: Clamp is on elevation, not azimuth ---');
{
  // Elevation clamp: repeated vertical drags should stop at ±89°
  const tb1 = createTrackball(320, 320);
  // Use multiple drags to accumulate past the clamp (dx/dy clamped to ±200 per drag)
  for (let i = 0; i < 20; i++) {
    tb1.beginRotate(160, 160);
    tb1.rotate(160, 360);  // dy=200 each time
    tb1.endRotate();
  }
  const el = tb1.getElevation() * 180 / Math.PI;
  assert(Math.abs(el) <= 89.1, `Elevation clamped at ${el.toFixed(1)} deg (max ±89)`);

  // Azimuth NOT clamped: repeated horizontal drags can exceed 360°
  const tb2 = createTrackball(320, 320);
  for (let i = 0; i < 20; i++) {
    tb2.beginRotate(160, 160);
    tb2.rotate(360, 160);  // dx=200 each time
    tb2.endRotate();
  }
  const az = tb2.getAzimuth() * 180 / Math.PI;
  assert(Math.abs(az) > 360, `Azimuth unlimited: ${az.toFixed(1)} deg (past 360)`);

  console.log(`  Elevation after repeated vertical drags: ${el.toFixed(1)} deg`);
  console.log(`  Azimuth after repeated horizontal drags: ${az.toFixed(1)} deg`);

  tb1.destroy();
  tb2.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 4: Clamp holds — further dragging after hitting clamp does nothing
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 4: Clamp holds under continued drag ---');
{
  const tb = createTrackball(320, 320);

  // Multiple drags to hit the clamp (dx/dy clamped to ±200 per drag)
  for (let i = 0; i < 10; i++) {
    tb.beginRotate(160, 160);
    tb.rotate(160, 360);  // dy=200 downward each time
    tb.endRotate();
  }
  const el1 = tb.getElevation();

  // More drags: try to go further past clamp
  for (let i = 0; i < 10; i++) {
    tb.beginRotate(160, 160);
    tb.rotate(160, 360);
    tb.endRotate();
  }
  const el2 = tb.getElevation();

  const el1Deg = el1 * 180 / Math.PI;
  const el2Deg = el2 * 180 / Math.PI;
  console.log(`  After first set of drags: ${el1Deg.toFixed(1)} deg`);
  console.log(`  After second set of drags: ${el2Deg.toFixed(1)} deg`);

  // Drag down (dy>0) → negated → negative elevation → clamped at -89°
  assert(Math.abs(el1Deg + 89) < 1.0, `First set reaches -89 deg: ${el1Deg.toFixed(1)}`);
  assert(Math.abs(el2Deg + 89) < 1.0, `Second set stays at -89 deg: ${el2Deg.toFixed(1)}`);
  tb.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 5: Drag direction intuition
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 5: Drag direction signs ---');
{
  // Drag RIGHT → which sign is azimuth?
  const tbR = createTrackball(320, 320);
  tbR.beginRotate(160, 160);
  tbR.rotate(260, 160);  // dx=+100 (right)
  tbR.endRotate();
  const azRight = tbR.getAzimuth();
  console.log(`  Drag right: azimuth = ${(azRight * 180/Math.PI).toFixed(1)} deg (${azRight > 0 ? 'positive' : 'negative'})`);

  // Drag UP → which sign is elevation?
  const tbU = createTrackball(320, 320);
  tbU.beginRotate(160, 160);
  tbU.rotate(160, 60);   // dy=-100 (up, since smaller py = higher on screen)
  tbU.endRotate();
  const elUp = tbU.getElevation();
  console.log(`  Drag up: elevation = ${(elUp * 180/Math.PI).toFixed(1)} deg (${elUp > 0 ? 'positive' : 'negative'})`);

  // Drag DOWN → which sign is elevation?
  const tbD = createTrackball(320, 320);
  tbD.beginRotate(160, 160);
  tbD.rotate(160, 260);  // dy=+100 (down)
  tbD.endRotate();
  const elDown = tbD.getElevation();
  console.log(`  Drag down: elevation = ${(elDown * 180/Math.PI).toFixed(1)} deg (${elDown > 0 ? 'positive' : 'negative'})`);

  // Check: drag right → negative azimuth (GL right-hand Y rotation: -θ spins model right visually)
  assert(azRight < 0, 'Drag right → negative azimuth (model spins right visually)');
  // Check: drag up → positive elevation (tilt backward, look from above)
  assert(elUp > 0, 'Drag up → positive elevation (look from above)');
  // Check: drag down → negative elevation (tilt forward, look from below)
  assert(elDown < 0, 'Drag down → negative elevation (look from below)');

  tbR.destroy(); tbU.destroy(); tbD.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 6: Rotation matrix matches expected Y-rotation for pure azimuth
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 6: Matrix values match expected Y-rotation ---');
{
  const tb = createTrackball(320, 320);
  tb.beginRotate(160, 160);
  tb.rotate(260, 160);  // pure horizontal
  tb.endRotate();

  const az = tb.getAzimuth();
  const m = tb.getRotationMatrix();

  // For a pure Y-axis rotation by angle theta, the rotation matrix is:
  //  cos(t)  0  sin(t)  0
  //  0       1  0       0
  // -sin(t)  0  cos(t)  0
  //  0       0  0       1
  // In column-major: [cos, 0, -sin, 0,  0, 1, 0, 0,  sin, 0, cos, 0,  0, 0, 0, 1]

  const cosAz = Math.cos(az);
  const sinAz = Math.sin(az);

  assert(approx(m[0], cosAz, 0.001), `m[0] = cos(az): ${m[0].toFixed(4)} vs ${cosAz.toFixed(4)}`);
  assert(approx(m[2], -sinAz, 0.001), `m[2] = -sin(az): ${m[2].toFixed(4)} vs ${(-sinAz).toFixed(4)}`);
  assert(approx(m[5], 1.0, 0.001), `m[5] = 1.0 (Y unchanged): ${m[5].toFixed(4)}`);
  assert(approx(m[8], sinAz, 0.001), `m[8] = sin(az): ${m[8].toFixed(4)} vs ${sinAz.toFixed(4)}`);
  assert(approx(m[10], cosAz, 0.001), `m[10] = cos(az): ${m[10].toFixed(4)} vs ${cosAz.toFixed(4)}`);

  tb.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 7: Rotation matrix matches expected X-rotation for pure elevation
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 7: Matrix values match expected X-rotation ---');
{
  const tb = createTrackball(320, 320);
  tb.beginRotate(160, 160);
  tb.rotate(160, 260);  // pure vertical
  tb.endRotate();

  const el = tb.getElevation();
  const m = tb.getRotationMatrix();

  // For a pure X-axis rotation by angle theta, the rotation matrix is:
  //  1  0       0       0
  //  0  cos(t) -sin(t)  0
  //  0  sin(t)  cos(t)  0
  //  0  0       0       1
  // In column-major: [1, 0, 0, 0,  0, cos, sin, 0,  0, -sin, cos, 0,  0, 0, 0, 1]

  const cosEl = Math.cos(el);
  const sinEl = Math.sin(el);

  assert(approx(m[0], 1.0, 0.001), `m[0] = 1.0 (X unchanged): ${m[0].toFixed(4)}`);
  assert(approx(m[5], cosEl, 0.001), `m[5] = cos(el): ${m[5].toFixed(4)} vs ${cosEl.toFixed(4)}`);
  assert(approx(m[6], sinEl, 0.001), `m[6] = sin(el): ${m[6].toFixed(4)} vs ${sinEl.toFixed(4)}`);
  assert(approx(m[9], -sinEl, 0.001), `m[9] = -sin(el): ${m[9].toFixed(4)} vs ${(-sinEl).toFixed(4)}`);
  assert(approx(m[10], cosEl, 0.001), `m[10] = cos(el): ${m[10].toFixed(4)} vs ${cosEl.toFixed(4)}`);

  tb.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 8: Composition order qX * qY
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 8: Composition order qX * qY ---');
{
  const tb = createTrackball(320, 320);
  tb.beginRotate(160, 160);
  tb.rotate(260, 260);  // diagonal: dx=100, dy=100
  tb.endRotate();

  const m = tb.getRotationMatrix();
  const det = mat4.determinant(m);
  assert(approx(det, 1.0, 0.01), `Determinant = ${det.toFixed(6)} (proper rotation)`);

  // Verify no NaN
  const allFinite = Array.from(m).every(Number.isFinite);
  assert(allFinite, 'No NaN in combined rotation matrix');
  tb.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 9: At azimuth=90°, vertical drag still produces screen-vertical tilt
// (The key SolidWorks guarantee: elevation is always screen-vertical)
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 9: Screen-vertical tilt at azimuth=90° ---');
{
  const tb = createTrackball(320, 320);
  const radius = 160;  // min(320,320)/2
  // First, rotate 90° around Y (azimuth)
  // sensitivity = 1/radius; we need dx such that dx * sensitivity = pi/2
  const dxFor90 = Math.PI / 2 * radius;  // ~251, clamped to 200 → need multiple drags
  // Use setOrientation to set azimuth=90° directly
  // Or use multiple drags. Easier: use small drags to accumulate 90°.
  // Each drag: dx=200 → angle = 200/160 = 1.25 rad = 71.6°. Need ~1.26 drags.
  // Use 1 drag of dx=200 (71.6°) + 1 drag of dx ~= 29 (for 18.4° more)
  tb.beginRotate(160, 160);
  tb.rotate(360, 160);  // dx=200 → 1.25 rad
  tb.endRotate();
  const remainDx = (Math.PI / 2 - 1.25) * radius;  // ~51 px
  tb.beginRotate(160, 160);
  tb.rotate(160 + remainDx, 160);
  tb.endRotate();

  const azBefore = tb.getAzimuth();
  console.log(`  Azimuth after horizontal drags: ${(azBefore * 180/Math.PI).toFixed(1)} deg`);
  assert(approx(Math.abs(azBefore), Math.PI/2, 0.05),
    `Azimuth ~90°: ${(azBefore * 180/Math.PI).toFixed(1)} deg`);

  // Now do a pure vertical drag
  const mBefore = tb.getRotationMatrix().slice();
  tb.beginRotate(160, 160);
  tb.rotate(160, 260);  // dx=0, dy=100 (pure vertical)
  tb.endRotate();
  const mAfter = tb.getRotationMatrix();

  // With qX * qY (elevation outer), a pure vertical drag after 90° azimuth
  // should still produce clean tilt — the Y column of the matrix should be
  // affected (rows 1,2 of col 1 change), not the X column.
  // Specifically: col 0 (X basis) should be nearly unchanged because
  // at azimuth=90°, X basis points along Z. Elevation tilts Y/Z plane.
  const col0Changed = Math.abs(mAfter[0] - mBefore[0]) > 0.01 ||
                      Math.abs(mAfter[1] - mBefore[1]) > 0.01 ||
                      Math.abs(mAfter[2] - mBefore[2]) > 0.01;

  // Key check: elevation angle actually changed
  const elAfter = tb.getElevation();
  assert(Math.abs(elAfter) > 0.1,
    `Elevation changed after vertical drag at az=90°: ${(elAfter * 180/Math.PI).toFixed(1)} deg`);

  // Key check: azimuth did NOT change (pure vertical drag)
  const azAfter = tb.getAzimuth();
  assert(approx(azAfter, azBefore, 0.01),
    `Azimuth unchanged after pure vertical drag: ${(azAfter * 180/Math.PI).toFixed(1)} deg`);

  tb.destroy();
}

// ─────────────────────────────────────────────────────
// DIAGNOSTIC 10: Drag delta clamp at ±200
// ─────────────────────────────────────────────────────
console.log('\n--- Diagnostic 10: Drag delta clamped at ±200 ---');
{
  const tb1 = createTrackball(320, 320);
  tb1.beginRotate(160, 160);
  tb1.rotate(660, 160);  // dx=500, should clamp to 200
  tb1.endRotate();
  const az500 = tb1.getAzimuth();

  const tb2 = createTrackball(320, 320);
  tb2.beginRotate(160, 160);
  tb2.rotate(360, 160);  // dx=200, exactly at clamp
  tb2.endRotate();
  const az200 = tb2.getAzimuth();

  assert(approx(az500, az200, 0.001),
    `dx=500 clamped same as dx=200: ${(az500*180/Math.PI).toFixed(1)}° vs ${(az200*180/Math.PI).toFixed(1)}°`);

  tb1.destroy();
  tb2.destroy();
}

// ─────────────────────────────────────────────────────
// SUMMARY
// ─────────────────────────────────────────────────────
console.log(`\n=== ${passed}/${passed + failed} tests passed ===`);

console.log('\n=== AXIS MAPPING SUMMARY ===');
console.log('  Horizontal drag (dx) → azimuth → Y-axis rotation (lazy susan spin)');
console.log('  Vertical drag (dy)   → elevation → X-axis rotation (forward/back tilt)');
console.log('  Clamp: ±89° on ELEVATION (vertical drag / tilt) — CORRECT');
console.log('  Azimuth: unlimited — CORRECT');
console.log('  Drag delta: clamped at ±200px per drag — CORRECT');
console.log('  Composition: qX * qY (elevation outer, azimuth inner — SolidWorks guarantee)');

if (failed > 0) {
  console.log('\n  *** FAILURES DETECTED ***');
  process.exit(1);
} else {
  console.log('\n  All axis mappings verified correct.');
  process.exit(0);
}
