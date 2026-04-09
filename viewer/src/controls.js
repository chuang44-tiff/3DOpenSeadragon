/**
 * controls.js — UI Sliders + Event Wiring
 *
 * Sets up Z-slider, gain sliders, black/white (Advanced) sliders,
 * and event listeners. All DOM interaction is encapsulated here.
 *
 * Exports: initControls, debounce
 */

/**
 * Debounce a function call.
 * @param {Function} fn - Function to debounce.
 * @param {number} delay - Delay in milliseconds.
 * @returns {Function} Debounced function.
 */
export function debounce(fn, delay) {
  let timer = null;
  return function (...args) {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, delay);
  };
}

/**
 * Initialize all viewer controls.
 *
 * @param {object} params
 * @param {object} params.viewer - OpenSeadragon viewer instance.
 * @param {object} params.metadata - From loadMetadata().
 * @param {object} params.tsRef - { current: TileSource } ref object.
 * @param {Function} [params.onZChange] - Callback after Z changes.
 * @param {Function} [params.onContrastChange] - Callback after gain/black/white changes.
 * @param {Function} [params.onAxisChange] - Callback for axis button clicks.
 * @param {string} [params.initialAxis='xy'] - Initial axis for slider setup.
 */
export function initControls({ viewer, metadata, tsRef, onZChange, onContrastChange,
                                onAxisChange, initialAxis = 'xy' }) {
  const fullShape = metadata.fullShape;
  const [, , Z, Y, X] = fullShape;

  // --- DOM element references ---
  const zSlider = document.getElementById('z-slider');
  const zValueEl = document.getElementById('z-value');
  const zLabelEl = document.getElementById('z-label');
  const tileCountEl = document.getElementById('tile-count');
  const loadStateEl = document.getElementById('load-state');
  const renderTimeEl = document.getElementById('render-time');
  const gainValueEl = document.getElementById('gain-value');
  const statusEl = document.getElementById('status');

  let tileCount = 0;
  let zChangeTimestamp = 0;

  function _getMaxForAxis(axis) {
    if (axis === 'xz') return Y;
    if (axis === 'yz') return X;
    return Z;
  }

  function _axisLabel(axis) {
    if (axis === 'xz') return 'Y';
    if (axis === 'yz') return 'X';
    return 'Z';
  }

  let currentMaxSlice = _getMaxForAxis(initialAxis);

  // --- Status logging ---
  function log(msg, cls = 'info') {
    if (statusEl) {
      const line = document.createElement('div');
      line.className = cls;
      line.textContent = `[${new Date().toISOString().slice(11, 23)}] ${msg}`;
      statusEl.appendChild(line);
      statusEl.scrollTop = statusEl.scrollHeight;
    }
    console.log(msg);
  }

  // --- Configure Z-slider ---
  const initialZ = tsRef.current.getState().zSlice;
  if (zSlider) {
    zSlider.min = 0;
    zSlider.max = currentMaxSlice - 1;
    zSlider.value = initialZ;
  }
  if (zValueEl) zValueEl.textContent = initialZ;
  if (zLabelEl) zLabelEl.textContent = _axisLabel(initialAxis);

  // --- Helper to reset tile stats ---
  function resetTileStats() {
    tileCount = 0;
    if (tileCountEl) tileCountEl.textContent = '0';
    if (loadStateEl) loadStateEl.textContent = 'fetching...';
    if (renderTimeEl) renderTimeEl.textContent = '';
    zChangeTimestamp = performance.now();
  }

  // --- Helper to force re-render ---
  function forceReRender() {
    const tiledImage = viewer.world.getItemAt(0);
    if (tiledImage) {
      tiledImage.reset();
    }
  }

  // --- OSD event handlers ---
  viewer.addHandler('open', () => {
    log('Viewer opened -- tiles loading...', 'ok');
  });

  viewer.addHandler('tile-loaded', () => {
    tileCount++;
    if (tileCountEl) tileCountEl.textContent = tileCount;
    if (loadStateEl) loadStateEl.textContent = 'loaded';
    if (zChangeTimestamp > 0 && renderTimeEl) {
      const elapsed = performance.now() - zChangeTimestamp;
      renderTimeEl.textContent = `${elapsed.toFixed(0)}ms`;
    }
  });

  viewer.addHandler('tile-load-failed', (event) => {
    log(`Tile load failed: ${event.message}`, 'err');
    if (loadStateEl) loadStateEl.textContent = 'error';
  });

  viewer.addHandler('open-failed', (event) => {
    log(`Viewer open failed: ${event.message}`, 'err');
  });

  // --- Z-slider handler (debounced) ---
  function handleZChange(newZ) {
    const z = Math.max(0, Math.min(parseInt(newZ, 10), currentMaxSlice - 1));
    tsRef.current.setZ(z);
    if (zValueEl) zValueEl.textContent = z;
    log(`Slice -> ${z}`);
    resetTileStats();
    forceReRender();
    if (onZChange) onZChange(z);
  }

  const debouncedZChange = debounce(handleZChange, 100);

  if (zSlider) {
    zSlider.addEventListener('input', (e) => {
      if (zValueEl) zValueEl.textContent = e.target.value;
      debouncedZChange(e.target.value);
    });
  }

  // --- Gain/levels change handler (debounced) ---
  function handleContrastChange() {
    resetTileStats();
    forceReRender();
    if (onContrastChange) onContrastChange();
  }

  const debouncedContrastChange = debounce(handleContrastChange, 100);

  // --- Global gain slider (grayscale) ---
  const gainEl = document.getElementById('gain');
  if (gainEl) {
    gainEl.addEventListener('input', (e) => {
      const g = parseFloat(e.target.value);
      tsRef.current.setGain(g);
      if (gainValueEl) gainValueEl.textContent = g.toFixed(2) + 'x';
      debouncedContrastChange();
    });
  }

  // --- RGB per-channel gain sliders ---
  const rgbChannels = ['r', 'g', 'b'];
  rgbChannels.forEach((ch, i) => {
    const slider = document.getElementById(`${ch}-gain`);
    const valueEl = document.getElementById(`${ch}-gain-value`);
    if (slider) {
      slider.addEventListener('input', (e) => {
        const v = parseFloat(e.target.value);
        tsRef.current.setChannelGain(i, v);
        if (valueEl) valueEl.textContent = v.toFixed(2) + 'x';
        debouncedContrastChange();
      });
    }
  });

  // --- Advanced panel toggle ---
  const advancedToggle = document.getElementById('advanced-toggle');
  const advancedRow = document.getElementById('advanced-row');
  if (advancedToggle && advancedRow) {
    advancedToggle.addEventListener('click', () => {
      const visible = advancedRow.style.display !== 'none';
      advancedRow.style.display = visible ? 'none' : 'flex';
      advancedToggle.innerHTML = visible ? '&#9654; Advanced' : '&#9660; Advanced';
      advancedToggle.classList.toggle('expanded', !visible);
      advancedToggle.setAttribute('aria-expanded', String(!visible));
    });
  }

  // --- Black/white slider + number input wiring ---
  // Wire bidirectional sync for a black/white slider pair
  function wireBW(prefix, setBlackFn, setWhiteFn) {
    const blackSlider = document.getElementById(`${prefix}-black`);
    const blackInput  = document.getElementById(`${prefix}-black-input`);
    const whiteSlider = document.getElementById(`${prefix}-white`);
    const whiteInput  = document.getElementById(`${prefix}-white-input`);

    function onBlackChange(val) {
      const v = Math.max(0, Math.min(254, parseInt(val, 10) || 0));
      if (blackSlider) blackSlider.value = v;
      if (blackInput)  blackInput.value  = v;
      setBlackFn(v);
      debouncedContrastChange();
    }

    function onWhiteChange(val) {
      const v = Math.max(1, Math.min(255, parseInt(val, 10) || 255));
      if (whiteSlider) whiteSlider.value = v;
      if (whiteInput)  whiteInput.value  = v;
      setWhiteFn(v);
      debouncedContrastChange();
    }

    if (blackSlider) blackSlider.addEventListener('input', (e) => onBlackChange(e.target.value));
    if (blackInput)  blackInput.addEventListener('input',  (e) => onBlackChange(e.target.value));
    if (whiteSlider) whiteSlider.addEventListener('input', (e) => onWhiteChange(e.target.value));
    if (whiteInput)  whiteInput.addEventListener('input',  (e) => onWhiteChange(e.target.value));
  }

  // Grayscale black/white
  wireBW('bw', (v) => tsRef.current.setBlack(v), (v) => tsRef.current.setWhite(v));

  // RGB per-channel black/white
  rgbChannels.forEach((ch, i) => {
    wireBW(ch,
      (v) => tsRef.current.setChannelBlack(i, v),
      (v) => tsRef.current.setChannelWhite(i, v));
  });

  // --- Auto button handler ---
  const autoBtn = document.getElementById('auto-btn');
  if (autoBtn) {
    // Auto button wiring is done in main.js where computeAutoContrast is available
  }

  // --- Reset button handler ---
  const resetBtn = document.getElementById('reset-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      // Reset gain
      tsRef.current.setGain(1.0);
      setGain(1.0);

      // Reset per-channel gains
      rgbChannels.forEach((ch, i) => {
        tsRef.current.setChannelGain(i, 1.0);
        setChannelGain(i, 1.0);
      });

      // Reset black/white
      tsRef.current.setBlack(0);
      tsRef.current.setWhite(255);
      setBlack(0);
      setWhite(255);

      // Reset per-channel black/white
      rgbChannels.forEach((ch, i) => {
        tsRef.current.setChannelBlack(i, 0);
        tsRef.current.setChannelWhite(i, 255);
        setChannelBlack(i, 0);
        setChannelWhite(i, 255);
      });

      debouncedContrastChange();
    });
  }

  // --- Copy Link button ---
  const copyLinkBtn = document.getElementById('copy-link-btn');
  if (copyLinkBtn) {
    copyLinkBtn.addEventListener('click', () => {
      navigator.clipboard.writeText(location.href).then(() => {
        copyLinkBtn.textContent = 'Copied!';
        setTimeout(() => { copyLinkBtn.textContent = 'Copy Link'; }, 1500);
      }).catch(() => {
        // Fallback: select URL bar (clipboard API may fail on non-HTTPS)
        prompt('Copy this link:', location.href);
      });
    });
  }

  // --- Axis toggle buttons ---
  document.querySelectorAll('[data-axis]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (onAxisChange) onAxisChange(btn.dataset.axis);
    });
  });

  // Set initial active state + aria-pressed
  document.querySelectorAll('[data-axis]').forEach(btn => {
    const isActive = btn.dataset.axis === initialAxis;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  });

  log(`Controls initialized. Slice range: [0, ${currentMaxSlice - 1}].`, 'ok');

  // --- Slider relabeling for axis switch ---
  function updateSliderForAxis(axis, meta, currentZ) {
    currentMaxSlice = _getMaxForAxis(axis);
    const label = _axisLabel(axis);
    if (zSlider) {
      zSlider.max = currentMaxSlice - 1;
      zSlider.value = Math.min(currentZ, currentMaxSlice - 1);
    }
    if (zValueEl) zValueEl.textContent = currentZ;
    if (zLabelEl) zLabelEl.textContent = label;
    if (zSlider && zSlider.setAttribute) zSlider.setAttribute('aria-label', `${label} slice`);
    log(`Axis -> ${axis.toUpperCase()}, label: ${label}, range: [0, ${currentMaxSlice - 1}]`);
  }

  // --- Programmatic setter functions ---

  function setZ(z) {
    const clamped = Math.max(0, Math.min(z, currentMaxSlice - 1));
    if (zSlider) zSlider.value = clamped;
    if (zValueEl) zValueEl.textContent = clamped;
  }

  function setGain(g) {
    const gSlider = document.getElementById('gain');
    if (gSlider) gSlider.value = g;
    if (gainValueEl) gainValueEl.textContent = (typeof g === 'number' ? g.toFixed(2) : g) + 'x';
  }

  function setChannelGain(ch, v) {
    const chName = ['r', 'g', 'b'][ch];
    if (!chName) return;
    const slider = document.getElementById(`${chName}-gain`);
    const valueEl = document.getElementById(`${chName}-gain-value`);
    if (slider) slider.value = v;
    if (valueEl) valueEl.textContent = (typeof v === 'number' ? v.toFixed(2) : v) + 'x';
  }

  function setBlack(v) {
    const slider = document.getElementById('bw-black');
    const input  = document.getElementById('bw-black-input');
    if (slider) slider.value = v;
    if (input)  input.value  = v;
  }

  function setWhite(v) {
    const slider = document.getElementById('bw-white');
    const input  = document.getElementById('bw-white-input');
    if (slider) slider.value = v;
    if (input)  input.value  = v;
  }

  function setChannelBlack(ch, v) {
    const chName = ['r', 'g', 'b'][ch];
    if (!chName) return;
    const slider = document.getElementById(`${chName}-black`);
    const input  = document.getElementById(`${chName}-black-input`);
    if (slider) slider.value = v;
    if (input)  input.value  = v;
  }

  function setChannelWhite(ch, v) {
    const chName = ['r', 'g', 'b'][ch];
    if (!chName) return;
    const slider = document.getElementById(`${chName}-white`);
    const input  = document.getElementById(`${chName}-white-input`);
    if (slider) slider.value = v;
    if (input)  input.value  = v;
  }

  /**
   * Show/hide controls based on RGB vs grayscale mode.
   */
  function setMode(isRGB) {
    const gainGroup = document.getElementById('gain')?.parentElement;
    const rgbGroup = document.getElementById('rgb-slider-group');
    const bwGray = document.getElementById('bw-gray');
    const bwR = document.getElementById('bw-r');
    const bwG = document.getElementById('bw-g');
    const bwB = document.getElementById('bw-b');

    if (gainGroup) gainGroup.style.display = isRGB ? 'none' : 'flex';
    if (rgbGroup)  rgbGroup.style.display  = isRGB ? 'flex' : 'none';
    if (bwGray) bwGray.style.display = isRGB ? 'none' : 'flex';
    if (bwR) bwR.style.display = isRGB ? 'flex' : 'none';
    if (bwG) bwG.style.display = isRGB ? 'flex' : 'none';
    if (bwB) bwB.style.display = isRGB ? 'flex' : 'none';
  }

  return {
    log, setZ, setGain, setChannelGain,
    setBlack, setWhite, setChannelBlack, setChannelWhite,
    setMode, updateSliderForAxis,
  };
}
