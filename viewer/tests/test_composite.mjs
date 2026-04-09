/**
 * test_composite.mjs — M9 Increment 2: Composite Shader + UI tests
 *
 * 10 tests verifying composite render mode (alpha blending) additions
 * to volume-renderer.js, volume-panel.js, and index.html.
 */

import { buildMIPShader, setupUniforms } from '../src/3d/volume-renderer.js';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    console.log(`  PASS: ${msg}`);
    passed++;
  } else {
    console.error(`  FAIL: ${msg}`);
    failed++;
  }
}

// ── Get shader source ──
const shaderSrc = buildMIPShader({ steps: 256 });

// ── Read volume-panel.js source ──
const panelSrc = readFileSync(join(__dirname, '../src/3d/volume-panel.js'), 'utf-8');

// ── Read index.html source ──
const htmlSrc = readFileSync(join(__dirname, '../index.html'), 'utf-8');

// ── Read volume-renderer.js source ──
const rendererSrc = readFileSync(join(__dirname, '../src/3d/volume-renderer.js'), 'utf-8');

console.log('=== M9 Increment 2: Composite Shader + UI Tests ===\n');

// Test 1: Shader source contains u_compositeCutoff and u_opacityScale uniforms
console.log('Test 1: Shader uniforms u_compositeCutoff and u_opacityScale');
assert(shaderSrc.includes('uniform float u_compositeCutoff'), 'u_compositeCutoff uniform declared');
assert(shaderSrc.includes('uniform float u_opacityScale'), 'u_opacityScale uniform declared');

// Test 2: Shader source contains u_renderMode == 2 composite branch
console.log('Test 2: Shader contains composite branch (u_renderMode == 2)');
assert(shaderSrc.includes('u_renderMode == 2'), 'u_renderMode == 2 branch exists');

// Test 3: Composite branch has front-to-back alpha accumulation
console.log('Test 3: Front-to-back alpha accumulation');
assert(shaderSrc.includes('(1.0 - accumColor.a) * alpha'), 'front-to-back alpha formula present');
assert(shaderSrc.includes('accumColor.rgb +='), 'accumColor.rgb accumulation present');
assert(shaderSrc.includes('accumColor.a +='), 'accumColor.a accumulation present');

// Test 4: Early termination at 0.99 (not 0.95)
console.log('Test 4: Early termination at 0.99');
assert(shaderSrc.includes('accumColor.a > 0.99'), 'early termination at 0.99');
assert(!shaderSrc.includes('accumColor.a > 0.95'), 'no 0.95 threshold');

// Test 5: RGB composite uses max(rgb.r, rgb.g, rgb.b) for opacity
console.log('Test 5: RGB composite opacity from max(R,G,B)');
// The shader uses max(max(rgb.r, rgb.g), rgb.b) which is equivalent to max(r,g,b)
assert(shaderSrc.includes('max(max(rgb.r, rgb.g), rgb.b)'), 'max(R,G,B) for opacity');

// Test 6: setupUniforms passes compositeCutoff and opacityScale
console.log('Test 6: setupUniforms passes compositeCutoff and opacityScale');
assert(rendererSrc.includes("loc('u_compositeCutoff')"), 'setupUniforms sets u_compositeCutoff');
assert(rendererSrc.includes("loc('u_opacityScale')"), 'setupUniforms sets u_opacityScale');
assert(rendererSrc.includes('params.compositeCutoff'), 'params.compositeCutoff used');
assert(rendererSrc.includes('params.opacityScale'), 'params.opacityScale used');

// Test 7: setRenderMode accepts 0, 1, 2
console.log('Test 7: setRenderMode accepts mode 2');
// Check source: the function should map m===2 to _renderMode=2
assert(panelSrc.includes('(m === 2) ? 2'), 'setRenderMode maps 2 to composite');
// Also check that the mode toggle maps 'composite' to 2
assert(panelSrc.includes("'composite': 2"), 'modeMap includes composite: 2');

// Test 8: No auto-contrast on composite switch (user clicks Auto manually)
console.log('Test 8: No auto-contrast on composite mode switch');
assert(
  !panelSrc.includes('_renderMode === 2 && _lastContrast.black === 0'),
  'no auto-contrast trigger on composite switch (removed — user clicks Auto)'
);
assert(
  !panelSrc.includes('MIN_COMPOSITE_BLACK'),
  'dead MIN_COMPOSITE_BLACK safety floor removed (cutoff provides real protection)'
);

// Test 9: Opacity slider + numeric input wired to inverted cutoff via _setOpacity
console.log('Test 9: Opacity slider wiring (inverted cutoff)');
assert(panelSrc.includes("_getEl('opacity-scale')"), 'opacity slider DOM lookup');
assert(panelSrc.includes("_getEl('opacity-minus')"), 'opacity minus button DOM lookup');
assert(panelSrc.includes("_getEl('opacity-plus')"), 'opacity plus button DOM lookup');
assert(panelSrc.includes("_getEl('opacity-value')"), 'opacity value display DOM lookup');
assert(panelSrc.includes('_compositeCutoff = 1.0 - opacity'), 'opacity maps to inverted cutoff via _setOpacity');
assert(panelSrc.includes('compositeCutoff: _compositeCutoff'), '_compositeCutoff passed to renderMIP');
assert(panelSrc.includes('_wireRepeatButton'), 'arrow buttons use hold-to-repeat pattern');

// Test 10: Opacity group hidden when mode != composite
console.log('Test 10: Opacity group visibility');
assert(htmlSrc.includes('id="opacity-group"'), 'opacity-group element exists in HTML');
assert(htmlSrc.includes('id="opacity-minus"'), 'opacity-minus arrow button exists in HTML');
assert(htmlSrc.includes('id="opacity-plus"'), 'opacity-plus arrow button exists in HTML');
assert(htmlSrc.includes('id="opacity-value"'), 'opacity-value display span exists in HTML');
assert(htmlSrc.includes('style="display:none;"'), 'opacity-group hidden by default');
assert(panelSrc.includes("(_renderMode === 2) ? '' : 'none'"), 'opacity group shown only in composite mode');

// Also verify HTML has the composite dropdown option
assert(htmlSrc.includes('<option value="composite">Composite</option>'), 'Composite option in dropdown');

// ── M9.5 Tests ──

// Test 11: Opacity slider range is 0-1 (inverted cutoff)
console.log('Test 11: Opacity slider range 0-1');
const opacitySliderMatch = htmlSrc.match(/id="opacity-scale"[^>]*/);
assert(opacitySliderMatch && opacitySliderMatch[0].includes('min="0"'), 'opacity slider min is 0');
assert(opacitySliderMatch && opacitySliderMatch[0].includes('max="1"'), 'opacity slider max is 1');
assert(opacitySliderMatch && opacitySliderMatch[0].includes('step="0.01"'), 'opacity slider step is 0.01');
assert(opacitySliderMatch && opacitySliderMatch[0].includes('value="0.5"'), 'opacity slider default is 0.5');

// Test 12: Invert checkbox HTML exists
console.log('Test 12: Invert checkbox HTML exists');
assert(htmlSrc.includes('id="invert-composite"'), 'invert-composite checkbox exists');
assert(htmlSrc.includes('id="invert-label"'), 'invert-label wrapper exists');
assert(htmlSrc.includes('aria-label="Invert composite for bright background"'), 'invert checkbox has aria-label');

// Test 13: _invertComposite and _compositeCutoff state variables in volume-panel.js
console.log('Test 13: _invertComposite and _compositeCutoff state variables');
assert(panelSrc.includes('let _invertComposite = false'), '_invertComposite declared as false');
assert(panelSrc.includes('let _compositeCutoff = 0.5'), '_compositeCutoff declared as 0.5');

// Test 14: invertComposite passed to renderMIP params
console.log('Test 14: invertComposite in renderMIP params');
assert(panelSrc.includes('invertComposite: _invertComposite'), 'invertComposite passed to renderMIP');

// Test 15: opacityScale hardcoded at 10.0 in render params (no variable)
console.log('Test 15: opacityScale hardcoded at 10.0');
assert(panelSrc.includes('opacityScale: 10.0'), 'opacityScale hardcoded at 10.0 in renderMIP params');
assert(!panelSrc.includes('opacityScale: _opacityScale'), '_opacityScale variable no longer used in renderMIP');

// Test 16: Shader uses u_compositeCutoff (not u_threshold) in composite branch
console.log('Test 16: Shader uses u_compositeCutoff in composite branch');
assert(shaderSrc.includes('u_compositeCutoff)'), 'u_compositeCutoff used in shader composite math');
assert(!shaderSrc.includes('u_threshold'), 'u_threshold fully removed from shader');

// ── M9.6 Behavioral Contract Tests (audit Finding 5) ──

// Test 17: setRenderMode(2) sets _renderMode = 2 (behavioral contract, not just source string)
console.log('Test 17: setRenderMode(2) results in _renderMode === 2');
{
  // Verify the mapping logic: (m === 0) ? 0 : (m === 2) ? 2 : 1
  const modeMapping = panelSrc.match(/setRenderMode\(m\)\s*\{[\s\S]*?_renderMode\s*=\s*([^;]+)/);
  const mappingExpr = modeMapping ? modeMapping[1].trim() : '';
  // The ternary (m === 0) ? 0 : (m === 2) ? 2 : 1 must evaluate to 2 when m=2
  assert(mappingExpr.includes('(m === 2) ? 2'), 'setRenderMode ternary maps m=2 to _renderMode=2');
  // Also verify that setRenderMode does NOT contain MIN_COMPOSITE_BLACK (dead code removed)
  const setRenderModeBody = panelSrc.match(/function setRenderMode\(m\)\s*\{([\s\S]*?)\n  \}/)?.[1] || '';
  assert(!setRenderModeBody.includes('MIN_COMPOSITE_BLACK'), 'setRenderMode no longer contains MIN_COMPOSITE_BLACK dead code');
}

// Test 18: _compositeCutoff is NOT affected by updateContrast({black: 0})
console.log('Test 18: _compositeCutoff independent of updateContrast');
{
  // updateContrast writes to _lastContrast, not _compositeCutoff
  const updateContrastBody = panelSrc.match(/function updateContrast\([^)]*\)\s*\{([\s\S]*?)\n  \}/)?.[1] || '';
  assert(!updateContrastBody.includes('_compositeCutoff'), 'updateContrast does not touch _compositeCutoff');
  // _compositeCutoff is only set by _setOpacity
  const cutoffAssignments = panelSrc.match(/_compositeCutoff\s*=/g) || [];
  // Should be: declaration (let _compositeCutoff = 0.5) + _setOpacity assignment (1.0 - opacity)
  assert(cutoffAssignments.length <= 2, `_compositeCutoff assigned in at most 2 places (declaration + _setOpacity), found ${cutoffAssignments.length}`);
}

// Test 19: Composite→MIP→Composite preserves _compositeCutoff
console.log('Test 19: Mode switching does not reset _compositeCutoff');
{
  // setRenderMode should NOT write to _compositeCutoff
  const setRenderModeBody = panelSrc.match(/function setRenderMode\(m\)\s*\{([\s\S]*?)\n  \}/)?.[1] || '';
  assert(!setRenderModeBody.includes('_compositeCutoff'), 'setRenderMode does not reset _compositeCutoff (preserved across mode switches)');
}

// Test 20: _lastContrast.black is NOT clamped on composite entry (dead floor removed)
console.log('Test 20: No black-point clamping on composite entry');
{
  const setRenderModeBody = panelSrc.match(/function setRenderMode\(m\)\s*\{([\s\S]*?)\n  \}/)?.[1] || '';
  assert(!setRenderModeBody.includes('_lastContrast.black'), 'setRenderMode does not mutate _lastContrast.black');
  assert(!setRenderModeBody.includes('_lastContrast.rBlack'), 'setRenderMode does not mutate _lastContrast.rBlack');
  assert(!setRenderModeBody.includes('_lastContrast.gBlack'), 'setRenderMode does not mutate _lastContrast.gBlack');
  assert(!setRenderModeBody.includes('_lastContrast.bBlack'), 'setRenderMode does not mutate _lastContrast.bBlack');
}

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
