/**
 * test_volume_renderer.mjs — Node.js unit tests for volume-renderer.js
 *
 * Tests 1-3, 5-8, 11 from M2 spec. Pure source/logic checks, no GPU required.
 * Run: node viewer/tests/test_volume_renderer.mjs
 */

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Import exported functions directly
import {
  buildMIPShader,
  packRGBA8,
  computeVolumeAutoContrast,
  createVolumeRenderer,
} from '../src/3d/volume-renderer.js';

let passed = 0;
let failed = 0;
const total = 13; // 8 spec tests + 4 auto-contrast sub-tests + 1 F3 source-text test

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

console.log('test_volume_renderer.mjs');

// ── Test 1: Shader uniform presence ──
test('Test 1 — Shader uniform presence', () => {
  const source = buildMIPShader();
  const required = [
    'u_volume', 'u_mvp', 'u_gain', 'u_black', 'u_white',
    'u_voxelSize', 'u_dithering', 'u_nChannels', 'u_steps', 'u_quality',
  ];
  for (const name of required) {
    assert(source.includes(name), `shader must contain '${name}'`);
  }
  assert(source.includes('max('), 'shader must contain MIP max() accumulator');
  assert(source.includes('sampler3D'), 'shader must contain sampler3D');
  assert(source.includes('#version 300 es'), 'shader must start with #version 300 es');
});

// ── Test 2: RAY_STEPS in valid range ──
test('Test 2 — RAY_STEPS in valid range', () => {
  const source256 = buildMIPShader({ steps: 256 });
  // The shader must reference u_steps and use quality-adjusted step count
  assert(source256.includes('u_steps'), 'shader uses u_steps uniform');
  assert(source256.includes('u_quality'), 'shader uses u_quality for step adjustment');

  // Steps of 64 should still produce valid shader (caller responsible for range)
  const source64 = buildMIPShader({ steps: 64 });
  assert(typeof source64 === 'string' && source64.length > 100, 'low steps still produces valid shader');

  // Static loop bound must be >= 128 and <= 512
  const match = source256.match(/for\s*\(\s*int\s+\w+\s*=\s*0\s*;\s*\w+\s*<\s*(\d+)/);
  assert(match, 'shader has a for loop with numeric bound');
  const bound = parseInt(match[1]);
  assert(bound >= 128 && bound <= 512, `loop bound ${bound} must be in [128, 512]`);
});

// ── Test 3: MIP max accumulator ──
test('Test 3 — MIP accumulator formula', () => {
  const source = buildMIPShader();
  // Must accumulate maximum
  assert(source.includes('max(maxVal, s') || source.includes('max(maxVal,s') || source.includes('max(maxVal, sample'),
    'shader accumulates max(maxVal, sample)');
  // Must assign fragColor from accumulated value
  assert(source.includes('fragColor'), 'shader assigns fragColor');
  // Must not use min for accumulation (wrong operation)
  // Check that 'min(' does not appear adjacent to 'maxVal' or 'sample'
  const accLines = source.split('\n').filter(l => l.includes('maxVal') && l.includes('min('));
  assert(accLines.length === 0, 'accumulator does not use min()');
});

// ── Test 5: Texture format dispatch (packRGBA8) ──
test('Test 5 — packRGBA8 interleaves correctly', () => {
  const Z = 1, Y = 2, X = 2;
  const buf = new Uint8Array(3 * Z * Y * X);
  // R plane: [10, 20, 30, 40]
  buf[0] = 10; buf[1] = 20; buf[2] = 30; buf[3] = 40;
  // G plane: [50, 60, 70, 80]
  buf[4] = 50; buf[5] = 60; buf[6] = 70; buf[7] = 80;
  // B plane: [90, 100, 110, 120]
  buf[8] = 90; buf[9] = 100; buf[10] = 110; buf[11] = 120;

  const packed = packRGBA8(buf, Z, Y, X);
  assert(packed.length === 4 * Z * Y * X, `packed length ${packed.length} === ${4 * Z * Y * X}`);
  assert(packed[0] === 10,  'R[0] = 10');
  assert(packed[1] === 50,  'G[0] = 50');
  assert(packed[2] === 90,  'B[0] = 90');
  assert(packed[3] === 255, 'A[0] = 255');
  assert(packed[4] === 20,  'R[1] = 20');
  assert(packed[7] === 255, 'A[1] = 255');
});

// ── Test 6: No hardcoded dimensions ──
test('Test 6 — No hardcoded volume dimensions in shader', () => {
  const source = buildMIPShader();
  // Dimensions must come from sampler/uniforms, not hardcoded.
  // Check that numeric literals 128, 32, 64 are not used as dimension constants.
  // The only acceptable numeric literal is the loop bound (512) and step count.
  assert(source.includes('uniform sampler3D u_volume'), 'volume is a sampler (not hardcoded)');
  // No lines like "ivec3 dim = ivec3(128," or "float size = 32.0"
  const dimPattern = /ivec3\s+dim\s*=\s*ivec3\(\d+/;
  assert(!dimPattern.test(source), 'no hardcoded ivec3 dim assignment');
  const sizePattern = /float\s+size\s*=\s*\d+/;
  assert(!sizePattern.test(source), 'no hardcoded float size assignment');
});

// ── Test 7: Context loss handling ──
test('Test 7 — createVolumeRenderer rejects null context', () => {
  const fakeCanvas = { getContext: () => null, addEventListener: () => {} };
  let threw = false;
  let msg = '';
  try {
    createVolumeRenderer(fakeCanvas);
  } catch (e) {
    threw = true;
    msg = e.message;
  }
  assert(threw, 'should throw on null context');
  assert(
    msg.toLowerCase().includes('webgl2') || msg.toLowerCase().includes('context'),
    `error message mentions WebGL2 or context: "${msg}"`
  );
});

// ── Test 8: MAX_3D_TEXTURE_SIZE guard in source ──
test('Test 8 — uploadVolume has MAX_3D_TEXTURE_SIZE guard', () => {
  const srcPath = join(__dirname, '..', 'src', '3d', 'volume-renderer.js');
  const src = readFileSync(srcPath, 'utf8');
  assert(
    src.includes('MAX_3D_TEXTURE_SIZE') || src.includes('max3DTextureSize'),
    'source contains MAX_3D_TEXTURE_SIZE guard'
  );
});

// ── Test 11: Dithering presence ──
test('Test 11 — Dithering in shader', () => {
  const source = buildMIPShader();
  assert(source.includes('u_dithering'), 'shader has u_dithering uniform');
  assert(source.includes('hash('), 'shader has hash() function for dithering');
  assert(source.includes('gl_FragCoord'), 'hash uses gl_FragCoord');
  assert(source.includes('jitter'), 'shader has jitter variable');
  assert(source.includes('tStart'), 'jitter applied to tStart');
});

// ── computeVolumeAutoContrast tests ──
test('Auto-contrast: all-same -> {0, 255} guard', () => {
  const allSame = new Uint8Array(1000).fill(128);
  const r = computeVolumeAutoContrast(allSame);
  assert(r.black === 0 && r.white === 255, `got {${r.black}, ${r.white}}`);
});

test('Auto-contrast: all-zero -> {0, 255} guard', () => {
  const r = computeVolumeAutoContrast(new Uint8Array(1000));
  assert(r.black === 0 && r.white === 255, `got {${r.black}, ${r.white}}`);
});

test('Auto-contrast: gradient 0..255 -> reasonable percentiles', () => {
  const grad = new Uint8Array(256 * 10);
  for (let i = 0; i < grad.length; i++) grad[i] = i % 256;
  const r = computeVolumeAutoContrast(grad);
  assert(r.black < 5, `p1 black=${r.black} should be < 5`);
  assert(r.white > 250, `p99 white=${r.white} should be > 250`);
  assert(r.black < r.white, 'black < white');
});

test('Auto-contrast: empty buffer -> {0, 255}', () => {
  const r = computeVolumeAutoContrast(new Uint8Array(0));
  assert(r.black === 0 && r.white === 255, `got {${r.black}, ${r.white}}`);
});

// ── F3: Source-text test — renderMIP calls setupUniforms before drawArrays ──
test('F3 — renderMIP calls setupUniforms before drawArrays; safeVoxelSize absent', () => {
  const srcPath = join(__dirname, '..', 'src', '3d', 'volume-renderer.js');
  const src = readFileSync(srcPath, 'utf8');

  // Locate the renderMIP function body
  const renderMIPStart = src.indexOf('renderMIP(');
  assert(renderMIPStart !== -1, 'F3: renderMIP function not found in source');

  // Extract a generous slice of the body (up to the next method definition)
  const bodySlice = src.slice(renderMIPStart, renderMIPStart + 1500);

  const setupPos = bodySlice.indexOf('setupUniforms(');
  const drawPos  = bodySlice.indexOf('drawArrays(');

  assert(setupPos !== -1, 'F3: renderMIP body must contain setupUniforms(');
  assert(drawPos  !== -1, 'F3: renderMIP body must contain drawArrays(');
  assert(
    setupPos < drawPos,
    `F3: setupUniforms (pos ${setupPos}) must appear before drawArrays (pos ${drawPos})`
  );

  // F2 companion check: safeVoxelSize must not appear in renderMIP body
  assert(
    !bodySlice.includes('safeVoxelSize'),
    'F2/F3: safeVoxelSize must not appear in renderMIP body after F2 fix'
  );

  // F2 check: safeVoxelSize must not appear anywhere in buildMIPShader() output
  const shaderSrc = buildMIPShader();
  assert(
    !shaderSrc.includes('safeVoxelSize'),
    'F2: safeVoxelSize must not appear in buildMIPShader() output'
  );

  console.log('PASS F3: renderMIP calls setupUniforms before drawArrays');
});

// ── Summary ──
console.log(`\n${passed}/${total} tests passed, ${failed} failed`);
if (failed > 0) process.exit(1);
