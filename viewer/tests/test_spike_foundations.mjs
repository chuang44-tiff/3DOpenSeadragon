/**
 * Spike Stage 1 Foundation Tests
 *
 * Verifies that all spike prerequisites work in pure Node.js (no browser).
 * Run: node viewer/tests/test_spike_foundations.mjs
 *
 * Exit 0 = all pass, Exit 1 = any failure.
 */

import Blosc from 'numcodecs/blosc';
import { readFileSync, existsSync } from 'fs';

const ZARR_ROOT = '/tmp/spike_data.ome.zarr';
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

// ---------- Test 1: Can import Blosc ----------
check('Import Blosc from numcodecs', typeof Blosc === 'function', `typeof Blosc = ${typeof Blosc}`);

// ---------- Load metadata ----------
const zarrayPath = `${ZARR_ROOT}/s0/.zarray`;
const zattrsPath = `${ZARR_ROOT}/.zattrs`;

if (!existsSync(zarrayPath) || !existsSync(zattrsPath)) {
  console.error(`\nERROR: Spike data not found at ${ZARR_ROOT}`);
  console.error('Run the pipeline first: make convert INPUT_DIR=testDataset/tiff_stack OUTPUT_PATH=/tmp/spike_data.ome.zarr');
  process.exit(1);
}

const zarray = JSON.parse(readFileSync(zarrayPath, 'utf8'));
const zattrs = JSON.parse(readFileSync(zattrsPath, 'utf8'));

// ---------- Test 6: Parse .zattrs and extract pyramid level paths ----------
const multiscales = zattrs.multiscales;
const datasets = multiscales?.[0]?.datasets;
const levelPaths = datasets?.map(d => d.path);
check(
  'Parse .zattrs — extract pyramid level paths',
  Array.isArray(levelPaths) && levelPaths.length > 0,
  `paths: [${levelPaths?.join(', ')}]`
);

// ---------- Test 7: Parse .zarray and extract chunks, dtype, compressor ----------
check(
  'Parse .zarray — chunks, dtype, compressor',
  Array.isArray(zarray.chunks) &&
    typeof zarray.dtype === 'string' &&
    zarray.compressor !== undefined,
  `chunks=${JSON.stringify(zarray.chunks)}, dtype=${zarray.dtype}, compressor.id=${zarray.compressor?.id}`
);

// ---------- Test 2: Can decode a real pipeline chunk ----------
const chunkPath = `${ZARR_ROOT}/s0/0/0/0/0/0`;
const rawChunk = readFileSync(chunkPath);
const codec = new Blosc();
const decoded = await codec.decode(rawChunk);

check(
  'Decode real pipeline chunk with Blosc',
  decoded instanceof Uint8Array && decoded.length > 0,
  `decoded ${rawChunk.length} -> ${decoded.length} bytes`
);

// ---------- Test 3: Decoded size matches expected ----------
const expectedSize = zarray.chunks.reduce((a, b) => a * b, 1);
check(
  'Decoded size matches chunks product',
  decoded.length === expectedSize,
  `decoded=${decoded.length}, expected=${expectedSize}`
);

// ---------- Test 4: Extract XY slice at given Z index ----------
const [, , Zc, Yc, Xc] = zarray.chunks;
const testZ = 25;
const zLocal = testZ % Zc;
const sliceOffset = zLocal * Yc * Xc;
const sliceLength = Yc * Xc;
const slice = decoded.subarray(sliceOffset, sliceOffset + sliceLength);

check(
  'XY slice extraction — correct offset math',
  slice.length === sliceLength && sliceOffset + sliceLength <= decoded.length,
  `z=${testZ}, zLocal=${zLocal}, offset=${sliceOffset}, sliceLen=${sliceLength}`
);

// ---------- Test 5: Slice pixel values are non-zero ----------
let nonZeroCount = 0;
for (let i = 0; i < slice.length; i++) {
  if (slice[i] !== 0) nonZeroCount++;
}
check(
  'Slice pixel values are non-zero (not all black)',
  nonZeroCount > 0,
  `${nonZeroCount}/${slice.length} non-zero pixels`
);

// ---------- Test 8: Grayscale-to-RGBA conversion produces correct buffer size ----------
const pixelCount = Yc * Xc;
const rgba = new Uint8ClampedArray(pixelCount * 4);
for (let i = 0; i < pixelCount; i++) {
  rgba[i * 4]     = slice[i]; // R
  rgba[i * 4 + 1] = slice[i]; // G
  rgba[i * 4 + 2] = slice[i]; // B
  rgba[i * 4 + 3] = 255;      // A
}
const expectedRgbaSize = pixelCount * 4;
check(
  'Grayscale-to-RGBA conversion — correct buffer size',
  rgba.length === expectedRgbaSize,
  `rgba=${rgba.length}, expected=${expectedRgbaSize} (${Yc}x${Xc}x4)`
);

// Verify alpha channel is all 255 and RGB channels match source
let rgbaCorrect = true;
for (let i = 0; i < Math.min(pixelCount, 100); i++) {
  if (rgba[i * 4] !== slice[i] || rgba[i * 4 + 1] !== slice[i] ||
      rgba[i * 4 + 2] !== slice[i] || rgba[i * 4 + 3] !== 255) {
    rgbaCorrect = false;
    break;
  }
}
check(
  'Grayscale-to-RGBA conversion — pixel values correct',
  rgbaCorrect,
  'first 100 pixels: R=G=B=source, A=255'
);

// ---------- Test 9: Level inversion formula ----------
const numLevels = datasets.length;
// OSD level 0 = smallest (zarr's last level), OSD maxLevel = zarr level 0
const testCases = [
  { osdLevel: 0, expectedZarr: numLevels - 1 },
  { osdLevel: numLevels - 1, expectedZarr: 0 },
  { osdLevel: Math.floor(numLevels / 2), expectedZarr: numLevels - 1 - Math.floor(numLevels / 2) },
];

let inversionCorrect = true;
const details = [];
for (const { osdLevel, expectedZarr } of testCases) {
  const zarrLevel = (numLevels - 1) - osdLevel;
  if (zarrLevel !== expectedZarr) {
    inversionCorrect = false;
  }
  details.push(`osd=${osdLevel}->zarr=${zarrLevel}(expect ${expectedZarr})`);
}

check(
  'Level inversion formula — numLevels-1-osdLevel',
  inversionCorrect,
  `numLevels=${numLevels}, ${details.join('; ')}`
);

// Verify the inverted level maps to a valid path
const zarrLevel0 = (numLevels - 1) - 0;
const zarrLevelMax = (numLevels - 1) - (numLevels - 1);
check(
  'Level inversion — maps to valid dataset paths',
  datasets[zarrLevel0] !== undefined && datasets[zarrLevelMax] !== undefined,
  `osd=0 -> path="${datasets[zarrLevel0].path}", osd=${numLevels - 1} -> path="${datasets[zarrLevelMax].path}"`
);

// ---------- Summary ----------
console.log(`\n${'='.repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
console.log(`${'='.repeat(50)}`);

if (failed > 0) {
  console.log('\nStage 1 GATE: FAIL');
  process.exit(1);
} else {
  console.log('\nStage 1 GATE: PASS — all foundations verified');
  process.exit(0);
}
