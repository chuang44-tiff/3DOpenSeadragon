/**
 * orientation-cube.js — Canvas 2D Orientation Cube
 *
 * Renders a transparent wireframe box matching the dataset's true physical
 * proportions with a red semi-transparent slice plane showing the current
 * slice position. Updates on Z-slider change and axis switch.
 *
 * Interface:
 *   createOrientationCube(container, metadata) → { update(axis, sliceIndex, maxSlice), destroy() }
 *
 * Pure functions (exported for testing):
 *   computeBoxDimensions(metadata) → { nx, ny, nz }
 *   projectIsometric(x, y, z, cx, cy, scale) → { sx, sy }
 *   computeSlicePlane(axis, fraction, nx, ny, nz) → [[x,y,z], [x,y,z], [x,y,z], [x,y,z]]
 *   applyTrackballRotation(cx, cy, cz, rotMat) → [rx, ry, rz]
 */

const CANVAS_SIZE = 100;   // logical CSS pixels
const CANVAS_INTERNAL = 200; // actual canvas pixels (2x for Retina)

// ── Pure: compute box dimensions ──────────────────────────────────────────────

/**
 * Compute normalized box dimensions from metadata.
 * Uses voxelSize × fullShape to get true physical extents.
 * Normalizes so longest axis = 1.0 (no clamping — thin sticks stay thin sticks).
 *
 * @param {object} metadata - OME-Zarr metadata with fullShape and voxelSize
 * @returns {{ nx: number, ny: number, nz: number }}
 */
export function computeBoxDimensions(metadata) {
  const shape = metadata?.fullShape;
  const vs = metadata?.voxelSize;

  // fullShape is [T, C, Z, Y, X]
  const sZ = Array.isArray(shape) && shape.length >= 5 ? shape[2] : 1;
  const sY = Array.isArray(shape) && shape.length >= 5 ? shape[3] : 1;
  const sX = Array.isArray(shape) && shape.length >= 5 ? shape[4] : 1;

  // voxelSize is [T, C, Z, Y, X] physical size per voxel
  const vZ = Array.isArray(vs) && vs.length >= 5 && isFinite(vs[2]) && vs[2] > 0 ? vs[2] : 1;
  const vY = Array.isArray(vs) && vs.length >= 5 && isFinite(vs[3]) && vs[3] > 0 ? vs[3] : 1;
  const vX = Array.isArray(vs) && vs.length >= 5 && isFinite(vs[4]) && vs[4] > 0 ? vs[4] : 1;

  const physX = Math.max(sX * vX, 1e-9);
  const physY = Math.max(sY * vY, 1e-9);
  const physZ = Math.max(sZ * vZ, 1e-9);

  const maxDim = Math.max(physX, physY, physZ);
  return {
    nx: physX / maxDim,
    ny: physY / maxDim,
    nz: physZ / maxDim,
  };
}

// ── Pure: isometric projection ────────────────────────────────────────────────

/**
 * Project a 3D point (in normalized box space [0..nx, 0..ny, 0..nz])
 * to screen coordinates using isometric projection.
 *
 * Convention: X axis goes right, Y axis goes into screen, Z axis goes up.
 *
 * @param {number} x - box X coordinate [0..1]
 * @param {number} y - box Y coordinate [0..1]
 * @param {number} z - box Z coordinate [0..1]
 * @param {number} cx - screen center X
 * @param {number} cy - screen center Y
 * @param {number} scale - pixels per unit
 * @returns {{ sx: number, sy: number }}
 */
export function projectIsometric(x, y, z, cx, cy, scale) {
  const cos30 = Math.cos(Math.PI / 6);  // ≈ 0.866
  const sin30 = Math.sin(Math.PI / 6);  // = 0.5
  const sx = cx + (x - y) * cos30 * scale;
  const sy = cy - z * scale + (x + y) * sin30 * scale * 0.5;
  return { sx, sy };
}

// ── Pure: compute slice plane corners ─────────────────────────────────────────

/**
 * Compute the 4 corners of the red slice plane in box space.
 *
 * @param {string} axis - 'xy' | 'xz' | 'yz'
 * @param {number} fraction - plane position [0..1], clamped
 * @param {number} nx - normalized X extent
 * @param {number} ny - normalized Y extent
 * @param {number} nz - normalized Z extent
 * @returns {Array<[number, number, number]>} 4 corners [x, y, z]
 */
export function computeSlicePlane(axis, fraction, nx, ny, nz) {
  const f = Math.max(0, Math.min(1, fraction));  // clamp to [0, 1]

  if (axis === 'xy') {
    // Horizontal plane at z = f * nz
    const z = f * nz;
    return [
      [0,  0,  z],
      [nx, 0,  z],
      [nx, ny, z],
      [0,  ny, z],
    ];
  } else if (axis === 'xz') {
    // Front-back plane at y = f * ny
    const y = f * ny;
    return [
      [0,  y, 0 ],
      [nx, y, 0 ],
      [nx, y, nz],
      [0,  y, nz],
    ];
  } else {
    // Left-right plane at x = f * nx  (yz)
    const x = f * nx;
    return [
      [x, 0,  0 ],
      [x, ny, 0 ],
      [x, ny, nz],
      [x, 0,  nz],
    ];
  }
}

// ── Pure: apply trackball rotation with basis swap ───────────────────────────

/**
 * Apply a GL-space rotation matrix to a cube-space point with basis swap.
 *
 * Cube convention: X-right, Y-into-screen, Z-up.
 * GL convention:   X-right, Y-up, Z-out-of-screen.
 *
 * Basis change: B * cubePoint → glPoint, then rotate, then B^T → cubePoint.
 *
 * @param {number} cx - cube X
 * @param {number} cy - cube Y
 * @param {number} cz - cube Z
 * @param {Float32Array|Array} rotMat - column-major mat4 (upper-left 3x3 used)
 * @returns {[number, number, number]} rotated cube-space [x, y, z]
 */
export function applyTrackballRotation(cx, cy, cz, rotMat) {
  // Basis swap: cube (X-right, Y-into-screen, Z-up) → GL (X-right, Y-up, Z-out)
  // B * cubePoint: glX = cx, glY = cz, glZ = -cy
  const gx = cx;
  const gy = cz;
  const gz = -cy;

  // Apply GL rotation (column-major mat4, upper-left 3x3)
  const m = rotMat;
  const rx = m[0]*gx + m[4]*gy + m[8]*gz;
  const ry = m[1]*gx + m[5]*gy + m[9]*gz;
  const rz = m[2]*gx + m[6]*gy + m[10]*gz;

  // Inverse basis swap: GL → cube: cubeX = glX, cubeY = -glZ, cubeZ = glY
  return [rx, -rz, ry];
}

// ── Internal: compute scale factor that fits box in canvas ────────────────────

function computeScaleFactor(nx, ny, nz, canvasPx) {
  const cos30 = Math.cos(Math.PI / 6);
  const sin30 = Math.sin(Math.PI / 6);
  // Isometric bounding box size in screen units (per unit of scale):
  const bboxW = (nx + ny) * cos30;
  const bboxH = nz + (nx + ny) * sin30 * 0.5;
  const bboxMax = Math.max(bboxW, bboxH, 1e-9);
  return (canvasPx * 0.78) / bboxMax;
}

// ── Internal: draw the cube ───────────────────────────────────────────────────

// TODO: Face draw order is fixed (no painter's algorithm). For large rotations,
// "back" faces may appear in front. Acceptable at current alpha levels (0.04-0.10).
// Proper depth sorting is a polish item.

function drawCubeOnCtx(ctx, W, H, nx, ny, nz, axis, fraction, rotMat) {
  ctx.clearRect(0, 0, W, H);

  // Rotation-invariant scale when rotMat is active (prevents clipping)
  const canvasPx = Math.min(W, H);
  const diag = Math.sqrt(nx*nx + ny*ny + nz*nz);
  const scale = rotMat ? (canvasPx * 0.65) / diag : computeScaleFactor(nx, ny, nz, canvasPx);

  // Compute the centroid offset to center the cube
  const cx0 = 0, cy0 = 0;
  const corners = [
    [0, 0, 0], [nx, 0, 0], [0, ny, 0], [nx, ny, 0],
    [0, 0, nz], [nx, 0, nz], [0, ny, nz], [nx, ny, nz],
  ];

  // Convenience: project + offset (with optional pre-rotation)
  // offX/offY will be set after bounding-box pass
  let offX = 0, offY = 0;
  const P = (x, y, z) => {
    let rx = x, ry = y, rz = z;
    if (rotMat) {
      [rx, ry, rz] = applyTrackballRotation(x - nx/2, y - ny/2, z - nz/2, rotMat);
      rx += nx/2; ry += ny/2; rz += nz/2;
    }
    const { sx, sy } = projectIsometric(rx, ry, rz, cx0, cy0, scale);
    return [sx + offX, sy + offY];
  };

  // Bounding-box centering: project all 8 corners through P to compute offsets
  let minSX = Infinity, maxSX = -Infinity;
  let minSY = Infinity, maxSY = -Infinity;
  for (const [x, y, z] of corners) {
    const [sx, sy] = P(x, y, z);
    if (sx < minSX) minSX = sx;
    if (sx > maxSX) maxSX = sx;
    if (sy < minSY) minSY = sy;
    if (sy > maxSY) maxSY = sy;
  }
  offX = (W - (maxSX - minSX)) / 2 - minSX;
  offY = (H - (maxSY - minSY)) / 2 - minSY;

  // ── 6 faces (barely tinted for depth) ────────────────────────────────────
  const faces = [
    { pts: [P(0,0,0), P(nx,0,0), P(nx,ny,0), P(0,ny,0)],  alpha: 0.06 }, // bottom
    { pts: [P(0,0,nz),P(nx,0,nz),P(nx,ny,nz),P(0,ny,nz)], alpha: 0.10 }, // top
    { pts: [P(0,0,0), P(nx,0,0), P(nx,0,nz), P(0,0,nz)],  alpha: 0.08 }, // front y=0
    { pts: [P(0,ny,0),P(nx,ny,0),P(nx,ny,nz),P(0,ny,nz)], alpha: 0.04 }, // back y=ny
    { pts: [P(0,0,0), P(0,ny,0), P(0,ny,nz), P(0,0,nz)],  alpha: 0.04 }, // left x=0
    { pts: [P(nx,0,0),P(nx,ny,0),P(nx,ny,nz),P(nx,0,nz)], alpha: 0.08 }, // right x=nx
  ];
  for (const f of faces) {
    ctx.beginPath();
    ctx.moveTo(...f.pts[0]);
    for (let i = 1; i < f.pts.length; i++) ctx.lineTo(...f.pts[i]);
    ctx.closePath();
    ctx.fillStyle = `rgba(150,150,160,${f.alpha})`;
    ctx.fill();
  }

  // ── Red slice plane ───────────────────────────────────────────────────────
  const planeCornersBox = computeSlicePlane(axis, fraction, nx, ny, nz);
  const planePts = planeCornersBox.map(([x, y, z]) => P(x, y, z));
  ctx.beginPath();
  ctx.moveTo(...planePts[0]);
  for (let i = 1; i < planePts.length; i++) ctx.lineTo(...planePts[i]);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,50,50,0.35)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,80,80,0.85)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // ── Wireframe edges ───────────────────────────────────────────────────────
  const edges = [
    // bottom face (back/dim)
    { a: P(0,0,0),   b: P(nx,0,0),   front: false },
    { a: P(nx,0,0),  b: P(nx,ny,0),  front: false },
    { a: P(nx,ny,0), b: P(0,ny,0),   front: false },
    { a: P(0,ny,0),  b: P(0,0,0),    front: false },
    // top face (front/bright)
    { a: P(0,0,nz),  b: P(nx,0,nz),  front: true },
    { a: P(nx,0,nz), b: P(nx,ny,nz), front: true },
    { a: P(nx,ny,nz),b: P(0,ny,nz),  front: true },
    { a: P(0,ny,nz), b: P(0,0,nz),   front: true },
    // verticals
    { a: P(0,0,0),   b: P(0,0,nz),   front: true  },
    { a: P(nx,0,0),  b: P(nx,0,nz),  front: true  },
    { a: P(nx,ny,0), b: P(nx,ny,nz), front: false },
    { a: P(0,ny,0),  b: P(0,ny,nz),  front: false },
  ];
  for (const e of edges) {
    ctx.beginPath();
    ctx.moveTo(...e.a);
    ctx.lineTo(...e.b);
    ctx.strokeStyle = e.front ? 'rgba(200,200,200,0.55)' : 'rgba(140,140,140,0.3)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
  }

  // ── Axis labels ───────────────────────────────────────────────────────────
  ctx.font = `${Math.round(9 * (W / CANVAS_SIZE))}px monospace`;
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const [xEndPx, xEndPy] = P(nx * 1.18, 0, 0);
  const [yEndPx, yEndPy] = P(0, ny * 1.15, 0);
  const [zEndPx, zEndPy] = P(0, 0, nz * 1.18);
  ctx.fillText('X', xEndPx, xEndPy);
  ctx.fillText('Y', yEndPx, yEndPy);
  ctx.fillText('Z', zEndPx, zEndPy);
}

// ── Public factory ────────────────────────────────────────────────────────────

/**
 * Create an orientation cube widget inside the given container element.
 *
 * @param {HTMLElement} container - Parent element (typically #viewer div)
 * @param {object} metadata - OME-Zarr metadata with fullShape and voxelSize
 * @returns {{ update(axis, sliceIndex, maxSlice): void, destroy(): void }}
 */
export function createOrientationCube(container, metadata) {
  // Wrapper div for positioning
  const wrapper = document.createElement('div');
  wrapper.id = 'orientation-cube';
  wrapper.style.cssText = [
    'position:absolute',
    'top:12px',
    'right:12px',
    'z-index:100',
    'pointer-events:none',
    'border-radius:6px',
    `width:${CANVAS_SIZE}px`,
    `height:${CANVAS_SIZE}px`,
    'background:rgba(0,0,0,0.6)',
    // Hide on mobile (< 768px) — CSS media queries don't work on inline styles,
    // but display:block is the default; updateVisibility() checks window.innerWidth.
    'display:block',
  ].join(';');

  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 2;
  const internalSize = CANVAS_SIZE * dpr;

  const canvas = document.createElement('canvas');
  canvas.width = internalSize;
  canvas.height = internalSize;
  canvas.style.width = `${CANVAS_SIZE}px`;
  canvas.style.height = `${CANVAS_SIZE}px`;
  canvas.style.borderRadius = '6px';
  canvas.style.display = 'block';

  wrapper.appendChild(canvas);
  container.appendChild(wrapper);

  // Hide at < 768px (checked at update time)
  function updateVisibility() {
    if (typeof window !== 'undefined') {
      wrapper.style.display = window.innerWidth < 768 ? 'none' : 'block';
    }
  }
  updateVisibility();
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', updateVisibility);
  }

  const dims = computeBoxDimensions(metadata);

  // Cached state for redraw() and trackball sync
  let _rotMat = null;        // Float32Array(16) from trackball, or null
  let _lastAxis = 'xy';      // cached from last update() call
  let _lastSlice = 0;
  let _lastMaxSlice = 0;

  function _draw() {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const fraction = (_lastMaxSlice > 0)
      ? Math.max(0, Math.min(_lastSlice / Math.max(_lastMaxSlice - 1, 1), 1))
      : 0;
    drawCubeOnCtx(ctx, internalSize, internalSize, dims.nx, dims.ny, dims.nz,
      _lastAxis || 'xy', fraction, _rotMat);
  }

  function update(axis, sliceIndex, maxSlice) {
    _lastAxis = axis || 'xy';
    _lastSlice = sliceIndex || 0;
    _lastMaxSlice = maxSlice || 0;
    _draw();
  }

  function setRotation(mat) {
    if (!mat || mat.length < 16) { _rotMat = null; return; }
    for (let i = 0; i < 16; i++) {
      if (!Number.isFinite(mat[i])) return;  // NaN guard — keep previous
    }
    _rotMat = mat;
  }

  function clearRotation() {
    _rotMat = null;
  }

  function redraw() {
    _draw();
  }

  function destroy() {
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', updateVisibility);
    }
    wrapper.remove();
  }

  return { update, destroy, setRotation, clearRotation, redraw };
}
