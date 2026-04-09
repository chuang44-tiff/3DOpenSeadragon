/**
 * screen-capture.js — Save Current View as PNG with scale bar overlay.
 *
 * Works in both OME-Zarr, DZI, and 3D MIP modes.
 * - 2D mode: captures the OSD canvas, composites the scale bar text/line on top.
 * - 3D mode (body.mode-3d): captures #volume-canvas; no scale bar composited.
 *   Filename: viewer_3d_mip.png or viewer_3d_solid.png based on render-mode dropdown.
 * (M8.5 R1: 3D mode support added 2026-04-02)
 */

/**
 * Initialize screen capture on the screenshot button.
 *
 * @param {object} viewer - OpenSeadragon viewer instance
 * @param {function} getState - Returns { axis, slice, prefix } for filename
 */
export function initScreenCapture(viewer, getState) {
  const btn = document.getElementById('screenshot-btn');
  if (!btn) return;

  btn.addEventListener('click', () => {
    const is3D = document.body.classList.contains('mode-3d');

    let sourceCanvas;
    if (is3D) {
      sourceCanvas = document.getElementById('volume-canvas');
    } else {
      sourceCanvas = viewer.drawer.canvas;
    }
    if (!sourceCanvas) return;

    const out = document.createElement('canvas');
    out.width = sourceCanvas.width;
    out.height = sourceCanvas.height;
    const ctx = out.getContext('2d');
    ctx.drawImage(sourceCanvas, 0, 0);

    // Composite scale bar if present (2D only — 3D has no scale bar)
    if (!is3D) {
      const barLine = document.getElementById('scale-bar-line');
      const barLabel = document.getElementById('scale-bar-label');
      if (barLine && barLabel) {
        const barW = parseInt(barLine.style.width) || 120;
        const x = 20, y = out.height - 40;
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(x - 4, y - 4, barW + 12, 28);
        ctx.fillStyle = '#fff';
        ctx.fillRect(x, y, barW, 3);
        ctx.font = '12px monospace';
        ctx.fillText(barLabel.textContent, x, y + 18);
      }
    }

    // Download with mode-aware filename
    const state = getState();
    let defaultName;
    if (is3D) {
      const renderMode = document.getElementById('render-mode')?.value || 'solid';
      defaultName = `viewer_3d_${renderMode}.png`;
    } else {
      const padded = String(state.slice).padStart(4, '0');
      defaultName = `viewer_${state.axis}_${state.prefix}${padded}.png`;
    }
    out.toBlob(blob => {
      if (!blob) {
        console.warn('Screenshot failed: toBlob returned null');
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = defaultName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }, 'image/png');
  });
}
