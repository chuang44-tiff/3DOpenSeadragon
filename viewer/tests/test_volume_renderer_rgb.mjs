/**
 * test_volume_renderer_rgb.mjs — M6 RGB MIP + Contrast Sync unit tests
 *
 * Tests 1-11 from M6 locked spec. Pure source/logic checks, no GPU required.
 * Run: node viewer/tests/test_volume_renderer_rgb.mjs
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

import {
  buildMIPShader,
  packRGBA8,
  computeVolumeAutoContrast,
  setupUniforms,
} from '../src/3d/volume-renderer.js';

let passed = 0;
let failed = 0;
const total = 11;

function assert(cond, msg) {
  if (!cond) throw new Error('Assertion failed: ' + msg);
}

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

console.log('test_volume_renderer_rgb.mjs');

// ── Test 1: Shader contains vec3 maxRGB (per-channel accumulator) ──
test('Test 1 — Shader contains vec3 maxRGB per-channel accumulator', () => {
  const source = buildMIPShader();
  assert(source.includes('vec3 maxRGB'), 'shader must contain vec3 maxRGB');
  assert(source.includes('vec3(0.0)'), 'maxRGB must be initialized to vec3(0.0)');
  assert(source.includes('max(maxRGB,') || source.includes('max(maxRGB, '),
    'shader must accumulate max(maxRGB, rgb)');
});

// ── Test 2: Shader contains all 9 per-channel uniform names ──
test('Test 2 — Shader contains all 9 per-channel uniform names', () => {
  const source = buildMIPShader();
  const uniforms = [
    'u_rGain', 'u_rBlack', 'u_rWhite',
    'u_gGain', 'u_gBlack', 'u_gWhite',
    'u_bGain', 'u_bBlack', 'u_bWhite',
  ];
  for (const name of uniforms) {
    assert(source.includes(name), `shader must contain uniform '${name}'`);
  }
});

// ── Test 3: Shader contains applyLevelsChannel function ──
test('Test 3 — Shader contains applyLevelsChannel function', () => {
  const source = buildMIPShader();
  assert(source.includes('applyLevelsChannel'), 'shader must contain applyLevelsChannel');
  assert(source.includes('float applyLevelsChannel('),
    'shader must define applyLevelsChannel as a float function');
});

// ── Test 4: applyLevelsChannel has white <= black guard ──
test('Test 4 — applyLevelsChannel has white <= black div-by-zero guard', () => {
  const source = buildMIPShader();
  // Find the applyLevelsChannel function body
  const fnStart = source.indexOf('float applyLevelsChannel(');
  assert(fnStart !== -1, 'applyLevelsChannel function must exist');
  const fnBody = source.slice(fnStart, fnStart + 300);
  assert(fnBody.includes('white <= black'), 'applyLevelsChannel must guard white <= black');
  assert(fnBody.includes('return 0.0'), 'guard must return 0.0');
});

// ── Test 5: packRGBA8 regression ──
test('Test 5 — packRGBA8 regression: [R,G,B,...] -> [R,G,B,255,...]', () => {
  const Z = 1, Y = 2, X = 2;
  const buf = new Uint8Array(3 * Z * Y * X);
  buf[0] = 100; buf[1] = 110; buf[2] = 120; buf[3] = 130; // R plane
  buf[4] = 200; buf[5] = 210; buf[6] = 220; buf[7] = 230; // G plane
  buf[8] = 50;  buf[9] = 60;  buf[10] = 70; buf[11] = 80; // B plane

  const packed = packRGBA8(buf, Z, Y, X);
  assert(packed.length === 4 * 4, `packed length = ${packed.length}`);
  // First pixel: R=100, G=200, B=50, A=255
  assert(packed[0] === 100, `R[0]=${packed[0]}`);
  assert(packed[1] === 200, `G[0]=${packed[1]}`);
  assert(packed[2] === 50,  `B[0]=${packed[2]}`);
  assert(packed[3] === 255, `A[0]=${packed[3]}`);
});

// ── Test 6: computeVolumeAutoContrast(buf, 3) returns per-channel ──
test('Test 6 — computeVolumeAutoContrast(buf, 3) returns per-channel {rBlack,rWhite,...}', () => {
  // Create a 3-channel buffer: R=gradient 0..255, G=constant 128, B=gradient 255..0
  const planeSize = 256 * 10;
  const buf = new Uint8Array(3 * planeSize);
  for (let i = 0; i < planeSize; i++) {
    buf[i] = i % 256;                             // R: gradient
    buf[planeSize + i] = 128;                     // G: constant
    buf[2 * planeSize + i] = 255 - (i % 256);    // B: reverse gradient
  }
  const r = computeVolumeAutoContrast(buf, 3);
  // Must have per-channel keys
  assert('rBlack' in r, 'result must have rBlack');
  assert('rWhite' in r, 'result must have rWhite');
  assert('gBlack' in r, 'result must have gBlack');
  assert('gWhite' in r, 'result must have gWhite');
  assert('bBlack' in r, 'result must have bBlack');
  assert('bWhite' in r, 'result must have bWhite');
  // R channel: gradient -> reasonable p1/p99
  assert(r.rBlack < 5, `rBlack=${r.rBlack} should be < 5`);
  assert(r.rWhite > 250, `rWhite=${r.rWhite} should be > 250`);
  // G channel: all 128 -> guard fires -> {0, 255}
  assert(r.gBlack === 0, `gBlack=${r.gBlack} should be 0 (uniform channel guard)`);
  assert(r.gWhite === 255, `gWhite=${r.gWhite} should be 255 (uniform channel guard)`);
  // B channel: reverse gradient -> similar to R
  assert(r.bBlack < 5, `bBlack=${r.bBlack} should be < 5`);
  assert(r.bWhite > 250, `bWhite=${r.bWhite} should be > 250`);
});

// ── Test 7: computeVolumeAutoContrast(buf, 1) returns global {black,white} ──
test('Test 7 — computeVolumeAutoContrast(buf, 1) returns global {black,white} (backward compat)', () => {
  const grad = new Uint8Array(256 * 10);
  for (let i = 0; i < grad.length; i++) grad[i] = i % 256;
  const r = computeVolumeAutoContrast(grad, 1);
  assert('black' in r, 'result must have black');
  assert('white' in r, 'result must have white');
  assert(!('rBlack' in r), 'result must NOT have rBlack for nChannels=1');
  assert(r.black < 5, `black=${r.black} should be < 5`);
  assert(r.white > 250, `white=${r.white} should be > 250`);
});

// ── Test 8: computeVolumeAutoContrast(buf, 3) uniform channel guard ──
test('Test 8 — computeVolumeAutoContrast(buf, 3) uniform channel guard fires', () => {
  // All zeros in all 3 channels
  const buf = new Uint8Array(3 * 1000);
  const r = computeVolumeAutoContrast(buf, 3);
  assert(r.rBlack === 0 && r.rWhite === 255, `R guard: {${r.rBlack}, ${r.rWhite}}`);
  assert(r.gBlack === 0 && r.gWhite === 255, `G guard: {${r.gBlack}, ${r.gWhite}}`);
  assert(r.bBlack === 0 && r.bWhite === 255, `B guard: {${r.bBlack}, ${r.bWhite}}`);
});

// ── Test 9: setupUniforms sets all 9 per-channel uniforms (mock GL) ──
test('Test 9 — setupUniforms sets all 9 per-channel uniforms', () => {
  const uniformsSet = {};
  const mockGL = {
    getUniformLocation: (prog, name) => name,
    uniform1f: (loc, val) => { if (loc) uniformsSet[loc] = val; },
    uniform1i: (loc, val) => { if (loc) uniformsSet[loc] = val; },
    uniform2f: (loc, x, y) => { if (loc) uniformsSet[loc] = [x, y]; },
    uniform3f: (loc, x, y, z) => { if (loc) uniformsSet[loc] = [x, y, z]; },
    uniformMatrix4fv: (loc, t, v) => { if (loc) uniformsSet[loc] = v; },
  };
  const mockProgram = {};
  const mvp = new Float32Array(16);
  setupUniforms(mockGL, mockProgram, {
    mvp,
    rGain: 2.0, rBlack: 10, rWhite: 200,
    gGain: 3.0, gBlack: 20, gWhite: 180,
    bGain: 4.0, bBlack: 30, bWhite: 160,
  });
  assert(uniformsSet['u_rGain'] === 2.0, `u_rGain=${uniformsSet['u_rGain']}`);
  assert(uniformsSet['u_rBlack'] === 10, `u_rBlack=${uniformsSet['u_rBlack']}`);
  assert(uniformsSet['u_rWhite'] === 200, `u_rWhite=${uniformsSet['u_rWhite']}`);
  assert(uniformsSet['u_gGain'] === 3.0, `u_gGain=${uniformsSet['u_gGain']}`);
  assert(uniformsSet['u_gBlack'] === 20, `u_gBlack=${uniformsSet['u_gBlack']}`);
  assert(uniformsSet['u_gWhite'] === 180, `u_gWhite=${uniformsSet['u_gWhite']}`);
  assert(uniformsSet['u_bGain'] === 4.0, `u_bGain=${uniformsSet['u_bGain']}`);
  assert(uniformsSet['u_bBlack'] === 30, `u_bBlack=${uniformsSet['u_bBlack']}`);
  assert(uniformsSet['u_bWhite'] === 160, `u_bWhite=${uniformsSet['u_bWhite']}`);
});

// ── Test 10: setupUniforms with missing per-channel falls back to global ──
test('Test 10 — setupUniforms fallback: missing per-channel -> global values', () => {
  const uniformsSet = {};
  const mockGL = {
    getUniformLocation: (prog, name) => name,
    uniform1f: (loc, val) => { if (loc) uniformsSet[loc] = val; },
    uniform1i: (loc, val) => { if (loc) uniformsSet[loc] = val; },
    uniform2f: (loc, x, y) => { if (loc) uniformsSet[loc] = [x, y]; },
    uniform3f: (loc, x, y, z) => { if (loc) uniformsSet[loc] = [x, y, z]; },
    uniformMatrix4fv: (loc, t, v) => { if (loc) uniformsSet[loc] = v; },
  };
  const mvp = new Float32Array(16);
  setupUniforms(mockGL, {}, {
    mvp,
    gain: 5.0, black: 50, white: 200,
    // No per-channel params — should fall back to global
  });
  assert(uniformsSet['u_rGain'] === 5.0, `u_rGain fallback=${uniformsSet['u_rGain']}`);
  assert(uniformsSet['u_rBlack'] === 50, `u_rBlack fallback=${uniformsSet['u_rBlack']}`);
  assert(uniformsSet['u_rWhite'] === 200, `u_rWhite fallback=${uniformsSet['u_rWhite']}`);
  assert(uniformsSet['u_gGain'] === 5.0, `u_gGain fallback=${uniformsSet['u_gGain']}`);
  assert(uniformsSet['u_gBlack'] === 50, `u_gBlack fallback=${uniformsSet['u_gBlack']}`);
  assert(uniformsSet['u_gWhite'] === 200, `u_gWhite fallback=${uniformsSet['u_gWhite']}`);
  assert(uniformsSet['u_bGain'] === 5.0, `u_bGain fallback=${uniformsSet['u_bGain']}`);
  assert(uniformsSet['u_bBlack'] === 50, `u_bBlack fallback=${uniformsSet['u_bBlack']}`);
  assert(uniformsSet['u_bWhite'] === 200, `u_bWhite fallback=${uniformsSet['u_bWhite']}`);
});

// ── Test 11: nChannels=1 shader path unchanged (grayscale regression) ──
test('Test 11 — nChannels=1 shader path unchanged (grayscale regression)', () => {
  const source = buildMIPShader();
  // Grayscale path must still exist: reads .r, uses applyLevels (not applyLevelsChannel)
  assert(source.includes('u_nChannels == 1'), 'shader branches on u_nChannels == 1');
  // Grayscale accumulator uses maxVal
  assert(source.includes('max(maxVal,') || source.includes('max(maxVal, '),
    'grayscale path still accumulates maxVal');
  // Grayscale output uses applyLevels (not applyLevelsChannel)
  const lines = source.split('\n');
  const grayscaleOutput = lines.some(l =>
    l.includes('applyLevels(maxVal)') && !l.includes('applyLevelsChannel')
  );
  assert(grayscaleOutput, 'grayscale output uses applyLevels(maxVal), not applyLevelsChannel');
  // The original applyLevels function still exists
  assert(source.includes('float applyLevels(float raw)'), 'original applyLevels function exists');
});

// ── Summary ──
console.log(`\n${passed}/${total} tests passed, ${failed} failed`);
if (failed > 0) process.exit(1);
