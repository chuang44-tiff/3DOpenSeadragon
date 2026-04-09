/**
 * Tests for volume-assembler.js
 *
 * Tests 1-3:  Pure selectVolumeLevel — no HTTP, always run
 * Tests 11-12: Pure assembleVolume guards — no HTTP, always run
 * Tests 4-10: assembleVolume — requires HTTP server on port 7799
 * Tests 13-18: assembleVolume seam_cube — requires HTTP server on port 7799
 *   Run: python3 -m http.server 7799 --directory testDataset &
 *   Generate: python script/generate_3d_fixtures.py
 *
 * Run: node viewer/tests/test_volume_assembler.mjs
 */

import { selectVolumeLevel, selectFinestVolumeLevel, assembleVolume, MAX_VOLUME_VOXELS, MAX_VOLUME_BYTES } from '../src/3d/volume-assembler.js';
import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = join(__dirname, '..', '..');

const PORT = 7799;
const BASE_URL = `http://localhost:${PORT}`;

let passed = 0;
let failed = 0;
let skipped = 0;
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

function skip(name, reason) {
  console.log(`[SKIP] ${name} — ${reason}`);
  skipped++;
}

// ---------- Metadata builder helpers ----------

function makeLevel(shape, chunks) {
  return { shape, chunks };
}

// ---------- HTTP server helpers ----------

function startServer() {
  return new Promise((resolve, reject) => {
    const testDatasetDir = join(PROJECT_ROOT, 'testDataset');
    server = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', testDatasetDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timeout = setTimeout(() => resolve(), 1000);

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

/** Build a minimal OmeZarrMetadata-like object for assembleVolume */
async function loadMetadataForFixture(name) {
  const baseUrl = `${BASE_URL}/${name}.ome.zarr`;
  const zattrsResp = await fetch(`${baseUrl}/.zattrs`);
  if (!zattrsResp.ok) throw new Error(`Cannot load .zattrs for ${name}: HTTP ${zattrsResp.status}`);
  const zattrs = await zattrsResp.json();
  const datasets = zattrs.multiscales[0].datasets;

  const levels = [];
  for (const ds of datasets) {
    const zarrayResp = await fetch(`${baseUrl}/${ds.path}/.zarray`);
    if (!zarrayResp.ok) throw new Error(`Cannot load .zarray for ${name}/${ds.path}`);
    const zarray = await zarrayResp.json();
    levels.push({
      path: ds.path,
      shape: zarray.shape,
      chunks: zarray.chunks,
      dtype: zarray.dtype,
      compressor: zarray.compressor,
      dimensionSeparator: zarray.dimension_separator || '.',
    });
  }

  return { baseUrl, levels };
}

// ============================================================
// Tests 1-3: Pure selectVolumeLevel — no HTTP needed
// ============================================================

async function runPureTests() {
  console.log('\n=== Tests 1-3: selectVolumeLevel (pure function, no HTTP) ===\n');

  // Test 1: Single level that fits → returns 0
  {
    const levels = [makeLevel([1, 1, 32, 32, 32], [1, 1, 32, 32, 32])];
    const result = selectVolumeLevel(levels);
    const nC = levels[0].shape[1];
    const bytes = nC * 32 * 32 * 32;
    check(
      'Test 1: selectVolumeLevel single level → returns 0',
      result === 0,
      `nC×Z×Y×X=${nC}×32×32×32=${bytes} ≤ ${MAX_VOLUME_BYTES}, got ${result}`
    );
  }

  // Test 2: 4-level pyramid → returns coarsest fitting level (3)
  // nC=1, so bytes = Z×Y×X. All fit MAX_VOLUME_BYTES (1.8 GB).
  // With default budget, all levels fit; coarsest (3) wins.
  {
    const levels = [
      makeLevel([1, 1, 100, 512, 512], [1, 1, 64, 64, 64]),
      makeLevel([1, 1, 100, 256, 256], [1, 1, 64, 64, 64]),
      makeLevel([1, 1, 100, 128, 128], [1, 1, 64, 64, 64]),
      makeLevel([1, 1, 100, 64,  64],  [1, 1, 64, 64, 64]),
    ];
    const result = selectVolumeLevel(levels);
    const bytes2 = levels[2].shape[2] * levels[2].shape[3] * levels[2].shape[4];
    const bytes3 = levels[3].shape[2] * levels[3].shape[3] * levels[3].shape[4];
    check(
      'Test 2: selectVolumeLevel multi-level → returns coarsest fitting (3)',
      result === 3,
      `level2 bytes=${bytes2} fits, level3 bytes=${bytes3} also fits, coarser wins, got ${result}`
    );
  }

  // Test 3: All levels exceed budget → returns null
  // Also test custom maxBytes override
  {
    // nC=1, so bytes = Z*Y*X. Both levels exceed MAX_VOLUME_BYTES (1.8 GB = ~1.93B bytes).
    const levels = [
      makeLevel([1, 1, 500, 2200, 2200], [1, 1, 64, 64, 64]),  // 500*2200*2200 = 2.42B > 1.93B
      makeLevel([1, 1, 500, 2100, 2100], [1, 1, 64, 64, 64]),  // 500*2100*2100 = 2.205B > 1.93B
    ];
    const resultNull = selectVolumeLevel(levels);
    const minBytes = levels[1].shape[2] * levels[1].shape[3] * levels[1].shape[4];
    check(
      'Test 3a: selectVolumeLevel all exceed MAX_VOLUME_BYTES → returns null',
      resultNull === null,
      `smallest level bytes=${minBytes} > ${MAX_VOLUME_BYTES}, got ${resultNull}`
    );

    // Custom maxBytes override: pass 10_000_000 (nC=1, same as voxel count)
    // Both levels above exceed → add a smaller level that fits.
    const levelsWithSmall = [
      ...levels,
      makeLevel([1, 1, 500, 140, 140], [1, 1, 64, 64, 64]),  // 500*140*140 = 9.8M < 10M
    ];
    const resultCustom = selectVolumeLevel(levelsWithSmall, 10_000_000);
    check(
      'Test 3b: selectVolumeLevel custom maxBytes=10_000_000 → returns 2 (coarsest fitting)',
      resultCustom === 2,
      `got ${resultCustom}`
    );
  }

  // Test 3c: RGB levels — peak memory includes RGBA repack buffer (nC+4)*Z*Y*X
  {
    // RGB level that fits: nC=3, Z=100, Y=500, X=500
    // Spatial voxels = 100*500*500 = 25M
    // Peak memory = (3+4) * 25M = 175M — fits 1.8G (1.93B) byte budget
    const rgbFitLevel = makeLevel([1, 3, 100, 500, 500], [1, 3, 64, 64, 64]);

    // RGB level that exceeds: nC=3, Z=500, Y=1200, X=1200
    // Spatial voxels = 500*1200*1200 = 720M
    // Peak memory = (3+4) * 720M = 5.04B — exceeds 1.93B byte budget
    const rgbExceedLevel = makeLevel([1, 3, 500, 1200, 1200], [1, 3, 64, 64, 64]);

    const resultFit = selectVolumeLevel([rgbExceedLevel, rgbFitLevel]);
    const fitPeak = 7 * 100 * 500 * 500;
    const exceedPeak = 7 * 500 * 1200 * 1200;
    check(
      'Test 3c: selectVolumeLevel RGB — peak memory includes RGBA repack budget',
      resultFit === 1,
      `rgbExceed peak=${exceedPeak} > ${MAX_VOLUME_BYTES}, rgbFit peak=${fitPeak} ≤ ${MAX_VOLUME_BYTES}, got ${resultFit}`
    );

    // Verify that the exceed level alone returns null
    const resultNull = selectVolumeLevel([rgbExceedLevel]);
    check(
      'Test 3d: selectVolumeLevel RGB exceed alone → null',
      resultNull === null,
      `peak=${exceedPeak}, got ${resultNull}`
    );
  }

  // Test 11: assembleVolume rejects non-uint8 dtype
  {
    // Construct minimal metadata stub with dtype '<u2' (uint16)
    const stubMeta = {
      baseUrl: 'http://localhost:0',  // never reached — guard fires first
      levels: [{
        path: 's0',
        dtype: '<u2',
        shape: [1, 1, 32, 32, 32],
        chunks: [1, 1, 32, 32, 32],
        compressor: null,
        dimensionSeparator: '/',
      }],
    };
    let threw = false;
    let msg = '';
    try {
      await assembleVolume(stubMeta, 0);
    } catch (err) {
      threw = true;
      msg = err.message;
    }
    check(
      'Test 11: assembleVolume throws on dtype <u2 (not uint8)',
      threw && msg.includes('<u2') && msg.includes('not supported'),
      `threw=${threw}, msg="${msg}"`
    );
  }

  // Test 12: assembleVolume rejects per-channel chunks (cC < nC)
  {
    const stubMeta = {
      baseUrl: 'http://localhost:0',
      levels: [{
        path: 's0',
        dtype: '|u1',
        shape: [1, 3, 32, 32, 32],   // nC=3
        chunks: [1, 1, 32, 32, 32],  // cC=1 — per-channel, not packed
        compressor: null,
        dimensionSeparator: '/',
      }],
    };
    let threw = false;
    let msg = '';
    try {
      await assembleVolume(stubMeta, 0);
    } catch (err) {
      threw = true;
      msg = err.message;
    }
    check(
      'Test 12: assembleVolume throws on per-channel chunks (nC=3, cC=1)',
      threw && msg.includes('nC=3') && msg.includes('cC=1'),
      `threw=${threw}, msg="${msg}"`
    );
  }
}

// ============================================================
// Tests 4-10: assembleVolume — require HTTP server + fixtures
// Tests 13-18: assembleVolume seam_cube — require HTTP server + fixtures
// ============================================================

async function runHTTPTests() {
  console.log('\n=== Tests 4-10: assembleVolume (HTTP server required) ===\n');

  // Check fixtures exist
  const gradientExists = existsSync(join(PROJECT_ROOT, 'testDataset', 'gradient_cube.ome.zarr'));
  const anisoExists    = existsSync(join(PROJECT_ROOT, 'testDataset', 'aniso_slab.ome.zarr'));
  const rgbExists      = existsSync(join(PROJECT_ROOT, 'testDataset', 'rgb_cube.ome.zarr'));
  const seamExists     = existsSync(join(PROJECT_ROOT, 'testDataset', 'seam_cube.ome.zarr'));

  if (!gradientExists || !anisoExists || !rgbExists || !seamExists) {
    const missing = [
      !gradientExists && 'gradient_cube.ome.zarr',
      !anisoExists    && 'aniso_slab.ome.zarr',
      !rgbExists      && 'rgb_cube.ome.zarr',
      !seamExists     && 'seam_cube.ome.zarr',
    ].filter(Boolean);
    const msg = `Fixtures missing (${missing.join(', ')}). Run: python script/generate_3d_fixtures.py`;
    skip('Test 4: gradient_cube pixel values', msg);
    skip('Test 5: aniso_slab edge chunk padding', msg);
    skip('Test 6: progress callback fires', msg);
    skip('Test 7: rgb_cube R-channel at [0][0][15]', msg);
    skip('Test 8: abort signal cancels fetch', msg);
    skip('Test 9: gradient_cube tiny inline check', msg);
    skip('Test 10: aniso_slab center voxel == 200', msg);
    skip('Test 13: seam_cube buf length', msg);
    skip('Test 14: seam_cube x=31 last voxel of chunk 0', msg);
    skip('Test 15: seam_cube x=32 first voxel of chunk 1 (seam)', msg);
    skip('Test 16: seam_cube x=64 edge voxel lX=1', msg);
    skip('Test 17: seam_cube y=64 edge voxel lY=1', msg);
    skip('Test 18: seam_cube all x-values spot-check full plane', msg);
    return;
  }

  // Start HTTP server
  let serverStarted = false;
  try {
    await startServer();
    serverStarted = true;
    console.log(`HTTP server started on port ${PORT}\n`);
  } catch (err) {
    const msg = `Server start failed: ${err.message}`;
    skip('Test 4', msg); skip('Test 5', msg); skip('Test 6', msg);
    skip('Test 7', msg); skip('Test 8', msg); skip('Test 9', msg);
    skip('Test 10', msg);
    skip('Test 13', msg); skip('Test 14', msg); skip('Test 15', msg);
    skip('Test 16', msg); skip('Test 17', msg); skip('Test 18', msg);
    return;
  }

  try {
    // ----------------------------------------------------------
    // Test 4: gradient_cube — ZYX pixel layout correctness
    // ----------------------------------------------------------
    {
      const meta = await loadMetadataForFixture('gradient_cube');
      const buf = await assembleVolume(meta, 0);
      const Z = meta.levels[0].shape[2];
      const Y = meta.levels[0].shape[3];
      const X = meta.levels[0].shape[4];

      // Expected: buf[z*Y*X + y*X + x] === z for all (z,y,x)
      let allCorrect = true;
      // Spot-check a grid to keep test fast
      for (let z = 0; z < Z; z++) {
        const idx0 = z * Y * X;  // [z][0][0]
        const idxLast = z * Y * X + (Y-1) * X + (X-1);  // [z][Y-1][X-1]
        if (buf[idx0] !== z || buf[idxLast] !== z) { allCorrect = false; break; }
      }
      // Critical spot: buf[31*32*32 + 0*32 + 0] === 31, buf[0] === 0
      const val31 = buf[31 * Y * X];
      const val0  = buf[0];
      check(
        'Test 4: assembleVolume gradient_cube — ZYX layout (buf[z*Y*X+y*X+x] === z)',
        allCorrect && val31 === 31 && val0 === 0,
        `buf[0]=${val0} (expected 0), buf[31*Y*X]=${val31} (expected 31), allCorrect=${allCorrect}`
      );
    }

    // ----------------------------------------------------------
    // Test 5: aniso_slab — edge chunk zero-padding + background value
    // ----------------------------------------------------------
    {
      const meta = await loadMetadataForFixture('aniso_slab');
      const buf = await assembleVolume(meta, 0);
      const Z = meta.levels[0].shape[2];
      const Y = meta.levels[0].shape[3];
      const X = meta.levels[0].shape[4];

      // buf length = Z*Y*X = 16*64*64 = 65536
      const bg0 = buf[0];  // background = 10, not 0 (not incorrectly zero-padded)
      const sphereCenter = buf[8 * Y * X + 32 * X + 32];  // [z=8][y=32][x=32] = 200
      check(
        'Test 5: aniso_slab — edge chunk padding (bg=10 not 0) + correct buffer length',
        buf.length === Z * Y * X && bg0 === 10,
        `length=${buf.length} (expected ${Z*Y*X}), buf[0]=${bg0} (expected 10), sphere=${sphereCenter}`
      );
    }

    // ----------------------------------------------------------
    // Test 6: progress callback fires correctly
    // ----------------------------------------------------------
    {
      const meta = await loadMetadataForFixture('gradient_cube');
      // gradient_cube is 32×32×32 with chunk_xy=32, so single chunk → totalFetches=1
      const progressCalls = [];
      await assembleVolume(meta, 0, {
        onProgress: (p) => progressCalls.push({ ...p }),
      });
      check(
        'Test 6: progress callback fires with correct loaded/total',
        progressCalls.length === 1 && progressCalls[0].loaded === 1 && progressCalls[0].total === 1,
        `calls=${progressCalls.length}, last=${JSON.stringify(progressCalls[progressCalls.length - 1])}`
      );
    }

    // ----------------------------------------------------------
    // Test 7: rgb_cube — R-channel at [0][0][15] === 120
    // ----------------------------------------------------------
    {
      const meta = await loadMetadataForFixture('rgb_cube');
      const buf = await assembleVolume(meta, 0);
      const Z = meta.levels[0].shape[2];  // 32
      const Y = meta.levels[0].shape[3];  // 32
      const X = meta.levels[0].shape[4];  // 32
      const nC = meta.levels[0].shape[1]; // 3

      // Channel-major: R at offset 0, G at Z*Y*X, B at 2*Z*Y*X
      const planeSize = Z * Y * X;

      // R-channel: R[z][y][x] = x*8 — at [0][0][15] → 15*8=120
      const rAt0_0_15 = buf[0 * planeSize + 0 * Y * X + 0 * X + 15];
      // G-channel: G[z][y][x] = y*8 — at [0][15][0] → 15*8=120
      const gAt0_15_0 = buf[1 * planeSize + 0 * Y * X + 15 * X + 0];
      // B-channel: B[z][y][x] = z*8 — at [15][0][0] → 15*8=120
      const bAt15_0_0 = buf[2 * planeSize + 15 * Y * X + 0 * X + 0];

      check(
        'Test 7: rgb_cube R-channel [0][0][15]=120, G-channel [0][15][0]=120, B-channel [15][0][0]=120',
        nC === 3 && rAt0_0_15 === 120 && gAt0_15_0 === 120 && bAt15_0_0 === 120,
        `nC=${nC}, R[0][0][15]=${rAt0_0_15}, G[0][15][0]=${gAt0_15_0}, B[15][0][0]=${bAt15_0_0}`
      );
    }

    // ----------------------------------------------------------
    // Test 8: AbortSignal cancels fetch — throws AbortError
    // ----------------------------------------------------------
    {
      const meta = await loadMetadataForFixture('gradient_cube');
      const controller = new AbortController();
      // Abort before the fetch starts
      controller.abort();
      let threw = false;
      let isAbortError = false;
      try {
        await assembleVolume(meta, 0, { signal: controller.signal });
      } catch (err) {
        threw = true;
        isAbortError = err.name === 'AbortError';
      }
      check(
        'Test 8: AbortSignal causes assembleVolume to throw AbortError',
        threw && isAbortError,
        `threw=${threw}, isAbortError=${isAbortError}`
      );
    }

    // ----------------------------------------------------------
    // Test 9: gradient_cube — all z=0 plane values are 0
    // (Uses gradient_cube where value=z; z=0 plane all zeros)
    // ----------------------------------------------------------
    {
      const meta = await loadMetadataForFixture('gradient_cube');
      const buf = await assembleVolume(meta, 0);
      const Y = meta.levels[0].shape[3];
      const X = meta.levels[0].shape[4];

      // z=0 plane: all values should be 0
      let z0AllZero = true;
      for (let i = 0; i < Y * X; i++) {
        if (buf[i] !== 0) { z0AllZero = false; break; }
      }
      // z=31 plane: all values should be 31
      let z31AllThirtyOne = true;
      const z31Offset = 31 * Y * X;
      for (let i = 0; i < Y * X; i++) {
        if (buf[z31Offset + i] !== 31) { z31AllThirtyOne = false; break; }
      }
      check(
        'Test 9: gradient_cube z=0 plane all zero, z=31 plane all 31',
        z0AllZero && z31AllThirtyOne,
        `z0AllZero=${z0AllZero}, z31All31=${z31AllThirtyOne}`
      );
    }

    // ----------------------------------------------------------
    // Test 10: aniso_slab — sphere center voxel [z=8][y=32][x=32] === 200
    // ----------------------------------------------------------
    {
      const meta = await loadMetadataForFixture('aniso_slab');
      const buf = await assembleVolume(meta, 0);
      const Y = meta.levels[0].shape[3];
      const X = meta.levels[0].shape[4];

      const center = buf[8 * Y * X + 32 * X + 32];
      check(
        'Test 10: aniso_slab center voxel [8][32][32] === 200',
        center === 200,
        `buf[8*${Y}*${X}+32*${X}+32]=${center} (expected 200)`
      );
    }

    // ----------------------------------------------------------
    // Tests 13-18: seam_cube — chunk seam correctness (65³, chunk=32)
    //
    // Chunk layout: ceil(65/32)=3 per axis = 27 chunks total.
    //   xc=0: x0=0,  x1=32, lX=32  (full)
    //   xc=1: x0=32, x1=64, lX=32  (full, seam chunk)
    //   xc=2: x0=64, x1=65, lX=1   (single-voxel edge chunk)
    //
    // value[z][y][x] = x, so buf[z*65*65 + y*65 + x] === x
    // ----------------------------------------------------------
    {
      const meta = await loadMetadataForFixture('seam_cube');
      const buf  = await assembleVolume(meta, 0);
      const Z = meta.levels[0].shape[2];  // 65
      const Y = meta.levels[0].shape[3];  // 65
      const X = meta.levels[0].shape[4];  // 65

      // Helper: read voxel at arbitrary (z, y, x)
      const vox = (z, y, x) => buf[z * Y * X + y * X + x];

      // Test 13: buffer length is exactly 65³
      check(
        'Test 13: seam_cube buf.length === 65*65*65 === 274625',
        buf.length === 274625,
        `buf.length=${buf.length}`
      );

      // Test 14: x=31 — last voxel of chunk xc=0 (value should be 31)
      // Spot-check across multiple (z, y) to prove it is not a fluke
      const x31_z0_y0   = vox(0,  0,  31);
      const x31_z32_y32 = vox(32, 32, 31);
      const x31_z64_y64 = vox(64, 64, 31);
      check(
        'Test 14: seam_cube x=31 (last voxel of chunk xc=0) === 31 at multiple z,y',
        x31_z0_y0 === 31 && x31_z32_y32 === 31 && x31_z64_y64 === 31,
        `vox(0,0,31)=${x31_z0_y0}, vox(32,32,31)=${x31_z32_y32}, vox(64,64,31)=${x31_z64_y64}`
      );

      // Test 15: x=32 — first voxel of chunk xc=1 (seam; value should be 32)
      // This is the seam test: if copy logic has an off-by-one in srcOff or dstOff,
      // vox(z,y,32) will be 0 or wrong.
      const x32_z0_y0   = vox(0,  0,  32);
      const x32_z32_y32 = vox(32, 32, 32);
      const x32_z64_y64 = vox(64, 64, 32);
      check(
        'Test 15: seam_cube x=32 (first voxel of chunk xc=1, the seam) === 32 at multiple z,y',
        x32_z0_y0 === 32 && x32_z32_y32 === 32 && x32_z64_y64 === 32,
        `vox(0,0,32)=${x32_z0_y0}, vox(32,32,32)=${x32_z32_y32}, vox(64,64,32)=${x32_z64_y64}`
      );

      // Test 16: x=64 — single-voxel edge chunk (lX=1); value should be 64
      // If lX=1 subarray copy is broken, this voxel will be 0.
      const x64_z0_y0   = vox(0,  0,  64);
      const x64_z32_y32 = vox(32, 32, 64);
      const x64_z64_y64 = vox(64, 64, 64);
      check(
        'Test 16: seam_cube x=64 (edge chunk xc=2, lX=1) === 64 at multiple z,y',
        x64_z0_y0 === 64 && x64_z32_y32 === 64 && x64_z64_y64 === 64,
        `vox(0,0,64)=${x64_z0_y0}, vox(32,32,64)=${x64_z32_y32}, vox(64,64,64)=${x64_z64_y64}`
      );

      // Test 17: y=64 — single-row edge chunk (lY=1); value is still determined by x
      // Tests lY=1 path independently of the lX=1 path.
      const y64_z0_x0  = vox(0, 64, 0);   // x=0 → value=0
      const y64_z0_x31 = vox(0, 64, 31);  // x=31 → value=31
      const y64_z0_x32 = vox(0, 64, 32);  // x=32 → value=32 (seam)
      const y64_z0_x64 = vox(0, 64, 64);  // x=64 → value=64 (edge)
      check(
        'Test 17: seam_cube y=64 (edge chunk yc=2, lY=1) — x values still correct',
        y64_z0_x0 === 0 && y64_z0_x31 === 31 && y64_z0_x32 === 32 && y64_z0_x64 === 64,
        `vox(0,64,0)=${y64_z0_x0}, vox(0,64,31)=${y64_z0_x31}, vox(0,64,32)=${y64_z0_x32}, vox(0,64,64)=${y64_z0_x64}`
      );

      // Test 18: full-plane x-value spot-check at z=0 and z=64 (both edge planes)
      // Verifies that buf[z*Y*X + y*X + x] === x holds across the entire plane for
      // two boundary Z-slices. Catches any Z-chunk offset error at lZ=1 edges.
      let z0PlaneOk = true;
      let z64PlaneOk = true;
      for (let y = 0; y < Y && (z0PlaneOk || z64PlaneOk); y++) {
        for (let x = 0; x < X; x++) {
          if (vox(0,  y, x) !== x) { z0PlaneOk  = false; }
          if (vox(64, y, x) !== x) { z64PlaneOk = false; }
        }
      }
      check(
        'Test 18: seam_cube buf[z*65*65+y*65+x]===x for all (z=0) and all (z=64)',
        z0PlaneOk && z64PlaneOk,
        `z0PlaneOk=${z0PlaneOk}, z64PlaneOk=${z64PlaneOk}`
      );
    }

  } finally {
    stopServer();
  }
}

async function main() {
  console.log('\n=== Volume Assembler Tests (21 tests) ===');

  await runPureTests();
  await runHTTPTests();

  console.log(`\n=== Results: ${passed} passed, ${failed} failed, ${skipped} skipped ===\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
