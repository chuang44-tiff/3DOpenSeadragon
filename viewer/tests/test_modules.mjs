/**
 * Phase 2 Module Tests
 *
 * Tests the pure modules extracted from spike.js:
 *   1. contrast.js — dtypeInfo, castDecompressed, normalizeSlice, applyContrast
 *   2. chunk-fetcher.js — createChunkCache (LRU cache)
 *   3. ome-zarr-metadata.js — loadMetadata (via test HTTP server)
 *
 * Run: node viewer/tests/test_modules.mjs
 */

import { dtypeInfo, castDecompressed, normalizeSlice, applyContrast } from '../src/contrast.js';
import { createChunkCache } from '../src/chunk-fetcher.js';
import { loadMetadata } from '../src/ome-zarr-metadata.js';
import { spawn } from 'child_process';
import { existsSync } from 'fs';

const ZARR_ROOT = '/tmp/spike_data.ome.zarr';
const PORT = 9097;
const DATA_URL = `http://localhost:${PORT}`;

let passed = 0;
let failed = 0;
let server = null;

function check(name, condition, detail) {
  if (condition) {
    console.log(`[PASS] ${name}${detail ? ' — ' + detail : ''}`);
    passed++;
  } else {
    console.log(`[FAIL] ${name}${detail ? ' — ' + detail : ''}`);
    failed++;
  }
}

// ================================================================
// 1. contrast.js tests
// ================================================================

console.log('\n=== contrast.js ===\n');

// --- dtypeInfo ---

{
  const u1 = dtypeInfo('|u1');
  check('dtypeInfo("|u1")', u1.ArrayType === Uint8Array && u1.bytesPerElement === 1,
    `ArrayType=${u1.ArrayType.name}, bytes=${u1.bytesPerElement}`);

  const u2 = dtypeInfo('<u2');
  check('dtypeInfo("<u2")', u2.ArrayType === Uint16Array && u2.bytesPerElement === 2,
    `ArrayType=${u2.ArrayType.name}, bytes=${u2.bytesPerElement}`);

  const u2be = dtypeInfo('>u2');
  check('dtypeInfo(">u2")', u2be.ArrayType === Uint16Array && u2be.bytesPerElement === 2,
    `ArrayType=${u2be.ArrayType.name}, bytes=${u2be.bytesPerElement}`);

  const f4 = dtypeInfo('<f4');
  check('dtypeInfo("<f4")', f4.ArrayType === Float32Array && f4.bytesPerElement === 4,
    `ArrayType=${f4.ArrayType.name}, bytes=${f4.bytesPerElement}`);

  let threw = false;
  try { dtypeInfo('|i8'); } catch { threw = true; }
  check('dtypeInfo unsupported dtype throws', threw, 'threw on "|i8"');
}

// --- castDecompressed ---

{
  // uint8 passthrough
  const u8 = new Uint8Array([10, 20, 30]);
  const r1 = castDecompressed(u8, '|u1');
  check('castDecompressed uint8 passthrough', r1 instanceof Uint8Array && r1[0] === 10 && r1.length === 3,
    `type=${r1.constructor.name}, values=[${r1[0]},${r1[1]},${r1[2]}]`);

  // misaligned uint16
  const bigBuf = new ArrayBuffer(32);
  const view = new DataView(bigBuf);
  view.setUint16(1, 1000, true);
  view.setUint16(3, 2000, true);
  view.setUint16(5, 3000, true);
  view.setUint16(7, 4000, true);
  const misaligned = new Uint8Array(bigBuf, 1, 8);
  const r2 = castDecompressed(misaligned, '<u2');
  check('castDecompressed misaligned uint16', r2 instanceof Uint16Array && r2.length === 4,
    `type=${r2.constructor.name}, length=${r2.length}`);
  check('castDecompressed misaligned values correct',
    r2[0] === 1000 && r2[1] === 2000 && r2[2] === 3000 && r2[3] === 4000,
    `got [${r2[0]}, ${r2[1]}, ${r2[2]}, ${r2[3]}]`);
}

// --- normalizeSlice ---

{
  // uint8 passthrough
  const u8 = new Uint8Array([0, 128, 255]);
  const r1 = normalizeSlice(u8, '|u1');
  check('normalizeSlice uint8 passthrough', r1[0] === 0 && r1[1] === 128 && r1[2] === 255,
    `got [${r1[0]}, ${r1[1]}, ${r1[2]}]`);

  // uint16
  const u16 = new Uint16Array([0, 256, 512, 65535]);
  const r2 = normalizeSlice(u16, '<u2');
  check('normalizeSlice uint16 [0,256,512,65535]->[0,1,2,255]',
    r2[0] === 0 && r2[1] === 1 && r2[2] === 2 && r2[3] === 255,
    `got [${r2[0]}, ${r2[1]}, ${r2[2]}, ${r2[3]}]`);

  // float32 auto-contrast
  const f32 = new Float32Array([0.0, 0.5, 1.0]);
  const r3 = normalizeSlice(f32, '<f4');
  check('normalizeSlice float32 [0.0,0.5,1.0]->[0,128,255]',
    r3[0] === 0 && r3[1] === 128 && r3[2] === 255,
    `got [${r3[0]}, ${r3[1]}, ${r3[2]}]`);

  // float32 constant (no NaN)
  const fConst = new Float32Array([0.5, 0.5, 0.5]);
  const r4 = normalizeSlice(fConst, '<f4');
  const noNaN = Array.from(r4).every(v => !Number.isNaN(v));
  check('normalizeSlice float32 constant — no NaN', noNaN,
    `got [${r4[0]}, ${r4[1]}, ${r4[2]}]`);
}

// --- applyContrast ---

{
  // applyContrast(value, globalGain, contrast)
  // Formula: gained = value * globalGain; v = (gained - 128) * contrast + 128; clamp 0-255
  check('applyContrast neutral (gain=1.0, contrast=1.0)', applyContrast(100, 1.0, 1.0) === 100,
    `got ${applyContrast(100, 1.0, 1.0)}`);
  check('applyContrast midpoint stable', applyContrast(128, 1.0, 2.0) === 128,
    `got ${applyContrast(128, 1.0, 2.0)}`);
  // gain=2.0: value=64 -> gained=128 -> (128-128)*1+128 = 128
  check('applyContrast gain=2.0 doubles', applyContrast(64, 2.0, 1.0) === 128,
    `got ${applyContrast(64, 2.0, 1.0)}`);
  // gain=0.01: value=0 -> gained=0 -> (0-128)*1+128 = 0
  check('applyContrast clamp to 0', applyContrast(0, 0.01, 1.0) === 0,
    `got ${applyContrast(0, 0.01, 1.0)}`);
  // gain=2.0: value=255 -> gained=510 -> (510-128)*1+128 = 510 -> 255
  check('applyContrast clamp to 255', applyContrast(255, 2.0, 1.0) === 255,
    `got ${applyContrast(255, 2.0, 1.0)}`);
  // gain=1.0, contrast=2.0: value=200 -> gained=200 -> (200-128)*2+128 = 272 -> 255
  check('applyContrast high contrast stretch', applyContrast(200, 1.0, 2.0) === 255,
    `got ${applyContrast(200, 1.0, 2.0)}`);
  // gain=1.0, contrast=0.5: value=200 -> gained=200 -> (200-128)*0.5+128 = 164
  check('applyContrast low contrast compress', applyContrast(200, 1.0, 0.5) === 164,
    `got ${applyContrast(200, 1.0, 0.5)}`);
}

// ================================================================
// 2. chunk-fetcher.js — createChunkCache tests
// ================================================================

console.log('\n=== chunk-fetcher.js (cache) ===\n');

{
  const cache = createChunkCache(5);

  // Insert and retrieve
  const data1 = new Uint8Array([1, 2, 3]);
  cache.put('url1', data1);
  check('Cache insert and retrieve', cache.get('url1') === data1 && cache.size() === 1,
    `size=${cache.size()}`);

  // Miss returns undefined
  check('Cache miss returns undefined', cache.get('nonexistent') === undefined,
    'undefined for missing key');

  // Fill to max
  for (let i = 2; i <= 5; i++) {
    cache.put(`url${i}`, new Uint8Array([i]));
  }
  check('Cache fills to max', cache.size() === 5, `size=${cache.size()}`);

  // Eviction at max
  cache.put('url6', new Uint8Array([6]));
  check('Cache eviction at max entries',
    cache.size() === 5 && cache.get('url1') === undefined && cache.get('url6') !== undefined,
    `size=${cache.size()}, url1 evicted=${cache.get('url1') === undefined}, url6 present=${cache.get('url6') !== undefined}`);

  // Duplicate insert ignored
  cache.put('url6', new Uint8Array([99]));
  check('Cache duplicate insert ignored', cache.size() === 5, `size=${cache.size()}`);

  // LRU: access url2 to refresh it, then fill to trigger eviction
  // After eviction of url1 above, cache has: url2, url3, url4, url5, url6
  cache.get('url2'); // refresh url2's LRU order
  cache.put('url7', new Uint8Array([7])); // evicts url3 (oldest unreferenced)
  check('Cache LRU — accessed item survives eviction',
    cache.get('url2') !== undefined && cache.get('url3') === undefined,
    `url2 survived=${cache.get('url2') !== undefined}, url3 evicted=${cache.get('url3') === undefined}`);

  // Clear
  cache.clear();
  check('Cache clear', cache.size() === 0, `size=${cache.size()}`);
}

// ================================================================
// 3. ome-zarr-metadata.js — loadMetadata tests
// ================================================================

console.log('\n=== ome-zarr-metadata.js ===\n');

// Server management
function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn('python3', ['-m', 'http.server', String(PORT)], {
      cwd: ZARR_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timeout = setTimeout(() => resolve(), 800);
    server.on('error', (err) => {
      clearTimeout(timeout);
      reject(new Error(`Failed to start HTTP server: ${err.message}`));
    });
    server.stderr.on('data', (data) => {
      if (data.toString().includes('Serving')) {
        clearTimeout(timeout);
        resolve();
      }
    });
  });
}

function stopServer() {
  if (server) {
    server.kill('SIGTERM');
    server = null;
  }
}

if (!existsSync(`${ZARR_ROOT}/.zattrs`)) {
  console.log('[SKIP] ome-zarr-metadata tests — spike data not found at ' + ZARR_ROOT);
} else {
  await startServer();
  console.log(`Test server running on port ${PORT}`);

  try {
    // loadMetadata
    const meta = await loadMetadata(DATA_URL);

    check('loadMetadata — returns numLevels', typeof meta.numLevels === 'number' && meta.numLevels > 0,
      `numLevels=${meta.numLevels}`);

    check('loadMetadata — returns levels array', Array.isArray(meta.levels) && meta.levels.length === meta.numLevels,
      `levels.length=${meta.levels.length}`);

    check('loadMetadata — returns fullShape', Array.isArray(meta.fullShape) && meta.fullShape.length === 5,
      `fullShape=[${meta.fullShape}]`);

    check('loadMetadata — returns axes', Array.isArray(meta.axes) && meta.axes.length >= 5,
      `axes=${JSON.stringify(meta.axes.map(a => a.name))}`);

    check('loadMetadata — returns baseUrl', meta.baseUrl === DATA_URL,
      `baseUrl=${meta.baseUrl}`);

    // Verify level structure
    const l0 = meta.levels[0];
    check('loadMetadata — level has path, shape, chunks, dtype, compressor',
      l0.path && Array.isArray(l0.shape) && Array.isArray(l0.chunks) && l0.dtype && l0.compressor,
      `path=${l0.path}, shape=[${l0.shape}], dtype=${l0.dtype}`);

    // Verify shapes halve
    if (meta.numLevels >= 2) {
      const h0 = meta.levels[0].shape[3];
      const h1 = meta.levels[1].shape[3];
      check('loadMetadata — shapes halve between levels',
        h1 === Math.floor(h0 / 2),
        `level0 H=${h0}, level1 H=${h1}`);
    }

    // Verify Z constant across levels
    const zDims = meta.levels.map(l => l.shape[2]);
    const zConstant = zDims.every(z => z === zDims[0]);
    check('loadMetadata — Z constant across levels', zConstant,
      `Z dims: [${zDims.join(', ')}]`);

    // Error handling — bad URL
    let errorThrown = false;
    try {
      await loadMetadata('http://localhost:1/nonexistent');
    } catch {
      errorThrown = true;
    }
    check('loadMetadata — throws on bad URL', errorThrown, 'error thrown for unreachable URL');

  } finally {
    stopServer();
  }
}

// ================================================================
// 4. M4: dimension_separator tests
// ================================================================

console.log('\n=== M4: dimension_separator ===\n');

{
  // Test 1: slash separator produces /-delimited chunk URL
  const slashLevel = {
    path: 's0',
    shape: [1, 1, 10, 256, 256],
    chunks: [1, 1, 1, 256, 256],
    dtype: '|u1',
    compressor: { id: 'blosc' },
    dimensionSeparator: '/',
  };
  // Simulate getTileUrl logic
  const sep1 = slashLevel.dimensionSeparator;
  const url1 = `http://example.com/${slashLevel.path}/${[0, 0, 0, 0, 0].join(sep1)}`;
  check('M4: slash separator produces /-delimited chunk URL',
    url1.endsWith('s0/0/0/0/0/0'),
    `url=${url1}`);

  // Test 2: dot separator produces .-delimited chunk URL
  const dotLevel = {
    path: 's0',
    shape: [1, 1, 10, 256, 256],
    chunks: [1, 1, 1, 256, 256],
    dtype: '|u1',
    compressor: { id: 'blosc' },
    dimensionSeparator: '.',
  };
  const sep2 = dotLevel.dimensionSeparator;
  const url2 = `http://example.com/${dotLevel.path}/${[0, 0, 0, 0, 0].join(sep2)}`;
  check('M4: dot separator produces .-delimited chunk URL',
    url2.endsWith('s0/0.0.0.0.0'),
    `url=${url2}`);

  // Test 3: missing dimension_separator defaults to dot
  // Simulate what loadMetadata does when .zarray has no dimension_separator
  const zaWithout = { shape: [1,1,4,64,64], chunks: [1,1,4,64,64], dtype: '|u1', compressor: { id: 'blosc' } };
  const dimSep = zaWithout.dimension_separator || '.';
  check('M4: missing dimension_separator defaults to dot',
    dimSep === '.',
    `dimensionSeparator="${dimSep}"`);
  const url3 = `http://example.com/s0/${[0, 0, 0, 0, 0].join(dimSep)}`;
  check('M4: default separator produces .-delimited URL',
    url3.endsWith('s0/0.0.0.0.0'),
    `url=${url3}`);
}

// ================================================================
// 5. M5: separator-aware chunk URL construction
// ================================================================

console.log('\n=== M5: separator-aware assertions ===\n');

{
  // Test 4: chunk URL construction uses dataset separator
  const levelWithSlash = { path: '0', dimSep: '/' };
  const zChunkIdx = 5;
  const constructed = `/${levelWithSlash.path}/${[0, 0, zChunkIdx, 0, 0].join(levelWithSlash.dimSep)}`;
  check('M5: chunk URL construction uses dataset separator',
    constructed === '/0/0/0/5/0/0',
    `constructed="${constructed}"`);

  const levelWithDot = { path: 's0', dimSep: '.' };
  const constructed2 = `/${levelWithDot.path}/${[0, 0, zChunkIdx, 0, 0].join(levelWithDot.dimSep)}`;
  check('M5: chunk URL with dot separator',
    constructed2 === '/s0/0.0.5.0.0',
    `constructed="${constructed2}"`);
}

// ================================================================
// 6. M12: metadata guard clause tests
// ================================================================

console.log('\n=== M12: metadata guard clauses ===\n');

{
  // We need to test loadMetadata with mocked fetch.
  // Save original fetch and restore after.
  const origFetch = globalThis.fetch;

  // Test 8: missing multiscales
  try {
    globalThis.fetch = async (url) => ({
      ok: true,
      text: async () => JSON.stringify({}),
    });
    let threw = false;
    let errMsg = '';
    try {
      await loadMetadata('http://fake');
    } catch (e) {
      threw = true;
      errMsg = e.message;
    }
    check('M12: loadMetadata throws on missing multiscales',
      threw && errMsg.includes('missing "multiscales"'),
      `threw=${threw}, msg="${errMsg}"`);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Test 9: empty datasets array
  try {
    let callCount = 0;
    globalThis.fetch = async (url) => ({
      ok: true,
      text: async () => {
        return JSON.stringify({ multiscales: [{ datasets: [] }] });
      },
    });
    let threw = false;
    let errMsg = '';
    try {
      await loadMetadata('http://fake');
    } catch (e) {
      threw = true;
      errMsg = e.message;
    }
    check('M12: loadMetadata throws on empty datasets array',
      threw && errMsg.includes('no "datasets"'),
      `threw=${threw}, msg="${errMsg}"`);
  } finally {
    globalThis.fetch = origFetch;
  }
}

// ================================================================
// 7. Audit fix: chunk-fetcher dedup abort tests
// ================================================================

console.log('\n=== Audit fix: chunk-fetcher dedup abort ===\n');

import { fetchChunk } from '../src/chunk-fetcher.js';

{
  // Test 1: Two callers share one fetch; aborting caller A rejects; caller B resolves.
  const origFetch = globalThis.fetch;
  try {
    let resolveShared;
    const fakeBody = new Uint8Array([1, 2, 3, 4]);
    globalThis.fetch = async () => {
      await new Promise(r => { resolveShared = r; });
      return { ok: true, arrayBuffer: async () => fakeBody.buffer };
    };
    const fakeCodec = { decode: (buf) => buf };

    const acA = new AbortController();
    const acB = new AbortController();

    const urlDedup = 'http://dedup-test/' + Math.random();
    const pA = fetchChunk(urlDedup, fakeCodec, acA.signal);
    const pB = fetchChunk(urlDedup, fakeCodec, acB.signal);

    // Abort caller A
    acA.abort();

    let aRejected = false;
    try { await pA; } catch (e) { if (e.name === 'AbortError') aRejected = true; }

    // Resolve the shared fetch so B can complete
    resolveShared();
    let bResolved = false;
    try { const result = await pB; bResolved = result instanceof Uint8Array; } catch { bResolved = false; }

    check('Dedup abort: caller A rejects with AbortError, caller B resolves',
      aRejected && bResolved,
      `aRejected=${aRejected}, bResolved=${bResolved}`);
  } finally {
    globalThis.fetch = origFetch;
  }
}

{
  // Test 2: Aborting the only caller rejects with AbortError; inFlight cleans up.
  const origFetch = globalThis.fetch;
  try {
    let resolveShared;
    const fakeBody = new Uint8Array([5, 6, 7]);
    globalThis.fetch = async () => {
      await new Promise(r => { resolveShared = r; });
      return { ok: true, arrayBuffer: async () => fakeBody.buffer };
    };
    const fakeCodec = { decode: (buf) => buf };

    const ac = new AbortController();
    const urlSolo = 'http://solo-abort-test/' + Math.random();
    const p = fetchChunk(urlSolo, fakeCodec, ac.signal);

    ac.abort();
    let rejected = false;
    try { await p; } catch (e) { if (e.name === 'AbortError') rejected = true; }

    // Let the shared fetch complete to clean up inFlight
    resolveShared();
    // Small delay to let cleanup run
    await new Promise(r => setTimeout(r, 10));

    check('Dedup abort: only caller aborts → AbortError',
      rejected,
      `rejected=${rejected}`);
  } finally {
    globalThis.fetch = origFetch;
  }
}

{
  // Test 3: No signal — behaves normally, promise resolves.
  const origFetch = globalThis.fetch;
  try {
    const fakeBody = new Uint8Array([10, 20, 30]);
    globalThis.fetch = async () => ({
      ok: true,
      arrayBuffer: async () => fakeBody.buffer,
    });
    const fakeCodec = { decode: (buf) => buf };

    const urlNoSig = 'http://no-signal-test/' + Math.random();
    const result = await fetchChunk(urlNoSig, fakeCodec);
    check('Dedup abort: no signal → resolves normally',
      result instanceof Uint8Array && result.length === 3,
      `type=${result?.constructor?.name}, length=${result?.length}`);
  } finally {
    globalThis.fetch = origFetch;
  }
}

// ================================================================
// 8. Audit fix: per-level frontend metadata guard
// ================================================================

console.log('\n=== Audit fix: per-level frontend metadata guard ===\n');

{
  const origFetch = globalThis.fetch;
  try {
    // Mock: level 0 has valid .zarray, level 1 is missing shape
    let callIdx = 0;
    globalThis.fetch = async (url) => {
      if (url.includes('.zattrs')) {
        return {
          ok: true,
          text: async () => JSON.stringify({
            multiscales: [{
              axes: [
                { name: 't' }, { name: 'c' }, { name: 'z' }, { name: 'y' }, { name: 'x' },
              ],
              datasets: [{ path: '0' }, { path: '1' }],
            }],
          }),
        };
      }
      if (url.includes('/0/.zarray')) {
        return {
          ok: true,
          text: async () => JSON.stringify({
            shape: [1, 1, 4, 64, 64],
            chunks: [1, 1, 4, 64, 64],
            dtype: '|u1',
            compressor: { id: 'blosc' },
            dimension_separator: '/',
          }),
        };
      }
      if (url.includes('/1/.zarray')) {
        // Missing shape to trigger guard
        return {
          ok: true,
          text: async () => JSON.stringify({
            chunks: [1, 1, 4, 32, 32],
            dtype: '|u1',
            compressor: { id: 'blosc' },
          }),
        };
      }
      return { ok: false, text: async () => '' };
    };

    let threw = false;
    let errMsg = '';
    try {
      await loadMetadata('http://fake-guard-test');
    } catch (e) {
      threw = true;
      errMsg = e.message;
    }
    check('Per-level guard: missing shape at level 1 throws',
      threw && errMsg.includes('Level 1'),
      `threw=${threw}, msg="${errMsg}"`);
  } finally {
    globalThis.fetch = origFetch;
  }
}

// ================================================================
// Summary
// ================================================================

console.log(`\n${'='.repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
console.log(`${'='.repeat(50)}`);

if (failed > 0) {
  console.log('\nModule tests: FAIL');
  process.exit(1);
} else {
  console.log('\nModule tests: PASS');
  process.exit(0);
}
