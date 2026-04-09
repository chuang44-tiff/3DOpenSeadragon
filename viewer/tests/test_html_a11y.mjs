/**
 * Tests for Fix B2 — Static HTML ARIA Attributes
 *
 * Parses viewer/index.html as a string and verifies that
 * ARIA attributes were added to the correct elements.
 *
 * No DOM required — pure string/regex checks.
 *
 * Run: node viewer/tests/test_html_a11y.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const htmlPath = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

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

console.log('\n=== test_html_a11y.mjs — Static HTML ARIA Audit (Fix B2) ===\n');

// ----------------------------------------------------------------
// Test 1: z-slider has aria-label
// ----------------------------------------------------------------
{
  // Match the z-slider input line: must have id="z-slider" and aria-label attribute
  const zSliderMatch = html.match(/id="z-slider"[^>]*aria-label="[^"]+"|aria-label="[^"]+"[^>]*id="z-slider"/);
  check(
    'Test 1: z-slider has aria-label',
    zSliderMatch !== null,
    zSliderMatch ? `matched: ${zSliderMatch[0].slice(0, 80)}` : 'no match found'
  );
}

// ----------------------------------------------------------------
// Test 2: all three data-axis buttons have aria-pressed attribute
// ----------------------------------------------------------------
{
  // Find all data-axis button elements
  const axisButtonRegex = /<button[^>]+data-axis="(xy|xz|yz)"[^>]*>/g;
  const matches = [...html.matchAll(axisButtonRegex)];

  const allHaveAriaPressed = matches.length === 3 &&
    matches.every(m => m[0].includes('aria-pressed='));

  check(
    'Test 2: all three data-axis buttons have aria-pressed',
    allHaveAriaPressed,
    `found ${matches.length} axis buttons; each has aria-pressed: ${matches.map(m => m[0].includes('aria-pressed')).join(', ')}`
  );
}

// ----------------------------------------------------------------
// Test 3: advanced-toggle has aria-expanded and aria-controls="advanced-row"
// ----------------------------------------------------------------
{
  const advancedToggleMatch = html.match(/id="advanced-toggle"[^>]*/);
  const toggleTag = advancedToggleMatch ? advancedToggleMatch[0] : '';
  const hasAriaExpanded = toggleTag.includes('aria-expanded=');
  const hasAriaControls = toggleTag.includes('aria-controls="advanced-row"');

  check(
    'Test 3: advanced-toggle has aria-expanded and aria-controls="advanced-row"',
    hasAriaExpanded && hasAriaControls,
    `tag: "${toggleTag.slice(0, 100)}", aria-expanded=${hasAriaExpanded}, aria-controls=${hasAriaControls}`
  );
}

// ----------------------------------------------------------------
// Test 4: all bw-slider range inputs have aria-label
// ----------------------------------------------------------------
{
  // Find all <input ... class="bw-slider" ... > elements (range inputs in Advanced panel)
  // The bw-slider class appears on range inputs for black/white sliders
  const bwSliderRegex = /<input[^>]+class="bw-slider[^"]*"[^>]*>/g;
  const bwMatches = [...html.matchAll(bwSliderRegex)];

  // Also match reversed attribute order
  const bwSliderRegex2 = /<input[^>]+class="[^"]*bw-slider[^"]*"[^>]*>/g;
  const bwMatches2 = [...html.matchAll(bwSliderRegex2)];

  const allBwSliders = bwMatches2;
  const allHaveAriaLabel = allBwSliders.length > 0 &&
    allBwSliders.every(m => m[0].includes('aria-label='));

  check(
    'Test 4: all bw-slider inputs have aria-label',
    allHaveAriaLabel && allBwSliders.length === 8,
    `found ${allBwSliders.length} bw-slider inputs; all have aria-label: ${allHaveAriaLabel}`
  );
}

// ----------------------------------------------------------------
// Summary
// ----------------------------------------------------------------
console.log(`\n--- HTML a11y tests: ${passed} passed, ${failed} failed ---\n`);
if (failed > 0) process.exit(1);
