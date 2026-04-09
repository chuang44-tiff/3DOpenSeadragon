/**
 * chunk-fetcher.js — Fetch + Decode + Cache
 *
 * Provides an LRU chunk cache and a fetch+decode pipeline for Zarr chunks.
 * Exports: createChunkCache, fetchChunk
 */

/** @type {Promise<typeof import('numcodecs/blosc').default>|null} */
let _bloscPromise = null;

/**
 * Lazily load the Blosc codec module.
 * The WASM binary (~201 KB gzip) is deferred until first chunk decode,
 * keeping the initial paint bundle under the 150 KB gzip budget.
 */
function getBlosc() {
  if (!_bloscPromise) {
    _bloscPromise = import('numcodecs/blosc').then(m => m.default);
  }
  return _bloscPromise;
}

// ---------- LRU Chunk Cache ----------

/**
 * Create an LRU cache for decoded chunks.
 * @param {number} maxEntries - Maximum number of entries before eviction.
 * @returns {{ get, put, clear, size }} Cache interface.
 */
export function createChunkCache(maxEntries = 100) {
  const cache = new Map();
  let insertCounter = 0;

  return {
    /**
     * Get a chunk from cache. Returns undefined on miss.
     * Refreshes LRU order on hit.
     */
    get(url) {
      if (!cache.has(url)) return undefined;
      const entry = cache.get(url);
      // Refresh insertOrder on access to make this true LRU
      entry.insertOrder = insertCounter++;
      return entry.data;
    },

    /**
     * Put a chunk into cache. Evicts oldest entry if over max.
     * No-op if key already exists.
     */
    put(url, data) {
      if (cache.has(url)) return;
      if (cache.size >= maxEntries) {
        // Evict the entry with lowest insertOrder
        let oldestKey = null;
        let oldestOrder = Infinity;
        for (const [key, entry] of cache) {
          if (entry.insertOrder < oldestOrder) {
            oldestOrder = entry.insertOrder;
            oldestKey = key;
          }
        }
        if (oldestKey) cache.delete(oldestKey);
      }
      cache.set(url, { data, insertOrder: insertCounter++ });
    },

    /**
     * Clear all entries from the cache.
     */
    clear() {
      cache.clear();
      insertCounter = 0;
    },

    /**
     * Return the current number of cached entries.
     */
    size() {
      return cache.size;
    },
  };
}

// ---------- Request Deduplication ----------

/** @type {Map<string, Promise<Uint8Array>>} In-flight fetch promises keyed by URL */
const inFlight = new Map();

/**
 * Fetch a Zarr chunk, decode it with the given codec, and return the raw bytes.
 * Deduplicates concurrent requests for the same URL.
 *
 * @param {string} url - Full URL to the chunk.
 * @param {object} codec - A numcodecs codec instance (e.g. Blosc).
 * @param {AbortSignal} [signal] - Optional AbortSignal for cancellation.
 * @returns {Promise<Uint8Array>} Decoded chunk bytes.
 */
export function fetchChunk(url, codec, signal) {
  // If there is already an in-flight request, race caller's signal against it
  if (inFlight.has(url)) {
    const shared = inFlight.get(url);
    if (!signal) return shared;
    return Promise.race([
      shared,
      new Promise((_, reject) => {
        if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    ]);
  }

  // Shared fetch -- no per-caller signal; timeout prevents infinite hang
  const promise = fetch(url, { signal: AbortSignal.timeout(30000) })
    .then(res => {
      if (!res.ok) throw new Error(`Chunk fetch ${res.status}: ${url}`);
      return res.arrayBuffer();
    })
    .then(buf => codec.decode(new Uint8Array(buf)))
    .then(decoded => {
      const bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
      inFlight.delete(url);
      return bytes;
    })
    .catch(err => {
      inFlight.delete(url);
      throw err;
    });

  inFlight.set(url, promise);

  // First caller also gets per-signal rejection
  if (!signal) return promise;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    }),
  ]);
}

/**
 * Create a Blosc codec from a compressor config object (from .zarray).
 * @param {object} compressorConfig - The .zarray compressor field.
 * @returns {object} A Blosc codec instance.
 */
/**
 * Create a Blosc codec from a compressor config object (from .zarray).
 * Returns a Promise because Blosc is lazy-loaded.
 * @param {object} compressorConfig - The .zarray compressor field.
 * @returns {Promise<object>} A Blosc codec instance.
 */
export async function createCodec(compressorConfig) {
  const Blosc = await getBlosc();
  return Blosc.fromConfig(compressorConfig);
}
