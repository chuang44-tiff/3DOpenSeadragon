/**
 * Spike Stage 2: Proof-of-Life Test (Node.js, no browser)
 *
 * Verifies the core spike logic:
 *   1. Fetch metadata from a local HTTP server
 *   2. Parse .zattrs and .zarray
 *   3. Compute chunk coordinates for tile (0,0) at level 0
 *   4. Fetch and decode the chunk
 *   5. Extract XY slice
 *   6. Verify: correct size, non-zero pixels
 *
 * Run: node viewer/tests/test_spike_proof_of_life.mjs
 *
 * Requires: python3 http.server on port 9099 serving /tmp/spike_data.ome.zarr
 * The test starts and stops the server automatically.
 */

import Blosc from 'numcodecs/blosc';
import { spawn } from 'child_process';

const ZARR_ROOT = '/tmp/spike_data.ome.zarr';
const PORT = 9099; // use different port to avoid conflicts
const DATA_URL = `http://localhost:${PORT}`;
const Z_SLICE = 25;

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

function startServer() {
  return new Promise((resolve, reject) => {
    server = spawn('python3', ['-m', 'http.server', String(PORT)], {
      cwd: ZARR_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Give the server a moment to start
    const timeout = setTimeout(() => resolve(), 800);

    server.on('error', (err) => {
      clearTimeout(timeout);
      reject(new Error(`Failed to start HTTP server: ${err.message}`));
    });

    // Also resolve when stderr shows "Serving" (python http.server prints to stderr)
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

async function run() {
  console.log('Starting local HTTP server...');
  await startServer();
  console.log(`Server running on port ${PORT}\n`);

  try {
    // ---------- Test 1: Fetch and parse .zattrs ----------
    const zattrsText = await fetch(`${DATA_URL}/.zattrs`).then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    });
    const zattrs = JSON.parse(zattrsText);
    const multiscales = zattrs.multiscales[0];
    const datasets = multiscales.datasets;
    const numLevels = datasets.length;
    check(
      'Fetch and parse .zattrs via HTTP',
      numLevels > 0 && datasets[0].path,
      `${numLevels} levels: ${datasets.map(d => d.path).join(', ')}`
    );

    // ---------- Test 2: Fetch and parse .zarray ----------
    const level0Path = datasets[0].path;
    const zarrayText = await fetch(`${DATA_URL}/${level0Path}/.zarray`).then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    });
    const zarray = JSON.parse(zarrayText);
    const [T, C, Z, H, W] = zarray.shape;
    const [, , Zc, Yc, Xc] = zarray.chunks;
    check(
      'Fetch and parse .zarray via HTTP',
      W > 0 && H > 0 && Xc > 0 && Yc > 0,
      `shape=[${zarray.shape}], chunks=[${zarray.chunks}]`
    );

    // ---------- Test 3: Compute chunk coordinates for tile (0,0) ----------
    const xChunk = 0;
    const yChunk = 0;
    const zChunk = Math.floor(Z_SLICE / Zc);
    const zLocal = Z_SLICE % Zc;
    check(
      'Compute chunk coordinates for tile (0,0)',
      zChunk >= 0 && zLocal >= 0 && zLocal < Zc,
      `zChunk=${zChunk}, zLocal=${zLocal}, xChunk=${xChunk}, yChunk=${yChunk}`
    );

    // ---------- Test 4: Fetch and decode chunk via HTTP ----------
    const chunkUrl = `${DATA_URL}/${level0Path}/0/0/${zChunk}/${yChunk}/${xChunk}`;
    const chunkBuf = await fetch(chunkUrl).then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${chunkUrl}`);
      return r.arrayBuffer();
    });

    const codec = Blosc.fromConfig(zarray.compressor);
    let decoded = await codec.decode(new Uint8Array(chunkBuf));

    // byteOffset guard
    if (decoded.byteOffset !== 0) {
      decoded = new Uint8Array(decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + decoded.byteLength));
    }

    const expectedSize = zarray.chunks.reduce((a, b) => a * b, 1);
    check(
      'Fetch and decode chunk via HTTP',
      decoded instanceof Uint8Array && decoded.length === expectedSize,
      `compressed=${chunkBuf.byteLength}, decoded=${decoded.length}, expected=${expectedSize}`
    );

    // ---------- Test 5: Extract XY slice ----------
    const sliceOffset = zLocal * Yc * Xc;
    const sliceLength = Yc * Xc;
    const slice = decoded.subarray(sliceOffset, sliceOffset + sliceLength);
    check(
      'Extract XY slice at Z_SLICE',
      slice.length === sliceLength,
      `sliceLen=${sliceLength} (${Yc}x${Xc})`
    );

    // ---------- Test 6: Slice has non-zero pixels ----------
    let nonZeroCount = 0;
    for (let i = 0; i < slice.length; i++) {
      if (slice[i] !== 0) nonZeroCount++;
    }
    check(
      'Slice contains non-zero pixels',
      nonZeroCount > 0,
      `${nonZeroCount}/${slice.length} non-zero`
    );

    // ---------- Test 7: Grayscale-to-RGBA conversion ----------
    const pixelCount = Yc * Xc;
    const rgba = new Uint8ClampedArray(pixelCount * 4);
    for (let i = 0; i < pixelCount; i++) {
      rgba[i * 4] = slice[i];
      rgba[i * 4 + 1] = slice[i];
      rgba[i * 4 + 2] = slice[i];
      rgba[i * 4 + 3] = 255;
    }
    check(
      'Grayscale-to-RGBA conversion',
      rgba.length === pixelCount * 4 && rgba[3] === 255,
      `rgbaLen=${rgba.length}, alpha[0]=${rgba[3]}`
    );

    // ---------- Test 8: Level inversion maps to valid paths ----------
    const osdMaxLevel = numLevels - 1;
    const zarrLevelFromOsd0 = (numLevels - 1) - 0;
    const zarrLevelFromOsdMax = (numLevels - 1) - osdMaxLevel;
    check(
      'Level inversion — OSD level 0 -> zarr last level',
      datasets[zarrLevelFromOsd0] !== undefined,
      `osd=0 -> zarr=${zarrLevelFromOsd0} -> path="${datasets[zarrLevelFromOsd0].path}"`
    );
    check(
      'Level inversion — OSD maxLevel -> zarr level 0',
      datasets[zarrLevelFromOsdMax] !== undefined && datasets[zarrLevelFromOsdMax].path === level0Path,
      `osd=${osdMaxLevel} -> zarr=${zarrLevelFromOsdMax} -> path="${datasets[zarrLevelFromOsdMax].path}"`
    );

    // ---------- Test 9: Multiple levels have valid .zarray ----------
    let allLevelsOk = true;
    for (const ds of datasets) {
      const resp = await fetch(`${DATA_URL}/${ds.path}/.zarray`);
      if (!resp.ok) { allLevelsOk = false; break; }
      const za = JSON.parse(await resp.text());
      if (!za.shape || !za.chunks) { allLevelsOk = false; break; }
    }
    check(
      'All pyramid levels have valid .zarray',
      allLevelsOk,
      `checked ${datasets.length} levels`
    );

    // ---------- Test 10: Dtype detection from .zarray ----------
    check(
      'Dtype detection from .zarray (uint8 case)',
      typeof zarray.dtype === 'string' && zarray.dtype === '|u1',
      `dtype="${zarray.dtype}" — expected "|u1" for uint8`
    );

    // ---------- Test 11: Z_SLICE bounds clamping ----------
    {
      // Z_SLICE within bounds: no change
      const zDim = Z;
      let testSlice = 25;
      const clamped1 = Math.max(0, Math.min(testSlice, zDim - 1));
      const ok1 = clamped1 === 25;

      // Z_SLICE negative: clamp to 0
      testSlice = -5;
      const clamped2 = Math.max(0, Math.min(testSlice, zDim - 1));
      const ok2 = clamped2 === 0;

      // Z_SLICE too large: clamp to Z-1
      testSlice = zDim + 100;
      const clamped3 = Math.max(0, Math.min(testSlice, zDim - 1));
      const ok3 = clamped3 === zDim - 1;

      check(
        'Z_SLICE bounds clamping',
        ok1 && ok2 && ok3,
        `in-bounds: 25->${clamped1}, negative: -5->${clamped2}, over: ${zDim + 100}->${clamped3} (Z=${zDim})`
      );
    }

    // ---------- Test 12: Edge tile size computation ----------
    {
      // Simulate an image where dimensions are NOT divisible by chunk size
      const testW = 200;  // image width
      const testH = 150;  // image height
      const testTileW = 64; // chunk width
      const testTileH = 64; // chunk height

      // Last tile in X: xChunk = floor(200/64) = 3, tileW = 200 - 3*64 = 8
      const lastXChunk = Math.floor((testW - 1) / testTileW);
      const edgeTileW = Math.min(testTileW, testW - lastXChunk * testTileW);

      // Last tile in Y: yChunk = floor(150/64) = 2, tileH = 150 - 2*64 = 22
      const lastYChunk = Math.floor((testH - 1) / testTileH);
      const edgeTileH = Math.min(testTileH, testH - lastYChunk * testTileH);

      // Interior tile should be full size
      const interiorW = Math.min(testTileW, testW - 0 * testTileW);
      const interiorH = Math.min(testTileH, testH - 0 * testTileH);

      check(
        'Edge tile size computation for non-divisible dimensions',
        edgeTileW === 8 && edgeTileH === 22 && interiorW === 64 && interiorH === 64,
        `edge: ${edgeTileW}x${edgeTileH}, interior: ${interiorW}x${interiorH} (image: ${testW}x${testH}, chunk: ${testTileW}x${testTileH})`
      );
    }

  } finally {
    stopServer();
  }

  // ---------- Summary ----------
  console.log(`\n${'='.repeat(50)}`);
  console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  console.log(`${'='.repeat(50)}`);

  if (failed > 0) {
    console.log('\nStage 2 proof-of-life test: FAIL');
    process.exit(1);
  } else {
    console.log('\nStage 2 proof-of-life test: PASS');
    process.exit(0);
  }
}

run().catch(err => {
  console.error(`\nFATAL: ${err.message}`);
  console.error(err.stack);
  stopServer();
  process.exit(1);
});
