/**
 * volume-panel.js — 480x480 collapsible MIP panel (bottom-right, 320x320 on tablet)
 *
 * Increment 1: Toggle + Panel Shell (DOM wiring, show/hide/toggle, destroy)
 * Increment 2: Volume Load + MIP Render (assembly, renderer, contrast sync)
 * Increment 3: Trackball + Polish (trackball wiring, quality slider, MVP matrix)
 */

import { mat4 } from 'gl-matrix';
import { createTrackball } from './trackball.js';

/** FOV for the fixed isometric camera (Increment 2) */
const FOV = Math.PI / 4;

/**
 * Factory function — creates a volume panel bound to existing DOM elements.
 *
 * @param {object} metadata - OmeZarrMetadata object
 * @param {object} [opts={}] - Options
 * @param {function} [opts.onError] - Error callback
 * @returns {{ toggle, show, hide, isOpen, updateContrast, setQuality, destroy, setImportFailed }}
 */
export function createVolumePanel(metadata, opts = {}) {
  let _destroyed = false;
  let _importFailed = false;

  // Grab DOM elements by ID (must exist in index.html)
  let _container = document.getElementById('volume-panel-container');
  let _canvas = document.getElementById('volume-canvas');
  let _qualitySlider = document.getElementById('quality-3d');
  let _statusEl = document.getElementById('volume-status');
  let _progressBar = document.getElementById('volume-progress-bar');
  let _progressFill = document.getElementById('volume-progress-fill');

  // -- Increment 2 state --
  let _renderer = null;
  let _volumeBuf = null;       // Cached assembled volume (Uint8Array)
  let _volumeDims = null;      // { nChannels, Z, Y, X }
  let _volumeVoxelSize = null; // [Z, Y, X] voxel sizes
  let _assemblyGen = 0;        // Generation counter for stale-upload prevention
  let _abortCtrl = null;       // AbortController for in-flight assembly
  let _lastContrast = {
    gain: 1.0, black: 0, white: 255,
    rGain: 1.0, rBlack: 0, rWhite: 255,
    gGain: 1.0, gBlack: 0, gWhite: 255,
    bGain: 1.0, bBlack: 0, bWhite: 255,
  };
  let _quality = 0.5;

  // Resolution presets: BYTE budget passed to selectVolumeLevel / selectFinestVolumeLevel.
  // For RGB (nC=3), buffer = nC × Z × Y × X bytes. V8 TypedArray limit is ~2 GB.
  // High (6 GB) and Ultra (24 GB) presets require chunked upload via texSubImage3D
  // to bypass V8's limit — not yet implemented. See M9 chunked upload plan.
  const RESOLUTION_PRESETS = {
    low:      256 * 1024 * 1024,          // 256 MB — any GPU
    medium:   1.8 * 1024 * 1024 * 1024,   // 1.8 GB — V8 TypedArray limit (max without chunked upload)
  };
  let _maxByteBudget = RESOLUTION_PRESETS.low;
  let _interactionDragging = false;
  let _contrastDebounceTimer = null;

  // Clip + render mode state (Increment 1 — M7.5)
  let _clipMin = [0, 0, 0];
  let _clipMax = [1, 1, 1];
  let _renderMode = 1; // 0=MIP, 1=Solid (default for histology), 2=Composite
  let _compositeCutoff = 0.5; // Composite cutoff (0 = everything visible, 1 = nothing visible)
  let _invertComposite = false; // Invert composite for bright backgrounds

  // Trackball instance (created after renderer, Increment 3)
  let _trackball = null;

  // Lazily loaded module references
  let _selectVolumeLevel = null;
  let _selectFinestVolumeLevel = null;
  let _assembleVolume = null;
  let _createVolumeRenderer = null;
  let _computeVolumeAutoContrast = null;

  /**
   * Lazy-load the 3D modules (volume-assembler, volume-renderer).
   * Caches references so subsequent calls are instant.
   */
  async function _ensureModules() {
    if (_selectVolumeLevel && _createVolumeRenderer) return; // already loaded (both must succeed)
    const [assemblerMod, rendererMod] = await Promise.all([
      import('./volume-assembler.js'),
      import('./volume-renderer.js'),
    ]);
    _selectVolumeLevel = assemblerMod.selectVolumeLevel;
    _selectFinestVolumeLevel = assemblerMod.selectFinestVolumeLevel;
    _assembleVolume = assemblerMod.assembleVolume;
    _createVolumeRenderer = rendererMod.createVolumeRenderer;
    _computeVolumeAutoContrast = rendererMod.computeVolumeAutoContrast;
  }

  /**
   * Common upload+render logic: extract dims, create renderer if needed,
   * upload volume to GPU, compute auto-contrast, cache buffer, render MIP.
   *
   * @param {Uint8Array} buf - Assembled volume buffer
   * @param {number} levelIdx - Index into metadata.levels
   * @param {number} gen - Assembly generation counter (for stale check)
   */
  function _uploadAndRender(buf, levelIdx, gen) {
    // Extract dims from the selected level
    const level = metadata.levels[levelIdx];
    const nChannels = level.shape[1];
    const Z = level.shape[2];
    const Y = level.shape[3];
    const X = level.shape[4];
    _volumeDims = { nChannels, Z, Y, X };

    // Voxel size from metadata (default [1,1,1])
    if (Array.isArray(metadata.voxelSize) && metadata.voxelSize.length >= 5) {
      _volumeVoxelSize = [metadata.voxelSize[2], metadata.voxelSize[3], metadata.voxelSize[4]];
    } else {
      _volumeVoxelSize = [1.0, 1.0, 1.0];
    }
    // Guard: reject non-finite or non-positive voxel sizes
    if (_volumeVoxelSize.some(v => !isFinite(v) || v <= 0)) {
      _volumeVoxelSize = [1.0, 1.0, 1.0];
    }

    // Create renderer if not yet created
    if (!_renderer) {
      try {
        _renderer = _createVolumeRenderer(_canvas);
      } catch (err) {
        _importFailed = true;
        _showStatus('3D not available');
        opts.onError?.(err);
        return;
      }

      // AA-6: Show message on WebGL context loss
      if (_canvas) {
        _canvas.addEventListener('webglcontextlost', _onContextLost);
        _canvas.addEventListener('webglcontextrestored', _onContextRestored);
      }

      // Increment 3: Create trackball and wire pointer events
      _trackball = createTrackball(480, 480);
      _setupResizeObserver();  // M8: track canvas size changes
      _wireCanvasEvents();

      // Wire quality slider
      if (_qualitySlider) {
        _qualitySlider.addEventListener('input', _onQualityInput);
      }
    }

    // Upload volume to GPU
    _renderer.uploadVolume(buf, _volumeDims, _volumeVoxelSize);

    // Cache the buffer (AA-3: cache in panel closure instead of re-fetching)
    _volumeBuf = buf;

    // Color sync fix (M7.5 Inc 2): Do NOT compute auto-contrast here.
    // _lastContrast keeps its initial defaults (gain=1.0, black=0, white=255).
    // The 2D viewer's current contrast state is pushed to the panel by main.js
    // after each toggle/show via panelRef.updateContrast(tsRef.current.getState()).

    // Render the MIP
    _renderFrame();
  }

  /**
   * Load, assemble, and upload the volume. Called by show() when no cached volume.
   * Two-pass progressive: coarse preview first, then fine upgrade if different.
   */
  async function _loadVolume() {
    const gen = ++_assemblyGen;

    // Lazy-load modules
    await _ensureModules();
    if (_destroyed || gen !== _assemblyGen) return;

    // V8 TypedArray hard ceiling for actual allocation (separate from level-selection budget)
    const V8_HARD_LIMIT = 1.8 * 1024 * 1024 * 1024;

    // Pass 1: coarsest level (fast preview)
    let coarseIdx = _selectVolumeLevel(metadata.levels, _maxByteBudget);
    if (coarseIdx === null) {
      _showStatus('Dataset too large for 3D preview');
      opts.onError?.(new Error('Dataset too large for 3D preview'));
      return;
    }

    // V8 fallback: if selected level exceeds V8 limit, re-select with hard ceiling
    const coarseShape = metadata.levels[coarseIdx].shape;
    const coarseBytes = (coarseShape[1] || 1) * coarseShape[2] * coarseShape[3] * coarseShape[4];
    if (coarseBytes > V8_HARD_LIMIT) {
      coarseIdx = _selectVolumeLevel(metadata.levels, V8_HARD_LIMIT);
      if (coarseIdx === null) {
        _showStatus('Dataset too large for 3D preview');
        opts.onError?.(new Error('Dataset too large for 3D preview'));
        return;
      }
      _showStatus('Adjusted to fit memory');
    }

    // Guard: Z too small for meaningful 3D preview
    const coarseZ = metadata.levels[coarseIdx].shape[2];
    if (coarseZ < 4) {
      _showStatus('Single-slice dataset \u2014 3D preview not available');
      opts.onError?.(new Error('Z dimension too small for 3D preview'));
      return;
    }

    // Create abort controller for this assembly
    _abortCtrl = new AbortController();

    _showStatus('Loading preview...');
    _setProgress(0);

    try {
      const coarseMax = 0.65;
      const buf = await _assembleVolume(metadata, coarseIdx, {
        signal: _abortCtrl.signal,
        onProgress: ({ loaded, total }) => {
          if (gen === _assemblyGen) {
            _showStatus(`Loading preview... ${loaded}/${total}`);
            _setProgress((loaded / total) * coarseMax);
          }
        },
      });

      // Stale generation check — discard if a newer show() was triggered or panel destroyed
      if (gen !== _assemblyGen) return;
      if (_destroyed) return;

      // Upload coarse + render immediately
      _showStatus('Uploading to GPU...');
      _setProgress(coarseMax);
      _uploadAndRender(buf, coarseIdx, gen);

      // Pass 2: finest level (upgrade if different)
      // Clamp budget to V8 hard limit for actual allocation
      const fineBudget = Math.min(_maxByteBudget, V8_HARD_LIMIT);
      const fineIdx = _selectFinestVolumeLevel(metadata.levels, fineBudget);
      const hasFine = fineIdx !== null && fineIdx !== coarseIdx;

      if (!hasFine) {
        _completeProgress();
        _showStatus('');
      } else {
        _setProgress(0.70);
        _showStatus('Upgrading...');
        const fineBuf = await _assembleVolume(metadata, fineIdx, {
          signal: _abortCtrl.signal,
          onProgress: ({ loaded, total }) => {
            if (gen === _assemblyGen) {
              _showStatus(`Upgrading... ${loaded}/${total}`);
              _setProgress(0.70 + (loaded / total) * 0.25);
            }
          },
        });
        if (gen !== _assemblyGen) return;
        if (_destroyed) return;

        // Replace with finer texture
        _showStatus('Uploading to GPU...');
        _setProgress(0.95);
        _uploadAndRender(fineBuf, fineIdx, gen);
        _completeProgress();
        _showStatus('');
      }

    } catch (err) {
      if (err.name === 'AbortError') {
        // Aborted — silently discard
        return;
      }
      _setProgress(null);
      _showStatus('Failed to load volume');
      opts.onError?.(err);
    }
  }

  /**
   * Render a MIP frame using trackball rotation (Increment 3).
   * Composes: proj × view × rotation to produce camera looking at volume center.
   * Falls back to fixed isometric camera when trackball is not yet created.
   */
  function _renderFrame() {
    if (!_renderer || _destroyed) return;

    let mvp, invMVP, cameraPos;

    if (_trackball) {
      // Model matrix: physical-space scaling using FULL RESOLUTION (s0) dimensions,
      // not the loaded level's dimensions. The model represents the physical extent
      // of the entire volume, not the resolution of the displayed level.
      // Bug fix: using coarsest-level dims (e.g., 104×104×500) instead of full-res
      // (3340×3340×500) produced wrong proportions when Z is never downsampled.
      const fullShape = metadata.levels[0]?.shape || [1, 1, 1, 1, 1];
      const fullZ = fullShape[2] || 1, fullY = fullShape[3] || 1, fullX = fullShape[4] || 1;
      const vs = _volumeVoxelSize || [1, 1, 1];
      const physX = fullX * vs[2], physY = fullY * vs[1], physZ = fullZ * vs[0];
      const maxPhys = Math.max(physX, physY, physZ) || 1;
      const model = mat4.create();
      mat4.scale(model, model, [physX / maxPhys, physY / maxPhys, physZ / maxPhys]);

      // Apply trackball rotation to model
      const rotMat = _trackball.getRotationMatrix();
      const rotatedModel = mat4.create();
      mat4.multiply(rotatedModel, rotMat, model);

      // Zoom + pan from trackball
      const zoomLevel = _trackball.getZoom();
      const [panX, panY] = _trackball.getPan();

      // View: camera at [0, 0, -2.5] looking at origin
      const eyeZ = -2.5;
      const view = mat4.lookAt(mat4.create(), [0, 0, eyeZ], [0, 0, 0], [0, 1, 0]);

      // Orthographic projection with zoom and pan
      // M8: aspect-correct for non-square canvas
      const aspect = _canvas.width / Math.max(_canvas.height, 1);
      const halfH = 0.7 / zoomLevel;
      const halfW = halfH * Math.max(aspect, 0.1);
      const proj = mat4.ortho(mat4.create(),
        -halfW - panX, halfW - panX,
        -halfH - panY, halfH - panY,
        0.1, 10.0);

      // MVP = proj × view × rotatedModel
      mvp = mat4.create();
      mat4.multiply(mvp, proj, view);
      mat4.multiply(mvp, mvp, rotatedModel);

      invMVP = mat4.invert(mat4.create(), mvp);

      // Camera position in texture space: inverse(rotatedModel) * eye + 0.5
      const invModel = mat4.invert(mat4.create(), rotatedModel);
      const camWorld = [0, 0, eyeZ];
      cameraPos = [
        invModel[0] * camWorld[0] + invModel[4] * camWorld[1] + invModel[8]  * camWorld[2] + invModel[12] + 0.5,
        invModel[1] * camWorld[0] + invModel[5] * camWorld[1] + invModel[9]  * camWorld[2] + invModel[13] + 0.5,
        invModel[2] * camWorld[0] + invModel[6] * camWorld[1] + invModel[10] * camWorld[2] + invModel[14] + 0.5,
      ];
    } else {
      // Fallback: fixed camera (before trackball is created)
      const eye = [0, 0, -3];
      const center = [0, 0, 0];
      const up = [0, 1, 0];
      const view = mat4.lookAt(mat4.create(), eye, center, up);
      const proj = mat4.perspective(mat4.create(), FOV, 1.0, 0.01, 10.0);
      mvp = mat4.multiply(mat4.create(), proj, view);
      invMVP = mat4.invert(mat4.create(), mvp);
      cameraPos = eye;
    }

    _renderer.renderMIP(mvp, invMVP, cameraPos, {
      gain: _lastContrast.gain ?? 1.0, black: _lastContrast.black ?? 0, white: _lastContrast.white ?? 255,
      rGain: _lastContrast.rGain, rBlack: _lastContrast.rBlack, rWhite: _lastContrast.rWhite,
      gGain: _lastContrast.gGain, gBlack: _lastContrast.gBlack, gWhite: _lastContrast.gWhite,
      bGain: _lastContrast.bGain, bBlack: _lastContrast.bBlack, bWhite: _lastContrast.bWhite,
      quality: _interactionDragging ? 0.2 : _quality,
      dithering: 0.5,
      nChannels: _volumeDims?.nChannels ?? 1,
      clipMin: _clipMin,
      clipMax: _clipMax,
      renderMode: _renderMode,
      compositeCutoff: _compositeCutoff,
      opacityScale: 10.0,
      invertComposite: _invertComposite,
    });

    // Wireframe overlay (always, both modes) — M7.5 Increment 2
    _renderer.renderWireframe(mvp, _clipMin, _clipMax);

    // Sync orientation cube with trackball rotation
    if (opts.cubeInstance && _trackball) {
      opts.cubeInstance.setRotation(_trackball.getRotationMatrix());
      opts.cubeInstance.redraw();
    }
  }

  // ── Canvas event handlers (Increment 3) ──

  function _onPointerDown(e) {
    if (!_trackball || _destroyed) return;
    if (e.button === 0) _trackball.beginRotate(e.offsetX, e.offsetY);
    if (e.button === 2) _trackball.beginPan(e.offsetX, e.offsetY);
    // M8 Inc 2: Adaptive quality — reduce during drag for smoother interaction
    if (!_interactionDragging) {
      _interactionDragging = true;
    }
    e.stopPropagation(); // prevent OSD from receiving drag
  }

  function _onPointerMove(e) {
    if (!_trackball || _destroyed) return;
    if (e.buttons & 1) { _trackball.rotate(e.offsetX, e.offsetY); _renderFrame(); }
    if (e.buttons & 2) { _trackball.pan(e.offsetX, e.offsetY); _renderFrame(); }
  }

  function _onPointerUp() {
    if (!_trackball || _destroyed) return;
    _trackball.endRotate();
    _trackball.endPan();
    // M8 Inc 2: Restore full quality after drag ends
    if (_interactionDragging) {
      _interactionDragging = false;
      if (_renderer) {
        _renderFrame();
      }
    }
  }

  function _onWheel(e) {
    if (!_trackball || _destroyed) return;
    e.preventDefault();
    e.stopPropagation();
    _trackball.zoom(e.deltaY);
    _renderFrame();
  }

  function _onContextMenu(e) {
    e.preventDefault();
  }

  function _onQualityInput(e) {
    setQuality(parseFloat(e.target.value));
  }

  function _onContextLost() {
    _importFailed = true;
    _renderer = null;
    _showStatus('3D view lost \u2014 reload page');
  }

  function _onContextRestored() {
    _importFailed = false;
    if (_statusEl) _statusEl.textContent = '';
    // Rebuild renderer and re-upload cached volume
    if (_volumeBuf) {
      _renderer = null;  // force re-creation on next show()
      show();
    }
  }

  // M8: ResizeObserver — sync canvas drawing buffer with CSS layout size
  let _resizeObserver = null;
  function _setupResizeObserver() {
    if (_resizeObserver) _resizeObserver.disconnect();
    _resizeObserver = new ResizeObserver(() => {
      if (!_canvas || _destroyed) return;
      const w = _canvas.clientWidth;
      const h = _canvas.clientHeight;
      if (w > 0 && h > 0 && (_canvas.width !== w || _canvas.height !== h)) {
        _canvas.width = w;
        _canvas.height = h;
        if (_trackball) _trackball.resize(w, h);
        _renderFrame();
      }
    });
    _resizeObserver.observe(_canvas);
  }

  /** Wire all canvas pointer/wheel events for trackball interaction */
  function _wireCanvasEvents() {
    if (!_canvas) return;
    _canvas.addEventListener('pointerdown', _onPointerDown);
    _canvas.addEventListener('pointermove', _onPointerMove);
    _canvas.addEventListener('pointerup', _onPointerUp);
    _canvas.addEventListener('pointercancel', _onPointerUp);
    _canvas.addEventListener('wheel', _onWheel, { passive: false });
    _canvas.addEventListener('contextmenu', _onContextMenu);
  }

  /** Remove all canvas event listeners (called by destroy) */
  function _unwireCanvasEvents() {
    if (!_canvas) return;
    _canvas.removeEventListener('pointerdown', _onPointerDown);
    _canvas.removeEventListener('pointermove', _onPointerMove);
    _canvas.removeEventListener('pointerup', _onPointerUp);
    _canvas.removeEventListener('pointercancel', _onPointerUp);
    _canvas.removeEventListener('wheel', _onWheel);
    _canvas.removeEventListener('contextmenu', _onContextMenu);
    _canvas.removeEventListener('webglcontextlost', _onContextLost);
    _canvas.removeEventListener('webglcontextrestored', _onContextRestored);
  }

  function _showStatus(msg) {
    if (_statusEl) _statusEl.textContent = msg;
  }

  function _setProgress(fraction) {
    if (!_progressBar || !_progressFill) return;
    if (fraction === null) {
      _progressBar.classList.remove('active');
      _progressFill.classList.remove('complete');
      _progressFill.style.width = '0%';
      _progressBar.setAttribute('aria-valuenow', '0');
      return;
    }
    _progressBar.classList.add('active');
    _progressFill.classList.remove('complete');
    const pct = Math.round(Math.min(100, Math.max(0, fraction * 100)));
    _progressFill.style.width = `${pct}%`;
    _progressBar.setAttribute('aria-valuenow', String(pct));
  }

  function _completeProgress() {
    if (!_progressBar || !_progressFill) return;
    _progressBar.classList.add('active');
    _progressFill.classList.add('complete');
    _progressBar.setAttribute('aria-valuenow', '100');
    setTimeout(() => _setProgress(null), 400);
  }

  function show() {
    if (_destroyed) return;
    if (_importFailed) {
      if (_statusEl) _statusEl.textContent = '3D not available';
      if (_container) _container.style.display = 'block';
      return;
    }
    if (_container) _container.style.display = 'block';

    // Re-sync dual-range slider visuals now that containers are visible
    // (clientWidth is 0 when display:none; must refresh after layout)
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        document.querySelectorAll('#controls-3d .dual-range').forEach(_updateRangeTrack);
      });
    }

    // If we have a cached volume, just re-render (no re-fetch)
    if (_volumeBuf) {
      _renderFrame();
      // Sync cube with current trackball rotation on reopen
      if (opts.cubeInstance && _trackball) {
        opts.cubeInstance.setRotation(_trackball.getRotationMatrix());
        opts.cubeInstance.redraw();
      }
      return;
    }

    // No cached volume — load it
    _loadVolume();
  }

  function hide() {
    if (_destroyed) return;
    // Revert orientation cube to isometric before hiding
    if (opts.cubeInstance) {
      opts.cubeInstance.clearRotation();
      opts.cubeInstance.redraw();
    }
    // Abort in-flight assembly
    if (_abortCtrl) {
      _abortCtrl.abort();
      _abortCtrl = null;
    }
    _setProgress(null);
    if (_container) _container.style.display = 'none';
  }

  function toggle() {
    if (_destroyed) return;
    if (isOpen()) {
      hide();
    } else {
      show();
    }
  }

  function isOpen() {
    if (_destroyed) return false;
    return _container ? _container.style.display !== 'none' : false;
  }

  /**
   * Sync contrast from 2D slider state to 3D panel.
   * Stores state immediately, debounces _renderFrame at 100ms.
   */
  function updateContrast(state) {
    if (_destroyed) return;
    if (state) {
      _lastContrast = {
        gain:   state.gain   ?? _lastContrast.gain,
        black:  state.black  ?? _lastContrast.black,
        white:  state.white  ?? _lastContrast.white,
        rGain:  state.rGain  ?? _lastContrast.rGain,
        rBlack: state.rBlack ?? _lastContrast.rBlack,
        rWhite: state.rWhite ?? _lastContrast.rWhite,
        gGain:  state.gGain  ?? _lastContrast.gGain,
        gBlack: state.gBlack ?? _lastContrast.gBlack,
        gWhite: state.gWhite ?? _lastContrast.gWhite,
        bGain:  state.bGain  ?? _lastContrast.bGain,
        bBlack: state.bBlack ?? _lastContrast.bBlack,
        bWhite: state.bWhite ?? _lastContrast.bWhite,
      };
    }
    // Debounce the actual render at 100ms
    if (_contrastDebounceTimer) clearTimeout(_contrastDebounceTimer);
    _contrastDebounceTimer = setTimeout(() => {
      _contrastDebounceTimer = null;
      _renderFrame();
    }, 100);
  }

  /** Set ray-march quality (0.1–1.0), triggers re-render */
  function setQuality(v) {
    if (_destroyed) return;
    _quality = Math.max(0.1, Math.min(1.0, v));
    if (_renderer) _renderFrame();
  }

  function destroy() {
    if (_destroyed) return;
    // M8: disconnect resize observer
    if (_resizeObserver) {
      _resizeObserver.disconnect();
      _resizeObserver = null;
    }
    _destroyed = true;
    _interactionDragging = false;
    // Abort in-flight assembly
    if (_abortCtrl) {
      _abortCtrl.abort();
      _abortCtrl = null;
    }
    // Clear debounce timers
    if (_contrastDebounceTimer) {
      clearTimeout(_contrastDebounceTimer);
      _contrastDebounceTimer = null;
    }
    if (_stateChangeTimer) {
      clearTimeout(_stateChangeTimer);
      _stateChangeTimer = null;
    }
    // (opacity arrow-button timers auto-clear on pointerup/pointerleave)
    // Remove canvas event listeners before nulling refs (AA-15)
    _unwireCanvasEvents();
    if (_qualitySlider) {
      _qualitySlider.removeEventListener('input', _onQualityInput);
    }
    // Destroy trackball
    if (_trackball) {
      _trackball.destroy();
      _trackball = null;
    }
    // Destroy renderer
    if (_renderer) {
      _renderer.destroy();
      _renderer = null;
    }
    // Null cached volume (AA-2: release memory)
    _volumeBuf = null;
    _volumeDims = null;
    _volumeVoxelSize = null;
    // Remove DOM
    if (_container && _container.parentNode) {
      _container.parentNode.removeChild(_container);
    }
    _container = null;
    _canvas = null;
    _qualitySlider = null;
    _statusEl = null;
    _progressBar = null;
    _progressFill = null;
  }

  /**
   * Set the import-failed flag. Called by main.js onError when WebGL2 is unavailable.
   */
  function setImportFailed() {
    _importFailed = true;
  }

  // ── Clip + Render Mode API (M7.5 Increment 1) ──

  // rAF-gated render for clip slider changes (F2: debounce ~60fps input events)
  let _clipRafPending = false;
  function _scheduleClipRender() {
    if (_clipRafPending) return;
    _clipRafPending = true;
    requestAnimationFrame(() => {
      _clipRafPending = false;
      _renderFrame();
    });
    _notifyStateChange();
  }

  // Dual-handle clip: min can't exceed max, max can't go below min (M7.5 Inc 2)
  // F7: after clamping, write back to DOM slider and update range-track
  function setClipXMin(v) {
    _clipMin[0] = Math.max(0, Math.min(v, _clipMax[0] - 0.01));
    const el = document.getElementById('clip-x-min');
    if (el) el.value = _clipMin[0];
    const dr = el && el.closest('.dual-range');
    if (dr) _updateRangeTrack(dr);
    _scheduleClipRender();
  }
  function setClipYMin(v) {
    _clipMin[1] = Math.max(0, Math.min(v, _clipMax[1] - 0.01));
    const el = document.getElementById('clip-y-min');
    if (el) el.value = _clipMin[1];
    const dr = el && el.closest('.dual-range');
    if (dr) _updateRangeTrack(dr);
    _scheduleClipRender();
  }
  function setClipZMin(v) {
    _clipMin[2] = Math.max(0, Math.min(v, _clipMax[2] - 0.01));
    const el = document.getElementById('clip-z-min');
    if (el) el.value = _clipMin[2];
    const dr = el && el.closest('.dual-range');
    if (dr) _updateRangeTrack(dr);
    _scheduleClipRender();
  }
  function setClipXMax(v) {
    _clipMax[0] = Math.max(_clipMin[0] + 0.01, Math.min(1, v));
    const el = document.getElementById('clip-x-max');
    if (el) el.value = _clipMax[0];
    const dr = el && el.closest('.dual-range');
    if (dr) _updateRangeTrack(dr);
    _scheduleClipRender();
  }
  function setClipYMax(v) {
    _clipMax[1] = Math.max(_clipMin[1] + 0.01, Math.min(1, v));
    const el = document.getElementById('clip-y-max');
    if (el) el.value = _clipMax[1];
    const dr = el && el.closest('.dual-range');
    if (dr) _updateRangeTrack(dr);
    _scheduleClipRender();
  }
  function setClipZMax(v) {
    _clipMax[2] = Math.max(_clipMin[2] + 0.01, Math.min(1, v));
    const el = document.getElementById('clip-z-max');
    if (el) el.value = _clipMax[2];
    const dr = el && el.closest('.dual-range');
    if (dr) _updateRangeTrack(dr);
    _scheduleClipRender();
  }
  // Legacy single-handle aliases (clip max only)
  function setClipX(v) { setClipXMax(v); }
  function setClipY(v) { setClipYMax(v); }
  function setClipZ(v) { setClipZMax(v); }
  /** Debounced state-change notification to URL sync */
  let _stateChangeTimer = null;
  function _notifyStateChange() {
    if (_stateChangeTimer) clearTimeout(_stateChangeTimer);
    _stateChangeTimer = setTimeout(() => {
      _stateChangeTimer = null;
      opts.onStateChange?.();
    }, 500);
  }

  function setRenderMode(m) {
    _renderMode = (m === 0) ? 0 : (m === 2) ? 2 : 1;
    // No auto-contrast on mode switch — user clicks Auto manually if needed.
    // Composite alpha protection is handled by the decoupled cutoff uniform (default 0.5),
    // which is independent of display contrast state. No display-state mutation needed here.
    // Show/hide composite-only controls
    const opacityGroup = _getEl('opacity-group');
    if (opacityGroup) opacityGroup.style.display = (_renderMode === 2) ? '' : 'none';
    const invertLabel = _getEl('invert-label');
    if (invertLabel) invertLabel.style.display = (_renderMode === 2) ? '' : 'none';
    _renderFrame();
    _notifyStateChange();
  }

  // DOM wiring for dual-handle clip sliders + mode toggle (M7.5 Inc 2)
  const _getEl = (id) => typeof document !== 'undefined' ? document.getElementById(id) : null;

  // Max sliders (right thumb)
  const _clipXMaxSlider = _getEl('clip-x-max');
  const _clipYMaxSlider = _getEl('clip-y-max');
  const _clipZMaxSlider = _getEl('clip-z-max');
  // Min sliders (left thumb)
  const _clipXMinSlider = _getEl('clip-x-min');
  const _clipYMinSlider = _getEl('clip-y-min');
  const _clipZMinSlider = _getEl('clip-z-min');
  // Legacy single-handle (fallback)
  const _clipXSlider = _getEl('clip-x');
  const _clipYSlider = _getEl('clip-y');
  const _clipZSlider = _getEl('clip-z');
  const _modeToggle  = _getEl('render-mode');

  // Dual-handle wiring moved to _initDualRange (custom pointer drag system)
  // Legacy single-handle fallback
  if (_clipXSlider && !_clipXMaxSlider) _clipXSlider.addEventListener('input', (e) => setClipX(parseFloat(e.target.value)));
  if (_clipYSlider && !_clipYMaxSlider) _clipYSlider.addEventListener('input', (e) => setClipY(parseFloat(e.target.value)));
  if (_clipZSlider && !_clipZMaxSlider) _clipZSlider.addEventListener('input', (e) => setClipZ(parseFloat(e.target.value)));
  if (_modeToggle) _modeToggle.addEventListener('change', (e) => {
    const modeMap = { 'mip': 0, 'solid': 1, 'composite': 2 };
    setRenderMode(modeMap[e.target.value] ?? 1);
  });

  // Resolution preset dropdown wiring
  const _resolutionSelect = _getEl('volume-resolution');
  if (_resolutionSelect) {
    _resolutionSelect.addEventListener('change', (e) => {
      const preset = RESOLUTION_PRESETS[e.target.value] || RESOLUTION_PRESETS.low;
      if (preset === _maxByteBudget) return;
      _maxByteBudget = preset;
      // Clear cached volume and reload at new resolution
      _volumeBuf = null;
      _volumeDims = null;
      if (_abortCtrl) { _abortCtrl.abort(); _abortCtrl = null; }
      _loadVolume();
    });
  }

  // Wire opacity slider + arrow buttons for composite mode
  const _opacitySlider = _getEl('opacity-scale');
  const _opacityMinus = _getEl('opacity-minus');
  const _opacityPlus = _getEl('opacity-plus');
  const _opacityValueEl = _getEl('opacity-value');

  function _setOpacity(val) {
    const parsed = parseFloat(val);
    const opacity = (isFinite(parsed) && parsed >= 0 && parsed <= 1) ? parsed : (1.0 - _compositeCutoff);
    _compositeCutoff = 1.0 - opacity;
    if (_opacitySlider) _opacitySlider.value = opacity;
    if (_opacityValueEl) _opacityValueEl.textContent = opacity.toFixed(2);
    _renderFrame();
    _notifyStateChange();
  }

  // Slider: immediate
  if (_opacitySlider) {
    _opacitySlider.addEventListener('input', (e) => _setOpacity(e.target.value));
  }

  // Arrow buttons with hold-to-repeat
  function _wireRepeatButton(btn, delta) {
    if (!btn) return;
    let timer = null;
    const step = () => {
      const cur = parseFloat(_opacitySlider?.value ?? 0.5);
      _setOpacity(Math.max(0, Math.min(1, cur + delta)));
    };
    const stopRepeat = () => { clearInterval(timer); timer = null; };
    btn.addEventListener('pointerdown', () => { stopRepeat(); step(); timer = setInterval(step, 100); });
    btn.addEventListener('pointerup', stopRepeat);
    btn.addEventListener('pointerleave', stopRepeat);
    btn.addEventListener('pointercancel', stopRepeat);
  }
  _wireRepeatButton(_opacityMinus, -0.01);
  _wireRepeatButton(_opacityPlus, 0.01);

  // Init display
  if (_opacityValueEl && _opacitySlider) {
    _opacityValueEl.textContent = parseFloat(_opacitySlider.value).toFixed(2);
  }

  // Wire invert checkbox for composite mode
  const _invertCheckbox = _getEl('invert-composite');
  if (_invertCheckbox) {
    _invertCheckbox.addEventListener('change', (e) => {
      _invertComposite = e.target.checked;
      _renderFrame();
      _notifyStateChange();
    });
  }


  // Visual sync for custom dual-thumb slider (replaces old _updateRangeTrack)
  function _updateRangeTrack(dualRangeEl) {
    if (!dualRangeEl) return;
    const track = dualRangeEl.querySelector('.range-track');
    const thumbMin = dualRangeEl.querySelector('[data-thumb="min"]');
    const thumbMax = dualRangeEl.querySelector('[data-thumb="max"]');
    const minInput = dualRangeEl.querySelector('.range-min');
    const maxInput = dualRangeEl.querySelector('.range-max');
    if (!track || !thumbMin || !thumbMax || !minInput || !maxInput) return;

    const lo = parseFloat(minInput.value);
    const hi = parseFloat(maxInput.value);
    const w = dualRangeEl.clientWidth || 60;

    const minPx = lo * w;
    const maxPx = hi * w;

    thumbMin.style.left = minPx + 'px';
    thumbMax.style.left = maxPx + 'px';
    track.style.left = minPx + 'px';
    track.style.width = Math.max(0, maxPx - minPx) + 'px';
  }

  // --- Custom dual-thumb pointer drag system ---
  const _SETTER_MAP = {
    x: { min: setClipXMin, max: setClipXMax },
    y: { min: setClipYMin, max: setClipYMax },
    z: { min: setClipZMin, max: setClipZMax },
  };

  function _pointerToValue(e, container) {
    const rect = container.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  }

  function _initDualRange(dr) {
    const axis = dr.dataset.axis;
    if (!axis || !_SETTER_MAP[axis]) return;
    const setters = _SETTER_MAP[axis];
    const minInput = dr.querySelector('.range-min');
    const maxInput = dr.querySelector('.range-max');
    if (!minInput || !maxInput) return;

    let activeThumb = null; // 'min' or 'max'

    dr.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return; // left click only
      e.preventDefault();
      const val = _pointerToValue(e, dr);
      const lo = parseFloat(minInput.value);
      const hi = parseFloat(maxInput.value);

      // M3 Fix: Check if pointer directly hits a thumb element first
      const hitThumb = e.target.closest('[data-thumb]');
      if (hitThumb) {
        // Direct hit: use the thumb's data-thumb attribute
        activeThumb = hitThumb.dataset.thumb; // 'min' or 'max'
      } else {
        // Rail click: use nearest endpoint
        // L1 Fix: use < instead of <= so equidistant clicks prefer max
        const distMin = Math.abs(val - lo);
        const distMax = Math.abs(val - hi);
        activeThumb = (distMin < distMax) ? 'min' : 'max';
      }

      // Move thumb to click position immediately
      setters[activeThumb](val);

      // Visual feedback
      const thumbEl = dr.querySelector(`[data-thumb="${activeThumb}"]`);
      if (thumbEl) thumbEl.classList.add('dragging');

      dr.setPointerCapture(e.pointerId);
    });

    dr.addEventListener('pointermove', (e) => {
      if (!activeThumb) return;
      const val = _pointerToValue(e, dr);
      setters[activeThumb](val);
    });

    dr.addEventListener('pointerup', (e) => {
      if (!activeThumb) return;
      const thumbEl = dr.querySelector(`[data-thumb="${activeThumb}"]`);
      if (thumbEl) thumbEl.classList.remove('dragging');
      activeThumb = null;
      dr.releasePointerCapture(e.pointerId);
    });

    dr.addEventListener('lostpointercapture', () => {
      // Safety: clean up if capture lost unexpectedly
      if (activeThumb) {
        const thumbEl = dr.querySelector(`[data-thumb="${activeThumb}"]`);
        if (thumbEl) thumbEl.classList.remove('dragging');
        activeThumb = null;
      }
    });

    // Keyboard: native hidden inputs still receive focus + arrow key input
    minInput.addEventListener('input', () => setters.min(parseFloat(minInput.value)));
    maxInput.addEventListener('input', () => setters.max(parseFloat(maxInput.value)));

    // M1 Fix: Keyboard focus visibility for custom thumbs
    minInput.addEventListener('focus', () => {
      const thumbEl = dr.querySelector('[data-thumb="min"]');
      if (thumbEl) thumbEl.classList.add('focused');
    });
    minInput.addEventListener('blur', () => {
      const thumbEl = dr.querySelector('[data-thumb="min"]');
      if (thumbEl) thumbEl.classList.remove('focused');
    });
    maxInput.addEventListener('focus', () => {
      const thumbEl = dr.querySelector('[data-thumb="max"]');
      if (thumbEl) thumbEl.classList.add('focused');
    });
    maxInput.addEventListener('blur', () => {
      const thumbEl = dr.querySelector('[data-thumb="max"]');
      if (thumbEl) thumbEl.classList.remove('focused');
    });

    // Initial visual sync
    _updateRangeTrack(dr);

    // M2 Fix: ResizeObserver to sync geometry on responsive resize
    if (typeof ResizeObserver !== 'undefined') {
      const resizeObs = new ResizeObserver(() => {
        _updateRangeTrack(dr);
      });
      resizeObs.observe(dr);
    }
  }

  // Initialize all dual-range sliders
  if (typeof document !== 'undefined') {
    document.querySelectorAll('.dual-range').forEach(_initDualRange);
  }

  return {
    toggle,
    show,
    hide,
    isOpen,
    updateContrast,
    setQuality,
    setClipX,
    setClipY,
    setClipZ,
    setClipXMin, setClipXMax,
    setClipYMin, setClipYMax,
    setClipZMin, setClipZMax,
    setRenderMode,
    setVolumeResolution(preset) {
      if (_destroyed) return;
      const budget = RESOLUTION_PRESETS[preset] || RESOLUTION_PRESETS.low;
      if (budget === _maxByteBudget) return;
      _maxByteBudget = budget;
      _volumeBuf = null;
      _volumeDims = null;
      if (_abortCtrl) { _abortCtrl.abort(); _abortCtrl = null; }
      _loadVolume();
    },
    destroy,
    /** @internal — exposed for testing and main.js onError wiring */
    setImportFailed,
    /** Get 3D volume state for URL encoding (user-facing values) */
    getVolumeState() {
      return {
        renderMode: _renderMode,
        cop: Math.round((1.0 - _compositeCutoff) * 100) / 100,  // user-facing opacity
        cinv: _invertComposite ? 1 : 0,
        cx0: Math.round(_clipMin[0] * 100) / 100,
        cx1: Math.round(_clipMax[0] * 100) / 100,
        cy0: Math.round(_clipMin[1] * 100) / 100,
        cy1: Math.round(_clipMax[1] * 100) / 100,
        cz0: Math.round(_clipMin[2] * 100) / 100,
        cz1: Math.round(_clipMax[2] * 100) / 100,
      };
    },
    /** Restore 3D volume state from URL decode */
    setVolumeState(s) {
      if (_destroyed) return;
      if (s.renderMode !== undefined) {
        setRenderMode(s.renderMode);
        // Sync mode toggle DOM
        if (_modeToggle) {
          const modeNames = { 0: 'mip', 1: 'solid', 2: 'composite' };
          _modeToggle.value = modeNames[s.renderMode] || 'solid';
        }
      }
      if (s.cop !== undefined) _setOpacity(s.cop);
      if (s.cinv !== undefined) {
        _invertComposite = !!s.cinv;
        if (_invertCheckbox) _invertCheckbox.checked = _invertComposite;
      }
      if (s.cx0 !== undefined) setClipXMin(s.cx0);
      if (s.cx1 !== undefined) setClipXMax(s.cx1);
      if (s.cy0 !== undefined) setClipYMin(s.cy0);
      if (s.cy1 !== undefined) setClipYMax(s.cy1);
      if (s.cz0 !== undefined) setClipZMin(s.cz0);
      if (s.cz1 !== undefined) setClipZMax(s.cz1);
      _renderFrame();
    },
  };
}
