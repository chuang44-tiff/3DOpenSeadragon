/**
 * Spike Stage 3: Full Viewer
 *
 * Renders OME-Zarr chunks as OSD tiles in the browser.
 * All pyramid levels, Z-slider, chunk cache, contrast controls.
 */

import Blosc from 'numcodecs/blosc';

const DATA_URL = 'http://localhost:9090';
let Z_SLICE = 25;

// ---------- Contrast/Brightness state ----------
let brightness = 0;   // -128 to 128
let contrast = 1.0;   // 0.1 to 3.0

// ---------- Chunk cache ----------
// Key: chunk URL string, Value: { data: Uint8Array, insertOrder: number }
const chunkCache = new Map();
const CHUNK_CACHE_MAX = 100;
let cacheInsertCounter = 0;

/**
 * Get a chunk from cache, or return undefined.
 */
function cacheGet(url) {
  if (!chunkCache.has(url)) return undefined;
  const entry = chunkCache.get(url);
  // Refresh insertOrder on access to make this true LRU
  entry.insertOrder = cacheInsertCounter++;
  return entry.data;
}

/**
 * Put a chunk into cache. Evicts oldest entry if over max.
 */
function cachePut(url, data) {
  if (chunkCache.has(url)) return; // already cached
  if (chunkCache.size >= CHUNK_CACHE_MAX) {
    // Evict the entry with lowest insertOrder
    let oldestKey = null;
    let oldestOrder = Infinity;
    for (const [key, entry] of chunkCache) {
      if (entry.insertOrder < oldestOrder) {
        oldestOrder = entry.insertOrder;
        oldestKey = key;
      }
    }
    if (oldestKey) chunkCache.delete(oldestKey);
  }
  chunkCache.set(url, { data, insertOrder: cacheInsertCounter++ });
}

// ---------- Dtype helpers ----------

/**
 * Map .zarray dtype string to TypedArray constructor and byte size.
 */
function dtypeInfo(dtype) {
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
function castDecompressed(decoded, dtype) {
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
 * Normalize a typed-array slice to 0-255 Uint8ClampedArray for display.
 * uint8: direct passthrough. uint16: divide by 256. float32: auto-contrast (min/max).
 */
function normalizeSlice(slice, dtype) {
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
 * Apply brightness/contrast adjustment to a normalized grayscale value.
 * Formula: clamp((value - 128) * contrast + 128 + brightness, 0, 255)
 */
function applyContrast(value, bright, contr) {
  const v = (value - 128) * contr + 128 + bright;
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

// ---------- Debounce helper ----------

function debounce(fn, delay) {
  let timer = null;
  return function (...args) {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, delay);
  };
}

// ---------- Status logging ----------
const statusEl = document.getElementById('status');
function log(msg, cls = 'info') {
  const line = document.createElement('div');
  line.className = cls;
  line.textContent = `[${new Date().toISOString().slice(11, 23)}] ${msg}`;
  statusEl.appendChild(line);
  statusEl.scrollTop = statusEl.scrollHeight;
  console.log(msg);
}

// ---------- Status display elements ----------
const zValueEl = document.getElementById('z-value');
const tileCountEl = document.getElementById('tile-count');
const loadStateEl = document.getElementById('load-state');
const renderTimeEl = document.getElementById('render-time');
const brightnessValueEl = document.getElementById('brightness-value');
const contrastValueEl = document.getElementById('contrast-value');

let tileCount = 0;
let zChangeTimestamp = 0;

async function main() {
  log('Spike Stage 3 starting...');

  // 1. Fetch and parse .zattrs
  log('Fetching .zattrs...');
  const zattrsText = await fetch(`${DATA_URL}/.zattrs`).then(r => {
    if (!r.ok) throw new Error(`.zattrs fetch failed: ${r.status}`);
    return r.text();
  });
  const zattrs = JSON.parse(zattrsText);
  const multiscales = zattrs.multiscales[0];
  const datasets = multiscales.datasets;
  const numLevels = datasets.length;
  log(`Found ${numLevels} pyramid levels: ${datasets.map(d => d.path).join(', ')}`, 'ok');

  // 2. Build level info for all levels
  const levelInfo = [];
  for (let i = 0; i < numLevels; i++) {
    const path = datasets[i].path;
    const zaText = await fetch(`${DATA_URL}/${path}/.zarray`).then(r => {
      if (!r.ok) throw new Error(`${path}/.zarray fetch failed: ${r.status}`);
      return r.text();
    });
    const za = JSON.parse(zaText);
    // Per-level codec (chunk sizes may differ between levels)
    const levelCodec = Blosc.fromConfig(za.compressor);
    levelInfo.push({
      path,
      shape: za.shape,
      chunks: za.chunks,
      dtype: za.dtype,
      codec: levelCodec,
    });
    log(`Level ${i} (${path}): shape=[${za.shape}], chunks=[${za.chunks}]`, 'ok');
  }

  // Use level 0 (full-res) for top-level dimensions
  const [T, C, Z, H, W] = levelInfo[0].shape;
  const [, , , Yc, Xc] = levelInfo[0].chunks;

  log(`Full-res: ${W}x${H}, Z=${Z}, dtype=${levelInfo[0].dtype}`, 'ok');

  // 3. Z_SLICE bounds validation
  if (Z_SLICE < 0 || Z_SLICE >= Z) {
    log(`WARNING: Z_SLICE=${Z_SLICE} out of bounds [0, ${Z - 1}]. Clamping.`, 'err');
    Z_SLICE = Math.max(0, Math.min(Z_SLICE, Z - 1));
  }

  // 4. Configure Z-slider range from metadata
  const zSlider = document.getElementById('z-slider');
  zSlider.min = 0;
  zSlider.max = Z - 1;
  zSlider.value = Z_SLICE;
  zValueEl.textContent = Z_SLICE;

  // 5. Create custom TileSource as a proper OSD TileSource instance
  // OSD level 0 = smallest; zarr level 0 = full res
  const tileSource = new OpenSeadragon.TileSource({
    width: W,
    height: H,
    tileWidth: Xc,
    tileHeight: Yc,
    tileOverlap: 0,
    minLevel: 0,
    maxLevel: numLevels - 1,
  });

  // getTileUrl is required by OSD even when using downloadTileStart
  // Return a dummy URL — actual fetching happens in downloadTileStart
  tileSource.getTileUrl = function (level, x, y) {
    const zarrLevel = (numLevels - 1) - level;
    const info = levelInfo[zarrLevel];
    const lZc = info.chunks[2];
    const lzChunk = Math.floor(Z_SLICE / lZc);
    return `${DATA_URL}/${info.path}/0/0/${lzChunk}/${y}/${x}`;
  };

  // Assign method overrides directly on the instance
  // (OSD constructor does NOT copy these from options)
  tileSource.downloadTileStart = function (context) {
      const tile = context.tile;
      const osdLevel = tile.level;
      const zarrLevel = (numLevels - 1) - osdLevel;
      const info = levelInfo[zarrLevel];
      const levelPath = info.path;
      const [, , , ly, lx] = info.chunks;

      const xChunk = tile.x;
      const yChunk = tile.y;

      // Z chunk for this level
      const lZc = info.chunks[2];
      const lzChunk = Math.floor(Z_SLICE / lZc);
      const lzLocal = Z_SLICE % lZc;

      const url = `${DATA_URL}/${levelPath}/0/0/${lzChunk}/${yChunk}/${xChunk}`;

      const controller = new AbortController();
      context.userData = context.userData || {};
      context.userData.controller = controller;

      // Compute actual tile dimensions (edge tiles may be smaller)
      const [, , , levelH, levelW] = info.shape;
      const tileW = Math.min(lx, levelW - xChunk * lx);
      const tileH = Math.min(ly, levelH - yChunk * ly);

      // Capture current contrast/brightness for this tile render
      const tileBrightness = brightness;
      const tileContrast = contrast;

      // Check chunk cache first
      const cached = cacheGet(url);
      if (cached) {
        renderTile(cached, info, lzLocal, ly, lx, tileW, tileH, tileBrightness, tileContrast, context);
        return;
      }

      loadStateEl.textContent = 'fetching...';

      fetch(url, { signal: controller.signal })
        .then(res => {
          if (!res.ok) throw new Error(`Chunk fetch ${res.status}: ${url}`);
          return res.arrayBuffer();
        })
        .then(buf => info.codec.decode(new Uint8Array(buf)))
        .then(decoded => {
          // Cache the raw decoded chunk
          const decodedBytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
          cachePut(url, decodedBytes);

          renderTile(decodedBytes, info, lzLocal, ly, lx, tileW, tileH, tileBrightness, tileContrast, context);
        })
        .catch(err => {
          if (err.name === 'AbortError') return;
          log(`Tile error [${levelPath}/${yChunk}/${xChunk}]: ${err.message}`, 'err');
          context.finish(null, null, err.message);
        });
  };

  tileSource.downloadTileAbort = function (context) {
    if (context.userData && context.userData.controller) {
      context.userData.controller.abort();
    }
  };

  // Cache methods: store/retrieve Canvas directly (zero-copy)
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
   */
  function renderTile(decodedBytes, info, lzLocal, ly, lx, tileW, tileH, tileBrightness, tileContrast, context) {
    // Cast to typed array matching dtype
    const typed = castDecompressed(decodedBytes, info.dtype);

    // Extract XY slice from 5D chunk (C-order)
    const sliceOffset = lzLocal * ly * lx;
    const sliceLength = ly * lx;
    const fullSlice = typed.subarray(sliceOffset, sliceOffset + sliceLength);

    // Normalize to 0-255 grayscale
    const normalized = normalizeSlice(fullSlice, info.dtype);

    // Build RGBA for actual tile dimensions (handles edge tiles)
    const pixelCount = tileW * tileH;
    const rgba = new Uint8ClampedArray(pixelCount * 4);
    for (let row = 0; row < tileH; row++) {
      for (let col = 0; col < tileW; col++) {
        const srcIdx = row * lx + col;   // source is full chunk width
        const dstIdx = row * tileW + col; // dest is actual tile width
        let v = normalized[srcIdx];
        // Apply contrast/brightness
        v = applyContrast(v, tileBrightness, tileContrast);
        rgba[dstIdx * 4] = v;
        rgba[dstIdx * 4 + 1] = v;
        rgba[dstIdx * 4 + 2] = v;
        rgba[dstIdx * 4 + 3] = 255;
      }
    }

    // Paint to offscreen canvas sized to actual tile
    const canvas = document.createElement('canvas');
    canvas.width = tileW;
    canvas.height = tileH;
    const ctx = canvas.getContext('2d');
    const imageData = new ImageData(rgba, tileW, tileH);
    ctx.putImageData(imageData, 0, 0);

    context.finish(canvas);
  }

  // 6. Initialize OSD viewer
  log('Creating OSD viewer...');
  const viewer = OpenSeadragon({
    id: 'viewer',
    prefixUrl: '../node_modules/openseadragon/build/openseadragon/images/',
    showNavigationControl: true,
    maxImageCacheCount: 1000,
    imageLoaderLimit: 6,
    tileSources: tileSource,
    immediateRender: true,
    debugMode: false,
  });

  viewer.addHandler('open', () => {
    log('Viewer opened -- tiles loading...', 'ok');
  });

  viewer.addHandler('tile-loaded', () => {
    tileCount++;
    tileCountEl.textContent = tileCount;
    loadStateEl.textContent = 'loaded';
    if (zChangeTimestamp > 0) {
      const elapsed = performance.now() - zChangeTimestamp;
      renderTimeEl.textContent = `${elapsed.toFixed(0)}ms`;
    }
  });

  viewer.addHandler('tile-load-failed', (event) => {
    log(`Tile load failed: ${event.message}`, 'err');
    loadStateEl.textContent = 'error';
  });

  viewer.addHandler('open-failed', (event) => {
    log(`Viewer open failed: ${event.message}`, 'err');
  });

  // 7. Z-slider handler (debounced)
  function onZChange(newZ) {
    Z_SLICE = Math.max(0, Math.min(parseInt(newZ, 10), Z - 1));
    zValueEl.textContent = Z_SLICE;
    zChangeTimestamp = performance.now();
    tileCount = 0;
    tileCountEl.textContent = '0';
    loadStateEl.textContent = 'fetching...';
    renderTimeEl.textContent = '';
    log(`Z-slider -> ${Z_SLICE}`);

    // Force OSD to clear tile cache and re-render
    const tiledImage = viewer.world.getItemAt(0);
    if (tiledImage) {
      tiledImage.reset();
    }
  }

  const debouncedZChange = debounce(onZChange, 100);
  zSlider.addEventListener('input', (e) => {
    zValueEl.textContent = e.target.value; // immediate visual feedback
    debouncedZChange(e.target.value);
  });

  // 8. Brightness/contrast handlers (debounced)
  function onContrastChange() {
    // Force re-render with new contrast settings
    tileCount = 0;
    tileCountEl.textContent = '0';
    loadStateEl.textContent = 'fetching...';
    zChangeTimestamp = performance.now();
    const tiledImage = viewer.world.getItemAt(0);
    if (tiledImage) {
      tiledImage.reset();
    }
  }

  const debouncedContrastChange = debounce(onContrastChange, 100);

  document.getElementById('brightness').addEventListener('input', (e) => {
    brightness = parseInt(e.target.value, 10);
    brightnessValueEl.textContent = brightness;
    debouncedContrastChange();
  });

  document.getElementById('contrast').addEventListener('input', (e) => {
    contrast = parseFloat(e.target.value);
    contrastValueEl.textContent = contrast.toFixed(1);
    debouncedContrastChange();
  });

  log(`Stage 3 setup complete. Z range: [0, ${Z - 1}]. Waiting for tiles...`, 'ok');
}

main().catch(err => {
  log(`FATAL: ${err.message}`, 'err');
  console.error(err);
});
