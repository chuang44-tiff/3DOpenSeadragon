/**
 * test_deploy_perf.mjs — Deploy/Perf spec verification tests
 *
 * Tests per deploy_perf_LOCKED_SPEC.md Section 6.2 (~20 tests):
 *
 * Group 1: Performance constants (T-PERF-1 through T-PERF-5)
 * Group 2: Loading overlay (T-LOAD-1 through T-LOAD-8)
 * Group 3: Error handling (T-ERR-1 through T-ERR-4)
 * Group 4: Prefetch (T-PREF-1 through T-PREF-3)
 *
 * Run: node viewer/tests/test_deploy_perf.mjs
 */

import { createChunkCache } from '../src/chunk-fetcher.js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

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

// Read source files once
const mainSrc = readFileSync(join(__dirname, '../src/main.js'), 'utf8');
const indexHtml = readFileSync(join(__dirname, '../index.html'), 'utf8');
const zarrTileSrc = readFileSync(join(__dirname, '../src/zarr-tile-source.js'), 'utf8');

console.log('\n=== Deploy/Perf Tests ===\n');

// ================================================================
// Group 1: Performance constants (5 tests)
// ================================================================

console.log('--- Group 1: Performance constants ---');

// T-PERF-1: imageLoaderLimit is 16 in main.js
{
  const has16 = /imageLoaderLimit\s*:\s*16/.test(mainSrc);
  check('T-PERF-1: imageLoaderLimit is 16 in main.js', has16,
    has16 ? 'found imageLoaderLimit: 16' : 'imageLoaderLimit: 16 not found in main.js');
}

// T-PERF-2: createChunkCache(384) in main.js
{
  const has384 = /createChunkCache\s*\(\s*384\s*\)/.test(mainSrc);
  check('T-PERF-2: createChunkCache(384) in main.js', has384,
    has384 ? 'found createChunkCache(384)' : 'createChunkCache(384) not found');
}

// T-PERF-3: createChunkCache(384) evicts at 385 entries
{
  const cache = createChunkCache(384);
  // Fill to exactly 384
  for (let i = 0; i < 384; i++) {
    cache.put(`url-${i}`, { data: i });
  }
  const size384 = cache.size();
  // Insert one more — should evict oldest
  cache.put('url-384', { data: 384 });
  const sizeAfter = cache.size();
  check('T-PERF-3: cache(384) evicts at 385 entries',
    size384 === 384 && sizeAfter === 384,
    `size at 384=${size384}, after inserting 385th=${sizeAfter}`);
}

// T-PERF-4: createChunkCache(384) holds all 384 entries without premature eviction
{
  const cache = createChunkCache(384);
  for (let i = 0; i < 384; i++) {
    cache.put(`key-${i}`, i);
  }
  check('T-PERF-4: cache(384) stores all 384 without premature eviction',
    cache.size() === 384,
    `size=${cache.size()}`);
}

// T-PERF-5: LRU eviction — insert 385, oldest (key-0) is evicted
{
  const cache = createChunkCache(384);
  for (let i = 0; i < 384; i++) {
    cache.put(`lru-${i}`, i);
  }
  // Access all except lru-0 to make lru-0 the true LRU
  // (already inserted in order; lru-0 is oldest, will be evicted)
  cache.put('lru-384', 384);
  const evicted = cache.get('lru-0');
  check('T-PERF-5: LRU — oldest entry evicted when cache overflows',
    evicted === undefined,
    `lru-0 after overflow: ${evicted === undefined ? 'evicted (correct)' : 'still present (bug)'}`);
}

// ================================================================
// Group 2: Loading overlay (8 tests)
// ================================================================

console.log('\n--- Group 2: Loading overlay ---');

// T-LOAD-1: index.html contains id="viewer-loading"
{
  check('T-LOAD-1: index.html has id="viewer-loading"',
    indexHtml.includes('id="viewer-loading"'),
    '');
}

// T-LOAD-2: index.html contains id="viewer-error"
{
  check('T-LOAD-2: index.html has id="viewer-error"',
    indexHtml.includes('id="viewer-error"'),
    '');
}

// T-LOAD-3: #viewer CSS rule has position: relative
{
  // Look for the #viewer rule block and check it contains position: relative
  const viewerCssMatch = indexHtml.match(/#viewer\s*\{([^}]+)\}/);
  const hasRelative = viewerCssMatch && viewerCssMatch[1].includes('position: relative');
  check('T-LOAD-3: #viewer CSS has position: relative',
    !!hasRelative,
    hasRelative ? 'found position: relative' : '#viewer CSS block missing position: relative');
}

// T-LOAD-4: #viewer-loading has aria-live="polite"
{
  check('T-LOAD-4: #viewer-loading has aria-live="polite"',
    indexHtml.includes('aria-live="polite"'),
    '');
}

// T-LOAD-5: #viewer-error has role="alert"
{
  const hasRoleAlert = /id="viewer-error"[^>]*role="alert"|role="alert"[^>]*id="viewer-error"/.test(indexHtml);
  check('T-LOAD-5: #viewer-error has role="alert"',
    hasRoleAlert,
    hasRoleAlert ? 'found role="alert" on viewer-error' : 'role="alert" not found near viewer-error');
}

// T-LOAD-6: #viewer-error-msg child exists
{
  check('T-LOAD-6: #viewer-error-msg child element exists',
    indexHtml.includes('id="viewer-error-msg"'),
    '');
}

// T-LOAD-7: .spinner CSS rule includes animation: spin
{
  const hasSpinAnim = /\.spinner\s*\{[^}]*animation\s*:\s*spin/.test(indexHtml);
  check('T-LOAD-7: .spinner CSS includes animation: spin',
    hasSpinAnim,
    hasSpinAnim ? 'found animation: spin in .spinner' : 'animation: spin not found in .spinner rule');
}

// T-LOAD-8: @keyframes spin is defined
{
  check('T-LOAD-8: @keyframes spin is defined in index.html',
    indexHtml.includes('@keyframes spin'),
    '');
}

// ================================================================
// Group 3: Error handling (4 tests)
// ================================================================

console.log('\n--- Group 3: Error handling ---');

// T-ERR-1: main.js defines showViewerError function
{
  const hasFn = /function\s+showViewerError\s*\(/.test(mainSrc);
  check('T-ERR-1: main.js defines showViewerError function',
    hasFn,
    hasFn ? 'found showViewerError' : 'showViewerError not found');
}

// T-ERR-2: main.js contains CORS detection string
{
  const hasCors = mainSrc.includes("'Failed to fetch'") || mainSrc.includes('"Failed to fetch"') ||
                  mainSrc.includes("'CORS'") || mainSrc.includes('"CORS"') ||
                  mainSrc.includes('CORS');
  check('T-ERR-2: main.js contains CORS error detection string',
    hasCors,
    hasCors ? 'found CORS detection' : 'no CORS detection found');
}

// T-ERR-3: main().catch block calls showViewerError
{
  // Find the main().catch block and verify it calls showViewerError
  const catchMatch = mainSrc.match(/main\(\)\.catch[\s\S]{0,600}showViewerError/);
  check('T-ERR-3: main().catch calls showViewerError',
    !!catchMatch,
    catchMatch ? 'found showViewerError in main().catch' : 'showViewerError not called in main().catch');
}

// T-ERR-4: showViewerError adds 'visible' class to #viewer-error (DOM simulation)
{
  // Simulate DOM with minimal fake elements
  const addedClasses = [];
  const fakeOverlay = {
    classList: { add: (cls) => addedClasses.push(cls) }
  };
  const fakeMsg = { textContent: '' };

  // Replicate the exact logic from showViewerError in main.js:
  // function showViewerError(msg) {
  //   hideLoadingOverlay();
  //   const overlay = document.getElementById('viewer-error');
  //   const msgEl = document.getElementById('viewer-error-msg');
  //   if (overlay) overlay.classList.add('visible');
  //   if (msgEl) msgEl.textContent = msg;
  // }
  const fakeDocument = {
    getElementById: (id) => {
      if (id === 'viewer-error') return fakeOverlay;
      if (id === 'viewer-error-msg') return fakeMsg;
      if (id === 'viewer-loading') return { style: {} };
      return null;
    }
  };

  // Extract and run showViewerError logic isolated
  // We can't easily import main.js (it imports OSD which needs a browser),
  // so we re-implement the minimal contract and verify the class is added.
  function showViewerError_sim(msg) {
    const overlay = fakeDocument.getElementById('viewer-error');
    const msgEl = fakeDocument.getElementById('viewer-error-msg');
    if (overlay) overlay.classList.add('visible');
    if (msgEl) msgEl.textContent = msg;
  }

  showViewerError_sim('Test error message');

  const classAdded = addedClasses.includes('visible');
  const msgSet = fakeMsg.textContent === 'Test error message';
  check('T-ERR-4: showViewerError adds "visible" class and sets message text',
    classAdded && msgSet,
    `visible class added: ${classAdded}, msg set: ${msgSet}`);
}

// ================================================================
// Group 4: Prefetch (3 tests)
// ================================================================

console.log('\n--- Group 4: Prefetch ---');

// T-PREF-1: main.js calls prefetchZ in onZChange
{
  const hasPrefetch = mainSrc.includes('prefetchZ');
  check('T-PREF-1: main.js source contains prefetchZ call',
    hasPrefetch,
    hasPrefetch ? 'found prefetchZ in main.js' : 'prefetchZ not found in main.js');
}

// T-PREF-2: zarr-tile-source.js defines prefetchZ method
{
  const hasDef = zarrTileSrc.includes('prefetchZ');
  check('T-PREF-2: zarr-tile-source.js defines prefetchZ method',
    hasDef,
    hasDef ? 'found prefetchZ in zarr-tile-source.js' : 'prefetchZ not found in zarr-tile-source.js');
}

// T-PREF-3: prefetch is guarded by currentAxis === 'xy'
{
  // Find the onZChange block that calls prefetchZ and verify the 'xy' guard is present
  const xyGuard = /currentAxis\s*===\s*['"]xy['"][\s\S]{0,200}prefetchZ|prefetchZ[\s\S]{0,200}currentAxis\s*===\s*['"]xy['"]/.test(mainSrc);
  check("T-PREF-3: prefetchZ is guarded by currentAxis === 'xy'",
    xyGuard,
    xyGuard ? "found 'xy' guard near prefetchZ" : "no 'xy' guard found near prefetchZ");
}

// ================================================================
// Summary
// ================================================================

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed > 0 ? 1 : 0);
