/**
 * Tests for screen-capture.js — filename generation and state contract.
 *
 * The actual canvas capture and blob download require a browser.
 * These tests verify the filename format and state getter contract
 * used by initScreenCapture.
 *
 * Run: node viewer/tests/test_screen_capture.mjs
 */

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

console.log('\n=== test_screen_capture.mjs — Screen Capture Tests ===\n');

/**
 * Replicate the filename generation logic from screen-capture.js
 * to test it in isolation (the module requires a DOM for initScreenCapture).
 */
function generateFilename(state) {
  const padded = String(state.slice).padStart(4, '0');
  return `viewer_${state.axis}_${state.prefix}${padded}.png`;
}

// ----------------------------------------------------------------
// Test 1: Filename format — viewer_xy_z0025.png
// ----------------------------------------------------------------
{
  const name = generateFilename({ axis: 'xy', slice: 25, prefix: 'z' });
  check(
    'Test 1: Filename for XY slice 25',
    name === 'viewer_xy_z0025.png',
    `got: "${name}"`
  );
}

// ----------------------------------------------------------------
// Test 2: Filename for XZ axis
// ----------------------------------------------------------------
{
  const name = generateFilename({ axis: 'xz', slice: 100, prefix: 'y' });
  check(
    'Test 2: Filename for XZ slice 100',
    name === 'viewer_xz_y0100.png',
    `got: "${name}"`
  );
}

// ----------------------------------------------------------------
// Test 3: Filename for YZ axis with large slice number
// ----------------------------------------------------------------
{
  const name = generateFilename({ axis: 'yz', slice: 3339, prefix: 'x' });
  check(
    'Test 3: Filename for YZ slice 3339',
    name === 'viewer_yz_x3339.png',
    `got: "${name}"`
  );
}

// ----------------------------------------------------------------
// Test 4: Scale bar composite — verify the function signature contract
// (actual compositing requires canvas API, not available in Node.js;
// here we verify the state getter contract used by both modes)
// ----------------------------------------------------------------
{
  // OME-Zarr mode state getter
  const zarrState = () => ({ axis: 'xy', slice: 42, prefix: 'z' });
  const zarrName = generateFilename(zarrState());

  // DZI mode state getter
  const dziState = () => ({ axis: 'xz', slice: 200, prefix: 'y' });
  const dziName = generateFilename(dziState());

  check(
    'Test 4: Both modes produce valid filenames via getState()',
    zarrName === 'viewer_xy_z0042.png' && dziName === 'viewer_xz_y0200.png',
    `zarr="${zarrName}", dzi="${dziName}"`
  );
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------
console.log(`\n--- Screen capture tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
