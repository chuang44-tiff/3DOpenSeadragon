/**
 * scale-bar.js — Physical Scale Bar Overlay
 *
 * Reads voxel size from metadata and renders a scale bar that
 * updates with zoom level. Positioned bottom-left of viewer.
 *
 * Exports: createScaleBar, pickNiceNumber, isUncalibrated
 */

/**
 * Detect whether voxelSize represents an uncalibrated dataset.
 * Returns true when voxelSize is null, non-array, too short, or all spatial
 * values (indices 2=Z, 3=Y, 4=X) are exactly 1.0 (ome-zarr default).
 *
 * @param {any} voxelSize - The voxelSize array from metadata (5 elements: t,c,z,y,x).
 * @returns {boolean}
 */
export function isUncalibrated(voxelSize) {
  if (!voxelSize || !Array.isArray(voxelSize) || voxelSize.length < 5) return true;
  const [, , z, y, x] = voxelSize;
  return z === 1.0 && y === 1.0 && x === 1.0;
}

/** Round numbers for scale bar labels (in micrometers). */
const NICE_NUMBERS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];

/**
 * Pick a "nice" round number close to the target value.
 * Returns the largest nice number <= target.
 *
 * @param {number} target - Target value in micrometers.
 * @returns {number} A nice round number.
 */
export function pickNiceNumber(target) {
  if (target <= 0 || !isFinite(target)) return NICE_NUMBERS[0];

  // Find the largest nice number <= target
  let best = NICE_NUMBERS[0];
  for (const n of NICE_NUMBERS) {
    if (n <= target) {
      best = n;
    } else {
      break;
    }
  }
  return best;
}

/**
 * Format a micrometer value as a human-readable string.
 *
 * @param {number} um - Value in micrometers.
 * @returns {string} Formatted string like "100 um" or "1.5 mm".
 */
function formatLabel(um) {
  if (um >= 1000) {
    return `${um / 1000} mm`;
  }
  return `${um} \u00B5m`;
}

/**
 * Create a scale bar overlay and attach it to the viewer element.
 * Updates automatically on zoom changes.
 *
 * @param {object} metadata - From loadMetadata(). Must include voxelSize.
 * @param {HTMLElement} viewerElement - The viewer container DOM element.
 * @param {object} [viewer] - Optional OSD viewer for zoom events.
 * @param {string} [initialAxis='xy'] - Initial view axis.
 * @returns {{ update: Function, setAxis: Function, element: HTMLElement }}
 */
export function createScaleBar(metadata, viewerElement, viewer, initialAxis = 'xy') {
  let currentAxis = initialAxis;

  function getPixelSizeForAxis(axis) {
    if (!metadata.voxelSize || !Array.isArray(metadata.voxelSize)) return 1.0;
    const vs = metadata.voxelSize;
    if (axis === 'yz') return vs[3] ?? 1.0;  // horizontal = Y dimension
    return vs[4] ?? vs[vs.length - 1] ?? 1.0; // horizontal = X (xy and xz)
  }

  let pixelSizeUm = getPixelSizeForAxis(currentAxis);

  const targetBarWidthPx = 120;

  // Create DOM elements
  const container = document.createElement('div');
  container.id = 'scale-bar';
  container.style.cssText = `
    position: absolute;
    bottom: 10px;
    left: 10px;
    background: rgba(0, 0, 0, 0.6);
    padding: 4px 8px;
    border-radius: 3px;
    color: #fff;
    font-family: monospace;
    font-size: 12px;
    pointer-events: none;
    z-index: 1000;
  `;

  const barLine = document.createElement('div');
  barLine.id = 'scale-bar-line';
  barLine.style.cssText = `
    height: 3px;
    background: #fff;
    margin-bottom: 2px;
  `;

  const barLabel = document.createElement('span');
  barLabel.id = 'scale-bar-label';
  barLabel.textContent = '';

  container.appendChild(barLine);
  container.appendChild(barLabel);

  // Append to viewer element
  if (viewerElement) {
    viewerElement.style.position = viewerElement.style.position || 'relative';
    viewerElement.appendChild(container);
  }

  /**
   * Update the scale bar based on current zoom level.
   * @param {number} zoom - OSD zoom level (1 = fit viewport).
   * @param {number} [viewportWidthPx] - Viewport width in pixels.
   */
  function update(zoom, viewportWidthPx) {
    if (!zoom || zoom <= 0) zoom = 1;
    const vpWidth = viewportWidthPx || (viewerElement ? viewerElement.clientWidth : 800);

    // Show "uncalibrated" when voxel size is not physically meaningful
    if (isUncalibrated(metadata.voxelSize)) {
      barLine.style.width = `${targetBarWidthPx}px`;
      barLabel.textContent = 'uncalibrated';
      return;
    }

    // At zoom=1, the full image fits in the viewport.
    // The full image is levels[0].shape[4] pixels wide (X dimension).
    const shapeIdx = (currentAxis === 'yz') ? 3 : 4;  // YZ horizontal = Y (idx 3), else X (idx 4)
    const fullResW = metadata.levels ? metadata.levels[0].shape[shapeIdx] : metadata.fullShape ? metadata.fullShape[shapeIdx] : 1024;

    // Physical width of one screen pixel at current zoom
    const physicalPerScreenPx = (fullResW * pixelSizeUm) / (vpWidth * zoom);

    // Physical width of the target bar
    const targetPhysical = physicalPerScreenPx * targetBarWidthPx;

    // Pick a nice number
    const niceValue = pickNiceNumber(targetPhysical);

    // Compute actual bar width in screen pixels
    const barWidthPx = niceValue / physicalPerScreenPx;

    barLine.style.width = `${Math.round(barWidthPx)}px`;
    barLabel.textContent = formatLabel(niceValue);
  }

  /**
   * Switch the scale bar to a different axis.
   * Updates pixel size and recalculates.
   */
  function setAxis(axis) {
    currentAxis = axis;
    pixelSizeUm = getPixelSizeForAxis(axis);
    const zoom = viewer?.viewport ? viewer.viewport.getZoom() : 1;
    update(zoom);
  }

  // Initial update
  update(1);

  // Listen for zoom changes if viewer provided
  if (viewer && viewer.addHandler) {
    viewer.addHandler('zoom', (event) => {
      update(event.zoom);
    });
    viewer.addHandler('open', () => {
      const zoom = viewer.viewport ? viewer.viewport.getZoom() : 1;
      update(zoom);
    });
  }

  return { update, setAxis, element: container };
}
