/**
 * state.js — URL Hash State Management
 *
 * Encodes/decodes viewer state to/from the URL hash for shareability
 * and browser back/forward navigation.
 *
 * Exports: encodeState, decodeState, initStateSync, clampZ
 */

/**
 * Clamp a Z value to valid range [0, maxZ-1].
 * If maxZ is undefined, returns z unchanged.
 */
export function clampZ(z, maxZ) {
  if (maxZ === undefined) return z;
  return Math.max(0, Math.min(z, maxZ - 1));
}

/** Default state values — only non-default values are encoded in the URL. */
const DEFAULTS = {
  url: '',
  z: 0,
  zoom: 1,
  gain: 1.0,
  axis: 'xy',
  rGain: 1.0,
  gGain: 1.0,
  bGain: 1.0,
  black: 0,
  white: 255,
  rBlack: 0,
  rWhite: 255,
  gBlack: 0,
  gWhite: 255,
  bBlack: 0,
  bWhite: 255,
  // Pan center (OSD viewport coordinates — 0.5, 0.5 is center)
  px: 0.5,
  py: 0.5,
  // 3D volume state
  renderMode: 1,    // 0=MIP, 1=Solid, 2=Composite
  cop: 0.5,         // composite opacity (user-facing; internal cutoff = 1.0 - cop)
  cinv: 0,          // invert composite
  cx0: 0, cx1: 1,   // clip X
  cy0: 0, cy1: 1,   // clip Y
  cz0: 0, cz1: 1,   // clip Z
};

/**
 * Encode a state object into a URL hash string.
 * Only includes values that differ from defaults (keeps URLs short).
 *
 * @param {object} state
 * @returns {string} Hash string like "#url=http://...&z=25"
 */
export function encodeState(state) {
  const params = new URLSearchParams();

  // Always include url if present
  if (state.url) {
    params.set('url', state.url);
  }

  // Only encode non-default values
  if (state.z !== undefined && state.z !== DEFAULTS.z) {
    params.set('z', String(state.z));
  }
  if (state.zoom !== undefined && state.zoom !== DEFAULTS.zoom) {
    params.set('zoom', String(state.zoom));
  }
  if (state.gain !== undefined && state.gain !== DEFAULTS.gain) {
    params.set('gain', String(state.gain));
  }
  if (state.axis !== undefined && state.axis !== DEFAULTS.axis) {
    params.set('axis', state.axis);
  }
  if (state.rGain !== undefined && state.rGain !== DEFAULTS.rGain) {
    params.set('rg', String(state.rGain));
  }
  if (state.gGain !== undefined && state.gGain !== DEFAULTS.gGain) {
    params.set('gg', String(state.gGain));
  }
  if (state.bGain !== undefined && state.bGain !== DEFAULTS.bGain) {
    params.set('bg', String(state.bGain));
  }

  // Black/white params
  if (state.black !== undefined && state.black !== DEFAULTS.black) {
    params.set('bk', String(state.black));
  }
  if (state.white !== undefined && state.white !== DEFAULTS.white) {
    params.set('wt', String(state.white));
  }
  if (state.rBlack !== undefined && state.rBlack !== DEFAULTS.rBlack) {
    params.set('rbk', String(state.rBlack));
  }
  if (state.rWhite !== undefined && state.rWhite !== DEFAULTS.rWhite) {
    params.set('rwt', String(state.rWhite));
  }
  if (state.gBlack !== undefined && state.gBlack !== DEFAULTS.gBlack) {
    params.set('gbk', String(state.gBlack));
  }
  if (state.gWhite !== undefined && state.gWhite !== DEFAULTS.gWhite) {
    params.set('gwt', String(state.gWhite));
  }
  if (state.bBlack !== undefined && state.bBlack !== DEFAULTS.bBlack) {
    params.set('bbk', String(state.bBlack));
  }
  if (state.bWhite !== undefined && state.bWhite !== DEFAULTS.bWhite) {
    params.set('bwt', String(state.bWhite));
  }

  // Pan center — only encode non-default values (round to 4 decimals)
  if (state.px !== undefined && Math.abs(state.px - DEFAULTS.px) > 0.001) {
    params.set('px', state.px.toFixed(4));
  }
  if (state.py !== undefined && Math.abs(state.py - DEFAULTS.py) > 0.001) {
    params.set('py', state.py.toFixed(4));
  }

  // 3D volume state — only encode non-default values
  if (state.renderMode !== undefined && state.renderMode !== DEFAULTS.renderMode) {
    params.set('rm', String(state.renderMode));
  }
  if (state.cop !== undefined && state.cop !== DEFAULTS.cop) {
    params.set('cop', state.cop.toFixed(2));
  }
  if (state.cinv) {
    params.set('cinv', '1');
  }
  if (state.cx0 !== undefined && state.cx0 !== DEFAULTS.cx0) {
    params.set('cx0', state.cx0.toFixed(2));
  }
  if (state.cx1 !== undefined && state.cx1 !== DEFAULTS.cx1) {
    params.set('cx1', state.cx1.toFixed(2));
  }
  if (state.cy0 !== undefined && state.cy0 !== DEFAULTS.cy0) {
    params.set('cy0', state.cy0.toFixed(2));
  }
  if (state.cy1 !== undefined && state.cy1 !== DEFAULTS.cy1) {
    params.set('cy1', state.cy1.toFixed(2));
  }
  if (state.cz0 !== undefined && state.cz0 !== DEFAULTS.cz0) {
    params.set('cz0', state.cz0.toFixed(2));
  }
  if (state.cz1 !== undefined && state.cz1 !== DEFAULTS.cz1) {
    params.set('cz1', state.cz1.toFixed(2));
  }

  const str = params.toString();
  return str ? '#' + str : '#';
}

/**
 * Decode a URL hash string into a state object.
 * Missing values are filled with defaults.
 *
 * @param {string} hash - e.g., "#url=http://...&z=25&zoom=2.5"
 * @returns {object}
 */
export function decodeState(hash) {
  const result = {
    url: DEFAULTS.url,
    z: DEFAULTS.z,
    zoom: DEFAULTS.zoom,
    gain: DEFAULTS.gain,
    axis: DEFAULTS.axis,
    rGain: DEFAULTS.rGain,
    gGain: DEFAULTS.gGain,
    bGain: DEFAULTS.bGain,
    black: DEFAULTS.black,
    white: DEFAULTS.white,
    rBlack: DEFAULTS.rBlack,
    rWhite: DEFAULTS.rWhite,
    gBlack: DEFAULTS.gBlack,
    gWhite: DEFAULTS.gWhite,
    bBlack: DEFAULTS.bBlack,
    bWhite: DEFAULTS.bWhite,
    // Pan center defaults
    px: DEFAULTS.px,
    py: DEFAULTS.py,
    // 3D volume state defaults
    renderMode: DEFAULTS.renderMode,
    cop: DEFAULTS.cop,
    cinv: DEFAULTS.cinv,
    cx0: DEFAULTS.cx0, cx1: DEFAULTS.cx1,
    cy0: DEFAULTS.cy0, cy1: DEFAULTS.cy1,
    cz0: DEFAULTS.cz0, cz1: DEFAULTS.cz1,
  };

  if (!hash || hash === '#') return result;

  const cleaned = hash.replace(/^#/, '');
  if (!cleaned) return result;

  const params = new URLSearchParams(cleaned);

  if (params.has('url')) {
    result.url = params.get('url');
  }

  if (params.has('z')) {
    const v = parseInt(params.get('z'), 10);
    if (!isNaN(v)) result.z = v;
  }

  if (params.has('zoom')) {
    const v = parseFloat(params.get('zoom'));
    if (!isNaN(v) && isFinite(v) && v > 0) result.zoom = v;
  }

  // Backward compat: contrast= is removed, log warning and ignore
  if (params.has('contrast')) {
    console.warn('Ignoring legacy contrast= parameter. Use bk=/wt= (black/white) instead.');
  }

  if (params.has('gain')) {
    const v = parseFloat(params.get('gain'));
    if (!isNaN(v) && isFinite(v) && v > 0) result.gain = Math.max(0.01, Math.min(10.0, v));
  }

  // Backward compat: old URLs with brightness= (additive, -128..128)
  // Silently ignore -- gain defaults to 1.0 which is safe
  if (params.has('brightness') && !params.has('gain')) {
    console.warn('Ignoring legacy brightness= parameter. Use gain= instead.');
  }

  if (params.has('axis')) {
    const v = params.get('axis');
    if (['xy', 'xz', 'yz'].includes(v)) result.axis = v;
  }

  ['rg', 'gg', 'bg'].forEach((key, i) => {
    if (params.has(key)) {
      const v = parseFloat(params.get(key));
      if (!isNaN(v) && isFinite(v) && v > 0) {
        const field = ['rGain', 'gGain', 'bGain'][i];
        result[field] = Math.max(0.01, Math.min(10.0, v));
      }
    }
  });

  // Backward compat: old URLs with rb=/gb=/bb= (additive, -128..128)
  // Silently ignore -- per-channel gains default to 1.0 which is safe
  ['rb', 'gb', 'bb'].forEach(key => {
    if (params.has(key)) {
      console.warn(`Ignoring legacy ${key}= parameter. Use rg=/gg=/bg= instead.`);
    }
  });

  // Black/white params
  function parseIntClamped(key, min, max, def) {
    if (params.has(key)) {
      const v = parseInt(params.get(key), 10);
      if (!isNaN(v)) return Math.max(min, Math.min(max, v));
    }
    return def;
  }

  result.black  = parseIntClamped('bk',  0, 254, DEFAULTS.black);
  result.white  = parseIntClamped('wt',  1, 255, DEFAULTS.white);
  result.rBlack = parseIntClamped('rbk', 0, 254, DEFAULTS.rBlack);
  result.rWhite = parseIntClamped('rwt', 1, 255, DEFAULTS.rWhite);
  result.gBlack = parseIntClamped('gbk', 0, 254, DEFAULTS.gBlack);
  result.gWhite = parseIntClamped('gwt', 1, 255, DEFAULTS.gWhite);
  result.bBlack = parseIntClamped('bbk', 0, 254, DEFAULTS.bBlack);
  result.bWhite = parseIntClamped('bwt', 1, 255, DEFAULTS.bWhite);

  // Pan center
  if (params.has('px')) {
    const v = parseFloat(params.get('px'));
    if (isFinite(v)) result.px = v;
  }
  if (params.has('py')) {
    const v = parseFloat(params.get('py'));
    if (isFinite(v)) result.py = v;
  }

  // 3D volume state
  if (params.has('rm')) {
    const rm = parseInt(params.get('rm'), 10);
    if (rm >= 0 && rm <= 2) result.renderMode = rm;
  }
  if (params.has('cop')) {
    const cop = parseFloat(params.get('cop'));
    if (isFinite(cop)) result.cop = Math.max(0, Math.min(1, cop));
  }
  if (params.get('cinv') === '1') result.cinv = 1;

  // Clip bounds: cx0/cx1/cy0/cy1/cz0/cz1 — clamp to [0,1], enforce min < max
  function parseClip(key, def) {
    if (params.has(key)) {
      const v = parseFloat(params.get(key));
      if (isFinite(v)) return Math.max(0, Math.min(1, v));
    }
    return def;
  }
  result.cx0 = parseClip('cx0', DEFAULTS.cx0);
  result.cx1 = parseClip('cx1', DEFAULTS.cx1);
  result.cy0 = parseClip('cy0', DEFAULTS.cy0);
  result.cy1 = parseClip('cy1', DEFAULTS.cy1);
  result.cz0 = parseClip('cz0', DEFAULTS.cz0);
  result.cz1 = parseClip('cz1', DEFAULTS.cz1);

  // Enforce min < max for clip pairs (swap if inverted)
  if (result.cx0 >= result.cx1) { const t = result.cx0; result.cx0 = result.cx1; result.cx1 = t; }
  if (result.cy0 >= result.cy1) { const t = result.cy0; result.cy0 = result.cy1; result.cy1 = t; }
  if (result.cz0 >= result.cz1) { const t = result.cz0; result.cz0 = result.cz1; result.cz1 = t; }

  return result;
}

/**
 * Initialize state synchronization between viewer and URL hash.
 * Debounces writes to URL (500ms). Restores state on load.
 * Listens for hashchange (browser back/forward).
 *
 * @param {object} viewer - OpenSeadragon viewer instance.
 * @param {object} tsRef - { current: TileSource } ref object.
 * @param {object} options - { dataUrl, getAxis, getMaxZ, onAxisChange }
 */
export function initStateSync(viewer, tsRef, options = {}) {
  let syncTimer = null;

  function syncToHash() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      const tsState = tsRef.current.getState();
      const zoom = viewer.viewport ? viewer.viewport.getZoom() : 1;
      const center = viewer.viewport ? viewer.viewport.getCenter() : null;
      const state = {
        url: options.dataUrl || '',
        z: tsState.zSlice,
        zoom: Math.round(zoom * 100) / 100,
        px: center ? Math.round(center.x * 10000) / 10000 : DEFAULTS.px,
        py: center ? Math.round(center.y * 10000) / 10000 : DEFAULTS.py,
        gain: tsState.gain,
        axis: options.getAxis ? options.getAxis() : 'xy',
        rGain: tsState.rGain,
        gGain: tsState.gGain,
        bGain: tsState.bGain,
        black: tsState.black,
        white: tsState.white,
        rBlack: tsState.rBlack,
        rWhite: tsState.rWhite,
        gBlack: tsState.gBlack,
        gWhite: tsState.gWhite,
        bBlack: tsState.bBlack,
        bWhite: tsState.bWhite,
      };
      // Merge 3D volume state if panel is open
      if (options.getVolumePanel) {
        const panel = options.getVolumePanel();
        if (panel?.isOpen() && panel.getVolumeState) {
          Object.assign(state, panel.getVolumeState());
        }
      }
      const hash = encodeState(state);
      history.replaceState(null, '', hash);
    }, 500);
  }

  // Listen for viewer zoom changes
  if (viewer.addHandler) {
    viewer.addHandler('zoom', syncToHash);
    viewer.addHandler('pan', syncToHash);
  }

  // Listen for hashchange (back/forward navigation)
  if (typeof window !== 'undefined') {
    window.addEventListener('hashchange', () => {
      const newState = decodeState(window.location.hash);

      // Axis changed? Delegate to switchAxis, then apply URL-decoded state.
      const currentAxis = options.getAxis ? options.getAxis() : 'xy';
      if (newState.axis !== currentAxis) {
        if (options.onAxisChange) options.onAxisChange(newState.axis, { targetZoom: newState.zoom });
        // After axis switch, apply decoded z/gain/black/white from the hash.
        // switchAxis() already set axis + reset tileSource from OLD live state.
        // We must override with the URL-encoded values so back/forward is lossless.
        const maxZ = options.getMaxZ ? options.getMaxZ() : options.maxZ;
        if (newState.z !== undefined) {
          const clampedZ = clampZ(newState.z, maxZ);
          tsRef.current.setZ(clampedZ);
          const cs = options.controlSetters;
          if (cs?.setZ) cs.setZ(clampedZ);
          if (options.onCubeUpdate) options.onCubeUpdate(clampedZ);
        }
        if (newState.gain !== undefined) {
          tsRef.current.setGain(newState.gain);
          const cs = options.controlSetters;
          if (cs?.setGain) cs.setGain(newState.gain);
        }
        if (newState.black !== undefined) tsRef.current.setBlack(newState.black);
        if (newState.white !== undefined) tsRef.current.setWhite(newState.white);
        [0, 1, 2].forEach(ch => {
          const bField = ['rBlack', 'gBlack', 'bBlack'][ch];
          const wField = ['rWhite', 'gWhite', 'bWhite'][ch];
          if (newState[bField] !== undefined) tsRef.current.setChannelBlack(ch, newState[bField]);
          if (newState[wField] !== undefined) tsRef.current.setChannelWhite(ch, newState[wField]);
        });
        // Force tile refresh after state application
        if (viewer.world && viewer.world.getItemAt(0)) {
          viewer.world.getItemAt(0).reset();
        }
        // Restore 3D volume state if panel exists (axis-change branch)
        if (options.getVolumePanel) {
          const panel = options.getVolumePanel();
          if (panel?.setVolumeState) {
            panel.setVolumeState(newState);
          }
        }
        return;
      }

      // Same axis: update state on tsRef.current
      const maxZ = options.getMaxZ ? options.getMaxZ() : options.maxZ;
      if (newState.z !== undefined) {
        const clampedZ = clampZ(newState.z, maxZ);
        tsRef.current.setZ(clampedZ);
        newState.z = clampedZ;
      }

      if (newState.gain !== undefined) tsRef.current.setGain(newState.gain);
      [0, 1, 2].forEach(ch => {
        const field = ['rGain', 'gGain', 'bGain'][ch];
        if (newState[field] !== undefined) tsRef.current.setChannelGain(ch, newState[field]);
      });

      // Black/white
      if (newState.black !== undefined) tsRef.current.setBlack(newState.black);
      if (newState.white !== undefined) tsRef.current.setWhite(newState.white);
      [0, 1, 2].forEach(ch => {
        const bField = ['rBlack', 'gBlack', 'bBlack'][ch];
        const wField = ['rWhite', 'gWhite', 'bWhite'][ch];
        if (newState[bField] !== undefined) tsRef.current.setChannelBlack(ch, newState[bField]);
        if (newState[wField] !== undefined) tsRef.current.setChannelWhite(ch, newState[wField]);
      });

      if (viewer.viewport && newState.zoom !== undefined) {
        viewer.viewport.zoomTo(newState.zoom);
      }

      // Restore pan position
      if (viewer.viewport?.panTo && newState.px !== undefined && newState.py !== undefined) {
        viewer.viewport.panTo({ x: newState.px, y: newState.py }, true);
      }

      // Update DOM controls to match restored state
      const cs = options.controlSetters;
      if (cs) {
        if (newState.z !== undefined) {
          cs.setZ(newState.z);
          if (options.onCubeUpdate) options.onCubeUpdate(newState.z);
        }
        if (newState.gain !== undefined) cs.setGain(newState.gain);
        if (cs.setChannelGain) {
          [0, 1, 2].forEach(ch => {
            const field = ['rGain', 'gGain', 'bGain'][ch];
            if (newState[field] !== undefined) cs.setChannelGain(ch, newState[field]);
          });
        }
        if (cs.setBlack && newState.black !== undefined) cs.setBlack(newState.black);
        if (cs.setWhite && newState.white !== undefined) cs.setWhite(newState.white);
        if (cs.setChannelBlack && cs.setChannelWhite) {
          [0, 1, 2].forEach(ch => {
            const bField = ['rBlack', 'gBlack', 'bBlack'][ch];
            const wField = ['rWhite', 'gWhite', 'bWhite'][ch];
            if (newState[bField] !== undefined) cs.setChannelBlack(ch, newState[bField]);
            if (newState[wField] !== undefined) cs.setChannelWhite(ch, newState[wField]);
          });
        }
      }

      // Force tile refresh
      if (viewer.world && viewer.world.getItemAt(0)) {
        viewer.world.getItemAt(0).reset();
      }

      // Restore 3D volume state if panel exists
      if (options.getVolumePanel) {
        const panel = options.getVolumePanel();
        if (panel?.setVolumeState) {
          panel.setVolumeState(newState);
        }
      }
    });
  }

  return { syncToHash };
}
