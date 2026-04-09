/**
 * contrast.js — Normalize + Contrast
 *
 * Pure functions for dtype mapping, buffer casting, slice normalization,
 * and brightness/contrast adjustment. No dependencies.
 */

/**
 * Map .zarray dtype string to TypedArray constructor and byte size.
 */
export function dtypeInfo(dtype) {
  switch (dtype) {
    case '|u1':  return { ArrayType: Uint8Array, bytesPerElement: 1 };
    case '<u2':
    case '>u2':  return { ArrayType: Uint16Array, bytesPerElement: 2 };
    case '<f4':
    case '>f4':  return { ArrayType: Float32Array, bytesPerElement: 4 };
    default:     throw new Error(`Unsupported dtype: ${dtype}`);
  }
}

/**
 * Cast decompressed buffer to the appropriate TypedArray.
 * Handles byteOffset alignment issues (IMPL-DECISION 22).
 */
export function castDecompressed(decoded, dtype) {
  const { ArrayType, bytesPerElement } = dtypeInfo(dtype);
  const byteLen = decoded.byteLength;

  // If byteOffset is misaligned or non-zero, copy to a fresh buffer
  if (decoded.byteOffset % bytesPerElement !== 0) {
    const copy = new Uint8Array(byteLen);
    copy.set(new Uint8Array(decoded.buffer, decoded.byteOffset, byteLen));
    return new ArrayType(copy.buffer);
  }

  if (bytesPerElement === 1) {
    // Uint8Array -- direct view or copy for byteOffset safety
    if (decoded.byteOffset !== 0) {
      return new Uint8Array(decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + byteLen));
    }
    return decoded instanceof Uint8Array ? decoded : new Uint8Array(decoded.buffer, decoded.byteOffset, byteLen);
  }

  return new ArrayType(decoded.buffer, decoded.byteOffset, byteLen / bytesPerElement);
}

/**
 * Normalize a typed-array slice to 0-255 Uint8Array for display.
 * uint8: direct passthrough. uint16: divide by 256. float32: auto-contrast (min/max).
 */
export function normalizeSlice(slice, dtype) {
  const len = slice.length;
  const out = new Uint8Array(len);

  if (dtype === '|u1') {
    // Direct copy
    for (let i = 0; i < len; i++) out[i] = slice[i];
    return out;
  }

  if (dtype === '<u2' || dtype === '>u2') {
    // uint16 -> divide by 256 (shift right 8)
    for (let i = 0; i < len; i++) out[i] = slice[i] >> 8;
    return out;
  }

  // float32 or other: auto-contrast (min/max normalization)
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

/**
 * Apply two-stage window/level + gain to a normalized pixel value.
 *
 * Stage 1: Linear window -- maps [black, white] to [0, 255], clamped.
 * Stage 2: Gain -- multiplies the windowed result, clamped.
 *
 * @param {number} value - Normalized pixel value (0-255)
 * @param {number} gain  - Gain multiplier (0.01-10.0, default 1.0)
 * @param {number} black - Black point (0-255, default 0)
 * @param {number} white - White point (0-255, default 255)
 * @returns {number} Display value clamped to 0-255
 */
export function applyLevels(value, gain, black, white) {
  if (white <= black) return 0;
  const windowed = (value - black) / (white - black) * 255;
  const clamped  = windowed < 0 ? 0 : windowed > 255 ? 255 : windowed;
  const display  = clamped * gain;
  return display < 0 ? 0 : display > 255 ? 255 : Math.round(display);
}

/**
 * @deprecated Use applyLevels instead. Kept for backward compatibility with tests.
 */
export function applyGainAndContrast(value, channelGain, globalGain, contrast) {
  const gained = value * channelGain * globalGain;
  const v = (gained - 128) * contrast + 128;
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * @deprecated Use applyLevels instead. Kept for backward compatibility with tests.
 */
export function applyContrast(value, globalGain, contrast) {
  const gained = value * globalGain;
  const v = (gained - 128) * contrast + 128;
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Extract an XZ slice from a 5D C-order chunk.
 * For each z-row, copies tileW contiguous X pixels at fixed Y=lyLocal.
 *
 * @param {TypedArray} typed - Full decoded chunk
 * @param {number} lyLocal  - Y offset within chunk (slice dimension)
 * @param {number} lz       - Chunk extent in Z
 * @param {number} ly       - Chunk extent in Y
 * @param {number} lx       - Chunk extent in X
 * @param {number} tileW    - Pixels per row to extract (<= lx)
 * @param {number} tileH    - Z rows to extract (<= lz)
 * @returns {{ slice: TypedArray, srcStride: number }}
 */
export function extractXZ(typed, lyLocal, lz, ly, lx, tileW, tileH) {
  const safeY = Math.min(lyLocal, ly - 1);
  if (safeY < 0) {
    return { slice: new typed.constructor(tileW * tileH), srcStride: tileW };
  }
  const out = new typed.constructor(tileW * tileH);
  for (let z = 0; z < tileH; z++) {
    const srcOff = z * ly * lx + safeY * lx;
    const srcRow = typed.subarray(srcOff, srcOff + tileW);
    out.set(srcRow, z * tileW);
  }
  return { slice: out, srcStride: tileW };
}

/**
 * Extract a YZ slice from a 5D C-order chunk.
 * Element-strided: for each (z,y), read one pixel at x=lxLocal.
 *
 * @param {TypedArray} typed - Full decoded chunk
 * @param {number} lxLocal  - X offset within chunk (slice dimension)
 * @param {number} lz       - Chunk extent in Z
 * @param {number} ly       - Chunk extent in Y
 * @param {number} lx       - Chunk extent in X
 * @param {number} tileW    - Y pixels per row (<= ly)
 * @param {number} tileH    - Z rows to extract (<= lz)
 * @returns {{ slice: TypedArray, srcStride: number }}
 */
export function extractYZ(typed, lxLocal, lz, ly, lx, tileW, tileH) {
  const safeX = Math.min(lxLocal, lx - 1);
  if (safeX < 0) {
    return { slice: new typed.constructor(tileW * tileH), srcStride: tileW };
  }
  const out = new typed.constructor(tileW * tileH);
  for (let z = 0; z < tileH; z++) {
    const zBase = z * ly * lx;
    for (let y = 0; y < tileW; y++) {
      out[z * tileW + y] = typed[zBase + y * lx + safeX];
    }
  }
  return { slice: out, srcStride: tileW };
}
