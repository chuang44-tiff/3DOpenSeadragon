/**
 * main.js — App Bootstrap
 *
 * Imports all modules and wires them together.
 * Entry point for the OME-Zarr 3D Viewer.
 */

import OpenSeadragon from 'openseadragon';
import { loadMetadata } from './ome-zarr-metadata.js';
import { createChunkCache } from './chunk-fetcher.js';
import { createZarrTileSource } from './zarr-tile-source.js';
import { initControls } from './controls.js';
import { decodeState, initStateSync } from './state.js';
import { computeAutoContrast } from './auto-contrast.js';
import { createScaleBar } from './scale-bar.js';
import { createOrientationCube } from './orientation-cube.js';

const MAX_ANISOTROPY_RATIO = 100;
let _openGeneration = 0;

const OVERLAY_TIMEOUT_MS = 8000;
const PICKER_DISMISSED = Symbol('picker-dismissed');

/**
 * Restore a specific zoom level after goHome.
 * Skips if viewport is missing, zoom is falsy, or zoom equals the default (1).
 *
 * @param {number|undefined} zoom - Target zoom level from URL state
 * @param {object|undefined} viewport - OSD viewport
 */
function restoreZoom(zoom, viewport) {
  if (!viewport || !zoom || zoom === 1) return;
  viewport.zoomTo(zoom, null, true);
}

const VALID_AXES = ['xy', 'xz', 'yz'];

/**
 * Return the max slice count for a given axis.
 * XY -> Z, XZ -> Y, YZ -> X.
 */
export function getMaxSlice(axis, meta) {
  const [, , Z, Y, X] = meta.fullShape;
  if (axis === 'xz') return Y;
  if (axis === 'yz') return X;
  return Z;
}

/**
 * Compute the anisotropy ratio for a given axis (voxelV / voxelH).
 * Passed to createZarrTileSource as anisotropyRatio so OSD natively
 * stretches tiles to correct Z vs XY voxel size mismatch.
 * Returns 1.0 (no correction) for XY or when metadata is missing/invalid.
 *
 * @param {string} axis - 'xy' | 'xz' | 'yz'
 * @param {Array|undefined} voxelSize - [T, C, Z, Y, X] from metadata
 * @returns {number} ratio >= 1.0
 */
export function computeAnisotropyRatio(axis, voxelSize) {
  if (axis === 'xy') return 1.0;
  if (!Array.isArray(voxelSize) || voxelSize.length < 5) return 1.0;

  const [, , Z, Y, X] = voxelSize;

  let voxelH, voxelV;   // horizontal pixel size, vertical pixel size
  if (axis === 'xz') {
    voxelH = X;   // horizontal axis = X
    voxelV = Z;   // vertical axis = Z
  } else {          // yz
    voxelH = Y;   // horizontal axis = Y
    voxelV = Z;   // vertical axis = Z
  }

  if (!isFinite(voxelH) || !isFinite(voxelV) || voxelH <= 0 || voxelV <= 0) return 1.0;

  const ratio = voxelV / voxelH;
  if (!isFinite(ratio) || ratio <= 0) return 1.0;

  return Math.max(1.0, Math.min(ratio, MAX_ANISOTROPY_RATIO));
}

/**
 * Try to auto-discover a dataset from ./datasets.json.
 *
 * Returns:
 *   - A string URL if datasets.json has exactly 1 entry (auto-load)
 *   - A Promise<string> that resolves when the user picks from a UI overlay
 *     (datasets.json has 2+ entries)
 *   - null if datasets.json doesn't exist (404) or on any fetch error
 */
async function discoverDataset() {
  let resp;
  try {
    resp = await fetch('./datasets.json');
  } catch {
    return null;
  }
  if (!resp.ok) return null;

  let list;
  try {
    list = await resp.json();
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length === 0) return null;

  // DZI sentinel detection: ["dzi"] triggers DZI mode
  if (list.length === 1 && list[0] === 'dzi') {
    try {
      const manifestResp = await fetch('./dzi_manifest.json');
      if (!manifestResp.ok) throw new Error(`HTTP ${manifestResp.status}`);
      const manifest = await manifestResp.json();
      const { bootDzi } = await import('./dzi-viewer.js');
      bootDzi(manifest);
      return '__DZI_MODE__';
    } catch (err) {
      console.error('Failed to load DZI manifest:', err);
      showViewerError('DZI manifest failed to load. Check dzi_manifest.json exists.');
      return '__DZI_MODE__';
    }
  }

  // Single dataset: auto-load immediately
  if (list.length === 1) return list[0];

  // Multiple datasets: show a picker overlay and wait for user choice
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.id = 'dataset-picker';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'picker-heading');
    overlay.style.cssText = [
      'position:fixed', 'inset:0', 'display:flex', 'align-items:center',
      'justify-content:center', 'background:rgba(0,0,0,0.75)', 'z-index:9999',
    ].join(';');

    const box = document.createElement('div');
    box.style.cssText = [
      'background:#111', 'color:#eee', 'font-family:monospace',
      'border:1px solid #444', 'border-radius:6px',
      'padding:2rem 2.5rem', 'max-width:480px', 'width:90%',
    ].join(';');

    const heading = document.createElement('h2');
    heading.textContent = 'Select a dataset';
    heading.id = 'picker-heading';
    heading.style.cssText = 'margin:0 0 1rem;font-size:1.1rem;color:#eee;';
    box.appendChild(heading);

    const ul = document.createElement('ul');
    ul.style.cssText = 'list-style:none;margin:0;padding:0;';
    list.forEach(entry => {
      const li = document.createElement('li');
      li.style.cssText = 'margin:0.4rem 0;';
      const a = document.createElement('a');
      a.href = `#url=${encodeURIComponent(entry)}`;
      a.textContent = entry;
      a.style.cssText = 'color:#7af;text-decoration:none;';
      a.addEventListener('mouseover', () => { a.style.color = '#adf'; });
      a.addEventListener('mouseout',  () => { a.style.color = '#7af'; });
      a.addEventListener('click', e => {
        e.preventDefault();
        document.removeEventListener('keydown', onKeyDown);
        overlay.remove();
        resolve(entry);
      });
      li.appendChild(a);
      ul.appendChild(li);
    });

    box.appendChild(ul);
    overlay.appendChild(box);

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        overlay.remove();
        document.removeEventListener('keydown', onKeyDown);
        resolve(PICKER_DISMISSED);  // sentinel signals "user dismissed without choosing"
      }
    }
    document.addEventListener('keydown', onKeyDown);

    document.body.appendChild(overlay);

    const firstLink = ul.querySelector('a');
    if (firstLink) firstLink.focus();
  });
}

function showViewerError(msg) {
  hideLoadingOverlay();
  const overlay = document.getElementById('viewer-error');
  const msgEl = document.getElementById('viewer-error-msg');
  if (overlay) overlay.classList.add('visible');
  if (msgEl) msgEl.textContent = msg;
}

function showLoadingOverlay() {
  const el = document.getElementById('viewer-loading');
  if (el) el.style.display = 'flex';
}

function hideLoadingOverlay() {
  const el = document.getElementById('viewer-loading');
  if (el) el.style.display = 'none';
}

function wireLoadingOverlayHide(viewer) {
  let hidden = false;
  function doHideOverlay() {
    if (hidden) return;
    hidden = true;
    clearTimeout(timeoutId);
    hideLoadingOverlay();
  }
  const timeoutId = setTimeout(doHideOverlay, OVERLAY_TIMEOUT_MS);
  viewer.addOnceHandler('tile-loaded', () => { doHideOverlay(); clearTimeout(timeoutId); });
  viewer.addOnceHandler('tile-load-failed', () => { doHideOverlay(); clearTimeout(timeoutId); });
}

async function main() {
  console.log('3D Viewer starting...');

  // 1. Parse initial state from URL hash
  const urlState = decodeState(location.hash);

  // 2. Determine data URL: hash > datasets.json auto-discovery > default
  let dataUrl = urlState.url;
  if (!dataUrl) {
    dataUrl = await discoverDataset();
  }
  if (dataUrl === '__DZI_MODE__') {
    // DZI viewer already booted by discoverDataset() — nothing more to do.
    // M8 Inc 2: Hide 3D toggle for DZI — 3D is OME-Zarr only
    const btn3dEl = document.getElementById('3d-toggle');
    if (btn3dEl) btn3dEl.style.display = 'none';
    return;
  }
  if (dataUrl === PICKER_DISMISSED) {
    showViewerError('No dataset selected. Reload to choose a dataset.');
    return;
  }
  if (!dataUrl) {
    dataUrl = window.__ZARR_URL__ || 'http://localhost:9090';
  }
  console.log(`Data URL: ${dataUrl}`);

  // 3. Load OME-Zarr metadata
  let metadata;
  try {
    metadata = await loadMetadata(dataUrl);
  } catch (err) {
    const isCors = err.message && (
      err.message.includes('Failed to fetch') ||
      err.message.includes('NetworkError') ||
      err.message.includes('CORS')
    );
    const msg = isCors
      ? `Cannot reach dataset at: ${dataUrl}\n\nThis is usually a CORS or network error.\nCheck that the data server sends Access-Control-Allow-Origin headers.`
      : `Failed to load OME-Zarr metadata: ${err.message}`;
    showViewerError(msg);
    return;
  }
  console.log(`Loaded metadata: ${metadata.numLevels} levels, full shape: [${metadata.fullShape}]`);

  const isRGB = (metadata.nChannels || 1) === 3;

  // 4. Create chunk cache
  const chunkCache = createChunkCache(384);

  // 5. Initial axis from URL
  const initialAxis = VALID_AXES.includes(urlState.axis) ? urlState.axis : 'xy';

  // 5b. Validate initial Z using axis-aware max
  const maxSliceForAxis = getMaxSlice(initialAxis, metadata);
  let initialZ = urlState.z ?? Math.floor(maxSliceForAxis / 2);
  if (initialZ < 0 || initialZ >= maxSliceForAxis) {
    console.warn(`Slice=${initialZ} out of range [0, ${maxSliceForAxis - 1}]. Clamping.`);
    initialZ = Math.max(0, Math.min(initialZ, maxSliceForAxis - 1));
  }

  // 6. Use gain/black/white from URL state or defaults
  let initialGain = urlState.gain;

  // 7. Create custom TileSource with initial state
  const tileSource = createZarrTileSource(metadata, chunkCache, {
    axis: initialAxis,
    zSlice: initialZ,
    anisotropyRatio: computeAnisotropyRatio(initialAxis, metadata.voxelSize),
    gain: initialGain,
    rGain: urlState.rGain,
    gGain: urlState.gGain,
    bGain: urlState.bGain,
    black: urlState.black,
    white: urlState.white,
    rBlack: urlState.rBlack,
    rWhite: urlState.rWhite,
    gBlack: urlState.gBlack,
    gWhite: urlState.gWhite,
    bBlack: urlState.bBlack,
    bWhite: urlState.bWhite,
  });

  const tsRef = { current: tileSource };
  let currentAxis = initialAxis;

  // 8. Initialize OSD viewer
  console.log('Creating OSD viewer...');
  const viewer = OpenSeadragon({
    id: 'viewer',
    prefixUrl: '',
    showNavigationControl: false, // OSD nav images not bundled; use mouse/touch
    maxImageCacheCount: 1000,
    imageLoaderLimit: 16,
    immediateRender: false,  // coarse-to-fine progressive loading
    debugMode: false,
    gestureSettingsMouse: { scrollToZoom: true, clickToZoom: true, dblClickToZoom: true },
    gestureSettingsTouch: { pinchToZoom: true },
    zoomPerScroll: 1.2,
    minZoomLevel: 0,
    maxZoomLevel: 20,
  });

  // Ensure viewport fits image on initial load (all axes, including XY)
  viewer.addOnceHandler('open', function () {
    // Hide the loading indicator as soon as the first tile is delivered (or on failure/timeout)
    wireLoadingOverlayHide(viewer);

    // Warning label: show when non-XY and no voxelSize to correct with
    if (initialAxis !== 'xy') {
      const anisotropyLabel = document.getElementById('anisotropy-label');
      if (anisotropyLabel) {
        const hasVoxelSize = Array.isArray(metadata.voxelSize) && metadata.voxelSize.length >= 5;
        anisotropyLabel.style.display = hasVoxelSize ? 'none' : 'inline';
      }
    }

    // Force viewport to fit image for ALL axes (fixes tiny-image-in-corner bug)
    viewer.viewport.goHome(true);
    restoreZoom(urlState.zoom, viewer.viewport);

    // M8 Inc 2: Auto-enter 3D only if not already open (prevents toggle bounce)
    if (!panelRef?.isOpen()) {
      document.getElementById('3d-toggle')?.click();
    }
  });

  viewer.open(tileSource);

  viewer.addOnceHandler('open-failed', function(event) {
    hideLoadingOverlay();
    showViewerError('Failed to open dataset: ' + (event.message || 'unknown error'));
  });

  // 9. Auto-contrast is DISABLED on first load — user clicks the Auto button manually.
  // URL-encoded levels (gain, black, white, per-channel) are applied from urlState above.

  // 10. Initialize scale bar
  let scaleBarInstance = null;
  const viewerEl = document.getElementById('viewer');
  if (viewerEl) {
    scaleBarInstance = createScaleBar(metadata, viewerEl, viewer, initialAxis);
  }

  // 10b. Initialize orientation cube
  let cubeInstance = null;
  if (viewerEl) {
    cubeInstance = createOrientationCube(viewerEl, metadata);
    cubeInstance.update(initialAxis, initialZ, getMaxSlice(initialAxis, metadata));
  }

  // 11. switchAxis function
  let syncFn;

  function switchAxis(newAxis, { targetZoom } = {}) {
    if (!VALID_AXES.includes(newAxis)) return;
    if (newAxis === currentAxis) return;

    showLoadingOverlay();

    currentAxis = newAxis;  // BEFORE viewer.open

    const oldState = tsRef.current.getState();
    const maxSlice = getMaxSlice(newAxis, metadata);
    const newZ = (oldState.zSlice < maxSlice)
      ? oldState.zSlice
      : Math.floor(maxSlice / 2);

    const newTS = createZarrTileSource(metadata, chunkCache, {
      axis: newAxis, zSlice: newZ,
      anisotropyRatio: computeAnisotropyRatio(newAxis, metadata.voxelSize),
      gain: oldState.gain,
      rGain: oldState.rGain, gGain: oldState.gGain, bGain: oldState.bGain,
      black: oldState.black, white: oldState.white,
      rBlack: oldState.rBlack, rWhite: oldState.rWhite,
      gBlack: oldState.gBlack, gWhite: oldState.gWhite,
      bBlack: oldState.bBlack, bWhite: oldState.bWhite,
    });

    tsRef.current = newTS;
    viewer.open(newTS);
    updateSliderForAxis(newAxis, metadata, newZ);

    // Update warning label and goHome -- must wait for 'open' so viewport exists
    const gen = ++_openGeneration;
    viewer.addOnceHandler('open', function () {
      if (gen !== _openGeneration) return;   // stale handler from rapid switching

      // Hide the loading indicator as soon as the first tile is delivered (or on failure/timeout)
      wireLoadingOverlayHide(viewer);

      // Warning label: show only when axis is non-XY AND no voxelSize to correct with
      const anisotropyLabel = document.getElementById('anisotropy-label');
      if (anisotropyLabel) {
        const hasVoxelSize = Array.isArray(metadata.voxelSize) && metadata.voxelSize.length >= 5;
        if (newAxis === 'xy') {
          anisotropyLabel.style.display = 'none';
        } else if (hasVoxelSize) {
          anisotropyLabel.style.display = 'none';   // corrected, no warning needed
        } else {
          anisotropyLabel.style.display = 'inline';  // uncorrectable, show warning
        }
      }

      viewer.viewport.goHome(true);
      restoreZoom(targetZoom, viewer.viewport);
    });

    // Axis button active states + aria-pressed
    document.querySelectorAll('[data-axis]').forEach(btn => {
      const isActive = btn.dataset.axis === newAxis;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    });

    // Scale bar axis
    if (scaleBarInstance?.setAxis) scaleBarInstance.setAxis(newAxis);

    // Orientation cube — update for new axis at new slice
    cubeInstance?.update(newAxis, newZ, getMaxSlice(newAxis, metadata));

    syncFn?.();
  }

  // Wire 3D toggle button — declare refs early so onContrastChange can access panelRef
  let panelRef = null;
  let panelImportFailed = false;
  let panelLoading = false;

  // 12. Initialize controls + state sync (wired together)
  const controls = initControls({
    viewer, metadata, tsRef,
    onZChange: (z) => {
      cubeInstance?.update(currentAxis, z, getMaxSlice(currentAxis, metadata));
      // Prefetch adjacent slices (best-effort, fire-and-forget)
      if (currentAxis === 'xy') {
        for (const off of [-2, -1, 1, 2]) {
          void tsRef.current?.prefetchZ?.(z + off);
        }
      }
      syncFn?.();
    },
    onContrastChange: () => {
      syncFn?.();
      if (panelRef?.isOpen()) {
        panelRef.updateContrast(tsRef.current.getState());
      }
    },
    onAxisChange: switchAxis,
    initialAxis,
  });

  const { log, setZ, setGain, setChannelGain,
          setBlack, setWhite, setChannelBlack, setChannelWhite,
          setMode, updateSliderForAxis } = controls;

  // Set mode based on channel count
  setMode(isRGB);

  // Wire Auto button (auto-contrast is manual — user clicks to apply)
  const autoBtn = document.getElementById('auto-btn');
  if (autoBtn) {
    autoBtn.addEventListener('click', async () => {
      try {
        const autoResult = await computeAutoContrast(metadata, chunkCache, dataUrl, isRGB ? 3 : 1);
        if (isRGB) {
          ['r', 'g', 'b'].forEach((ch, i) => {
            tsRef.current.setChannelBlack(i, autoResult[`${ch}Black`]);
            tsRef.current.setChannelWhite(i, autoResult[`${ch}White`]);
            tsRef.current.setChannelGain(i, 1.0);
            setChannelBlack(i, autoResult[`${ch}Black`]);
            setChannelWhite(i, autoResult[`${ch}White`]);
            setChannelGain(i, 1.0);
          });
        } else {
          tsRef.current.setBlack(autoResult.black);
          tsRef.current.setWhite(autoResult.white);
          tsRef.current.setGain(1.0);
          setBlack(autoResult.black);
          setWhite(autoResult.white);
          setGain(1.0);
        }
        // Re-render
        const tiledImage = viewer.world.getItemAt(0);
        if (tiledImage) tiledImage.reset();
        syncFn?.();
        // Wiring 3: sync auto-contrast to 3D panel
        if (panelRef?.isOpen()) {
          panelRef.updateContrast(tsRef.current.getState());
        }
      } catch (err) {
        console.warn('Auto-contrast failed:', err.message);
      }
    });
  }

  const stateOptions = {
    dataUrl, controlSetters: null,
    getAxis: () => currentAxis,
    getMaxZ: () => getMaxSlice(currentAxis, metadata),
    onAxisChange: (axis, opts) => switchAxis(axis, opts),
    onCubeUpdate: (z) => {
      cubeInstance?.update(currentAxis, z, getMaxSlice(currentAxis, metadata));
    },
    getVolumePanel: () => panelRef,
  };
  const { syncToHash } = initStateSync(viewer, tsRef, stateOptions);
  syncFn = syncToHash;

  // Late-bind control setters (hashchange won't fire before this line)
  stateOptions.controlSetters = {
    setZ, setGain, setChannelGain,
    setBlack, setWhite, setChannelBlack, setChannelWhite,
  };

  // Wire 3D toggle button (Wiring 1) — panelRef/panelImportFailed/panelLoading declared above
  const btn3d = document.getElementById('3d-toggle');
  if (btn3d) {
    btn3d.addEventListener('click', async () => {
      if (panelImportFailed) return;
      if (panelLoading) return; // Prevent double-click race condition
      if (!panelRef) {
        panelLoading = true;
        btn3d.disabled = true;
        btn3d.textContent = '3D\u2026';
        try {
          const { createVolumePanel } = await import('./3d/volume-panel.js');
          panelRef = createVolumePanel(metadata, {
            onError: (err) => {
              console.error('[3D]', err);
              panelImportFailed = true;
              panelRef = null;
              btn3d.textContent = '3D';
              btn3d.disabled = false;
            },
            cubeInstance: cubeInstance,  // M5: cube sync wiring
            onStateChange: () => syncFn?.(),  // Sync 3D state to URL on clip/opacity/mode changes
          });
        } catch (err) {
          console.error('[3D import]', err);
          panelImportFailed = true;
          btn3d.textContent = '3D';
          btn3d.disabled = false;
          panelLoading = false;
          return;
        }
        btn3d.textContent = '3D';
        btn3d.disabled = false;
        panelLoading = false;
      }
      // M8: Full viewport mode toggle
      const entering3D = !panelRef.isOpen();
      if (entering3D) {
        document.body.classList.add('mode-3d');
        panelRef.show();
        panelRef.updateContrast(tsRef.current.getState());
        // Restore 3D state from URL on first open
        const curUrlState = decodeState(location.hash);
        if (curUrlState.renderMode !== undefined) {
          panelRef.setVolumeState(curUrlState);
        }
        btn3d.textContent = '2D';
        btn3d.setAttribute('aria-label', 'Switch to 2D slice view');
      } else {
        panelRef.hide();
        document.body.classList.remove('mode-3d');
        btn3d.textContent = '3D';
        btn3d.setAttribute('aria-label', 'Toggle 3D volume view');
      }
      btn3d.setAttribute('aria-pressed', String(entering3D));
      syncFn?.(); // Update URL hash with 3D state change
    });
  }

  // Close button removed from panel — exit 3D via "2D" button in controls bar

  // Keyboard shortcut: "3" toggles 3D panel (skip when typing in form fields)
  document.addEventListener('keydown', (e) => {
    if (e.key === '3' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) {
      btn3d?.click();
    }
  });

  // M8 Inc 2: Escape key exits 3D mode
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panelRef?.isOpen()) {
      btn3d?.click();
    }
  });

  // Wire screenshot button (OME-Zarr mode)
  import('./screen-capture.js').then(({ initScreenCapture }) => {
    const sliderLabels = { xy: 'z', xz: 'y', yz: 'x' };
    initScreenCapture(viewer, () => ({
      axis: currentAxis,
      slice: tsRef.current?.getState().zSlice ?? 0,
      prefix: sliderLabels[currentAxis] || 'z',
    }));
  });

  console.log('3D Viewer setup complete.');
}

main().catch(err => {
  console.error(`FATAL: ${err.message}`, err);
  // Show error in status panel (below fold) for debugging
  const statusEl = document.getElementById('status');
  if (statusEl) {
    const line = document.createElement('div');
    line.className = 'err';
    line.textContent = `FATAL: ${err.message}`;
    statusEl.appendChild(line);
  }
  // Also surface in the viewport overlay so it's immediately visible
  showViewerError(`Viewer error: ${err.message}`);
});
