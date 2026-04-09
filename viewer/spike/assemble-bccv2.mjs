/**
 * assemble-bccv2.mjs — BCCV2 manual stress script for volume-assembler.js
 *
 * Tests selectVolumeLevel + assembleVolume against a large real-world dataset
 * (BCCV2 or similar large OME-Zarr stored in testDataset/BCCV2_viewer/).
 *
 * Usage:
 *   # Serve BCCV2 data first:
 *   python3 -m http.server 8888 --directory testDataset/BCCV2_viewer &
 *   node viewer/spike/assemble-bccv2.mjs
 *
 * Expected output:
 *   selectVolumeLevel returned null         (BCCV2 too large for any level)
 *   OR
 *   selectVolumeLevel returned <index>      (level fits budget)
 *   Assembled volume: nC×Z×Y×X voxels
 *   Chunk count: <N>
 *   Elapsed: <T>s
 */

import { selectVolumeLevel, assembleVolume, MAX_VOLUME_VOXELS } from '../src/3d/volume-assembler.js';

const BASE_URL = process.argv[2] || 'http://localhost:8888';
const DATASET_NAME = process.argv[3] || '';  // e.g. 'BCCV2.ome.zarr' relative to server root

async function loadMetadata(baseUrl) {
  const zattrsResp = await fetch(`${baseUrl}/.zattrs`);
  if (!zattrsResp.ok) throw new Error(`Cannot load .zattrs: HTTP ${zattrsResp.status}`);
  const zattrs = await zattrsResp.json();
  const datasets = zattrs.multiscales[0].datasets;

  const levels = [];
  for (const ds of datasets) {
    const zarrayResp = await fetch(`${baseUrl}/${ds.path}/.zarray`);
    if (!zarrayResp.ok) throw new Error(`Cannot load .zarray for ${ds.path}`);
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

async function main() {
  const datasetUrl = DATASET_NAME ? `${BASE_URL}/${DATASET_NAME}` : BASE_URL;
  console.log(`\n=== BCCV2 Volume Assembler Stress Test ===`);
  console.log(`Dataset: ${datasetUrl}\n`);

  let metadata;
  try {
    metadata = await loadMetadata(datasetUrl);
  } catch (err) {
    console.error(`[ERROR] Failed to load metadata: ${err.message}`);
    console.error('Make sure the server is running and the dataset path is correct.');
    process.exit(1);
  }

  console.log(`Pyramid levels: ${metadata.levels.length}`);
  for (let i = 0; i < metadata.levels.length; i++) {
    const lvl = metadata.levels[i];
    const [, nC, Z, Y, X] = lvl.shape;
    console.log(`  Level ${i} (${lvl.path}): ${nC}ch × ${Z}×${Y}×${X}`);
  }

  const levelIndex = selectVolumeLevel(metadata.levels);
  if (levelIndex === null) {
    console.log(`\nselectVolumeLevel returned null`);
    console.log(`All pyramid levels exceed MAX_VOLUME_VOXELS (${MAX_VOLUME_VOXELS}).`);
    console.log(`CPU downsample needed before GPU upload.`);
    // Attempt assembly of the coarsest level anyway (for timing, with a large cap)
    const coarsestIdx = metadata.levels.length - 1;
    const lvl = metadata.levels[coarsestIdx];
    const [, nC, Z, Y, X] = lvl.shape;
    console.log(`\nAttempting coarsest level (${lvl.path}): ${nC}ch × ${Z}×${Y}×${X} = ${nC*Z*Y*X} voxels`);
    if (nC * Z * Y * X > 256 * 1024 * 1024) {
      console.log(`Skipping assembly: would exceed 256 MB limit.`);
      return;
    }
    await runAssembly(metadata, coarsestIdx);
  } else {
    console.log(`\nselectVolumeLevel returned ${levelIndex} (${metadata.levels[levelIndex].path})`);
    await runAssembly(metadata, levelIndex);
  }
}

async function runAssembly(metadata, levelIndex) {
  const lvl = metadata.levels[levelIndex];
  const [, nC, Z, Y, X] = lvl.shape;
  const [, , cZ, cY, cX] = lvl.chunks;
  const totalChunks = Math.ceil(Z/cZ) * Math.ceil(Y/cY) * Math.ceil(X/cX);

  console.log(`Assembling: ${nC}ch × ${Z}×${Y}×${X} voxels, ${totalChunks} chunk fetches`);

  const t0 = Date.now();
  let lastPct = -1;

  const buf = await assembleVolume(metadata, levelIndex, {
    onProgress: ({ loaded, total }) => {
      const pct = Math.round((loaded / total) * 100);
      if (pct !== lastPct && pct % 10 === 0) {
        process.stdout.write(`  Progress: ${pct}% (${loaded}/${total})\n`);
        lastPct = pct;
      }
    },
  });

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\nAssembled shape: ${nC} channels × ${Z}×${Y}×${X}`);
  console.log(`Chunk count: ${totalChunks}`);
  console.log(`Buffer size: ${(buf.length / 1024 / 1024).toFixed(1)} MB`);
  console.log(`Elapsed: ${elapsed}s`);

  // Sanity-check: at least some voxels are non-zero
  let nonZero = 0;
  for (let i = 0; i < Math.min(buf.length, 10000); i++) {
    if (buf[i] !== 0) nonZero++;
  }
  console.log(`Non-zero in first 10K voxels: ${nonZero}`);
  console.log(`\n[${elapsed < 30 ? 'PASS' : 'WARN'}] Elapsed ${elapsed}s (target <30s)`);
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
