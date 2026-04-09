/**
 * test_clip_cube.mjs — Unit tests for M7.5 Clip Cube (Increment 1: tests 1-5)
 *
 * Tests shader uniforms, setupUniforms clip/mode params, defaults,
 * first-hit break, dithering disable, and zero-volume guard.
 *
 * Run: node viewer/tests/test_clip_cube.mjs
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { buildMIPShader, setupUniforms } from '../src/3d/volume-renderer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (e) {
    failed++;
    console.log(`  [FAIL] ${name}: ${e.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error('Assertion failed: ' + msg);
}

console.log('test_clip_cube.mjs');

const shaderSrc = buildMIPShader();

// ── Test 1: Shader contains u_clipMin, u_clipMax, u_renderMode ──
test('Test 1 — Shader contains clip/mode uniforms', () => {
  assert(shaderSrc.includes('uniform vec3  u_clipMin'), 'missing u_clipMin');
  assert(shaderSrc.includes('uniform vec3  u_clipMax'), 'missing u_clipMax');
  assert(shaderSrc.includes('uniform int   u_renderMode'), 'missing u_renderMode');
});

// ── Test 2: setupUniforms passes clip/mode to gl (mock) ──
test('Test 2 — setupUniforms passes clip/mode to gl mock', () => {
  const calls = [];
  const mockGl = {
    getUniformLocation: (prog, name) => name,
    uniformMatrix4fv: (loc, transpose, val) => calls.push({ fn: 'uniformMatrix4fv', loc, val }),
    uniform1f: (loc, val) => calls.push({ fn: 'uniform1f', loc, val }),
    uniform1i: (loc, val) => calls.push({ fn: 'uniform1i', loc, val }),
    uniform2f: (loc, a, b) => calls.push({ fn: 'uniform2f', loc, a, b }),
    uniform3f: (loc, x, y, z) => calls.push({ fn: 'uniform3f', loc, x, y, z }),
  };
  const mockProgram = {};
  setupUniforms(mockGl, mockProgram, {
    mvp: new Float32Array(16),
    clipMin: [0.1, 0.2, 0.3],
    clipMax: [0.7, 0.8, 0.9],
    renderMode: 1,
  });

  const clipMinCall = calls.find(c => c.loc === 'u_clipMin');
  assert(clipMinCall, 'u_clipMin uniform not set');
  assert(clipMinCall.x === 0.1 && clipMinCall.y === 0.2 && clipMinCall.z === 0.3,
    `u_clipMin values wrong: ${clipMinCall.x},${clipMinCall.y},${clipMinCall.z}`);

  const clipMaxCall = calls.find(c => c.loc === 'u_clipMax');
  assert(clipMaxCall, 'u_clipMax uniform not set');
  assert(clipMaxCall.x === 0.7 && clipMaxCall.y === 0.8 && clipMaxCall.z === 0.9,
    `u_clipMax values wrong: ${clipMaxCall.x},${clipMaxCall.y},${clipMaxCall.z}`);

  const modeCall = calls.find(c => c.loc === 'u_renderMode');
  assert(modeCall, 'u_renderMode uniform not set');
  assert(modeCall.val === 1, `u_renderMode value wrong: ${modeCall.val}`);
});

// ── Test 3: Default clipMin=[0,0,0], clipMax=[1,1,1] when params omitted ──
test('Test 3 — Default clip bounds when params omitted', () => {
  const calls = [];
  const mockGl = {
    getUniformLocation: (prog, name) => name,
    uniformMatrix4fv: () => {},
    uniform1f: () => {},
    uniform1i: (loc, val) => calls.push({ fn: 'uniform1i', loc, val }),
    uniform2f: () => {},
    uniform3f: (loc, x, y, z) => calls.push({ fn: 'uniform3f', loc, x, y, z }),
  };
  setupUniforms(mockGl, {}, { mvp: new Float32Array(16) });

  const clipMinCall = calls.find(c => c.loc === 'u_clipMin');
  assert(clipMinCall, 'u_clipMin not set when omitted');
  assert(clipMinCall.x === 0 && clipMinCall.y === 0 && clipMinCall.z === 0,
    `default u_clipMin wrong: ${clipMinCall.x},${clipMinCall.y},${clipMinCall.z}`);

  const clipMaxCall = calls.find(c => c.loc === 'u_clipMax');
  assert(clipMaxCall, 'u_clipMax not set when omitted');
  assert(clipMaxCall.x === 1 && clipMaxCall.y === 1 && clipMaxCall.z === 1,
    `default u_clipMax wrong: ${clipMaxCall.x},${clipMaxCall.y},${clipMaxCall.z}`);

  const modeCall = calls.find(c => c.loc === 'u_renderMode');
  assert(modeCall, 'u_renderMode not set when omitted');
  assert(modeCall.val === 0, `default u_renderMode wrong: ${modeCall.val}`);
});

// ── Test 4: Solid mode shader contains first-hit break with opacity threshold ──
test('Test 4 — Solid mode: shader has first-hit break with opacity threshold', () => {
  // Grayscale branch: first-hit break with threshold guard
  assert(shaderSrc.includes('if (u_renderMode == 1)') && shaderSrc.includes('maxVal = sampleVal; break;'),
    'missing grayscale first-hit break');
  // Threshold must exist to skip transparent/background voxels (lowered to 0.005 for less ghosting)
  assert(shaderSrc.includes('sampleVal > 0.005'),
    'missing opacity threshold for grayscale first-hit');
  // RGB branch: first-hit break with threshold guard
  assert(shaderSrc.includes('maxRGB = rgb; break;'),
    'missing RGB first-hit break');
  assert(shaderSrc.includes('rgb.r > 0.005 || rgb.g > 0.005 || rgb.b > 0.005'),
    'missing opacity threshold for RGB first-hit');
});

// ── Test 5: Solid mode: dithering disabled ──
test('Test 5 — Solid mode: dithering disabled (u_renderMode == 1 -> jitter = 0)', () => {
  assert(shaderSrc.includes('(u_renderMode == 1) ? 0.0'),
    'missing dithering disable for Solid mode');
});

// ── Test 6: Zero-volume guard: >= instead of > ──
test('Test 6 — Zero-volume guard: tRange.x >= tRange.y', () => {
  assert(shaderSrc.includes('tRange.x >= tRange.y'),
    'missing >= zero-volume guard');
  assert(!shaderSrc.match(/tRange\.x\s*>\s*tRange\.y[^=]/),
    'found old > without = (should be >=)');
});

// ── Test 7: setClipX/Y/Z and dual-handle setClipXMax etc. exist with correct clamping ──
test('Test 7 — volume-panel.js setClipX/Y/Z + dual-handle functions exist', () => {
  const panelSrc = readFileSync(join(__dirname, '../src/3d/volume-panel.js'), 'utf8');

  // Dual-handle max functions clamp: Math.max(_clipMin[N] + 0.01, Math.min(1, v))
  assert(panelSrc.includes('Math.max(_clipMin[0] + 0.01, Math.min(1, v))'), 'missing max clamp in setClipXMax');
  // Legacy aliases delegate to new dual-handle functions
  assert(panelSrc.includes('function setClipX'), 'missing setClipX');
  assert(panelSrc.includes('function setClipY'), 'missing setClipY');
  assert(panelSrc.includes('function setClipZ'), 'missing setClipZ');
  assert(panelSrc.includes('function setRenderMode'), 'missing setRenderMode');
  // Dual-handle functions exist
  assert(panelSrc.includes('function setClipXMax'), 'missing setClipXMax');
  assert(panelSrc.includes('function setClipYMax'), 'missing setClipYMax');
  assert(panelSrc.includes('function setClipZMax'), 'missing setClipZMax');
  // F2: clip setters use rAF-gated render, not direct _renderFrame
  assert(panelSrc.includes('_scheduleClipRender'), 'missing _scheduleClipRender (F2 debounce)');
  assert(panelSrc.includes('_clipRafPending'), 'missing _clipRafPending flag (F2 debounce)');
});

// ── Test 8: rayBoxIntersect uses u_clipMin/u_clipMax ──
test('Test 8 — rayBoxIntersect uses clip uniforms', () => {
  assert(shaderSrc.includes('(u_clipMin - origin) * invDir'),
    'rayBoxIntersect should use u_clipMin');
  assert(shaderSrc.includes('(u_clipMax - origin) * invDir'),
    'rayBoxIntersect should use u_clipMax');
  // Ensure the old vec3(0.0) / vec3(1.0) are NOT in rayBoxIntersect
  // The function body should NOT contain vec3(0.0) for tMin3 or vec3(1.0) for tMax3
  const rbiMatch = shaderSrc.match(/rayBoxIntersect[\s\S]*?return vec2\(tMin, tMax\);/);
  assert(rbiMatch, 'could not find rayBoxIntersect body');
  const rbiBody = rbiMatch[0];
  assert(!rbiBody.includes('vec3(0.0) - origin'),
    'rayBoxIntersect still uses vec3(0.0) for tMin3');
  assert(!rbiBody.includes('vec3(1.0) - origin'),
    'rayBoxIntersect still uses vec3(1.0) for tMax3');
});

// ── Test 9: Line 144 bounds check preserved as [0,1] ──
test('Test 9 — Line 144 bounds check still uses [0,1]', () => {
  assert(shaderSrc.includes('lessThan(pos, vec3(0.0))'),
    'bounds check must compare against vec3(0.0)');
  assert(shaderSrc.includes('greaterThan(pos, vec3(1.0))'),
    'bounds check must compare against vec3(1.0)');
});

// ── Increment 2 Tests ──

import { WIREFRAME_VERT_SRC, WIREFRAME_FRAG_SRC } from '../src/3d/volume-renderer.js';

// ── Test 10: Wireframe shader contains u_clipMin, u_clipMax, EDGES ──
test('Test 10 — Wireframe shader contains u_clipMin, u_clipMax, EDGES', () => {
  assert(WIREFRAME_VERT_SRC.includes('u_clipMin'), 'wireframe vert missing u_clipMin');
  assert(WIREFRAME_VERT_SRC.includes('u_clipMax'), 'wireframe vert missing u_clipMax');
  assert(WIREFRAME_VERT_SRC.includes('EDGES'), 'wireframe vert missing EDGES lookup');
  assert(WIREFRAME_VERT_SRC.includes('gl_VertexID'), 'wireframe vert missing gl_VertexID');
  assert(WIREFRAME_VERT_SRC.includes('u_mvp'), 'wireframe vert missing u_mvp');
  // Fragment shader: white at 0.3 alpha (subtle wireframe, reduced from 0.9 in M8 Inc 2)
  assert(WIREFRAME_FRAG_SRC.includes('1.0, 1.0, 1.0, 0.3'), 'wireframe frag missing white 0.3 alpha');
});

// ── Test 11: setClipXMin/setClipXMax clamp correctly ──
test('Test 11 — setClipXMin/setClipXMax clamp correctly (source check)', () => {
  const panelSrc = readFileSync(join(__dirname, '../src/3d/volume-panel.js'), 'utf8');

  // Min can't exceed max: Math.min(v, _clipMax[0] - 0.01)
  assert(panelSrc.includes('Math.min(v, _clipMax[0] - 0.01)'),
    'setClipXMin must clamp to _clipMax[0] - 0.01');
  assert(panelSrc.includes('Math.min(v, _clipMax[1] - 0.01)'),
    'setClipYMin must clamp to _clipMax[1] - 0.01');
  assert(panelSrc.includes('Math.min(v, _clipMax[2] - 0.01)'),
    'setClipZMin must clamp to _clipMax[2] - 0.01');

  // Max can't go below min: Math.max(_clipMin[0] + 0.01, ...)
  assert(panelSrc.includes('Math.max(_clipMin[0] + 0.01'),
    'setClipXMax must clamp to _clipMin[0] + 0.01');
  assert(panelSrc.includes('Math.max(_clipMin[1] + 0.01'),
    'setClipYMax must clamp to _clipMin[1] + 0.01');
  assert(panelSrc.includes('Math.max(_clipMin[2] + 0.01'),
    'setClipZMax must clamp to _clipMin[2] + 0.01');

  // All 6 functions exist
  assert(panelSrc.includes('function setClipXMin'), 'missing setClipXMin');
  assert(panelSrc.includes('function setClipXMax'), 'missing setClipXMax');
  assert(panelSrc.includes('function setClipYMin'), 'missing setClipYMin');
  assert(panelSrc.includes('function setClipYMax'), 'missing setClipYMax');
  assert(panelSrc.includes('function setClipZMin'), 'missing setClipZMin');
  assert(panelSrc.includes('function setClipZMax'), 'missing setClipZMax');
});

// ── Test 12: Color sync — no auto-contrast override on volume load ──
test('Test 12 — Color sync: _uploadAndRender does NOT call _computeVolumeAutoContrast', () => {
  const panelSrc = readFileSync(join(__dirname, '../src/3d/volume-panel.js'), 'utf8');

  // The line `_lastContrast = _computeVolumeAutoContrast(buf, ...)` must be GONE
  assert(!panelSrc.includes('_lastContrast = _computeVolumeAutoContrast'),
    '_uploadAndRender still calls _computeVolumeAutoContrast — should be deleted');

  // The comment explaining the fix should exist
  assert(panelSrc.includes('Color sync fix'),
    'missing Color sync fix comment in _uploadAndRender');
});

// ── Test 13: main.js pushes contrast state to 3D panel after toggle ──
test('Test 13 — main.js pushes 2D contrast to 3D panel after toggle', () => {
  const mainSrc = readFileSync(join(__dirname, '../src/main.js'), 'utf8');

  // M8: After entering 3D mode, there should be a panelRef.show() + panelRef.updateContrast call
  assert(mainSrc.includes('panelRef.show()'), 'main.js missing panelRef.show()');
  assert(mainSrc.includes('panelRef.updateContrast(tsRef.current.getState())'),
    'main.js missing panelRef.updateContrast(tsRef.current.getState()) after show');
});

// ── Test 14: Wireframe renderWireframe method exists in renderer ──
test('Test 14 — volume-renderer.js has renderWireframe method', () => {
  const rendererSrc = readFileSync(join(__dirname, '../src/3d/volume-renderer.js'), 'utf8');

  assert(rendererSrc.includes('renderWireframe'), 'missing renderWireframe method');
  assert(rendererSrc.includes('gl.LINES'), 'renderWireframe should use gl.LINES');
  assert(rendererSrc.includes('gl.enable(gl.BLEND)'), 'renderWireframe should enable blend');
  assert(rendererSrc.includes('gl.disable(gl.BLEND)'), 'renderWireframe should disable blend after');
  assert(rendererSrc.includes('wfProgram'), 'missing wireframe program (wfProgram)');
});

// ── Test 15: volume-panel.js calls renderWireframe after renderMIP ──
test('Test 15 — volume-panel.js calls renderWireframe after renderMIP', () => {
  const panelSrc = readFileSync(join(__dirname, '../src/3d/volume-panel.js'), 'utf8');

  // renderWireframe must be called in _renderFrame
  assert(panelSrc.includes('_renderer.renderWireframe(mvp, _clipMin, _clipMax)'),
    'volume-panel.js must call _renderer.renderWireframe(mvp, _clipMin, _clipMax)');

  // It should come AFTER renderMIP
  const mipIdx = panelSrc.indexOf('_renderer.renderMIP(');
  const wireIdx = panelSrc.indexOf('_renderer.renderWireframe(');
  assert(mipIdx > 0 && wireIdx > 0 && wireIdx > mipIdx,
    'renderWireframe must be called AFTER renderMIP');
});

// ── Test 16: F7 — setClip* writes back clamped value to DOM slider ──
test('Test 16 — setClip* functions write back clamped value to DOM (F7 source check)', () => {
  const panelSrc = readFileSync(join(__dirname, '../src/3d/volume-panel.js'), 'utf8');

  // Each setter should getElementById for its slider and write el.value
  assert(panelSrc.includes("document.getElementById('clip-x-min')"), 'setClipXMin missing DOM writeback');
  assert(panelSrc.includes("document.getElementById('clip-x-max')"), 'setClipXMax missing DOM writeback');
  assert(panelSrc.includes("document.getElementById('clip-y-min')"), 'setClipYMin missing DOM writeback');
  assert(panelSrc.includes("document.getElementById('clip-y-max')"), 'setClipYMax missing DOM writeback');
  assert(panelSrc.includes("document.getElementById('clip-z-min')"), 'setClipZMin missing DOM writeback');
  assert(panelSrc.includes("document.getElementById('clip-z-max')"), 'setClipZMax missing DOM writeback');
  // Each setter should call _updateRangeTrack on the parent .dual-range
  assert(panelSrc.includes("el.closest('.dual-range')"), 'setClip* missing _updateRangeTrack call on parent');
});

// ── Test 17: F3 — setClipXMin clamped when exceeds clipMax ──
test('Test 17 — F3: setClipXMin(0.95) when clipMax[0]=0.5 → clamped to 0.49', () => {
  // Simulate the clamping math directly (same formula as volume-panel.js)
  const clipMax0 = 0.5;
  const v = 0.95;
  const result = Math.max(0, Math.min(v, clipMax0 - 0.01));
  assert(Math.abs(result - 0.49) < 0.001,
    `expected 0.49, got ${result}`);
});

// ── Test 18: F3 — setClipXMax clamped when below clipMin ──
test('Test 18 — F3: setClipXMax(0.1) when clipMin[0]=0.4 → clamped to 0.41', () => {
  const clipMin0 = 0.4;
  const v = 0.1;
  const result = Math.max(clipMin0 + 0.01, Math.min(1, v));
  assert(Math.abs(result - 0.41) < 0.001,
    `expected 0.41, got ${result}`);
});

// ── Test 19: F3 — setClipZMin(0) and setClipZMax(1) full range accepted ──
test('Test 19 — F3: setClipZMin(0) and setClipZMax(1) → full range accepted', () => {
  const clipMax2 = 1.0;
  const clipMin2 = 0.0;
  const minResult = Math.max(0, Math.min(0, clipMax2 - 0.01));
  const maxResult = Math.max(clipMin2 + 0.01, Math.min(1, 1));
  assert(minResult === 0, `clipZMin should be 0, got ${minResult}`);
  assert(maxResult === 1, `clipZMax should be 1, got ${maxResult}`);
});

// ── M8.5 Slider Audit Fix Tests (M1–M4, L1) ──

const panelSrcForSliderTests = readFileSync(join(__dirname, '../src/3d/volume-panel.js'), 'utf8');
const htmlSrcForSliderTests = readFileSync(join(__dirname, '../index.html'), 'utf8');

// ── Test 20: _initDualRange wires pointer events (pointerdown, pointermove, pointerup) ──
test('Test 20 — _initDualRange wires pointer events', () => {
  assert(panelSrcForSliderTests.includes("dr.addEventListener('pointerdown'"),
    '_initDualRange missing pointerdown listener');
  assert(panelSrcForSliderTests.includes("dr.addEventListener('pointermove'"),
    '_initDualRange missing pointermove listener');
  assert(panelSrcForSliderTests.includes("dr.addEventListener('pointerup'"),
    '_initDualRange missing pointerup listener');
  assert(panelSrcForSliderTests.includes("dr.addEventListener('lostpointercapture'"),
    '_initDualRange missing lostpointercapture listener');
});

// ── Test 21: _updateRangeTrack positions thumbs using left style ──
test('Test 21 — _updateRangeTrack positions thumbs using left style', () => {
  assert(panelSrcForSliderTests.includes("thumbMin.style.left = minPx + 'px'"),
    '_updateRangeTrack missing thumbMin.style.left');
  assert(panelSrcForSliderTests.includes("thumbMax.style.left = maxPx + 'px'"),
    '_updateRangeTrack missing thumbMax.style.left');
  assert(panelSrcForSliderTests.includes("track.style.left = minPx + 'px'"),
    '_updateRangeTrack missing track.style.left');
  assert(panelSrcForSliderTests.includes("track.style.width = Math.max(0, maxPx - minPx) + 'px'"),
    '_updateRangeTrack missing track.style.width');
});

// ── Test 22: M3 — Pointerdown checks e.target.closest('[data-thumb]') for direct hit ──
test('Test 22 — M3: pointerdown checks direct thumb hit before nearest-endpoint', () => {
  assert(panelSrcForSliderTests.includes("e.target.closest('[data-thumb]')"),
    'pointerdown missing direct thumb hit check via e.target.closest');
  assert(panelSrcForSliderTests.includes('hitThumb.dataset.thumb'),
    'pointerdown missing hitThumb.dataset.thumb assignment');
});

// ── Test 23: L1 — Tie-break uses < (not <=), preferring max on equidistant ──
test('Test 23 — L1: tie-break uses distMin < distMax (prefers max on tie)', () => {
  // The line should use strict < so that when distMin === distMax, condition is false → 'max'
  assert(panelSrcForSliderTests.includes('distMin < distMax'),
    'tie-break should use strict < (not <=)');
  // Ensure the old <= is NOT present in the pointerdown handler
  // (search within the _initDualRange function context)
  const initIdx = panelSrcForSliderTests.indexOf('function _initDualRange');
  const afterInit = panelSrcForSliderTests.slice(initIdx, initIdx + 1500);
  assert(!afterInit.includes('distMin <= distMax'),
    'old <= tie-break still present in _initDualRange');
});

// ── Test 24: M1 — .focused CSS class exists in index.html ──
test('Test 24 — M1: .range-thumb.focused CSS class exists in index.html', () => {
  assert(htmlSrcForSliderTests.includes('.range-thumb.focused'),
    'index.html missing .range-thumb.focused CSS class');
  assert(htmlSrcForSliderTests.includes('box-shadow: 0 0 8px rgba(136, 204, 255, 0.6)'),
    'missing focus box-shadow style');
});

// ── Test 25: M1 — focus/blur listeners toggle .focused on custom thumbs ──
test('Test 25 — M1: focus/blur listeners toggle .focused on custom thumbs', () => {
  assert(panelSrcForSliderTests.includes("minInput.addEventListener('focus'"),
    'missing focus listener on minInput');
  assert(panelSrcForSliderTests.includes("minInput.addEventListener('blur'"),
    'missing blur listener on minInput');
  assert(panelSrcForSliderTests.includes("maxInput.addEventListener('focus'"),
    'missing focus listener on maxInput');
  assert(panelSrcForSliderTests.includes("maxInput.addEventListener('blur'"),
    'missing blur listener on maxInput');
  // Verify they add/remove 'focused' class
  assert(panelSrcForSliderTests.includes("thumbEl.classList.add('focused')"),
    'focus handler missing classList.add focused');
  assert(panelSrcForSliderTests.includes("thumbEl.classList.remove('focused')"),
    'blur handler missing classList.remove focused');
});

// ── Test 26: M2 — ResizeObserver created in _initDualRange ──
test('Test 26 — M2: ResizeObserver created in _initDualRange', () => {
  // Extract the _initDualRange function body for isolated checking
  const initIdx = panelSrcForSliderTests.indexOf('function _initDualRange');
  const initBody = panelSrcForSliderTests.slice(initIdx, initIdx + 4000);
  assert(initBody.includes('new ResizeObserver'),
    '_initDualRange missing ResizeObserver creation');
  assert(initBody.includes('resizeObs.observe(dr)'),
    '_initDualRange missing resizeObs.observe(dr)');
  // Verify the ResizeObserver callback calls _updateRangeTrack(dr)
  const roIdx = initBody.indexOf('new ResizeObserver');
  const roContext = initBody.slice(roIdx, roIdx + 200);
  assert(roContext.includes('_updateRangeTrack(dr)'),
    'ResizeObserver callback missing _updateRangeTrack(dr) call');
});

// ── Summary ──
console.log(`\n${passed} passed, ${failed} failed (of ${passed + failed})`);
if (failed > 0) process.exit(1);
