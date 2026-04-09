/**
 * Browser-Simulation Test for RGB Viewer Pipeline
 *
 * Uses Node.js fetch + numcodecs to simulate exactly what the browser does:
 *   1. Fetch Zarr metadata from the HTTP data server
 *   2. Fetch and decompress chunk data
 *   3. Run the same renderTile RGB logic the viewer uses
 *   4. Verify pixel values match expected gradients / quadrants
 *
 * Requires:
 *   - Large RGB dataset served on localhost:9090
 *   - Small quadrant dataset served on localhost:9091
 *
 * Run from project root:
 *   node viewer/tests/test_rgb_browser_sim.mjs
 */

import { Blosc } from 'numcodecs';
import { castDecompressed, normalizeSlice, applyContrast, extractXZ, extractYZ } from '../src/contrast.js';

let passed = 0, failed = 0;
const results = [];

function check(name, condition, detail) {
  const status = condition ? 'PASS' : 'FAIL';
  const msg = `[${status}] ${name}${detail ? ' -- ' + detail : ''}`;
  console.log(msg);
  results.push({ name, status, detail: detail || '' });
  if (condition) passed++; else failed++;
}

/**
 * Simulate the RGB renderTile logic (same as zarr-tile-source.js).
 */
function renderTileRGB(typed, dtype, axis, sliceLocal, lz, ly, lx,
                       tileW, tileH, brightness, contrast) {
  const planeSize = lz * ly * lx;
  const pixelCount = tileW * tileH;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  for (let ch = 0; ch < 3; ch++) {
    const chBase = typed.subarray(ch * planeSize, (ch + 1) * planeSize);
    let fullSlice, srcStride;

    if (axis === 'xy') {
      const off = sliceLocal * ly * lx;
      fullSlice = chBase.subarray(off, off + ly * lx);
      srcStride = lx;
    } else if (axis === 'xz') {
      const r = extractXZ(chBase, sliceLocal, lz, ly, lx, tileW, tileH);
      fullSlice = r.slice; srcStride = r.srcStride;
    } else {
      const r = extractYZ(chBase, sliceLocal, lz, ly, lx, tileW, tileH);
      fullSlice = r.slice; srcStride = r.srcStride;
    }

    const norm = normalizeSlice(fullSlice, dtype);
    for (let row = 0; row < tileH; row++) {
      for (let col = 0; col < tileW; col++) {
        const si = row * srcStride + col;
        const di = row * tileW + col;
        rgba[di * 4 + ch] = applyContrast(norm[si], brightness, contrast);
      }
    }
  }
  for (let i = 0; i < pixelCount; i++) rgba[i * 4 + 3] = 255;
  return rgba;
}

// ================================================================
// Helpers
// ================================================================

async function fetchJSON(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${url}`);
  return resp.json();
}

async function fetchChunk(url, compressorConfig) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${url}`);
  const buf = await resp.arrayBuffer();
  const codec = Blosc.fromConfig(compressorConfig);
  return { compressed: buf, decoded: await codec.decode(buf) };
}

// ================================================================
console.log('\n======================================================');
console.log('  RGB Browser-Simulation Tests');
console.log('======================================================\n');

// ================================================================
// PART 1: Large RGB gradient dataset (localhost:9090)
// ================================================================
console.log('--- Part 1: Large RGB Gradient Dataset (port 9090) ---\n');

let zattrsLarge, zarrayLarge;
try {
  zattrsLarge = await fetchJSON('http://localhost:9090/.zattrs');
  zarrayLarge = await fetchJSON('http://localhost:9090/s0/.zarray');
} catch (e) {
  console.error('[ERROR] Cannot reach data server on :9090 --', e.message);
  process.exit(2);
}

// Test 1: .zattrs has multiscales with 5D shape
{
  const shape = zarrayLarge.shape;
  check('T-B1: .zattrs/.zarray present and parseable',
    !!zattrsLarge.multiscales && shape.length === 5,
    `shape=${JSON.stringify(shape)}`);

  check('T-B2: Shape has C=3',
    shape[1] === 3,
    `shape[1]=${shape[1]}`);
}

// Test 2: Chunk shape includes C=3
{
  const chunks = zarrayLarge.chunks;
  check('T-B3: Chunk shape includes C=3',
    chunks[1] === 3,
    `chunks=${JSON.stringify(chunks)}`);
}

// Test 3: Fetch and decompress a chunk
let decodedCorner, decodedMiddle;
{
  const compressor = zarrayLarge.compressor;
  const { compressed, decoded } = await fetchChunk(
    'http://localhost:9090/s0/0/0/0/0/0', compressor);
  decodedCorner = decoded;

  // Expected size for C=3, Z=50, Y=64, X=64
  const expectedSize = 3 * 50 * 64 * 64;
  check('T-B4: Decoded chunk size matches C=3 * Z*Y*X',
    decoded.byteLength === expectedSize,
    `decoded=${decoded.byteLength}, expected=${expectedSize}`);

  // Is it 3x grayscale?
  const grayscaleSize = 50 * 64 * 64;
  check('T-B5: Chunk is 3x grayscale size',
    decoded.byteLength === 3 * grayscaleSize,
    `${decoded.byteLength} = 3 * ${grayscaleSize}`);

  // Fetch middle chunk for blue square verification
  const mid = await fetchChunk('http://localhost:9090/s0/0/0/0/4/4', compressor);
  decodedMiddle = mid.decoded;
}

// Test 4: R gradient correct (increases along X)
{
  const u8 = new Uint8Array(decodedCorner);
  const planeSize = 50 * 64 * 64;
  // Corner chunk covers x=0..63 globally. R = floor(x * 255 / 511)
  const rAtX0 = u8[0];
  const rAtX32 = u8[32];
  const rAtX63 = u8[63];

  check('T-B6: R gradient -- increases along X',
    rAtX0 < rAtX32 && rAtX32 < rAtX63,
    `R[x=0]=${rAtX0}, R[x=32]=${rAtX32}, R[x=63]=${rAtX63}`);

  // Verify expected values
  const expectedX0 = Math.floor(0 * 255 / 511);
  const expectedX63 = Math.floor(63 * 255 / 511);
  check('T-B7: R gradient values match formula',
    rAtX0 === expectedX0 && rAtX63 === expectedX63,
    `R[0]=${rAtX0} (exp ${expectedX0}), R[63]=${rAtX63} (exp ${expectedX63})`);
}

// Test 5: G gradient correct (increases along Y)
{
  const u8 = new Uint8Array(decodedCorner);
  const planeSize = 50 * 64 * 64;
  // G channel starts at offset planeSize
  const gAtY0 = u8[planeSize + 0 * 64];
  const gAtY32 = u8[planeSize + 32 * 64];
  const gAtY63 = u8[planeSize + 63 * 64];

  check('T-B8: G gradient -- increases along Y',
    gAtY0 < gAtY32 && gAtY32 < gAtY63,
    `G[y=0]=${gAtY0}, G[y=32]=${gAtY32}, G[y=63]=${gAtY63}`);
}

// Test 6: Blue square in middle chunk
{
  const u8 = new Uint8Array(decodedMiddle);
  const planeSize = 50 * 64 * 64;
  // Middle chunk (4,4) covers x=256..319, y=256..319 -- inside the blue square
  const bCenter = u8[2 * planeSize + 32 * 64 + 32];

  check('T-B9: Blue square -- B=255 in center chunk',
    bCenter === 255,
    `B[center]=${bCenter}`);

  // Corner chunk should have B=0 (outside blue square)
  const u8corner = new Uint8Array(decodedCorner);
  const bCorner = u8corner[2 * planeSize + 0];
  check('T-B10: Blue square -- B=0 in corner chunk',
    bCorner === 0,
    `B[corner]=${bCorner}`);
}

// Test 7: RGB RGBA compositing via renderTile
{
  const u8 = castDecompressed(new Uint8Array(decodedCorner), '|u1');
  const lz = 50, ly = 64, lx = 64;

  // XY slice at z=0, tile covers full 64x64
  const rgba = renderTileRGB(u8, '|u1', 'xy', 0, lz, ly, lx, 64, 64, 0, 1.0);

  // Pixel at (y=0, x=32): R should be ~15, G should be 0, B should be 0
  const idx = (0 * 64 + 32) * 4;
  const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2], a = rgba[idx + 3];

  check('T-B11: renderTile RGB compositing -- R channel present',
    r > 0,
    `RGBA at (0,32)=(${r},${g},${b},${a})`);
  check('T-B12: renderTile RGB compositing -- alpha=255',
    a === 255,
    `A=${a}`);

  // Pixel at (y=32, x=0): R~0, G~15, B=0
  const idx2 = (32 * 64 + 0) * 4;
  check('T-B13: renderTile RGB compositing -- G channel at (32,0)',
    rgba[idx2 + 1] > 0 && rgba[idx2 + 0] === 0,
    `RGBA=(${rgba[idx2]},${rgba[idx2+1]},${rgba[idx2+2]},${rgba[idx2+3]})`);
}

// Test 8: XZ axis RGB extraction
{
  const u8 = castDecompressed(new Uint8Array(decodedCorner), '|u1');
  const lz = 50, ly = 64, lx = 64;

  // XZ slice at y=32 (sliceLocal=32), tile 64 wide (X) x 50 tall (Z)
  const rgba = renderTileRGB(u8, '|u1', 'xz', 32, lz, ly, lx, 64, 50, 0, 1.0);

  // Pixel at (z=0, x=32): R should be ~15, G should be ~15 (y=32 globally)
  const idx = (0 * 64 + 32) * 4;
  const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2], a = rgba[idx + 3];

  check('T-B14: XZ axis RGB -- has R and G components',
    r > 0 && g > 0,
    `RGBA at XZ(z=0,x=32)=(${r},${g},${b},${a})`);
  check('T-B15: XZ axis RGB -- alpha=255',
    a === 255,
    `A=${a}`);

  // Verify R increases along X in XZ view
  const rAtX0 = rgba[(0 * 64 + 0) * 4];
  const rAtX63 = rgba[(0 * 64 + 63) * 4];
  check('T-B16: XZ axis RGB -- R gradient along X preserved',
    rAtX0 < rAtX63,
    `R[x=0]=${rAtX0}, R[x=63]=${rAtX63}`);
}

// ================================================================
// PART 2: Small quadrant dataset (localhost:9091)
// ================================================================
console.log('\n--- Part 2: Small Quadrant Dataset (port 9091) ---\n');

let zarraySmall, decodedSmall;
try {
  const zattrsSmall = await fetchJSON('http://localhost:9091/.zattrs');
  zarraySmall = await fetchJSON('http://localhost:9091/s0/.zarray');

  check('T-B17: Small dataset .zattrs accessible',
    !!zattrsSmall.multiscales,
    'multiscales present');

  check('T-B18: Small dataset has C=3',
    zarraySmall.shape[1] === 3,
    `shape=${JSON.stringify(zarraySmall.shape)}`);

  const { decoded } = await fetchChunk(
    'http://localhost:9091/s0/0/0/0/0/0', zarraySmall.compressor);
  decodedSmall = decoded;
} catch (e) {
  console.log(`[SKIP] Small dataset server not reachable on :9091 -- ${e.message}`);
  console.log('       Start it with: cd /tmp/rgb_quadrant_test.ome.zarr && python3 ...');
}

if (decodedSmall) {
  const u8 = new Uint8Array(decodedSmall);
  const lz = zarraySmall.shape[2], ly = zarraySmall.shape[3], lx = zarraySmall.shape[4];
  const planeSize = lz * ly * lx;

  // Read raw channel values at quadrant centers
  // TL: (y=8, x=8) -> Red (255, 0, 0)
  const tlR = u8[0 * planeSize + 0 * ly * lx + 8 * lx + 8];
  const tlG = u8[1 * planeSize + 0 * ly * lx + 8 * lx + 8];
  const tlB = u8[2 * planeSize + 0 * ly * lx + 8 * lx + 8];

  check('T-B19: TL quadrant is Red',
    tlR === 255 && tlG === 0 && tlB === 0,
    `RGB=(${tlR},${tlG},${tlB})`);

  // TR: (y=8, x=48) -> Green (0, 255, 0)
  const trR = u8[0 * planeSize + 8 * lx + 48];
  const trG = u8[1 * planeSize + 8 * lx + 48];
  const trB = u8[2 * planeSize + 8 * lx + 48];

  check('T-B20: TR quadrant is Green',
    trR === 0 && trG === 255 && trB === 0,
    `RGB=(${trR},${trG},${trB})`);

  // BL: (y=48, x=8) -> Blue (0, 0, 255)
  const blR = u8[0 * planeSize + 48 * lx + 8];
  const blG = u8[1 * planeSize + 48 * lx + 8];
  const blB = u8[2 * planeSize + 48 * lx + 8];

  check('T-B21: BL quadrant is Blue',
    blR === 0 && blG === 0 && blB === 255,
    `RGB=(${blR},${blG},${blB})`);

  // BR: (y=48, x=48) -> White (255, 255, 255)
  const brR = u8[0 * planeSize + 48 * lx + 48];
  const brG = u8[1 * planeSize + 48 * lx + 48];
  const brB = u8[2 * planeSize + 48 * lx + 48];

  check('T-B22: BR quadrant is White',
    brR === 255 && brG === 255 && brB === 255,
    `RGB=(${brR},${brG},${brB})`);

  // Test 9: Full renderTile pipeline on small dataset
  {
    const typed = castDecompressed(new Uint8Array(decodedSmall), '|u1');
    const rgba = renderTileRGB(typed, '|u1', 'xy', 0, lz, ly, lx, lx, ly, 0, 1.0);

    // TL (y=8, x=8): should be red in RGBA
    const tlIdx = (8 * lx + 8) * 4;
    check('T-B23: renderTile TL -> Red RGBA',
      rgba[tlIdx] === 255 && rgba[tlIdx + 1] === 0 && rgba[tlIdx + 2] === 0 && rgba[tlIdx + 3] === 255,
      `RGBA=(${rgba[tlIdx]},${rgba[tlIdx+1]},${rgba[tlIdx+2]},${rgba[tlIdx+3]})`);

    // TR (y=8, x=48): should be green in RGBA
    const trIdx = (8 * lx + 48) * 4;
    check('T-B24: renderTile TR -> Green RGBA',
      rgba[trIdx] === 0 && rgba[trIdx + 1] === 255 && rgba[trIdx + 2] === 0 && rgba[trIdx + 3] === 255,
      `RGBA=(${rgba[trIdx]},${rgba[trIdx+1]},${rgba[trIdx+2]},${rgba[trIdx+3]})`);

    // BL (y=48, x=8): should be blue in RGBA
    const blIdx = (48 * lx + 8) * 4;
    check('T-B25: renderTile BL -> Blue RGBA',
      rgba[blIdx] === 0 && rgba[blIdx + 1] === 0 && rgba[blIdx + 2] === 255 && rgba[blIdx + 3] === 255,
      `RGBA=(${rgba[blIdx]},${rgba[blIdx+1]},${rgba[blIdx+2]},${rgba[blIdx+3]})`);

    // BR (y=48, x=48): should be white in RGBA
    const brIdx = (48 * lx + 48) * 4;
    check('T-B26: renderTile BR -> White RGBA',
      rgba[brIdx] === 255 && rgba[brIdx + 1] === 255 && rgba[brIdx + 2] === 255 && rgba[brIdx + 3] === 255,
      `RGBA=(${rgba[brIdx]},${rgba[brIdx+1]},${rgba[brIdx+2]},${rgba[brIdx+3]})`);
  }

  // Test 10: XZ axis on small dataset
  {
    const typed = castDecompressed(new Uint8Array(decodedSmall), '|u1');
    // XZ at y=8 (TL row): should see red for x<32, green for x>=32 across all z
    const rgba = renderTileRGB(typed, '|u1', 'xz', 8, lz, ly, lx, lx, lz, 0, 1.0);

    // (z=0, x=8) should be red
    const xzRedIdx = (0 * lx + 8) * 4;
    check('T-B27: XZ at y=8 -- (z=0,x=8) is Red',
      rgba[xzRedIdx] === 255 && rgba[xzRedIdx + 1] === 0 && rgba[xzRedIdx + 2] === 0,
      `RGBA=(${rgba[xzRedIdx]},${rgba[xzRedIdx+1]},${rgba[xzRedIdx+2]},${rgba[xzRedIdx+3]})`);

    // (z=0, x=48) should be green
    const xzGrnIdx = (0 * lx + 48) * 4;
    check('T-B28: XZ at y=8 -- (z=0,x=48) is Green',
      rgba[xzGrnIdx] === 0 && rgba[xzGrnIdx + 1] === 255 && rgba[xzGrnIdx + 2] === 0,
      `RGBA=(${rgba[xzGrnIdx]},${rgba[xzGrnIdx+1]},${rgba[xzGrnIdx+2]},${rgba[xzGrnIdx+3]})`);
  }
}

// ================================================================
// Summary
// ================================================================
console.log('\n======================================================');
console.log(`  Results: ${passed} passed, ${failed} failed out of ${passed + failed}`);
console.log('======================================================\n');

// Write machine-readable results for the report
const reportData = { passed, failed, total: passed + failed, results };
try {
  const { writeFileSync } = await import('fs');
  writeFileSync('/tmp/rgb_browser_sim_results.json', JSON.stringify(reportData, null, 2));
} catch { /* ignore write errors */ }

if (failed > 0) process.exit(1);
