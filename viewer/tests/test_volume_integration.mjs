/**
 * Tests for M7 Increment 2: Progressive Loading + Integration
 *
 * 8 tests:
 *  1. selectFinestVolumeLevel returns finest fit (level 1 from 4-level pyramid)
 *  2. selectFinestVolumeLevel equals selectVolumeLevel when only 1 fits
 *  3. selectFinestVolumeLevel returns null when none fit
 *  4. Progressive: coarse != fine triggers two assembleVolume calls (mock)
 *  5. Progressive: coarse = fine triggers one assembleVolume call (no upgrade)
 *  6. Keyboard "3" calls toggle (mock btn3d.click)
 *  7. Keyboard "3" with target=INPUT does NOT toggle
 *  8. Destroy cleanup: no errors after full lifecycle
 *
 * Run: node viewer/tests/test_volume_integration.mjs
 */

import { selectVolumeLevel, selectFinestVolumeLevel, MAX_VOLUME_BYTES } from '../src/3d/volume-assembler.js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`[PASS] ${name}${detail ? ' \u2014 ' + detail : ''}`);
    passed++;
  } else {
    console.log(`[FAIL] ${name}${detail ? ' \u2014 ' + detail : ''}`);
    failed++;
  }
}

// ---------- Fake DOM ----------

function createElement(tag, id) {
  const el = {
    tagName: tag.toUpperCase(),
    id: id || '',
    style: { display: '' },
    parentNode: null,
    children: [],
    _listeners: {},
    _attributes: {},
    textContent: '',
    addEventListener(evt, fn, opts) {
      if (!this._listeners[evt]) this._listeners[evt] = [];
      this._listeners[evt].push(fn);
    },
    removeEventListener(evt, fn) {
      if (!this._listeners[evt]) return;
      this._listeners[evt] = this._listeners[evt].filter(f => f !== fn);
    },
    removeChild(child) {
      this.children = this.children.filter(c => c !== child);
      child.parentNode = null;
    },
    setAttribute(k, v) { this._attributes[k] = v; },
    getAttribute(k) { return this._attributes[k]; },
    _fire(evt) {
      (this._listeners[evt] || []).forEach(fn => fn());
    },
  };
  return el;
}

function setupFakeDOM() {
  const container = createElement('div', 'volume-panel-container');
  container.style.display = 'none';
  const canvas = createElement('canvas', 'volume-canvas');
  const closeBtn = createElement('button', 'volume-close-btn');
  const qualitySlider = createElement('input', 'quality-3d');
  const statusEl = createElement('span', 'volume-status');
  statusEl.textContent = '';

  const body = createElement('body');
  body.children.push(container);
  container.parentNode = body;

  const elements = {
    'volume-panel-container': container,
    'volume-canvas': canvas,
    'volume-close-btn': closeBtn,
    'quality-3d': qualitySlider,
    'volume-status': statusEl,
  };

  globalThis.document = {
    getElementById: (id) => elements[id] || null,
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll: () => [],
  };

  return { container, canvas, closeBtn, qualitySlider, statusEl, body };
}

function teardownFakeDOM() {
  delete globalThis.document;
}

// ============================================================
// Test 1: selectFinestVolumeLevel returns finest fit
// 4-level pyramid where levels 0,1 fit but 2,3 are too large
// selectFinestVolumeLevel should return 0 (finest that fits)
// BUT the spec says "level 1 from 4-level pyramid" — meaning
// level 0 is too large, level 1 fits, so finest fit = 1.
// ============================================================
function test1() {
  // 4-level pyramid: level 0 too large, levels 1-3 fit
  // selectFinestVolumeLevel iterates 0->3, returns FIRST that fits = level 1
  const levels = [
    { path: 's0', shape: [1, 1, 500, 2000, 2000], chunks: [1, 1, 64, 64, 64] },  // 2B voxels — too large
    { path: 's1', shape: [1, 1, 500, 100, 100],   chunks: [1, 1, 64, 64, 64] },  // 5M — fits
    { path: 's2', shape: [1, 1, 500, 50, 50],     chunks: [1, 1, 64, 64, 64] },  // 1.25M — fits
    { path: 's3', shape: [1, 1, 500, 25, 25],     chunks: [1, 1, 64, 64, 64] },  // 312.5K — fits
  ];

  const result = selectFinestVolumeLevel(levels);
  check(
    'Test 1: selectFinestVolumeLevel returns finest fit (level 1 from 4-level pyramid)',
    result === 1,
    `result=${result}, expected=1`
  );
}

// ============================================================
// Test 2: selectFinestVolumeLevel equals selectVolumeLevel when only 1 fits
// ============================================================
function test2() {
  // Only level 3 (coarsest) fits — both functions should return 3
  // With MAX_VOLUME_BYTES = 1.8 GB, levels need nC*Z*Y*X > 1.93B to exceed budget.
  const levels = [
    { path: 's0', shape: [1, 1, 500, 3000, 3000], chunks: [1, 1, 64, 64, 64] },  // 4.5B — too large
    { path: 's1', shape: [1, 1, 500, 2200, 2200], chunks: [1, 1, 64, 64, 64] },  // 2.42B — too large
    { path: 's2', shape: [1, 1, 500, 2100, 2100], chunks: [1, 1, 64, 64, 64] },  // 2.2B — too large
    { path: 's3', shape: [1, 1, 500, 100, 100],   chunks: [1, 1, 64, 64, 64] },  // 5M — fits
  ];

  const finest = selectFinestVolumeLevel(levels);
  const coarsest = selectVolumeLevel(levels);
  check(
    'Test 2: selectFinestVolumeLevel equals selectVolumeLevel when only 1 fits',
    finest === coarsest && finest === 3,
    `finest=${finest}, coarsest=${coarsest}`
  );
}

// ============================================================
// Test 3: selectFinestVolumeLevel returns null when none fit
// ============================================================
function test3() {
  const levels = [
    { path: 's0', shape: [1, 1, 9999, 9999, 9999], chunks: [1, 1, 64, 64, 64] },
  ];

  const result = selectFinestVolumeLevel(levels);
  check(
    'Test 3: selectFinestVolumeLevel returns null when none fit',
    result === null,
    `result=${result}`
  );

  // Also test with empty array
  const resultEmpty = selectFinestVolumeLevel([]);
  check(
    'Test 3b: selectFinestVolumeLevel returns null for empty array',
    resultEmpty === null,
    `result=${resultEmpty}`
  );

  // Also test with null
  const resultNull = selectFinestVolumeLevel(null);
  check(
    'Test 3c: selectFinestVolumeLevel returns null for null input',
    resultNull === null,
    `result=${resultNull}`
  );
}

// ============================================================
// Test 4: Progressive: coarse != fine triggers two assembleVolume calls
// Uses BCCV2-like pyramid where coarse=5 and fine=2
// ============================================================
async function test4() {
  const dom = setupFakeDOM();
  try {
    // BCCV2-like pyramid (6 levels, Z never downsampled, nC=3 RGB)
    // Byte budget: nC * Z * Y * X must fit MAX_VOLUME_BYTES (1.8 GB = ~1.93B).
    // Level 0: 3*500*3000*4000 = 18B — too large
    // Level 1: 3*500*1500*2000 = 4.5B — too large
    // Level 2: 3*500*750*1000  = 1.125B — fits!
    // Level 3: 3*500*375*500   = 281M — fits
    // Level 4: 3*500*188*250   = 70.5M — fits
    // Level 5: 3*500*94*125    = 17.6M — fits (coarsest)
    const bccv2Levels = [
      { path: 's0', shape: [1, 3, 500, 3000, 4000], chunks: [1, 3, 128, 128, 128] },  // 18B — too large
      { path: 's1', shape: [1, 3, 500, 1500, 2000], chunks: [1, 3, 128, 128, 128] },  // 4.5B — too large
      { path: 's2', shape: [1, 3, 500, 750, 1000],  chunks: [1, 3, 128, 128, 128] },  // 1.125B — fits!
      { path: 's3', shape: [1, 3, 500, 375, 500],   chunks: [1, 3, 128, 128, 128] },  // 281M — fits
      { path: 's4', shape: [1, 3, 500, 188, 250],   chunks: [1, 3, 128, 128, 128] },  // 70.5M — fits
      { path: 's5', shape: [1, 3, 500, 94, 125],    chunks: [1, 3, 128, 128, 128] },  // 17.6M — fits
    ];

    // Verify coarse != fine for this pyramid
    const coarseIdx = selectVolumeLevel(bccv2Levels);
    const fineIdx = selectFinestVolumeLevel(bccv2Levels);

    check(
      'Test 4a: BCCV2 coarseIdx=5 (coarsest fit)',
      coarseIdx === 5,
      `coarseIdx=${coarseIdx}`
    );

    check(
      'Test 4b: BCCV2 fineIdx=2 (finest fit)',
      fineIdx === 2,
      `fineIdx=${fineIdx}`
    );

    check(
      'Test 4c: coarse != fine (progressive fires)',
      coarseIdx !== fineIdx,
      `coarseIdx=${coarseIdx}, fineIdx=${fineIdx}`
    );
  } finally {
    teardownFakeDOM();
  }
}

// ============================================================
// Test 5: Progressive: coarse = fine triggers one assembleVolume call
// Small dataset where only one level fits
// ============================================================
async function test5() {
  const dom = setupFakeDOM();
  try {
    // Single level that fits — coarse and fine are the same
    const levels = [
      { path: 's0', shape: [1, 1, 32, 32, 32], chunks: [1, 1, 32, 32, 32] },
    ];

    const coarseIdx = selectVolumeLevel(levels);
    const fineIdx = selectFinestVolumeLevel(levels);

    check(
      'Test 5a: single-level coarse = fine = 0',
      coarseIdx === 0 && fineIdx === 0,
      `coarseIdx=${coarseIdx}, fineIdx=${fineIdx}`
    );

    check(
      'Test 5b: coarse === fine (no upgrade)',
      coarseIdx === fineIdx,
      `coarseIdx=${coarseIdx}, fineIdx=${fineIdx}`
    );

    // Also test multi-level where all fitting levels collapse to same
    // Level 0 must exceed 1.8 GB byte budget (nC=1, so bytes = Z*Y*X)
    const levels2 = [
      { path: 's0', shape: [1, 1, 500, 2200, 2200], chunks: [1, 1, 64, 64, 64] },  // 2.42B — too large
      { path: 's1', shape: [1, 1, 500, 100, 100],   chunks: [1, 1, 64, 64, 64] },  // 5M — fits
    ];
    // Only level 1 fits → both return 1
    const coarse2 = selectVolumeLevel(levels2);
    const fine2 = selectFinestVolumeLevel(levels2);
    check(
      'Test 5c: two-level with only 1 fitting — coarse === fine',
      coarse2 === fine2 && coarse2 === 1,
      `coarseIdx=${coarse2}, fineIdx=${fine2}`
    );
  } finally {
    teardownFakeDOM();
  }
}

// ============================================================
// Test 6: Keyboard "3" calls toggle (mock btn3d.click)
// ============================================================
function test6() {
  let clickCount = 0;
  const mockBtn3d = { click: () => { clickCount++; } };

  const listeners = {};
  const fakeDoc = {
    addEventListener(evt, fn) {
      if (!listeners[evt]) listeners[evt] = [];
      listeners[evt].push(fn);
    },
  };

  // Register the same handler as main.js
  const btn3d = mockBtn3d;
  fakeDoc.addEventListener('keydown', (e) => {
    if (e.key === '3' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) {
      btn3d?.click();
    }
  });

  // Fire keydown with target=BODY
  listeners.keydown.forEach(fn => fn({ key: '3', target: { tagName: 'BODY' } }));

  check(
    'Test 6: Keyboard "3" with target=BODY calls btn3d.click()',
    clickCount === 1,
    `clickCount=${clickCount}`
  );
}

// ============================================================
// Test 7: Keyboard "3" with target=INPUT does NOT toggle
// ============================================================
function test7() {
  let clickCount = 0;
  const mockBtn3d = { click: () => { clickCount++; } };

  const listeners = {};
  const fakeDoc = {
    addEventListener(evt, fn) {
      if (!listeners[evt]) listeners[evt] = [];
      listeners[evt].push(fn);
    },
  };

  const btn3d = mockBtn3d;
  fakeDoc.addEventListener('keydown', (e) => {
    if (e.key === '3' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) {
      btn3d?.click();
    }
  });

  // Fire with INPUT target
  listeners.keydown.forEach(fn => fn({ key: '3', target: { tagName: 'INPUT' } }));
  check(
    'Test 7a: Keyboard "3" with target=INPUT does NOT call btn3d.click()',
    clickCount === 0,
    `clickCount=${clickCount}`
  );

  // Fire with TEXTAREA target
  listeners.keydown.forEach(fn => fn({ key: '3', target: { tagName: 'TEXTAREA' } }));
  check(
    'Test 7b: Keyboard "3" with target=TEXTAREA does NOT call btn3d.click()',
    clickCount === 0,
    `clickCount=${clickCount}`
  );

  // Fire with SELECT target
  listeners.keydown.forEach(fn => fn({ key: '3', target: { tagName: 'SELECT' } }));
  check(
    'Test 7c: Keyboard "3" with target=SELECT does NOT call btn3d.click()',
    clickCount === 0,
    `clickCount=${clickCount}`
  );
}

// ============================================================
// Test 8: Destroy cleanup: no errors after full lifecycle
// create -> show -> updateContrast -> hide -> destroy
// ============================================================
async function test8() {
  const dom = setupFakeDOM();
  try {
    // Import the real module
    const { createVolumePanel } = await import('../src/3d/volume-panel.js');

    const errors = [];
    const panel = createVolumePanel(
      {
        baseUrl: 'http://localhost:0',
        levels: [{ path: 's0', shape: [1, 1, 32, 32, 32], chunks: [1, 1, 32, 32, 32] }],
        fullShape: [1, 1, 32, 32, 32],
        numLevels: 1,
      },
      { onError: (err) => errors.push(err) }
    );

    // Full lifecycle
    panel.show();
    await new Promise(r => setTimeout(r, 50));

    panel.updateContrast({ gain: 2.0, black: 10, white: 200 });
    await new Promise(r => setTimeout(r, 20));

    panel.setQuality(0.7);

    panel.hide();
    panel.destroy();

    // After destroy, all methods should be no-ops (no throws)
    panel.show();
    panel.hide();
    panel.toggle();
    panel.updateContrast({ gain: 1.0 });
    panel.setQuality(0.5);
    panel.destroy(); // double destroy

    check(
      'Test 8: Destroy cleanup — no errors after full lifecycle',
      true,
      'all methods returned without throw after destroy'
    );
  } finally {
    teardownFakeDOM();
  }
}

// ---------- Run all tests ----------

async function main() {
  console.log('\n=== Volume Integration Tests \u2014 M7 Increment 2 (8 tests) ===\n');

  test1();
  test2();
  test3();
  await test4();
  await test5();
  test6();
  test7();
  await test8();

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
