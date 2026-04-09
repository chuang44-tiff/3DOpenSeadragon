/**
 * volume-assembler.js — Fetch + assemble full 3D volume from OME-Zarr chunks
 *
 * Fetches all spatial chunks for a given pyramid level and assembles them
 * into a flat Uint8Array in channel-major, Z×Y×X order.
 *
 * Does NOT use the 2D LRU tile cache (Decision 3 — avoid cache pollution).
 * Uses its own fetch() + createCodec() pipeline directly.
 *
 * Exports: selectVolumeLevel, selectFinestVolumeLevel, assembleVolume, MAX_VOLUME_BYTES, MAX_VOLUME_VOXELS (deprecated)
 */

import { castDecompressed } from '../contrast.js';
import { createCodec } from '../chunk-fetcher.js';

/** @deprecated Use MAX_VOLUME_BYTES instead */
export const MAX_VOLUME_VOXELS = 32 * 1024 * 1024;

/** Maximum assembly buffer size in bytes (uint8): 1.8 GB — V8 TypedArray safe limit.
 *  For RGB data (nC=3), actual buffer = nC × Z × Y × X bytes, so the channel count
 *  must be included in the budget comparison to avoid exceeding V8's ~2 GB limit. */
export const MAX_VOLUME_BYTES = 1.8 * 1024 * 1024 * 1024;

/**
 * Select the coarsest pyramid level whose assembly buffer fits maxBytes.
 * Iterates finest→coarsest (i=0 to i=N), keeps overwriting best for every
 * level that fits — so the result is the coarsest level that still fits.
 *
 * Buffer size = nC × Z × Y × X bytes (uint8). For RGB data (nC=3), the buffer
 * is 3× larger than the spatial voxel count. The channel count MUST be included
 * in the budget comparison to avoid exceeding V8's ~2 GB TypedArray limit.
 *
 * @param {Array<{shape: number[]}>} levels - metadata.levels (OmeZarrLevel objects)
 * @param {number} [maxBytes=MAX_VOLUME_BYTES] - Maximum assembly buffer size in bytes
 * @returns {number|null} Level index, or null if no level fits (CPU downsample needed)
 */
export function selectVolumeLevel(levels, maxBytes = MAX_VOLUME_BYTES) {
  if (!levels || !levels.length) return null;
  let best = null;
  for (let i = 0; i < levels.length; i++) {
    // shape is [T, C, Z, Y, X] — use explicit indices, NOT destructuring
    // Destructuring `const [z, y, x] = shape` would assign T→z, C→y, Z→x (wrong!)
    if (levels[i].shape.length < 5) continue;  // guard: skip malformed/4D shapes
    const nC = levels[i].shape[1] || 1;  // channel count (1 for grayscale, 3 for RGB)
    const z = levels[i].shape[2];  // Z dimension
    const y = levels[i].shape[3];  // Y dimension
    const x = levels[i].shape[4];  // X dimension
    const MAX_DIM = 65536;  // 64K per axis — prevents integer overflow in multiplication
    if (z > MAX_DIM || y > MAX_DIM || x > MAX_DIM) continue;
    // Peak memory for RGB: assembly buffer (nC*Z*Y*X) + RGBA repack buffer (4*Z*Y*X).
    // Both exist simultaneously during packRGBA8, so total peak = (nC+4)*Z*Y*X.
    // For grayscale (nC=1): no repack needed, peak = Z*Y*X.
    const spatialVoxels = z * y * x;
    const peakSize = (nC > 1) ? (nC + 4) * spatialVoxels : nC * spatialVoxels;
    if (peakSize <= maxBytes) best = i;  // keep advancing to coarser levels
  }
  return best;  // null → CPU downsample needed (no level fits)
}

/**
 * Select the FINEST pyramid level whose assembly buffer fits maxBytes.
 * Iterates from finest (i=0) to coarsest, returns FIRST that fits.
 * Returns null if no level fits.
 *
 * Buffer size = nC × Z × Y × X bytes (uint8). See selectVolumeLevel for details.
 *
 * @param {Array<{shape: number[]}>} levels - metadata.levels (OmeZarrLevel objects)
 * @param {number} [maxBytes=MAX_VOLUME_BYTES] - Maximum assembly buffer size in bytes
 * @returns {number|null} Level index, or null if no level fits
 */
export function selectFinestVolumeLevel(levels, maxBytes = MAX_VOLUME_BYTES) {
  if (!levels || !levels.length) return null;
  for (let i = 0; i < levels.length; i++) {
    if (levels[i].shape.length < 5) continue;
    const nC = levels[i].shape[1] || 1;  // channel count
    const z = levels[i].shape[2];
    const y = levels[i].shape[3];
    const x = levels[i].shape[4];
    const MAX_DIM = 65536;  // 64K per axis — prevents integer overflow in multiplication
    if (z > MAX_DIM || y > MAX_DIM || x > MAX_DIM) continue;
    // Peak memory for RGB: assembly buffer (nC*Z*Y*X) + RGBA repack buffer (4*Z*Y*X).
    // For grayscale (nC=1): no repack needed, peak = Z*Y*X.
    const spatialVoxels = z * y * x;
    const peakSize = (nC > 1) ? (nC + 4) * spatialVoxels : nC * spatialVoxels;
    if (peakSize <= maxBytes) return i;
  }
  return null;
}

/**
 * Fetch all chunks for the given pyramid level and assemble into a flat Uint8Array
 * in channel-major, Z×Y×X order (all channel-0 voxels first, then channel-1, etc.).
 *
 * Output buffer layout:
 *   buf[ch * Z*Y*X  +  z * Y*X  +  y * X  +  x]
 *
 * Edge chunks at Z/Y/X boundaries are zero-padded to chunk dimensions during
 * assembly; only the valid region is copied into the output buffer.
 *
 * Does NOT use the 2D LRU tile cache — fetches directly to avoid cache pollution.
 *
 * @param {object} metadata     - Parsed metadata from ome-zarr-metadata.js
 * @param {number} levelIndex   - Index into metadata.levels (0=finest, N=coarsest)
 * @param {object} [opts={}]
 * @param {AbortSignal} [opts.signal]     - Cancels all in-flight fetches if aborted
 * @param {function} [opts.onProgress]    - Called with { loaded, total } per chunk
 * @returns {Promise<Uint8Array>}         - Channel-major flat buffer, ZYX order
 * @throws {Error} if any chunk fetch fails (no silent zero-fill)
 */
export async function assembleVolume(metadata, levelIndex, { signal, onProgress } = {}) {
  const level = metadata.levels[levelIndex];
  const levelPath = level.path;                      // e.g. 's3'
  const dimSep = level.dimensionSeparator || '.';    // per IMPL-DECISION 26
  const dtype = level.dtype;                         // e.g. '|u1', '<u2'

  // Only uint8 is supported. Uint16, float32, etc. require wider typed arrays
  // and a different output buffer type — not yet implemented.
  if (dtype !== '|u1' && dtype !== '<u1') {
    throw new Error(`assembleVolume: dtype '${dtype}' not supported. Uint8 required.`);
  }

  // Full volume dimensions from level shape [T, C, Z, Y, X]
  const nC = level.shape[1];
  const Z  = level.shape[2];
  const Y  = level.shape[3];
  const X  = level.shape[4];

  // Chunk dimensions from level chunks [T, C, Z, Y, X]
  const cC = level.chunks[1];
  const cZ = level.chunks[2];
  const cY = level.chunks[3];
  const cX = level.chunks[4];

  // Per-channel chunks (cC < nC) require fetching nC separate chunk files per spatial
  // position — not implemented. Our pipeline always packs all channels into cC=nC.
  if (nC > 1 && cC < nC) {
    throw new Error(`assembleVolume: per-channel chunks not supported (nC=${nC}, cC=${cC}).`);
  }

  // Number of chunks along each spatial axis
  const nCZ = Math.ceil(Z / cZ);
  const nCY = Math.ceil(Y / cY);
  const nCX = Math.ceil(X / cX);

  // RGB chunks have cC=3: all channels packed into one fetch per spatial chunk.
  // Grayscale chunks have cC=1: one channel per chunk.
  // In either case, nChunkFetches = nCZ * nCY * nCX (not multiplied by nCC)
  // because C is always packed into a single chunk for our pipeline.
  const totalFetches = nCZ * nCY * nCX;

  const MAX_FETCHES = 100000;
  if (totalFetches > MAX_FETCHES) {
    throw new Error(`Volume requires ${totalFetches} chunk fetches (max ${MAX_FETCHES}). Select a coarser level.`);
  }

  // Lazy-initialize codec (same async-once pattern as chunk-fetcher.js)
  const codec = await createCodec(level.compressor);

  // Guard assumes uint8 (1 byte/voxel). Update multiplier if wider dtypes added.
  // Memory guard — V8 TypedArray hard ceiling at 1.8 GB.
  // High/Ultra presets use larger budgets for LEVEL SELECTION only; the actual
  // Uint8Array allocation must never exceed V8's ~2 GB limit.
  const V8_ALLOC_LIMIT = 1.8 * 1024 * 1024 * 1024;
  if (nC * Z * Y * X > V8_ALLOC_LIMIT) {
    throw new Error(
      `Volume too large: ${nC}×${Z}×${Y}×${X} = ${nC * Z * Y * X} bytes exceeds V8 TypedArray limit (1.8 GB)`
    );
  }

  // Output buffer: channel-major, ZYX order
  // buf[ch * Z*Y*X  +  z * Y*X  +  y * X  +  x]
  const out = new Uint8Array(nC * Z * Y * X);
  let loaded = 0;

  for (let zc = 0; zc < nCZ; zc++) {
    for (let yc = 0; yc < nCY; yc++) {
      for (let xc = 0; xc < nCX; xc++) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

        // Chunk URL: ALL 5 indices joined with dimSep per IMPL-DECISION 26.
        // t=0, c=0 (all channels packed into c=0 chunk), then spatial zc/yc/xc.
        // Matches 2D viewer pattern: [0, 0, zc, yc, xc].join(sep)
        const cChunkIdx = 0;  // C=0 (all channels packed when cC=nC)
        const chunkUrl = `${metadata.baseUrl}/${levelPath}/${[0, cChunkIdx, zc, yc, xc].join(dimSep)}`;

        const resp = await fetch(chunkUrl, { signal });
        if (!resp.ok) throw new Error(`Chunk fetch failed: ${chunkUrl} (${resp.status})`);
        const raw = await resp.arrayBuffer();
        const decompressed = await codec.decode(new Uint8Array(raw));
        const typed = castDecompressed(decompressed, dtype);

        // Voxel region this chunk covers (may be smaller at edges)
        const z0 = zc * cZ,  z1 = Math.min(z0 + cZ, Z);
        const y0 = yc * cY,  y1 = Math.min(y0 + cY, Y);
        const x0 = xc * cX,  x1 = Math.min(x0 + cX, X);
        const lZ = z1 - z0,  lY = y1 - y0,  lX = x1 - x0;

        // Copy each channel plane from the decoded chunk into out.
        // Chunk layout (pipeline output): [cC, cZ, cY, cX] within the chunk block
        for (let ch = 0; ch < nC; ch++) {
          const chunkChOffset = ch * cZ * cY * cX;
          const outChOffset   = ch * Z  * Y  * X;
          for (let dz = 0; dz < lZ; dz++) {
            for (let dy = 0; dy < lY; dy++) {
              // Contiguous X run — use subarray+set for performance
              const srcOff = chunkChOffset + (dz * cY + dy) * cX;
              const dstOff = outChOffset   + ((z0 + dz) * Y + (y0 + dy)) * X + x0;
              out.set(typed.subarray(srcOff, srcOff + lX), dstOff);
            }
          }
        }

        loaded++;
        onProgress?.({ loaded, total: totalFetches });
      }
    }
  }

  return out;
}
