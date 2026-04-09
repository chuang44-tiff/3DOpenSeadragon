/**
 * trackball.js — Turntable rotation for 3D volume interaction
 *
 * Azimuth/elevation model (SolidWorks-style):
 *   Horizontal drag → Y-axis spin (azimuth, unlimited)
 *   Vertical drag   → X-axis tilt (elevation, unlimited — can see bottom)
 * NaN guards on all public methods.
 *
 * Exports: createTrackball
 */

import { quat, mat4 } from 'gl-matrix';

// ── Constants ──
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 10.0;
const ZOOM_SENSITIVITY = 0.001;
const PAN_CLAMP = 3.0;
const MAX_ELEV = 89 * Math.PI / 180;

// ── Helper: check all values are finite ──
function allFinite(...vals) {
  for (const v of vals) {
    if (!Number.isFinite(v)) return false;
  }
  return true;
}

// ── Trackball factory ──

/**
 * Create a trackball controller.
 *
 * @param {number} width  - viewport width in pixels
 * @param {number} height - viewport height in pixels
 * @returns {Trackball}
 */
export function createTrackball(width, height) {
  let w = width;
  let h = height;
  let destroyed = false;

  // Accumulated orientation (quaternion built from azimuth/elevation)
  let orientation = quat.create();  // identity
  // Turntable angles
  let azimuth = 0;          // Y-axis spin (radians, unlimited)
  let elevation = 0;        // X-axis tilt (radians, unlimited)
  let snapAzimuth = 0;      // captured on beginRotate
  let snapElevation = 0;    // captured on beginRotate
  // Drag state
  let dragging = false;
  let dragStart = null;       // [px, py]

  // Zoom
  let zoom = 1.0;

  // Pan
  let pan = [0, 0];          // [panX, panY] in NDC-ish units
  let panning = false;
  let panStart = null;        // [px, py]
  let snapPan = null;         // pan snapshot at drag start
  let snapZoom = null;        // zoom snapshot at pan start (for zoom-relative panning)

  const tb = {
    // ── Rotation ──

    /**
     * Begin a rotation drag.
     * @param {number} px - pixel X
     * @param {number} py - pixel Y
     */
    beginRotate(px, py) {
      if (destroyed) return;
      if (dragging) return;
      if (!allFinite(px, py)) return;
      dragging = true;
      dragStart = [px, py];
      snapAzimuth = azimuth;
      snapElevation = elevation;
    },

    /**
     * Update rotation during drag.
     * @param {number} px - pixel X
     * @param {number} py - pixel Y
     */
    rotate(px, py) {
      if (destroyed || !dragging) return;
      if (!allFinite(px, py)) return;

      const radius = Math.max(Math.min(w, h) / 2, 1);
      const sensitivity = 1.0 / radius;

      const dx = px - dragStart[0];
      const dy = py - dragStart[1];

      azimuth = snapAzimuth + dx * sensitivity;
      elevation = snapElevation - dy * sensitivity;

      // Build orientation: Y rotation (azimuth) then X rotation (elevation)
      const qY = quat.setAxisAngle(quat.create(), [0, 1, 0], azimuth);
      const qX = quat.setAxisAngle(quat.create(), [1, 0, 0], elevation);
      quat.multiply(orientation, qY, qX);
      quat.normalize(orientation, orientation);
    },

    /**
     * End a rotation drag.
     */
    endRotate() {
      if (destroyed) return;
      dragging = false;
      dragStart = null;
    },

    // ── Zoom ──

    /**
     * Apply zoom from scroll delta.
     * @param {number} delta - scroll wheel delta (positive = zoom out)
     */
    zoom(delta) {
      if (destroyed) return;
      if (!allFinite(delta)) return;
      const factor = Math.max(1.0 - delta * ZOOM_SENSITIVITY, 0.01);
      zoom *= factor;
      zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
    },

    /**
     * Get current zoom level.
     * @returns {number}
     */
    getZoom() {
      return zoom;
    },

    // ── Pan ──

    /**
     * Begin a pan drag.
     * @param {number} px - pixel X
     * @param {number} py - pixel Y
     */
    beginPan(px, py) {
      if (destroyed) return;
      if (panning) return;
      if (!allFinite(px, py)) return;
      panning = true;
      panStart = [px, py];
      snapPan = [pan[0], pan[1]];
      snapZoom = zoom;
    },

    /**
     * Update pan during drag.
     * @param {number} px - pixel X
     * @param {number} py - pixel Y
     */
    pan(px, py) {
      if (destroyed || !panning) return;
      if (!allFinite(px, py)) return;

      const radius = Math.max(Math.min(w, h) / 2, 1);
      // Zoom-relative: smaller zoom = larger pan steps
      const zoomFactor = 1.0 / Math.max(snapZoom, MIN_ZOOM);
      const dx = (px - panStart[0]) / radius * zoomFactor;
      const dy = (panStart[1] - py) / radius * zoomFactor;  // flip Y

      pan[0] = snapPan[0] + dx;
      pan[1] = snapPan[1] + dy;

      // Clamp
      pan[0] = Math.max(-PAN_CLAMP, Math.min(PAN_CLAMP, pan[0]));
      pan[1] = Math.max(-PAN_CLAMP, Math.min(PAN_CLAMP, pan[1]));
    },

    /**
     * End a pan drag.
     */
    endPan() {
      if (destroyed) return;
      panning = false;
      panStart = null;
      snapPan = null;
      snapZoom = null;
    },

    /**
     * Get current pan offset.
     * @returns {number[]} [panX, panY]
     */
    getPan() {
      return [pan[0], pan[1]];
    },

    // ── Matrix output ──

    /**
     * Get the rotation as a 4x4 matrix (from current quaternion).
     * @returns {Float32Array} 4x4 column-major matrix
     */
    getRotationMatrix() {
      const m = mat4.create();
      mat4.fromQuat(m, orientation);
      return m;
    },

    /**
     * Get the current orientation quaternion.
     * @returns {Float32Array} [x,y,z,w]
     */
    getOrientation() {
      return quat.clone(orientation);
    },

    // ── Control ──

    /**
     * Reset orientation, zoom, and pan to defaults. Ends any active drag.
     */
    reset() {
      if (destroyed) return;
      orientation = quat.create();
      azimuth = 0;
      elevation = 0;
      snapAzimuth = 0;
      snapElevation = 0;
      zoom = 1.0;
      pan = [0, 0];
      // End any active drags
      dragging = false;
      dragStart = null;
      panning = false;
      panStart = null;
      snapPan = null;
      snapZoom = null;
    },

    /**
     * Set orientation from a quaternion.
     * Note: azimuth/elevation are not reverse-extracted — subsequent
     * rotate() calls will overwrite orientation from angles.
     * @param {Float32Array|number[]} q - [x,y,z,w]
     */
    setOrientation(q) {
      if (destroyed) return;
      if (!q || q.length < 4) return;
      if (!allFinite(q[0], q[1], q[2], q[3])) return;
      quat.copy(orientation, q);
      quat.normalize(orientation, orientation);
      // Extract azimuth/elevation from quaternion so subsequent drags
      // are relative to this orientation (best-effort Euler extraction)
      const m = mat4.create();
      mat4.fromQuat(m, orientation);
      // For Ry*Rx composition: extract best-effort Euler angles
      azimuth = Math.atan2(-m[8], m[0]);
      elevation = Math.asin(Math.max(-1, Math.min(1, m[6])));
    },

    /**
     * Get current azimuth angle in radians.
     * @returns {number}
     */
    getAzimuth() {
      return azimuth;
    },

    /**
     * Get current elevation angle in radians.
     * @returns {number}
     */
    getElevation() {
      return elevation;
    },

    /**
     * Update viewport size.
     * @param {number} newW
     * @param {number} newH
     */
    resize(newW, newH) {
      if (destroyed) return;
      if (!allFinite(newW, newH)) return;
      w = newW;
      h = newH;
    },

    /**
     * Destroy the trackball. All subsequent calls become no-ops.
     */
    destroy() {
      destroyed = true;
    },
  };

  return tb;
}
