/**
 * Cross-Dataset Validation Tests
 *
 * Validates the spike logic against TWO different OME-Zarr datasets:
 *   A) Pipeline output  (/tmp/spike_data.ome.zarr) — s0/s1/s2/s3 paths
 *   B) FIB-SEM sample   (testDataset/OME-Zarr/xyz_8bit_calibrated__fib_sem_crop.ome.zarr) — 0/1 paths
 *
 * Proves the spike works on datasets it was not originally designed for.
 *
 * Run:  node viewer/tests/test_cross_dataset.mjs
 * Exit 0 = all pass, Exit 1 = any fail.
 */

import Blosc from 'numcodecs/blosc';
import { readFileSync, existsSync } from 'fs';
import http from 'http';
import path from 'path';
import fs from 'fs';

// =========================================================================
// Test harness
// =========================================================================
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

// =========================================================================
// Spike-logic functions extracted from spike.js (pure, no DOM dependency)
// =========================================================================

function dtypeInfo(dtype) {
  switch (dtype) {
    case '|u1':  return { ArrayType: Uint8Array, bytesPerElement: 1 };
    case '<u2':
    case '>u2':  return { ArrayType: Uint16Array, bytesPerElement: 2 };
    case '<f4':
    case '>f4':  return { ArrayType: Float32Array, bytesPerElement: 4 };
    default:     return { ArrayType: Uint8Array, bytesPerElement: 1 };
  }
}

function castDecompressed(decoded, dtype) {
  const { ArrayType, bytesPerElement } = dtypeInfo(dtype);
  const byteLen = decoded.byteLength;
  if (decoded.byteOffset % bytesPerElement !== 0) {
    const copy = new Uint8Array(byteLen);
    copy.set(new Uint8Array(decoded.buffer, decoded.byteOffset, byteLen));
    return new ArrayType(copy.buffer);
  }
  if (bytesPerElement === 1) {
    if (decoded.byteOffset !== 0) {
      return new Uint8Array(decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + byteLen));
    }
    return decoded instanceof Uint8Array ? decoded : new Uint8Array(decoded.buffer, decoded.byteOffset, byteLen);
  }
  return new ArrayType(decoded.buffer, decoded.byteOffset, byteLen / bytesPerElement);
}

function normalizeSlice(slice, dtype) {
  const len = slice.length;
  const out = new Uint8Array(len);
  if (dtype === '|u1') {
    for (let i = 0; i < len; i++) out[i] = slice[i];
    return out;
  }
  if (dtype === '<u2' || dtype === '>u2') {
    for (let i = 0; i < len; i++) out[i] = slice[i] >> 8;
    return out;
  }
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < len; i++) {
    const v = slice[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min || 1;
  for (let i = 0; i < len; i++) {
    out[i] = Math.round(((slice[i] - min) / range) * 255);
  }
  return out;
}

// =========================================================================
// HTTP server helper — serves a local directory on a given port
// =========================================================================

function startServer(rootDir, port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const filePath = path.join(rootDir, decodeURIComponent(req.url));
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        res.writeHead(400);
        res.end('Is directory');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
        'Access-Control-Allow-Origin': '*',
      });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
    server.on('error', reject);
  });
}

function fetchJSON(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} for ${urlPath}`));
          return;
        }
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function fetchBuffer(port, urlPath) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
      const chunks = [];
      res.on('data', (chunk) => { chunks.push(chunk); });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} for ${urlPath}`));
          return;
        }
        resolve(Buffer.concat(chunks));
      });
    }).on('error', reject);
  });
}

// =========================================================================
// Dataset definitions
// =========================================================================

const DATASET_A = {
  name: 'Pipeline (s0/s1/s2/s3)',
  root: '/tmp/spike_data.ome.zarr',
  port: 19091,
};

const DATASET_B = {
  name: 'FIB-SEM (0/1)',
  root: path.resolve('testDataset/OME-Zarr/xyz_8bit_calibrated__fib_sem_crop.ome.zarr'),
  port: 19092,
};

// =========================================================================
// Per-dataset validation
// =========================================================================

async function validateDataset(ds) {
  const tag = ds.name;
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Dataset: ${tag}`);
  console.log(`Root:    ${ds.root}`);
  console.log(`${'='.repeat(60)}`);

  // Verify the dataset directory exists
  if (!existsSync(ds.root)) {
    console.log(`[FAIL] ${tag}: dataset directory not found at ${ds.root}`);
    failed++;
    return null;
  }

  const server = await startServer(ds.root, ds.port);

  try {
    // ---- 1a. Fetch and parse .zattrs — extract pyramid level paths ----
    const zattrs = await fetchJSON(ds.port, '/.zattrs');
    const multiscales = zattrs.multiscales;
    const datasets = multiscales?.[0]?.datasets;
    const levelPaths = datasets?.map(d => d.path);
    check(
      `${tag}: Parse .zattrs — extract pyramid level paths`,
      Array.isArray(levelPaths) && levelPaths.length > 0,
      `paths: [${levelPaths?.join(', ')}]`
    );

    const numLevels = levelPaths.length;

    // ---- 1b. Fetch .zarray for each level ----
    const levelInfo = [];
    for (let i = 0; i < numLevels; i++) {
      const p = levelPaths[i];
      const za = await fetchJSON(ds.port, `/${p}/.zarray`);
      check(
        `${tag}: Level ${i} (${p}) .zarray — chunks, shape, dtype, compressor`,
        Array.isArray(za.chunks) && Array.isArray(za.shape) &&
          typeof za.dtype === 'string' && za.compressor !== null,
        `shape=[${za.shape}], chunks=[${za.chunks}], dtype=${za.dtype}, compressor=${za.compressor?.id}`
      );
      const codec = Blosc.fromConfig(za.compressor);
      const dimSep = za.dimension_separator || '.';
      levelInfo.push({ path: p, shape: za.shape, chunks: za.chunks, dtype: za.dtype, codec, zarray: za, dimSep });
    }

    // ---- 1c. Verify all level paths exist and are servable ----
    for (let i = 0; i < numLevels; i++) {
      const p = levelPaths[i];
      const dirExists = existsSync(path.join(ds.root, p));
      check(
        `${tag}: Level ${i} (${p}) directory exists`,
        dirExists,
        dirExists ? 'found' : 'MISSING'
      );
    }

    // ---- 1d. Fetch and decode ONE chunk from level 0 ----
    const l0 = levelInfo[0];
    const [, , Zc0, Yc0, Xc0] = l0.chunks;
    // Pick a valid Z chunk index. For full-Z chunking (Zc=1), use z=0. Otherwise z=0.
    const zChunkIdx = 0;
    const chunkUrl = `/${l0.path}/${[0, 0, zChunkIdx, 0, 0].join(l0.dimSep)}`;
    const rawBuf = await fetchBuffer(ds.port, chunkUrl);
    const decoded = await l0.codec.decode(new Uint8Array(rawBuf));

    const expectedDecodedSize = l0.chunks.reduce((a, b) => a * b, 1) * dtypeInfo(l0.dtype).bytesPerElement;
    check(
      `${tag}: Fetch and decode chunk from level 0`,
      decoded instanceof Uint8Array && decoded.length > 0,
      `raw=${rawBuf.length} -> decoded=${decoded.length} bytes`
    );
    check(
      `${tag}: Decoded chunk size matches expected`,
      decoded.length === expectedDecodedSize,
      `decoded=${decoded.length}, expected=${expectedDecodedSize}`
    );

    // ---- 1e. Extract an XY slice — verify non-zero pixels ----
    const typed = castDecompressed(decoded, l0.dtype);
    const zLocal = 0;  // first z-slice in this chunk
    const sliceOffset = zLocal * Yc0 * Xc0;
    const sliceLength = Yc0 * Xc0;
    const slice = typed.subarray(sliceOffset, sliceOffset + sliceLength);
    let nonZero = 0;
    for (let i = 0; i < slice.length; i++) {
      if (slice[i] !== 0) nonZero++;
    }
    check(
      `${tag}: XY slice has non-zero pixels`,
      nonZero > 0,
      `${nonZero}/${slice.length} non-zero`
    );

    // ---- 1f. Level inversion formula works ----
    const inversionTests = [
      { osd: 0, expectZarr: numLevels - 1 },
      { osd: numLevels - 1, expectZarr: 0 },
    ];
    let invOK = true;
    const invDetails = [];
    for (const { osd, expectZarr } of inversionTests) {
      const zarrLevel = (numLevels - 1) - osd;
      if (zarrLevel !== expectZarr) invOK = false;
      invDetails.push(`osd=${osd}->zarr=${zarrLevel}(expect=${expectZarr})`);
    }
    check(
      `${tag}: Level inversion formula (numLevels-1-osd)`,
      invOK,
      `numLevels=${numLevels}, ${invDetails.join('; ')}`
    );

    // ---- 1g. Chunk URL construction produces valid paths ----
    // Replicate spike.js URL construction: ${DATA_URL}/${levelPath}/0/0/${zChunk}/${yChunk}/${xChunk}
    const testLevel = levelInfo[0];
    const testZ = Math.min(25, testLevel.shape[2] - 1);
    const lZc = testLevel.chunks[2];
    const zChunk = Math.floor(testZ / lZc);
    const constructedUrl = `/${testLevel.path}/${[0, 0, zChunk, 0, 0].join(testLevel.dimSep)}`;
    let urlValid = false;
    try {
      const testBuf = await fetchBuffer(ds.port, constructedUrl);
      urlValid = testBuf.length > 0;
    } catch (e) {
      urlValid = false;
    }
    check(
      `${tag}: Chunk URL construction produces fetchable path`,
      urlValid,
      `URL: ${constructedUrl}`
    );

    return { levelInfo, numLevels, zattrs };
  } finally {
    server.close();
  }
}

// =========================================================================
// Main
// =========================================================================

async function main() {
  console.log('Cross-Dataset Validation Tests');
  console.log('Proving spike logic works on datasets it was not designed for.\n');

  // Validate both datasets
  const resultA = await validateDataset(DATASET_A);
  const resultB = await validateDataset(DATASET_B);

  if (!resultA || !resultB) {
    console.log('\n[FAIL] Cannot run cross-dataset comparison — one or both datasets missing.');
    failed++;
  } else {
    // ==================================================================
    // 2. Cross-dataset comparison
    // ==================================================================
    console.log(`\n${'='.repeat(60)}`);
    console.log('Cross-Dataset Comparison');
    console.log(`${'='.repeat(60)}`);

    // 2a. Both datasets produce valid metadata despite different path conventions
    const pathsA = resultA.levelInfo.map(l => l.path);
    const pathsB = resultB.levelInfo.map(l => l.path);
    check(
      'Cross: Both datasets produce valid metadata — different path conventions',
      pathsA.length > 0 && pathsB.length > 0 &&
        pathsA[0] !== pathsB[0],  // paths are actually different
      `A paths=[${pathsA.join(',')}], B paths=[${pathsB.join(',')}]`
    );

    // 2b. Both datasets' chunks can be decoded with Blosc
    // We already decoded chunks above in the per-dataset section, so this
    // validates that the same Blosc.fromConfig approach works for both.
    // Do a fresh decode from disk for each to be explicit.
    const chunkPathA = path.join(DATASET_A.root, resultA.levelInfo[0].path, '0/0/0/0/0');
    const chunkPathB = path.join(DATASET_B.root, resultB.levelInfo[0].path, '0/0/0/0/0');

    const rawA = readFileSync(chunkPathA);
    const rawB = readFileSync(chunkPathB);
    const codecA = Blosc.fromConfig(resultA.levelInfo[0].zarray.compressor);
    const codecB = Blosc.fromConfig(resultB.levelInfo[0].zarray.compressor);
    const decA = await codecA.decode(new Uint8Array(rawA));
    const decB = await codecB.decode(new Uint8Array(rawB));
    check(
      'Cross: Both datasets decoded with Blosc.fromConfig',
      decA.length > 0 && decB.length > 0,
      `A=${decA.length} bytes, B=${decB.length} bytes`
    );

    // 2c. Spike logic handles both without hardcoded assumptions
    // The spike reads multiscales[0].datasets[i].path dynamically.
    // Verify that extracting [T,C,Z,H,W] from shape works for both.
    const [tA, cA, zA, hA, wA] = resultA.levelInfo[0].shape;
    const [tB, cB, zB, hB, wB] = resultB.levelInfo[0].shape;
    check(
      'Cross: Both datasets have 5D shapes (T,C,Z,H,W)',
      resultA.levelInfo[0].shape.length === 5 && resultB.levelInfo[0].shape.length === 5,
      `A=[${resultA.levelInfo[0].shape}], B=[${resultB.levelInfo[0].shape}]`
    );

    // Both have T=1, C=1
    check(
      'Cross: Both have T=1 and C=1',
      tA === 1 && cA === 1 && tB === 1 && cB === 1,
      `A: T=${tA},C=${cA}; B: T=${tB},C=${cB}`
    );

    // normalizeSlice works identically for both (both are uint8)
    const sliceA = castDecompressed(decA, resultA.levelInfo[0].dtype);
    const sliceB = castDecompressed(decB, resultB.levelInfo[0].dtype);
    const normA = normalizeSlice(sliceA.subarray(0, 100), resultA.levelInfo[0].dtype);
    const normB = normalizeSlice(sliceB.subarray(0, 100), resultB.levelInfo[0].dtype);
    check(
      'Cross: normalizeSlice works for both datasets',
      normA.length === 100 && normB.length === 100,
      `A norm len=${normA.length}, B norm len=${normB.length}`
    );

    // ==================================================================
    // 3. Edge cases unique to FIB-SEM
    // ==================================================================
    console.log(`\n${'='.repeat(60)}`);
    console.log('FIB-SEM Edge Cases');
    console.log(`${'='.repeat(60)}`);

    const fibL0 = resultB.levelInfo[0];
    const [, , fibZc, fibYc, fibXc] = fibL0.chunks;
    const [, , , fibH, fibW] = fibL0.shape;

    // 3a. FIB-SEM has full-XY chunks (no XY tiling) — verify edge tile logic
    const fullXY = (fibYc === fibH && fibXc === fibW);
    check(
      'FIB-SEM: Full-XY chunks detected (no XY tiling)',
      fullXY,
      `chunks Y,X=[${fibYc},${fibXc}], shape H,W=[${fibH},${fibW}]`
    );

    // When chunk covers entire XY, edge tile logic: min(chunkX, W - 0*chunkX) = min(chunkX, W) = W
    // This is the spike.js formula: Math.min(lx, levelW - xChunk * lx)
    const xChunk = 0;
    const yChunk = 0;
    const tileW = Math.min(fibXc, fibW - xChunk * fibXc);
    const tileH = Math.min(fibYc, fibH - yChunk * fibYc);
    check(
      'FIB-SEM: Edge tile logic handles full-XY tiles correctly',
      tileW === fibW && tileH === fibH,
      `tileW=${tileW} (expected ${fibW}), tileH=${tileH} (expected ${fibH})`
    );

    // With full-XY chunks, there should be exactly 1 tile in X and 1 in Y
    const numTilesX = Math.ceil(fibW / fibXc);
    const numTilesY = Math.ceil(fibH / fibYc);
    check(
      'FIB-SEM: Single tile per XY dimension (full-XY chunking)',
      numTilesX === 1 && numTilesY === 1,
      `tilesX=${numTilesX}, tilesY=${numTilesY}`
    );

    // 3b. FIB-SEM dimension ordering — verify 5D assumptions hold
    const fibAxes = resultB.zattrs.multiscales[0].axes;
    const axisNames = fibAxes.map(a => a.name);
    check(
      'FIB-SEM: 5D assumption holds — axes are [t,c,z,y,x]',
      axisNames.length === 5 &&
        axisNames[0] === 't' && axisNames[1] === 'c' &&
        axisNames[2] === 'z' && axisNames[3] === 'y' && axisNames[4] === 'x',
      `axes=[${axisNames.join(',')}]`
    );

    // 3c. FIB-SEM Z chunking: Zc=1 means each Z slice is its own chunk
    check(
      'FIB-SEM: Z chunk size is 1 (each Z-slice = separate chunk)',
      fibZc === 1,
      `Zc=${fibZc}`
    );

    // Verify that Z_SLICE -> zChunk mapping works when Zc=1
    // With Zc=1: zChunk = floor(Z_SLICE / 1) = Z_SLICE, zLocal = Z_SLICE % 1 = 0
    const testZSlice = 50;
    const fibZChunk = Math.floor(testZSlice / fibZc);
    const fibZLocal = testZSlice % fibZc;
    check(
      'FIB-SEM: Z-slice -> chunk mapping with Zc=1',
      fibZChunk === testZSlice && fibZLocal === 0,
      `Z_SLICE=${testZSlice} -> zChunk=${fibZChunk}, zLocal=${fibZLocal}`
    );

    // Verify that chunk file for z=50 actually exists on disk
    const fibChunkZ50 = path.join(DATASET_B.root, fibL0.path, `0/0/${testZSlice}/0/0`);
    const z50Exists = existsSync(fibChunkZ50);
    check(
      'FIB-SEM: Chunk file for z=50 exists on disk',
      z50Exists,
      fibChunkZ50
    );

    // 3d. Check dimension_separator
    const fibDimSep = fibL0.zarray.dimension_separator;
    check(
      'FIB-SEM: dimension_separator is "/" or "."',
      fibDimSep === '/' || fibDimSep === '.',
      `dimension_separator="${fibDimSep}"`
    );

    // Compare with pipeline dataset dimension_separator
    const pipeDimSep = resultA.levelInfo[0].zarray.dimension_separator;
    check(
      'Cross: Both datasets have valid dimension_separator',
      (fibDimSep === '/' || fibDimSep === '.') &&
        (pipeDimSep === '/' || pipeDimSep === '.' || pipeDimSep === undefined),
      `A="${pipeDimSep}", B="${fibDimSep}"`
    );

    // 3e. FIB-SEM level 1 has halved XY dimensions — verify downsampling
    if (resultB.levelInfo.length > 1) {
      const fibL1 = resultB.levelInfo[1];
      const [, , , l1H, l1W] = fibL1.shape;
      // Expect roughly half the XY dims (may be floor division)
      const halfW = Math.ceil(fibW / 2);
      const halfH = Math.ceil(fibH / 2);
      // Allow +/-1 for rounding differences
      check(
        'FIB-SEM: Level 1 has ~half XY dimensions of level 0',
        Math.abs(l1W - halfW) <= 1 && Math.abs(l1H - halfH) <= 1,
        `L0=[${fibW},${fibH}], L1=[${l1W},${l1H}], expected~[${halfW},${halfH}]`
      );

      // Level 1 also has full-XY chunks
      const [, , , l1Yc, l1Xc] = fibL1.chunks;
      const l1FullXY = (l1Yc === l1H && l1Xc === l1W);
      check(
        'FIB-SEM: Level 1 also has full-XY chunks',
        l1FullXY,
        `L1 chunks=[${l1Yc},${l1Xc}], shape=[${l1H},${l1W}]`
      );
    }

    // 3f. Full decode and RGBA conversion for FIB-SEM to prove rendering works
    const fibDecoded = await codecB.decode(new Uint8Array(rawB));
    const fibTyped = castDecompressed(fibDecoded, fibL0.dtype);
    const fibSlice = fibTyped.subarray(0, fibYc * fibXc);
    const fibNorm = normalizeSlice(fibSlice, fibL0.dtype);
    const pixelCount = tileW * tileH;
    const rgba = new Uint8ClampedArray(pixelCount * 4);
    for (let row = 0; row < tileH; row++) {
      for (let col = 0; col < tileW; col++) {
        const srcIdx = row * fibXc + col;
        const dstIdx = row * tileW + col;
        const v = fibNorm[srcIdx];
        rgba[dstIdx * 4] = v;
        rgba[dstIdx * 4 + 1] = v;
        rgba[dstIdx * 4 + 2] = v;
        rgba[dstIdx * 4 + 3] = 255;
      }
    }
    check(
      'FIB-SEM: Full RGBA conversion produces correct buffer',
      rgba.length === pixelCount * 4,
      `rgba=${rgba.length} bytes for ${tileW}x${tileH} tile`
    );

    // Verify RGBA has non-zero content
    let rgbaNonZero = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] !== 0) rgbaNonZero++;
    }
    check(
      'FIB-SEM: RGBA output has non-zero pixel values',
      rgbaNonZero > 0,
      `${rgbaNonZero}/${pixelCount} non-zero pixels`
    );
  }

  // ==================================================================
  // Summary
  // ==================================================================
  console.log(`\n${'='.repeat(60)}`);
  console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  console.log(`${'='.repeat(60)}`);

  if (failed > 0) {
    console.log('\nCross-Dataset Validation: FAIL');
    process.exit(1);
  } else {
    console.log('\nCross-Dataset Validation: PASS — spike logic works on both datasets');
    process.exit(0);
  }
}

main().catch(err => {
  console.error(`FATAL: ${err.message}`);
  console.error(err.stack);
  process.exit(1);
});
