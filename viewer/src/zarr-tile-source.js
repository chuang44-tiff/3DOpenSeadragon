/**
 * zarr-tile-source.js — Custom OSD TileSource for OME-Zarr
 *
 * Creates an OpenSeadragon TileSource that fetches Zarr chunks,
 * decodes them, and renders slices as RGBA canvas tiles.
 * Supports XY, XZ, and YZ axis orientations.
 *
 * Exports: createZarrTileSource
 */

import OpenSeadragon from 'openseadragon';
import { castDecompressed, normalizeSlice, applyLevels, extractXZ, extractYZ } from './contrast.js';
import { fetchChunk, createCodec } from './chunk-fetcher.js';

const VALID_AXES = new Set(['xy', 'xz', 'yz']);

/**
 * Create a custom OSD TileSource backed by OME-Zarr data.
 *
 * @param {object} metadata - From loadMetadata().
 * @param {object} chunkCache - From createChunkCache().
 * @param {object} [options] - Initial state options.
 * @param {string} [options.axis='xy'] - View axis ('xy'|'xz'|'yz').
 * @param {number} [options.zSlice=0] - Initial slice index.
 * @param {number} [options.gain=1.0] - Initial global gain (0.01..10.0).
 * @param {number} [options.contrast=1.0] - Initial contrast (0.1..3.0).
 * @returns {object} An OSD TileSource instance.
 */
export function createZarrTileSource(metadata, chunkCache, options = {}) {
  const { levels, numLevels } = metadata;
  const baseUrl = metadata.baseUrl;
  const nChannels = metadata.nChannels || 1;

  // Fail fast if C chunk cannot hold all channels
  const cChunkSize = metadata.levels[0].chunks[1];
  if (nChannels > 1 && cChunkSize < nChannels) {
    throw new Error(
      `RGB requires all channels in one chunk. C chunk=${cChunkSize}, ` +
      `nChannels=${nChannels}. Re-run pipeline to fix.`
    );
  }

  // Internal mutable state
  const state = {
    zSlice: options.zSlice ?? 0,
    gain: options.gain ?? 1.0,
    rGain: options.rGain ?? 1.0,
    gGain: options.gGain ?? 1.0,
    bGain: options.bGain ?? 1.0,
    black:  options.black  ?? 0,
    white:  options.white  ?? 255,
    rBlack: options.rBlack ?? 0,
    rWhite: options.rWhite ?? 255,
    gBlack: options.gBlack ?? 0,
    gWhite: options.gWhite ?? 255,
    bBlack: options.bBlack ?? 0,
    bWhite: options.bWhite ?? 255,
  };

  // Pre-create codecs for each level (async — Blosc is lazy-loaded)
  const codecPromises = levels.map(level => createCodec(level.compressor));

  const axis = VALID_AXES.has(options.axis) ? options.axis : 'xy';

  // Level 0 dimensions
  const [, , Z, H, W] = levels[0].shape;
  const [, , Zc, Yc, Xc] = levels[0].chunks;

  // Axis-dependent image and tile dimensions
  let imgW, imgH, tilW, tilH;
  if (axis === 'xy') {
    imgW = W;  imgH = H;  tilW = Xc; tilH = Yc;
  } else if (axis === 'xz') {
    imgW = W;  imgH = Z;  tilW = Xc; tilH = Zc;
  } else /* yz */ {
    imgW = H;  imgH = Z;  tilW = Yc; tilH = Zc;
  }

  // Anisotropy correction: scale reported image/tile height so OSD natively
  // stretches tiles to correct for Z vs XY voxel size mismatch.
  if (axis === 'xz' || axis === 'yz') {
    const ratio = options.anisotropyRatio || 1.0;
    if (ratio !== 1.0) {
      imgH = Math.round(imgH * ratio);
      tilH = Math.round(tilH * ratio);
    }
  }

  // FIT3-D9: single-res for XZ/YZ
  const maxLevel = (axis === 'xy') ? numLevels - 1 : 0;

  const tileSource = new OpenSeadragon.TileSource({
    width: imgW, height: imgH,
    tileWidth: tilW, tileHeight: tilH,
    tileOverlap: 0, minLevel: 0, maxLevel,
  });

  tileSource.axis = axis;

  // --- Per-level overrides (pyramid level selection fix) ---
  // OSD's defaults assume exact power-of-2 downsampling for getLevelScale
  // and constant tile size across levels. Zarr pyramids use floor(dim/2)
  // which produces non-exact halving (e.g., 3340→1670→835→417→208→104).
  // Without these overrides, OSD miscalculates level scales and tile grids,
  // causing it to only fetch the finest level.

  /**
   * Return actual scale for each level from zarr metadata,
   * instead of OSD's default 1/Math.pow(2, maxLevel - level).
   */
  tileSource.getLevelScale = function (level) {
    const zarrLevel = maxLevel - level;
    if (zarrLevel < 0 || zarrLevel >= numLevels) return 0;
    const info = levels[zarrLevel];
    // Use axis-appropriate dimension for scale ratio
    if (axis === 'yz') return info.shape[3] / imgW;  // Y / base Y
    return info.shape[4] / imgW;                       // X / base X
  };

  /**
   * Return actual tile count per level from zarr chunk grid,
   * instead of OSD's default ceil(scale * width / tileWidth).
   */
  tileSource.getNumTiles = function (level) {
    const zarrLevel = maxLevel - level;
    if (zarrLevel < 0 || zarrLevel >= numLevels) {
      return new OpenSeadragon.Point(0, 0);
    }
    const info = levels[zarrLevel];
    const [, , lZc, lYc, lXc] = info.chunks;
    const [, , lZ, lH, lW] = info.shape;
    let tilesX, tilesY;
    if (axis === 'xy') {
      tilesX = Math.ceil(lW / lXc);
      tilesY = Math.ceil(lH / lYc);
    } else if (axis === 'xz') {
      tilesX = Math.ceil(lW / lXc);
      tilesY = Math.ceil(lZ / lZc);
    } else {
      tilesX = Math.ceil(lH / lYc);
      tilesY = Math.ceil(lZ / lZc);
    }
    return new OpenSeadragon.Point(tilesX, tilesY);
  };

  /**
   * Return actual tile width for each level (chunk X or Y dimension).
   */
  tileSource.getTileWidth = function (level) {
    const zarrLevel = maxLevel - level;
    if (zarrLevel < 0 || zarrLevel >= numLevels) return tilW;
    const info = levels[zarrLevel];
    return (axis === 'yz') ? info.chunks[3] : info.chunks[4];
  };

  /**
   * Return actual tile height for each level, with anisotropy scaling.
   */
  tileSource.getTileHeight = function (level) {
    const zarrLevel = maxLevel - level;
    if (zarrLevel < 0 || zarrLevel >= numLevels) return tilH;
    const info = levels[zarrLevel];
    const rawH = (axis === 'xy') ? info.chunks[3] : info.chunks[2];
    if ((axis === 'xz' || axis === 'yz') && (options.anisotropyRatio || 1) !== 1.0) {
      return Math.round(rawH * options.anisotropyRatio);
    }
    return rawH;
  };

  // --- State accessors (for controls) ---

  tileSource.getState = function () {
    return { ...state };
  };

  tileSource.setZ = function (z) {
    state.zSlice = z;
  };

  tileSource.setGain = function (g) {
    state.gain = g;
  };

  tileSource.setChannelGain = function (ch, v) {
    const key = ['rGain', 'gGain', 'bGain'][ch];
    if (key !== undefined) state[key] = v;
  };

  tileSource.setBlack = function (v) {
    state.black = Math.max(0, Math.min(254, v));
  };

  tileSource.setWhite = function (v) {
    state.white = Math.max(1, Math.min(255, v));
  };

  tileSource.setChannelBlack = function (ch, v) {
    const key = ['rBlack', 'gBlack', 'bBlack'][ch];
    if (key !== undefined) state[key] = Math.max(0, Math.min(254, v));
  };

  tileSource.setChannelWhite = function (ch, v) {
    const key = ['rWhite', 'gWhite', 'bWhite'][ch];
    if (key !== undefined) state[key] = Math.max(1, Math.min(255, v));
  };

  /**
   * Fire-and-forget prefetch of one representative XY chunk at level 0.
   * Warms the cache for the most common Z-scrub pattern:
   *   chunk at (zChunk=floor(targetZ/lZc), yChunk=0, xChunk=0), level 0.
   * Errors are silently swallowed — this is advisory only.
   *
   * @param {number} targetZ - The Z slice index to prefetch.
   * @returns {Promise<void>}
   */
  tileSource.prefetchZ = async function (targetZ) {
    // Bounds guard: negative or out-of-range Z generates an invalid URL
    // (negative chunk index), wasting a fetch round-trip even though errors
    // are swallowed.  Reject silently instead.
    if (!Number.isFinite(targetZ) || targetZ < 0) return;
    try {
      const info = levels[0];                          // level 0 = finest
      const [, , lZc] = info.chunks;
      const zChunk = Math.floor(targetZ / lZc);
      if (zChunk >= Math.ceil(info.shape[2] / lZc)) return;  // beyond valid Z range
      const sep = info.dimensionSeparator;
      const url = `${baseUrl}/${info.path}/${[0, 0, zChunk, 0, 0].join(sep)}`;
      if (chunkCache.get(url)) return;                 // already hot
      const codec = await codecPromises[0];
      const decoded = await fetchChunk(url, codec);    // no AbortSignal — fire-and-forget
      chunkCache.put(url, decoded);
    } catch (_) {
      // prefetch is advisory — swallow all errors silently
    }
  };

  // --- OSD method overrides ---

  /**
   * getTileUrl is required by OSD even when using downloadTileStart.
   * Return a descriptive URL (used as cache key by OSD).
   */
  tileSource.getTileUrl = function (level, x, y) {
    const zarrLevel = maxLevel - level;
    const info = levels[zarrLevel];
    const sep = info.dimensionSeparator;
    const [, , lZc, lYc, lXc] = info.chunks;

    if (axis === 'xy') {
      const lzChunk = Math.floor(state.zSlice / lZc);
      return `${baseUrl}/${info.path}/${[0, 0, lzChunk, y, x].join(sep)}`;
    }
    if (axis === 'xz') {
      const lyChunk = Math.floor(state.zSlice / lYc);
      return `${baseUrl}/${info.path}/${[0, 0, y, lyChunk, x].join(sep)}`;
    }
    // yz: OSD x -> yChunk, OSD y -> zChunk, slider -> xChunk
    const lxChunk = Math.floor(state.zSlice / lXc);
    return `${baseUrl}/${info.path}/${[0, 0, y, x, lxChunk].join(sep)}`;
  };

  /**
   * downloadTileStart — fetch, decode, cache, and render a tile.
   */
  tileSource.downloadTileStart = function (context) {
    const tile = context.tile;
    const osdLevel = tile.level;
    const zarrLevel = maxLevel - osdLevel;
    const info = levels[zarrLevel];
    const levelPath = info.path;
    const [, , lz, ly, lx] = info.chunks;
    const [, , levelZ, levelH, levelW] = info.shape;

    const xChunk = tile.x;
    const yChunk = tile.y;

    const sep = info.dimensionSeparator;

    let url, sliceLocal, actualTileW, actualTileH;

    if (axis === 'xy') {
      const lzChunk = Math.floor(state.zSlice / lz);
      sliceLocal = state.zSlice % lz;
      url = `${baseUrl}/${levelPath}/${[0, 0, lzChunk, yChunk, xChunk].join(sep)}`;
      actualTileW = Math.min(lx, levelW - xChunk * lx);
      actualTileH = Math.min(ly, levelH - yChunk * ly);
    } else if (axis === 'xz') {
      const lyChunk = Math.floor(state.zSlice / ly);
      sliceLocal = state.zSlice % ly;
      const zChunk = yChunk;
      url = `${baseUrl}/${levelPath}/${[0, 0, zChunk, lyChunk, xChunk].join(sep)}`;
      actualTileW = Math.min(lx, levelW - xChunk * lx);
      actualTileH = Math.min(lz, levelZ - zChunk * lz);
    } else /* yz */ {
      const lxChunk = Math.floor(state.zSlice / lx);
      sliceLocal = state.zSlice % lx;
      const zChunk = yChunk;
      const yChunkOSD = xChunk;
      url = `${baseUrl}/${levelPath}/${[0, 0, zChunk, yChunkOSD, lxChunk].join(sep)}`;
      actualTileW = Math.min(ly, levelH - yChunkOSD * ly);
      actualTileH = Math.min(lz, levelZ - zChunk * lz);
    }

    // Prevent zero-size canvas
    actualTileW = Math.max(1, actualTileW);
    actualTileH = Math.max(1, actualTileH);

    const controller = new AbortController();
    context.userData = context.userData || {};
    context.userData.controller = controller;

    // Capture current gain/black/white for this tile render
    const tileGain = state.gain;
    const tileBlack = state.black;
    const tileWhite = state.white;
    const tileChGain = [state.rGain, state.gGain, state.bGain];
    const tileChBlack = [state.rBlack, state.gBlack, state.bBlack];
    const tileChWhite = [state.rWhite, state.gWhite, state.bWhite];

    const renderParams = { gain: tileGain, black: tileBlack, white: tileWhite,
                           chGain: tileChGain, chBlack: tileChBlack, chWhite: tileChWhite };

    // Check chunk cache first
    const cached = chunkCache.get(url);
    if (cached) {
      renderTile(cached, info, sliceLocal, lz, ly, lx, actualTileW, actualTileH, renderParams, context);
      return;
    }

    // Resolve the lazily-loaded codec, then fetch + decode
    codecPromises[zarrLevel]
      .then(codec => fetchChunk(url, codec, controller.signal))
      .then(decodedBytes => {
        // Cache the raw decoded chunk
        chunkCache.put(url, decodedBytes);
        renderTile(decodedBytes, info, sliceLocal, lz, ly, lx, actualTileW, actualTileH, renderParams, context);
      })
      .catch(err => {
        if (err.name === 'AbortError') return;
        console.error(`Tile error [${levelPath}/${yChunk}/${xChunk}]: ${err.message}`);
        context.finish(null, null, err.message);
      });
  };

  /**
   * downloadTileAbort — cancel in-flight fetch.
   */
  tileSource.downloadTileAbort = function (context) {
    if (context.userData && context.userData.controller) {
      context.userData.controller.abort();
    }
  };

  // --- OSD cache methods: store/retrieve Canvas directly ---

  tileSource.createTileCache = function (cacheObject, data) {
    cacheObject._data = data;
  };

  tileSource.destroyTileCache = function (cacheObject) {
    cacheObject._data = null;
    cacheObject._renderedContext = null;
  };

  tileSource.getTileCacheData = function (cacheObject) {
    return cacheObject._data;
  };

  tileSource.getTileCacheDataAsImage = function (cacheObject) {
    return cacheObject._data; // Canvas works as Image for OSD
  };

  tileSource.getTileCacheDataAsContext2D = function (cacheObject) {
    if (!cacheObject._renderedContext) {
      cacheObject._renderedContext = cacheObject._data.getContext('2d');
    }
    return cacheObject._renderedContext;
  };

  // Mark the TileSource as ready (skip OSD's async configure step)
  tileSource.ready = true;

  /**
   * Render a decoded chunk into a tile canvas and finish the OSD context.
   * renderParams = { gain, black, white, chGain, chBlack, chWhite }
   */
  function renderTile(decodedBytes, info, sliceLocal, lz, ly, lx,
                      tileW, tileH, renderParams, context) {
    const typed = castDecompressed(decodedBytes, info.dtype);
    const { gain, black, white, chGain, chBlack, chWhite } = renderParams;

    // --- C=3 RGB branch ---
    if (nChannels === 3) {
      const planeSize = lz * ly * lx;
      const pixelCount = tileW * tileH;
      const rgba = new Uint8ClampedArray(pixelCount * 4);

      if (info.dtype !== '|u1') {
        console.warn('RGB with non-uint8 dtype:', info.dtype);
      }

      // Precompute per-channel scales outside the pixel loop (perf: replace division with multiplication)
      // Must match applyLevels logic
      const scales = [0, 1, 2].map(ch =>
        (chWhite[ch] > chBlack[ch]) ? 255 / (chWhite[ch] - chBlack[ch]) : 0
      );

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

        const norm = normalizeSlice(fullSlice, info.dtype);
        const chScale = scales[ch];
        const chBlk = chBlack[ch];
        const chG = chGain[ch];
        for (let row = 0; row < tileH; row++) {
          for (let col = 0; col < tileW; col++) {
            const si = row * srcStride + col;
            const di = row * tileW + col;
            // Inline applyLevels for performance
            const windowed = (norm[si] - chBlk) * chScale;
            const clamped  = windowed < 0 ? 0 : windowed > 255 ? 255 : windowed;
            const display  = clamped * chG;
            rgba[di * 4 + ch] = display < 0 ? 0 : display > 255 ? 255 : (display + 0.5) | 0;
          }
        }
      }
      for (let i = 0; i < pixelCount; i++) rgba[i * 4 + 3] = 255;

      const canvas = document.createElement('canvas');
      canvas.width = tileW; canvas.height = tileH;
      canvas.getContext('2d').putImageData(new ImageData(rgba, tileW, tileH), 0, 0);
      context.finish(canvas);
      return;
    }

    // --- Grayscale path ---
    let fullSlice, srcStride;
    if (axis === 'xy') {
      const off = sliceLocal * ly * lx;
      fullSlice = typed.subarray(off, off + ly * lx);
      srcStride = lx;
    } else if (axis === 'xz') {
      const result = extractXZ(typed, sliceLocal, lz, ly, lx, tileW, tileH);
      fullSlice = result.slice;
      srcStride = result.srcStride;
    } else {
      const result = extractYZ(typed, sliceLocal, lz, ly, lx, tileW, tileH);
      fullSlice = result.slice;
      srcStride = result.srcStride;
    }

    const normalized = normalizeSlice(fullSlice, info.dtype);

    // Precompute scale outside loop (perf: must match applyLevels)
    const scale = (white > black) ? 255 / (white - black) : 0;

    const pixelCount = tileW * tileH;
    const rgba = new Uint8ClampedArray(pixelCount * 4);
    for (let row = 0; row < tileH; row++) {
      for (let col = 0; col < tileW; col++) {
        const srcIdx = row * srcStride + col;
        const dstIdx = row * tileW + col;
        // Inline applyLevels for performance
        const windowed = (normalized[srcIdx] - black) * scale;
        const clamped  = windowed < 0 ? 0 : windowed > 255 ? 255 : windowed;
        const display  = clamped * gain;
        const v = display < 0 ? 0 : display > 255 ? 255 : (display + 0.5) | 0;
        rgba[dstIdx * 4] = v;
        rgba[dstIdx * 4 + 1] = v;
        rgba[dstIdx * 4 + 2] = v;
        rgba[dstIdx * 4 + 3] = 255;
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = tileW;
    canvas.height = tileH;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(new ImageData(rgba, tileW, tileH), 0, 0);
    context.finish(canvas);
  }

  return tileSource;
}
