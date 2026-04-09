/**
 * auto-contrast.js — Auto-Contrast on First Load
 *
 * Computes 1st and 99th percentile brightness from the lowest
 * pyramid level (thumbnail), and returns black/white values
 * for the window/level display pipeline.
 *
 * Per-channel percentiles computed from the lowest pyramid level may
 * underestimate p99 for channels with sparse bright features (e.g., puncta),
 * because heavy downsampling averages them into background. Users can
 * manually adjust black/white after Auto.
 *
 * Exports: computeAutoContrast, computePercentiles
 */

import { castDecompressed, dtypeInfo } from './contrast.js';
import { fetchChunk, createCodec } from './chunk-fetcher.js';

/**
 * Compute 1st and 99th percentiles from a numeric array.
 * Uses sorting for simplicity (the thumbnail chunk is small).
 *
 * @param {number[]} values - Array of numeric values.
 * @returns {{ p1: number, p99: number }}
 */
export function computePercentiles(values) {
  if (values.length === 0) return { p1: 0, p99: 0 };

  const sorted = Float64Array.from(values);
  sorted.sort();

  const p1Idx = Math.floor(sorted.length * 0.01);
  const p99Idx = Math.min(Math.floor(sorted.length * 0.99), sorted.length - 1);

  return {
    p1: sorted[p1Idx],
    p99: sorted[p99Idx],
  };
}

/**
 * Normalize a raw percentile value to post-normalization scale (0-255).
 *
 * For float32 data, normalizeSlice() maps each tile's values using
 * per-tile min/max. Auto-contrast must return values in the same 0-255
 * domain, so float32 percentiles are mapped through the global min/max
 * of the thumbnail chunk (the best available proxy for the dataset range).
 *
 * @param {number} rawValue - Raw percentile from typed array
 * @param {string} dtype - Dataset dtype string
 * @param {number} [globalMin=0] - Global min of sampled chunk (float32 only)
 * @param {number} [globalMax=1] - Global max of sampled chunk (float32 only)
 * @returns {number} Value in 0-255 range
 */
function normalizePercentile(rawValue, dtype, globalMin = 0, globalMax = 1) {
  if (dtype === '<u2' || dtype === '>u2') return rawValue >> 8;
  if (dtype === '<f4' || dtype === '>f4') {
    const range = globalMax - globalMin || 1;
    const normalized = ((rawValue - globalMin) / range) * 255;
    return Math.max(0, Math.min(255, Math.round(normalized)));
  }
  // uint8: identity
  return rawValue;
}

/**
 * Compute auto-contrast parameters from the lowest pyramid level.
 *
 * Fetches one chunk from the lowest-res level (which is typically
 * a single chunk containing the entire thumbnail), computes 1st
 * and 99th percentile of pixel values, and returns black/white
 * points for the window/level display pipeline.
 *
 * @param {object} metadata - From loadMetadata().
 * @param {object} chunkCache - From createChunkCache().
 * @param {string} dataUrl - Base URL of the dataset.
 * @param {number} [nChannels=1] - Number of channels (1 for grayscale, 3 for RGB).
 * @returns {Promise<object>} Grayscale: { black, white }. RGB: { rBlack, rWhite, gBlack, gWhite, bBlack, bWhite }.
 */
export async function computeAutoContrast(metadata, chunkCache, dataUrl, nChannels = 1) {
  const { levels, numLevels } = metadata;

  // Use the lowest resolution level (last in array = most downsampled)
  const lowestLevel = levels[numLevels - 1];
  const codec = await createCodec(lowestLevel.compressor);

  // Fetch the first (and usually only) chunk: t=0, c=0, z=0, y=0, x=0
  const sep = lowestLevel.dimensionSeparator || '.';
  const url = `${dataUrl}/${lowestLevel.path}/${[0, 0, 0, 0, 0].join(sep)}`;

  let decodedBytes;
  const cached = chunkCache.get(url);
  if (cached) {
    decodedBytes = cached;
  } else {
    decodedBytes = await fetchChunk(url, codec);
    chunkCache.put(url, decodedBytes);
  }

  // Cast to typed array
  const typed = castDecompressed(decodedBytes, lowestLevel.dtype);
  const dtype = lowestLevel.dtype;

  // For float32, compute global min/max across the entire thumbnail chunk
  // so that normalizePercentile can map into the same 0-255 space that
  // normalizeSlice() uses per-tile (both apply the same linear mapping).
  let globalMin = 0;
  let globalMax = 1;
  if (dtype === '<f4' || dtype === '>f4') {
    globalMin = Infinity;
    globalMax = -Infinity;
    for (let i = 0; i < typed.length; i++) {
      if (typed[i] < globalMin) globalMin = typed[i];
      if (typed[i] > globalMax) globalMax = typed[i];
    }
    if (!isFinite(globalMin) || !isFinite(globalMax) || globalMin === globalMax) {
      globalMin = 0;
      globalMax = 1;
    }
  }

  if (nChannels === 3) {
    // Per-channel percentiles for RGB
    const shape = lowestLevel.shape; // [T, C, Z, Y, X]
    const planeSize = shape[2] * shape[3] * shape[4];

    const rValues = Array.from(typed.subarray(0, planeSize));
    const gValues = Array.from(typed.subarray(planeSize, 2 * planeSize));
    const bValues = Array.from(typed.subarray(2 * planeSize, 3 * planeSize));

    const rPerc = computePercentiles(rValues);
    const gPerc = computePercentiles(gValues);
    const bPerc = computePercentiles(bValues);

    return {
      rBlack: normalizePercentile(rPerc.p1, dtype, globalMin, globalMax),
      rWhite: normalizePercentile(rPerc.p99, dtype, globalMin, globalMax),
      gBlack: normalizePercentile(gPerc.p1, dtype, globalMin, globalMax),
      gWhite: normalizePercentile(gPerc.p99, dtype, globalMin, globalMax),
      bBlack: normalizePercentile(bPerc.p1, dtype, globalMin, globalMax),
      bWhite: normalizePercentile(bPerc.p99, dtype, globalMin, globalMax),
    };
  }

  // Grayscale: single set of percentiles
  const values = [];
  for (let i = 0; i < typed.length; i++) {
    values.push(typed[i]);
  }

  const { p1, p99 } = computePercentiles(values);

  return {
    black: normalizePercentile(p1, dtype, globalMin, globalMax),
    white: normalizePercentile(p99, dtype, globalMin, globalMax),
  };
}
