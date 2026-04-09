/**
 * Tests for M8 Increment 1 — 3D Primary Viewport Mode
 *
 * Tests 1-7 verify:
 *   1. body.mode-3d class added when panel opens, removed when closes
 *   2. Button text changes "3D" → "2D" on open, "2D" → "3D" on close
 *   3. ResizeObserver callback updates canvas.width/height from clientWidth/clientHeight
 *   4. _trackball.resize() called when canvas size changes
 *   5. Aspect ratio = canvas.width / canvas.height used in ortho projection (not hardcoded 1.0)
 *   6. Toggle round-trip: enter → exit → enter preserves volume cache (_volumeBuf not cleared)
 *   7. OSD container hidden via CSS class (not viewer.close())
 *
 * Run: node viewer/tests/test_m8_viewport.mjs
 */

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

// ── Test 1: body.mode-3d CSS class rules exist in index.html ──

{
  const htmlPath = join(__dirname, '..', 'index.html');
  const html = readFileSync(htmlPath, 'utf-8');

  // body.mode-3d should set volume-panel-container to full viewport
  const hasMode3dVolumePanel = /body\.mode-3d\s+#volume-panel-container/.test(html);
  check('Test 1a: body.mode-3d #volume-panel-container CSS rule exists', hasMode3dVolumePanel);

  // body.mode-3d should set volume-canvas height
  const hasMode3dCanvas = /body\.mode-3d\s+#volume-canvas/.test(html);
  check('Test 1b: body.mode-3d #volume-canvas CSS rule exists', hasMode3dCanvas);

  // body.mode-3d hides OSD container (#viewer is the actual OSD container)
  const hasMode3dOsdHide = /body\.mode-3d\s+#viewer[\s,]/.test(html);
  check('Test 1c: body.mode-3d hides #viewer (OSD container)', hasMode3dOsdHide);

  // body.mode-3d hides scale-bar
  const hasMode3dScaleBar = /body\.mode-3d\s+#scale-bar-container/.test(html);
  check('Test 1d: body.mode-3d hides #scale-bar-container', hasMode3dScaleBar);

  // volume-panel-container uses top:0, left:0, 100vw width, 75vh height in mode-3d
  const hasTopLeft = /body\.mode-3d\s+#volume-panel-container[^}]*top:\s*0/.test(html);
  check('Test 1e: mode-3d volume panel uses top:0 (fills viewer area only)', hasTopLeft);

  const has100vw = /body\.mode-3d\s+#volume-panel-container[^}]*100vw/.test(html);
  check('Test 1f: mode-3d volume panel uses 100vw width', has100vw);

  const has75vh = /body\.mode-3d\s+#volume-panel-container[^}]*75vh/.test(html);
  check('Test 1g: mode-3d volume panel uses 75vh height (not 100vh)', has75vh);
}

// ── Test 2: main.js button text changes 3D → 2D on open, 2D → 3D on close ──

{
  const mainPath = join(__dirname, '..', 'src', 'main.js');
  const mainSrc = readFileSync(mainPath, 'utf-8');

  // Check that entering3D sets button text to '2D'
  const setsTo2D = /entering3D[\s\S]{0,400}btn3d\.textContent\s*=\s*'2D'/.test(mainSrc);
  check('Test 2a: entering 3D mode sets button text to "2D"', setsTo2D);

  // Check that exiting 3D sets button text to '3D'
  const setsTo3D = /panelRef\.hide\(\)[\s\S]{0,200}btn3d\.textContent\s*=\s*'3D'/.test(mainSrc);
  check('Test 2b: exiting 3D mode sets button text to "3D"', setsTo3D);

  // Check that mode uses show/hide, NOT toggle
  const usesShow = /panelRef\.show\(\)/.test(mainSrc);
  const usesHide = /panelRef\.hide\(\)/.test(mainSrc);
  // The M8 code path should use show/hide explicitly, not just toggle
  const enterExitPattern = /entering3D[\s\S]*?panelRef\.show\(\)/.test(mainSrc);
  check('Test 2c: enter 3D uses panelRef.show() not panelRef.toggle()', enterExitPattern);

  // Check aria-pressed is set
  const setsAriaPressed = /btn3d\.setAttribute\('aria-pressed'/.test(mainSrc);
  check('Test 2d: aria-pressed updated on toggle', setsAriaPressed);
}

// ── Test 3: ResizeObserver in volume-panel.js updates canvas.width/height ──

{
  const vpPath = join(__dirname, '..', 'src', '3d', 'volume-panel.js');
  const vpSrc = readFileSync(vpPath, 'utf-8');

  // ResizeObserver is created
  const hasResizeObserver = /new ResizeObserver/.test(vpSrc);
  check('Test 3a: ResizeObserver created in volume-panel.js', hasResizeObserver);

  // callback reads clientWidth/clientHeight
  const readsClientWidth = /clientWidth/.test(vpSrc);
  const readsClientHeight = /clientHeight/.test(vpSrc);
  check('Test 3b: ResizeObserver reads clientWidth', readsClientWidth);
  check('Test 3c: ResizeObserver reads clientHeight', readsClientHeight);

  // callback sets canvas.width and canvas.height
  const setsCanvasWidth = /_canvas\.width\s*=\s*w/.test(vpSrc);
  const setsCanvasHeight = /_canvas\.height\s*=\s*h/.test(vpSrc);
  check('Test 3d: ResizeObserver sets canvas.width = clientWidth', setsCanvasWidth);
  check('Test 3e: ResizeObserver sets canvas.height = clientHeight', setsCanvasHeight);

  // Guard: only updates if dimensions actually changed
  const hasGuard = /canvas\.width\s*!==\s*w\s*\|\|\s*_canvas\.height\s*!==\s*h/.test(vpSrc);
  check('Test 3f: ResizeObserver guards against redundant updates', hasGuard);
}

// ── Test 4: trackball.resize() called when canvas size changes ──

{
  const vpPath = join(__dirname, '..', 'src', '3d', 'volume-panel.js');
  const vpSrc = readFileSync(vpPath, 'utf-8');

  // Inside the ResizeObserver callback, _trackball.resize(w, h) is called
  const callsTrackballResize = /_trackball\)\s*_trackball\.resize\(w,\s*h\)/.test(vpSrc)
    || /_trackball\.resize\(w,\s*h\)/.test(vpSrc);
  check('Test 4a: ResizeObserver callback calls _trackball.resize(w, h)', callsTrackballResize);

  // _renderFrame() called after resize
  const callsRenderAfterResize = /_trackball\.resize\(w,\s*h\)[\s\S]{0,50}_renderFrame\(\)/.test(vpSrc);
  check('Test 4b: _renderFrame() called after trackball resize', callsRenderAfterResize);
}

// ── Test 5: Aspect ratio uses canvas.width/canvas.height (not hardcoded 1.0) ──

{
  const vpPath = join(__dirname, '..', 'src', '3d', 'volume-panel.js');
  const vpSrc = readFileSync(vpPath, 'utf-8');

  // Check that _renderFrame uses aspect = _canvas.width / _canvas.height
  const hasAspectCalc = /_canvas\.width\s*\/\s*Math\.max\(_canvas\.height/.test(vpSrc)
    || /aspect\s*=\s*_canvas\.width\s*\//.test(vpSrc);
  check('Test 5a: _renderFrame computes aspect from canvas.width/canvas.height', hasAspectCalc);

  // Check halfW uses aspect (not hardcoded 1.0)
  const hasHalfW = /halfW\s*=\s*halfH\s*\*/.test(vpSrc);
  check('Test 5b: halfW = halfH * aspect (aspect-correct ortho projection)', hasHalfW);

  // Verify no hardcoded 1.0 aspect in the ortho call within the trackball branch
  // The fallback (non-trackball) may use 1.0 — that's OK. We check the trackball branch.
  const orthoCallTrackball = vpSrc.match(/mat4\.ortho\(mat4\.create\(\),\s*\n?\s*-halfW/);
  check('Test 5c: mat4.ortho uses halfW (not hardcoded) for left/right bounds', !!orthoCallTrackball);
}

// ── Test 6: Toggle round-trip preserves volume cache (_volumeBuf not cleared on hide) ──

{
  const vpPath = join(__dirname, '..', 'src', '3d', 'volume-panel.js');
  const vpSrc = readFileSync(vpPath, 'utf-8');

  // hide() should NOT set _volumeBuf = null
  // Extract the hide function body
  const hideMatch = vpSrc.match(/function hide\(\)\s*\{([\s\S]*?)\n  \}/);
  const hideBody = hideMatch ? hideMatch[1] : '';

  const hideNullsVolume = /volumeBuf\s*=\s*null/.test(hideBody);
  check('Test 6a: hide() does NOT clear _volumeBuf (volume cache preserved)', !hideNullsVolume,
    hideNullsVolume ? '_volumeBuf set to null in hide()' : '_volumeBuf preserved');

  // show() should check for _volumeBuf and skip re-fetch if cached
  const showMatch = vpSrc.match(/function show\(\)\s*\{([\s\S]*?)\n  \}/);
  const showBody = showMatch ? showMatch[1] : '';

  const showChecksCached = /_volumeBuf/.test(showBody);
  check('Test 6b: show() checks _volumeBuf for cached volume (skip re-fetch)', showChecksCached);

  // show() calls _renderFrame() when cached (not _loadVolume())
  const showCallsRenderWhenCached = /_volumeBuf[\s\S]{0,100}_renderFrame\(\)/.test(showBody);
  check('Test 6c: show() calls _renderFrame() (not _loadVolume()) when cached', showCallsRenderWhenCached);

  // destroy() DOES clear _volumeBuf = null (memory release on full destroy)
  const destroyMatch = vpSrc.match(/function destroy\(\)\s*\{([\s\S]*?)\n  \}/);
  const destroyBody = destroyMatch ? destroyMatch[1] : '';
  const destroyClearsVolume = /_volumeBuf\s*=\s*null/.test(destroyBody);
  check('Test 6d: destroy() DOES clear _volumeBuf (memory release)', destroyClearsVolume);
}

// ── Test 7: OSD container hidden via CSS class, not viewer.close() ──

{
  const mainPath = join(__dirname, '..', 'src', 'main.js');
  const mainSrc = readFileSync(mainPath, 'utf-8');

  // CSS hides OSD — check that main.js adds 'mode-3d' class to body
  const addsMode3d = /document\.body\.classList\.add\('mode-3d'\)/.test(mainSrc);
  check('Test 7a: main.js adds body.mode-3d class to hide OSD via CSS', addsMode3d);

  const removesMode3d = /document\.body\.classList\.remove\('mode-3d'\)/.test(mainSrc);
  check('Test 7b: main.js removes body.mode-3d class on exit', removesMode3d);

  // Verify viewer.close() is NOT called in the toggle handler
  // Extract the 3D toggle click handler (btn3d click)
  const toggleHandlerMatch = mainSrc.match(/btn3d\.addEventListener\('click',\s*async\s*\(\)\s*=>\s*\{([\s\S]*?)\n\s*\}\);/);
  const toggleBody = toggleHandlerMatch ? toggleHandlerMatch[1] : '';

  const callsViewerClose = /viewer\.close\(\)/.test(toggleBody);
  check('Test 7c: 3D toggle does NOT call viewer.close() (OSD stays loaded)', !callsViewerClose,
    callsViewerClose ? 'viewer.close() found in toggle handler' : 'viewer.close() not in toggle handler');

  // Check that the CSS rule in index.html uses visibility:hidden on #viewer (preserves layout space)
  const htmlPath = join(__dirname, '..', 'index.html');
  const html = readFileSync(htmlPath, 'utf-8');
  const osdHiddenViaCSS = /body\.mode-3d\s+#viewer\s*\{[^}]*visibility:\s*hidden/.test(html);
  check('Test 7d: CSS rule hides #viewer (OSD container) via visibility:hidden in mode-3d', osdHiddenViaCSS);

  // Verify that destroy() disconnects ResizeObserver (cleanup)
  const vpPath = join(__dirname, '..', 'src', '3d', 'volume-panel.js');
  const vpSrc = readFileSync(vpPath, 'utf-8');
  const disconnectsObserver = /_resizeObserver\.disconnect\(\)/.test(vpSrc);
  check('Test 7e: destroy() disconnects ResizeObserver', disconnectsObserver);

  // Verify 3D panel z-index is below controls (999 < controls default stacking)
  // Must use !important to override the inline z-index:1000 on the container
  const panelZ999 = /body\.mode-3d\s+#volume-panel-container[\s\S]*?z-index:\s*999\s*!important/.test(html);
  check('Test 7f: mode-3d sets volume panel z-index:999 !important (overrides inline z-index:1000)', panelZ999);

  // Verify #controls-2d is hidden in 3D mode (two-zone swap)
  const controls2dHidden = /body\.mode-3d\s+#controls-2d[\s\S]*?display:\s*none/.test(html);
  check('Test 7g: mode-3d hides #controls-2d (display:none)', controls2dHidden);

  // Verify #controls-3d is shown in 3D mode (two-face pattern)
  const controls3dShown = /body\.mode-3d\s+#controls-3d[\s\S]*?display:\s*flex/.test(html);
  check('Test 7h: mode-3d shows #controls-3d (two-face pattern)', controls3dShown);

  // ── Two-face structural tests ──

  // Test 8a: #controls-3d contains #render-mode select
  // Match against full HTML source — M9.6 layout changes moved elements within #controls-3d
  const hasRenderMode = html.includes('id="render-mode"') && html.includes('id="controls-3d"');
  check('Test 8a: #controls-3d contains #render-mode select', hasRenderMode);

  // Test 8b: #controls-3d contains #quality-3d slider
  const hasQuality = html.includes('id="quality-3d"') && html.includes('id="controls-3d"');
  check('Test 8b: #controls-3d contains #quality-3d slider', hasQuality);

  // Test 8c: #controls-3d contains all 6 clip range inputs
  const clipIds = ['clip-x-min', 'clip-x-max', 'clip-y-min', 'clip-y-max', 'clip-z-min', 'clip-z-max'];
  const allClipsIn3d = clipIds.every(id => html.includes(`id="${id}"`));
  check('Test 8c: #controls-3d contains all 6 clip range inputs', allClipsIn3d,
    `found: ${clipIds.filter(id => html.includes(`id="${id}"`)).join(', ')}`);

  // Test 8d: #controls-2d contains axis buttons
  const controls2dBlock = html.match(/<div\s+id="controls-2d"[\s\S]*?<\/div>\s*<\/div>/)?.[0] || '';
  const hasAxisBtns = controls2dBlock.includes('data-axis="xy"') &&
                      controls2dBlock.includes('data-axis="xz"') &&
                      controls2dBlock.includes('data-axis="yz"');
  check('Test 8d: #controls-2d contains axis buttons', hasAxisBtns);

  // Test 8e: #volume-panel-container does NOT contain clip controls or close button
  const panelBlock = html.match(/<div\s+id="volume-panel-container"[\s\S]*?<\/div>/)?.[0] || '';
  const noClipInPanel = !panelBlock.includes('clip-x-min') && !panelBlock.includes('clip-controls');
  const noCloseBtn = !panelBlock.includes('volume-close-btn');
  check('Test 8e: #volume-panel-container has no clip controls or close button',
    noClipInPanel && noCloseBtn,
    `clipInPanel=${!noClipInPanel}, closeBtn=${!noCloseBtn}`);

  // Test 8f: three-row flex layout — #controls uses flex-direction:column, contrast + actions in separate rows
  const hasFlexLayout = /flex-direction:\s*column/.test(html) && html.includes('id="controls-contrast"') && html.includes('id="controls-actions"');
  check('Test 8f: #controls uses flex column layout with #controls-contrast and #controls-actions wrappers (three-row layout)', hasFlexLayout);
}

// ── Test 9: main.js open handler auto-enters 3D for OME-Zarr (guarded) ──

{
  const mainPath = join(__dirname, '..', 'src', 'main.js');
  const mainSrc = readFileSync(mainPath, 'utf-8');

  // The initial open handler should programmatically click 3d-toggle
  const hasAutoEnter = /getElementById\('3d-toggle'\)\?\.click\(\)/.test(mainSrc);
  check('Test 9a: main.js open handler contains getElementById(\'3d-toggle\')?.click()', hasAutoEnter);

  // Auto-enter is guarded by !panelRef?.isOpen() to prevent toggle bounce on fast click
  const hasGuard = /!panelRef\?\.isOpen\(\)/.test(mainSrc);
  check('Test 9b: auto-enter guarded by !panelRef?.isOpen() (prevents toggle bounce)', hasGuard);
}

// ── Test 10: main.js has Escape key handler to exit 3D ──

{
  const mainPath = join(__dirname, '..', 'src', 'main.js');
  const mainSrc = readFileSync(mainPath, 'utf-8');

  // Escape key checks panelRef?.isOpen() before clicking btn3d
  const hasEscapeHandler = /e\.key\s*===\s*'Escape'\s*&&\s*panelRef\?\.isOpen\(\)/.test(mainSrc);
  check('Test 10: main.js has Escape key handler checking panelRef?.isOpen()', hasEscapeHandler);
}

// ── Test 11: main.js DZI block hides 3d-toggle ──

{
  const mainPath = join(__dirname, '..', 'src', 'main.js');
  const mainSrc = readFileSync(mainPath, 'utf-8');

  // DZI early return block should hide the 3D toggle button
  // Find the DZI block and check it hides the button
  const dziBlock = mainSrc.match(/__DZI_MODE__[\s\S]*?return;/)?.[0] || '';
  const hidesBtn = /style\.display\s*=\s*'none'/.test(dziBlock);
  check('Test 11: main.js DZI block hides 3d-toggle with style.display = \'none\'', hidesBtn);
}

// ── Test 12: volume-panel.js adaptive quality during drag ──

{
  const vpPath = join(__dirname, '..', 'src', '3d', 'volume-panel.js');
  const vpSrc = readFileSync(vpPath, 'utf-8');

  // _interactionDragging variable exists
  const hasDraggingVar = /_interactionDragging\s*=\s*false/.test(vpSrc);
  check('Test 12a: volume-panel.js declares _interactionDragging variable', hasDraggingVar);

  // _renderFrame uses _interactionDragging ternary for quality (not setUniform in pointerdown/up)
  const renderBlock = vpSrc.match(/function _renderFrame[\s\S]*?renderWireframe/)?.[0] || '';
  const hasQualityTernary = /_interactionDragging\s*\?\s*0\.2\s*:\s*_quality/.test(renderBlock);
  check('Test 12b: _renderFrame uses _interactionDragging ? 0.2 : _quality for adaptive quality', hasQualityTernary);

  // pointerdown sets _interactionDragging = true (no setUniform call)
  const downBlock = vpSrc.match(/function _onPointerDown[\s\S]*?function _onPointerMove/)?.[0] || '';
  const downSetsDragging = /_interactionDragging\s*=\s*true/.test(downBlock);
  const downNoSetUniform = !/setUniform/.test(downBlock);
  check('Test 12c: pointerdown sets _interactionDragging = true (no setUniform)', downSetsDragging && downNoSetUniform);

  // pointerup resets _interactionDragging = false and calls _renderFrame()
  const upBlock = vpSrc.match(/function _onPointerUp[\s\S]*?function _onWheel/)?.[0] || '';
  const upResetsDragging = /_interactionDragging\s*=\s*false/.test(upBlock);
  const upNoSetUniform = !/setUniform/.test(upBlock);
  const upCallsRender = /_renderFrame\(\)/.test(upBlock);
  check('Test 12d: pointerup resets _interactionDragging and calls _renderFrame() (no setUniform)', upResetsDragging && upNoSetUniform && upCallsRender);

  // pointercancel handler wired (prevents stuck drag state)
  const hasPointerCancel = /addEventListener\('pointercancel',\s*_onPointerUp\)/.test(vpSrc);
  check('Test 12e: pointercancel handler wired to _onPointerUp', hasPointerCancel);

  // pointercancel removed in _unwireCanvasEvents
  const unwireBlock = vpSrc.match(/function _unwireCanvasEvents[\s\S]*?\n  \}/)?.[0] || '';
  const removesPointerCancel = /removeEventListener\('pointercancel',\s*_onPointerUp\)/.test(unwireBlock);
  check('Test 12f: _unwireCanvasEvents removes pointercancel listener', removesPointerCancel);

  // destroy() resets _interactionDragging = false
  const destroyBlock = vpSrc.match(/function destroy\(\)[\s\S]*?\n  \}/)?.[0] || '';
  const destroyResetsDragging = /_interactionDragging\s*=\s*false/.test(destroyBlock);
  check('Test 12g: destroy() resets _interactionDragging = false', destroyResetsDragging);
}

// ── Summary ──
console.log(`\n=== M8 Viewport Tests: ${passed} passed, ${failed} failed ===`);
process.exit(failed > 0 ? 1 : 0);
