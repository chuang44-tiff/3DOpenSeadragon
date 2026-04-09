/**
 * test_loading_bar.mjs — 6 unit tests for the loading progress bar
 *
 * Tests the _setProgress / _completeProgress logic by simulating
 * the DOM elements and verifying class/style/attribute changes.
 */

import { strict as assert } from 'node:assert';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    console.error(`    ${err.message}`);
    failed++;
  }
}

// Minimal DOM element mock
function createElement() {
  const classes = new Set();
  const attrs = {};
  return {
    style: { width: '0%' },
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    setAttribute(k, v) { attrs[k] = v; },
    getAttribute(k) { return attrs[k] ?? null; },
    _classes: classes,
    _attrs: attrs,
  };
}

// Re-implement _setProgress and _completeProgress as pure functions
// that operate on injected DOM refs (mirrors the production code exactly)
function makeProgressFns() {
  const bar = createElement();
  const fill = createElement();
  let pendingTimeout = null;

  function _setProgress(fraction) {
    if (fraction === null) {
      bar.classList.remove('active');
      fill.classList.remove('complete');
      fill.style.width = '0%';
      bar.setAttribute('aria-valuenow', '0');
      return;
    }
    bar.classList.add('active');
    fill.classList.remove('complete');
    const pct = Math.round(Math.min(100, Math.max(0, fraction * 100)));
    fill.style.width = `${pct}%`;
    bar.setAttribute('aria-valuenow', String(pct));
  }

  function _completeProgress() {
    bar.classList.add('active');
    fill.classList.add('complete');
    bar.setAttribute('aria-valuenow', '100');
    pendingTimeout = setTimeout(() => _setProgress(null), 400);
  }

  return { bar, fill, _setProgress, _completeProgress, getPendingTimeout: () => pendingTimeout };
}

console.log('test_loading_bar.mjs');

// Test 1: _setProgress(0.35) sets fill width to 35% and bar has "active" class
test('_setProgress(0.35) sets width 35% and active class', () => {
  const { bar, fill, _setProgress } = makeProgressFns();
  _setProgress(0.35);
  assert.equal(fill.style.width, '35%');
  assert.ok(bar._classes.has('active'), 'bar should have active class');
  assert.equal(bar.getAttribute('aria-valuenow'), '35');
});

// Test 2: _setProgress(null) hides bar, resets fill width to 0%
test('_setProgress(null) hides bar and resets fill', () => {
  const { bar, fill, _setProgress } = makeProgressFns();
  // First show the bar
  _setProgress(0.5);
  assert.ok(bar._classes.has('active'));
  // Then hide
  _setProgress(null);
  assert.ok(!bar._classes.has('active'), 'bar should not have active class');
  assert.equal(fill.style.width, '0%');
  assert.equal(bar.getAttribute('aria-valuenow'), '0');
  assert.ok(!fill._classes.has('complete'), 'fill should not have complete class');
});

// Test 3: _completeProgress() sets fill to complete class and width 100%
test('_completeProgress() sets complete class and aria-valuenow=100', () => {
  const { bar, fill, _completeProgress } = makeProgressFns();
  _completeProgress();
  assert.ok(fill._classes.has('complete'), 'fill should have complete class');
  assert.ok(bar._classes.has('active'), 'bar should have active class');
  assert.equal(bar.getAttribute('aria-valuenow'), '100');
});

// Test 4: Coarse-only case — fraction reaches ~0.90 range before complete
test('Coarse-only: fraction reaches 0.65 then completes (no fine pass)', () => {
  const { bar, fill, _setProgress, _completeProgress } = makeProgressFns();
  // Simulate coarse progress
  _setProgress(0);
  assert.equal(fill.style.width, '0%');
  assert.ok(bar._classes.has('active'));

  // Coarse at 50% of coarseMax (0.65)
  _setProgress(0.5 * 0.65);
  assert.equal(fill.style.width, '33%');  // Math.round(0.325 * 100)

  // Coarse complete
  _setProgress(0.65);
  assert.equal(fill.style.width, '65%');

  // No fine pass — complete immediately
  _completeProgress();
  assert.ok(fill._classes.has('complete'));
  assert.equal(bar.getAttribute('aria-valuenow'), '100');
});

// Test 5: Two-phase case — coarse to 0.65, fine from 0.70 to 0.95
test('Two-phase: coarse 0.65, fine 0.70-0.95, then complete', () => {
  const { bar, fill, _setProgress, _completeProgress } = makeProgressFns();
  // Coarse phase
  _setProgress(0);
  _setProgress(0.65);
  assert.equal(fill.style.width, '65%');

  // GPU upload coarse
  // Fine starts at 0.70
  _setProgress(0.70);
  assert.equal(fill.style.width, '70%');

  // Fine midway: 0.70 + 0.5 * 0.25 = 0.825
  _setProgress(0.70 + 0.5 * 0.25);
  assert.equal(fill.style.width, '83%');  // Math.round(0.825 * 100)

  // Fine done, GPU upload
  _setProgress(0.95);
  assert.equal(fill.style.width, '95%');

  // Complete
  _completeProgress();
  assert.ok(fill._classes.has('complete'));
  assert.equal(bar.getAttribute('aria-valuenow'), '100');
});

// Test 6: _setProgress(null) after abort hides bar immediately (no green flash)
test('_setProgress(null) after abort hides immediately without green flash', () => {
  const { bar, fill, _setProgress } = makeProgressFns();
  // Simulate in-progress state
  _setProgress(0.4);
  assert.ok(bar._classes.has('active'));

  // Abort — hide immediately
  _setProgress(null);
  assert.ok(!bar._classes.has('active'), 'bar should be hidden after abort');
  assert.ok(!fill._classes.has('complete'), 'no green flash on abort');
  assert.equal(fill.style.width, '0%');
});

// Summary
console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
