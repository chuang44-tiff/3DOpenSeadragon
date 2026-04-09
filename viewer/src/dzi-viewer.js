/**
 * dzi-viewer.js — DZI mode viewer (lazy-loaded).
 *
 * Separate module from the OME-Zarr path. Zero shared code except OSD import.
 * Loaded via dynamic import() when datasets.json contains ["dzi"].
 */

import OpenSeadragon from 'openseadragon';
import { initScreenCapture } from './screen-capture.js';
import { createOrientationCube } from './orientation-cube.js';

const VALID_AXES = ['xy', 'xz', 'yz'];
const AXIS_LABELS = { xy: 'Z', xz: 'Y', yz: 'X' };
const DEBOUNCE_MS = 150;

/**
 * Construct a DZI URL for a given axis and slice index.
 *
 * @param {object} manifest - Parsed dzi_manifest.json
 * @param {string} axis - 'xy' | 'xz' | 'yz'
 * @param {number} slice - Slice index
 * @returns {string} Relative URL to the .dzi file
 */
export function dziUrl(manifest, axis, slice) {
  const info = manifest.axes[axis];
  const padded = String(slice).padStart(info.pad, '0');
  return `./dzi/${axis}/${info.prefix}${padded}.dzi`;
}

/**
 * Return the slider label text for a given axis.
 * @param {string} axis
 * @returns {string}
 */
export function sliderLabel(axis) {
  return AXIS_LABELS[axis] || 'Z';
}

/**
 * Return the max slice count for an axis from the manifest.
 * @param {object} manifest
 * @param {string} axis
 * @returns {number}
 */
export function maxSliceForAxis(manifest, axis) {
  return (manifest.axes[axis] && manifest.axes[axis].slices) || 1;
}

/**
 * Return the filename prefix for an axis.
 * @param {object} manifest
 * @param {string} axis
 * @returns {string}
 */
export function prefixForAxis(manifest, axis) {
  return (manifest.axes[axis] && manifest.axes[axis].prefix) || 'z';
}

/**
 * List of control element IDs to hide in DZI mode.
 */
const HIDDEN_CONTROLS = [
  'gain', 'gain-value',
  'rgb-slider-group',
  'auto-btn',
  'advanced-toggle', 'advanced-row',
  'bw-gray', 'bw-r', 'bw-g', 'bw-b',
  'tile-stats',
];

function hideContrastControls() {
  for (const id of HIDDEN_CONTROLS) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }
  // Also hide the gain label (parent .group of the gain slider)
  const gainSlider = document.getElementById('gain');
  if (gainSlider && gainSlider.parentElement) {
    gainSlider.parentElement.style.display = 'none';
  }
}

function debounce(fn, ms) {
  let timer;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/**
 * Boot the DZI viewer.
 *
 * @param {object} manifest - Parsed dzi_manifest.json
 */
export async function bootDzi(manifest) {
  // Restore state from URL hash
  const hash = new URLSearchParams(location.hash.slice(1));
  const hashAxis = hash.get('axis');
  const hashSlice = parseInt(hash.get('slice') || '0', 10);

  let currentAxis = (hashAxis && VALID_AXES.includes(hashAxis)) ? hashAxis : 'xy';
  let currentSlice = Math.max(0, Math.min(
    isNaN(hashSlice) ? 0 : hashSlice,
    maxSliceForAxis(manifest, currentAxis) - 1
  ));

  function syncHash() {
    const h = `#axis=${currentAxis}&slice=${currentSlice}`;
    history.replaceState(null, '', h);
  }
  const debouncedSyncHash = debounce(syncHash, DEBOUNCE_MS);

  // Hide contrast/gain controls not used in DZI mode
  hideContrastControls();

  // Create OSD viewer
  const viewer = OpenSeadragon({
    id: 'viewer',
    prefixUrl: '',
    showNavigationControl: false,
    maxImageCacheCount: 200,
    imageLoaderLimit: 6,
    immediateRender: true,
    debugMode: false,
    gestureSettingsMouse: { scrollToZoom: true, clickToZoom: true, dblClickToZoom: true },
    gestureSettingsTouch: { pinchToZoom: true },
    zoomPerScroll: 1.2,
    minZoomLevel: 0,
    maxZoomLevel: 20,
  });

  // Persistent error handlers
  viewer.addHandler('open-failed', function(event) {
    const el = document.getElementById('viewer-loading');
    if (el) el.style.display = 'none';
    console.error('DZI open failed:', event.message || event);
    const errEl = document.getElementById('viewer-error');
    const msgEl = document.getElementById('viewer-error-msg');
    if (errEl) errEl.classList.add('visible');
    if (msgEl) msgEl.textContent = 'Failed to load DZI: ' + (event.message || 'Check dzi/ folder');
  });

  viewer.addHandler('tile-load-failed', function(event) {
    console.warn('DZI tile failed:', event.tile?.url || 'unknown');
  });

  const zSlider = document.getElementById('z-slider');
  const zValue = document.getElementById('z-value');
  const zLabel = document.getElementById('z-label');

  function updateSlider() {
    const max = maxSliceForAxis(manifest, currentAxis) - 1;
    if (zSlider) {
      zSlider.max = String(max);
      zSlider.value = String(Math.min(currentSlice, max));
    }
    if (zValue) zValue.textContent = String(currentSlice);
    if (zLabel) zLabel.textContent = sliderLabel(currentAxis);
  }

  function openSlice(axis, slice) {
    currentAxis = axis;
    currentSlice = slice;
    const url = dziUrl(manifest, axis, slice);

    // Memory cleanup: destroy existing tiled image before opening new one
    const item = viewer.world.getItemAt(0);
    if (item) item.destroy();

    viewer.open(url);
    updateSlider();
    debouncedSyncHash();
    // Update orientation cube if initialized
    if (cube) {
      const maxS = maxSliceForAxis(manifest, currentAxis);
      cube.update(currentAxis, currentSlice, maxS);
    }
  }

  // Wire Z-slider
  const debouncedOpen = debounce((slice) => {
    openSlice(currentAxis, slice);
  }, DEBOUNCE_MS);

  if (zSlider) {
    zSlider.addEventListener('input', () => {
      const val = parseInt(zSlider.value, 10);
      currentSlice = val;
      if (zValue) zValue.textContent = String(val);
      debouncedOpen(val);
    });
  }

  // Wire axis buttons
  document.querySelectorAll('[data-axis]').forEach(btn => {
    btn.addEventListener('click', () => {
      const newAxis = btn.dataset.axis;
      if (!VALID_AXES.includes(newAxis)) return;
      if (newAxis === currentAxis) return;

      // Update active states
      document.querySelectorAll('[data-axis]').forEach(b => {
        const isActive = b.dataset.axis === newAxis;
        b.classList.toggle('active', isActive);
        b.setAttribute('aria-pressed', String(isActive));
      });

      const max = maxSliceForAxis(manifest, newAxis) - 1;
      const newSlice = Math.min(currentSlice, max);
      openSlice(newAxis, newSlice);
    });
  });

  // Wire screenshot button
  initScreenCapture(viewer, () => ({
    axis: currentAxis,
    slice: currentSlice,
    prefix: prefixForAxis(manifest, currentAxis),
  }));

  // Wire copy link button
  const copyBtn = document.getElementById('copy-link-btn');
  if (copyBtn) {
    copyBtn.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.hash = `axis=${currentAxis}&slice=${currentSlice}`;
      navigator.clipboard.writeText(url.toString()).then(() => {
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy Link'; }, 2000);
      }).catch(() => {});
    });
  }

  // Set initial axis button active state
  document.querySelectorAll('[data-axis]').forEach(b => {
    const isActive = b.dataset.axis === currentAxis;
    b.classList.toggle('active', isActive);
    b.setAttribute('aria-pressed', String(isActive));
  });

  // Loading overlay hide — register BEFORE openSlice to prevent race
  const OVERLAY_TIMEOUT_MS = 8000;
  function hideOverlayOnce() {
    let done = false;
    const tid = setTimeout(doHide, OVERLAY_TIMEOUT_MS);
    function doHide() {
      if (done) return;
      done = true;
      clearTimeout(tid);
      const el = document.getElementById('viewer-loading');
      if (el) el.style.display = 'none';
    }
    viewer.addOnceHandler('tile-loaded', doHide);
    viewer.addOnceHandler('open-failed', doHide);
  }
  hideOverlayOnce();

  // Initialize orientation cube
  const viewerEl = document.getElementById('viewer');
  let cube = null;
  if (viewerEl) {
    // Build a metadata-like object for the cube from manifest + pixelSize
    const cubeMeta = {
      fullShape: [1, 1,
        maxSliceForAxis(manifest, 'xy'),
        maxSliceForAxis(manifest, 'xz'),
        maxSliceForAxis(manifest, 'yz'),
      ],
      voxelSize: manifest.pixelSize
        ? [1, 1, manifest.pixelSize[2], manifest.pixelSize[1], manifest.pixelSize[0]]
        : null,
    };
    cube = createOrientationCube(viewerEl, cubeMeta);
  }

  // Update cube helper (called from openSlice and popstate)
  function updateCube() {
    if (!cube) return;
    const maxS = maxSliceForAxis(manifest, currentAxis);
    cube.update(currentAxis, currentSlice, maxS);
  }

  // Initial open (restore from URL hash or default xy/0)
  openSlice(currentAxis, currentSlice);
  updateCube();

  // popstate: restore axis/slice on browser back/forward navigation
  window.addEventListener('popstate', () => {
    const h = new URLSearchParams(location.hash.slice(1));
    const axis = h.get('axis') || 'xy';
    const slice = parseInt(h.get('slice') || '0', 10);

    if (axis !== currentAxis || slice !== currentSlice) {
      if (!manifest.axes[axis]) return;
      const maxS = manifest.axes[axis].slices;
      const safeSlice = Math.max(0, Math.min(isNaN(slice) ? 0 : slice, maxS - 1));
      openSlice(axis, safeSlice);
      updateCube();
      // Update axis button active states
      document.querySelectorAll('[data-axis]').forEach(b => {
        b.classList.toggle('active', b.dataset.axis === axis);
        b.setAttribute('aria-pressed', String(b.dataset.axis === axis));
      });
    }
  });

  console.log('DZI Viewer booted:', manifest.name || 'unnamed dataset');
}
