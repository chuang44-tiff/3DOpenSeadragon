"""Z-slice co-registration via phase correlation. Zero external deps beyond numpy."""
import logging
from pathlib import Path

import dask
import dask.array as da
import numpy as np
import tifffile

from .convert import ScanResult, _pil_read
from ._constants import TIFF_EXTENSIONS

logger = logging.getLogger(__name__)

_MAX_CORR_DIM = 1024


def _downsample_for_fft(img: np.ndarray) -> tuple[np.ndarray, int]:
    """Iterative 2x area-average until both dims <= _MAX_CORR_DIM.

    Returns (downsampled, total_factor) where total_factor is 1, 2, 4, 8, etc.
    If already <= _MAX_CORR_DIM, returns (img, 1).
    """
    factor = 1
    out = img
    while out.shape[0] > _MAX_CORR_DIM or out.shape[1] > _MAX_CORR_DIM:
        H, W = out.shape
        h2 = H - H % 2
        w2 = W - W % 2
        out = out[:h2, :w2].reshape(h2 // 2, 2, w2 // 2, 2).mean(axis=(1, 3))
        factor *= 2
    return out, factor


def rgb_to_luminance(image: np.ndarray) -> np.ndarray:
    """Convert image to grayscale via BT.601: L = 0.299*R + 0.587*G + 0.114*B.

    - (H, W) input: cast to float64, return unchanged.
    - (H, W, 3) interleaved: weighted sum -> (H, W) float64.
    - (3, H, W) planar: weighted sum -> (H, W) float64.
    """
    if image.ndim == 2:
        return image.astype(np.float64)
    if image.ndim == 3 and image.shape[2] == 3:
        # Interleaved (H, W, 3)
        return (0.299 * image[:, :, 0] + 0.587 * image[:, :, 1] + 0.114 * image[:, :, 2]).astype(np.float64)
    if image.ndim == 3 and image.shape[0] == 3:
        # Planar (3, H, W)
        return (0.299 * image[0] + 0.587 * image[1] + 0.114 * image[2]).astype(np.float64)
    raise ValueError(f"Unsupported image shape for luminance conversion: {image.shape}")


def _fft_shift(ref: np.ndarray, mov: np.ndarray) -> tuple[int, int]:
    """Core FFT cross-power spectrum, returns integer (dy, dx) shift.

    Both ref and mov must be float64, same shape.
    Returns the raw peak (NO negation).
    """
    F_ref = np.fft.fft2(ref)
    F_mov = np.fft.fft2(mov)

    # Cross-power spectrum: F_mov * conj(F_ref)
    cross = F_mov * np.conj(F_ref)
    denom = np.abs(cross)
    denom = np.where(denom < 1e-15, 1.0, denom)  # div-by-zero guard
    cross /= denom

    corr = np.fft.ifft2(cross).real
    peak = np.unravel_index(np.argmax(corr), corr.shape)

    dy, dx = int(peak[0]), int(peak[1])
    H, W = corr.shape
    if dy > H // 2:
        dy -= H
    if dx > W // 2:
        dx -= W

    return (dy, dx)


def _refine_shift(
    ref_f: np.ndarray, mov_f: np.ndarray,
    coarse_dy: int, coarse_dx: int, factor: int,
) -> tuple[int, int]:
    """Crop a window around the coarse estimate at FULL resolution, run _fft_shift.

    Strategy: extract corresponding regions from ref and mov that are aligned
    by the coarse shift, then run _fft_shift to find the residual.
    Returns refined (dy, dx) = coarse + residual.

    ROI selection is polarity-independent: uses median + std deviation to find
    signal regardless of whether features are bright-on-dark or dark-on-bright.
    """
    H, W = ref_f.shape
    # Window half-width: large enough to capture feature edges for correlation.
    # Must be at least 4*factor to resolve sub-factor residuals, but also needs
    # to be large enough to include feature boundaries, not just uniform interiors.
    hw = max(32, 4 * factor, min(H, W) // 4)
    hw = min(hw, _MAX_CORR_DIM // 2)

    # Find center of mass of signal in ref image (polarity-independent).
    # Uses median + std to detect features regardless of bright-on-dark or
    # dark-on-bright polarity (brightfield vs fluorescence).
    median_val = np.median(ref_f)
    std_val = np.std(ref_f)
    if std_val < 1e-10:
        cy, cx = H // 2, W // 2
    else:
        mask = np.abs(ref_f - median_val) > std_val
        if np.any(mask):
            ys, xs = np.where(mask)
            cy, cx = int(np.mean(ys)), int(np.mean(xs))
        else:
            cy, cx = H // 2, W // 2

    # Ref crop bounds (centered at cy, cx)
    ry0, ry1 = cy - hw, cy + hw
    rx0, rx1 = cx - hw, cx + hw

    # Mov crop bounds (shifted by coarse estimate — this is where the same
    # content appears in the moving image)
    my0, my1 = cy + coarse_dy - hw, cy + coarse_dy + hw
    mx0, mx1 = cx + coarse_dx - hw, cx + coarse_dx + hw

    # Trim both crops symmetrically so they stay within image bounds
    # and remain the same size
    if ry0 < 0:
        trim = -ry0
        ry0 += trim
        my0 += trim
    if my0 < 0:
        trim = -my0
        ry0 += trim
        my0 += trim
    if ry1 > H:
        trim = ry1 - H
        ry1 -= trim
        my1 -= trim
    if my1 > H:
        trim = my1 - H
        ry1 -= trim
        my1 -= trim
    if rx0 < 0:
        trim = -rx0
        rx0 += trim
        mx0 += trim
    if mx0 < 0:
        trim = -mx0
        rx0 += trim
        mx0 += trim
    if rx1 > W:
        trim = rx1 - W
        rx1 -= trim
        mx1 -= trim
    if mx1 > W:
        trim = mx1 - W
        rx1 -= trim
        mx1 -= trim

    crop_h = ry1 - ry0
    crop_w = rx1 - rx0

    if crop_h < 8 or crop_w < 8:
        logger.warning(
            "Refinement crop too small (%dx%d), falling back to coarse shift (%d, %d)",
            crop_h, crop_w, coarse_dy, coarse_dx,
        )
        return (coarse_dy, coarse_dx)

    ref_crop = ref_f[ry0:ry1, rx0:rx1]
    mov_crop = mov_f[my0:my1, mx0:mx1]

    residual_dy, residual_dx = _fft_shift(ref_crop, mov_crop)

    return (coarse_dy + residual_dy, coarse_dx + residual_dx)


def phase_correlate(ref: np.ndarray, moving: np.ndarray) -> tuple[int, int]:
    """Compute integer-pixel (dy, dx) shift via two-stage FFT cross-power spectrum.

    Stage 1: Downsample both images, run _fft_shift, scale result by factor.
    Stage 2 (if factor > 1): Refine at full resolution around the coarse estimate.
    Returns the raw peak (NO negation). See spec Section 3 for algorithm.
    """
    ref_f = ref.astype(np.float64)
    mov_f = moving.astype(np.float64)

    ref_down, factor_r = _downsample_for_fft(ref_f)
    mov_down, factor_m = _downsample_for_fft(mov_f)
    factor = max(factor_r, factor_m)

    # Stage 1: coarse shift on downsampled images
    coarse_dy, coarse_dx = _fft_shift(ref_down, mov_down)
    coarse_dy *= factor
    coarse_dx *= factor

    if factor == 1:
        # No refinement needed — already at full resolution
        return (coarse_dy, coarse_dx)

    # Stage 2: refine at full resolution
    return _refine_shift(ref_f, mov_f, coarse_dy, coarse_dx, factor)


def compute_pairwise_shifts(slices: list[np.ndarray]) -> list[tuple[int, int]]:
    """Given N pre-loaded 2D slices, return N-1 pairwise shifts.

    shifts[i] = phase_correlate(slices[i], slices[i+1]).
    """
    shifts = []
    for i in range(len(slices) - 1):
        shifts.append(phase_correlate(slices[i], slices[i + 1]))
    return shifts


def anchor_to_middle(pairwise_shifts: list[tuple[int, int]]) -> tuple[list[tuple[int, int]], int]:
    """Convert N-1 pairwise shifts to N cumulative shifts anchored to the middle slice.

    Returns (cumulative_shifts, anchor_index).
    """
    n = len(pairwise_shifts) + 1
    anchor = n // 2
    raw = [(0, 0)]
    for dy, dx in pairwise_shifts:
        py, px = raw[-1]
        raw.append((py + dy, px + dx))
    ay, ax = raw[anchor]
    cumulative = [(ry - ay, rx - ax) for ry, rx in raw]
    return cumulative, anchor


def apply_shift_slice(image: np.ndarray, dy: int, dx: int, fill: int = 0) -> np.ndarray:
    """Shift a 2D (H, W) or interleaved (H, W, 3) array by integer pixels.

    Direct array slicing. Vacated border filled with `fill` (default 0 = black).
    Same shape/dtype as input.
    """
    out = np.full_like(image, fill)
    H, W = image.shape[0], image.shape[1]

    src_y0, src_y1 = max(0, -dy), min(H, H - dy)
    src_x0, src_x1 = max(0, -dx), min(W, W - dx)
    dst_y0, dst_y1 = max(0, dy), min(H, H + dy)
    dst_x0, dst_x1 = max(0, dx), min(W, W + dx)

    if src_y1 > src_y0 and src_x1 > src_x0:
        out[dst_y0:dst_y1, dst_x0:dst_x1] = image[src_y0:src_y1, src_x0:src_x1]
    return out


def register_stack(scan: ScanResult, data: da.Array, max_shift: int = 50) -> tuple[da.Array, dict]:
    """Orchestrator: compute shifts, build registered lazy dask array.

    Returns (registered_dask_array, metadata_dict).
    Peak memory = 2 slices as float64. NEVER materializes full stack.
    """
    n_z = scan.n_slices
    h, w = scan.shape_yx

    nyquist_y = h // 2
    nyquist_x = w // 2
    effective_max_shift_y = min(max_shift, nyquist_y)
    effective_max_shift_x = min(max_shift, nyquist_x)
    if effective_max_shift_y < max_shift or effective_max_shift_x < max_shift:
        logger.warning(
            "max_shift=%d exceeds Nyquist limit (Y=%d, X=%d) for %dx%d images; "
            "effective max_shift clamped to Y=%d, X=%d",
            max_shift, nyquist_y, nyquist_x, h, w,
            effective_max_shift_y, effective_max_shift_x,
        )
    # Backward-compat: effective_max_shift = min of per-axis values
    effective_max_shift = min(effective_max_shift_y, effective_max_shift_x)

    # Step 1: Stream pairwise shift computation (2 slices in RAM at a time)
    pairwise = []
    clamped = []

    if n_z <= 1:
        # Single slice: no registration needed
        cumulative = [(0, 0)]
        anchor = 0
    else:
        # Load first slice for pairwise comparison
        # data shape is [T=1, C, Z, Y, X]
        if scan.n_channels == 3:
            # For RGB, extract all channels and convert to luminance
            # data[0, :, z, :, :] gives (C, H, W)
            prev = rgb_to_luminance(data[0, :, 0, :, :].compute())
        else:
            prev = rgb_to_luminance(data[0, 0, 0, :, :].compute())

        for z in range(1, n_z):
            if scan.n_channels == 3:
                curr = rgb_to_luminance(data[0, :, z, :, :].compute())
            else:
                curr = rgb_to_luminance(data[0, 0, z, :, :].compute())

            dy, dx = phase_correlate(prev, curr)
            if abs(dy) > effective_max_shift_y or abs(dx) > effective_max_shift_x:
                logger.warning(
                    "Slice %d→%d: shift (%d,%d) exceeds max_shift=%d, clamped to (0,0)",
                    z - 1, z, dy, dx, effective_max_shift,
                )
                pairwise.append((0, 0))
                clamped.append(z - 1)
            else:
                pairwise.append((dy, dx))
            prev = curr  # prev goes out of scope → only 2 slices in RAM

        # Step 2: Anchor to middle
        cumulative, anchor = anchor_to_middle(pairwise)

    # Step 3: Build registered dask array via da.from_delayed per-slice
    # Negate cumulative shifts: cum[z] is the position of slice z relative to
    # the anchor; to bring slice z TO the anchor, apply the opposite shift.
    if scan.layout == 'interleaved_rgb':
        # Build per-channel delayed arrays, then stack
        channels = []
        for ch in range(3):
            ch_slices = []
            for z in range(n_z):
                dy, dx = cumulative[z]
                delayed = _delayed_read_shift_channel(
                    scan.image_paths[z], ch, -dy, -dx, scan.layout,
                )
                ch_slices.append(
                    da.from_delayed(delayed, shape=(h, w), dtype=scan.dtype)
                )
            ch_stack = da.stack(ch_slices, axis=0)  # (Z, H, W)
            channels.append(ch_stack)
        stack = da.stack(channels, axis=0)  # (3, Z, H, W)
        stack_5d = stack[np.newaxis, :, :, :, :]  # (1, 3, Z, H, W)

    elif scan.layout == 'planar_rgb':
        slices = []
        for z in range(n_z):
            dy, dx = cumulative[z]
            delayed = _delayed_read_shift_planar(
                scan.image_paths[z], -dy, -dx,
            )
            slices.append(
                da.from_delayed(delayed, shape=(3, h, w), dtype=scan.dtype)
            )
        stack = da.stack(slices, axis=0)           # (Z, 3, H, W)
        stack = da.moveaxis(stack, 0, 1)           # (3, Z, H, W)
        stack_5d = stack[np.newaxis, :, :, :, :]   # (1, 3, Z, H, W)

    else:  # grayscale
        slices = []
        for z in range(n_z):
            dy, dx = cumulative[z]
            delayed = _delayed_read_shift(
                scan.image_paths[z], -dy, -dx,
            )
            slices.append(
                da.from_delayed(delayed, shape=(h, w), dtype=scan.dtype)
            )
        stack_3d = da.stack(slices, axis=0)
        stack_5d = stack_3d[np.newaxis, np.newaxis, :, :, :]

    logger.info(
        "Registered 5D dask array: shape=%s anchor=%d",
        stack_5d.shape, anchor,
    )

    # Step 5: Build metadata dict
    metadata = {
        "version": 1,
        "anchor_index": anchor,
        "max_shift": max_shift,
        "effective_max_shift": effective_max_shift,
        "effective_max_shift_y": effective_max_shift_y,
        "effective_max_shift_x": effective_max_shift_x,
        "pairwise_shifts": [list(s) for s in pairwise],
        "cumulative_shifts": [list(s) for s in cumulative],
        "clamped_indices": clamped,
    }

    return stack_5d, metadata


# --- Delayed read helpers (mirrors convert.py build_dask_array pattern) ---

def _delayed_read_shift(path: Path, dy: int, dx: int):
    """Delayed: read grayscale image, apply shift."""
    @dask.delayed
    def read(p, shift_dy, shift_dx):
        if p.suffix.lower() in TIFF_EXTENSIONS:
            arr = tifffile.imread(str(p))
        else:
            arr = _pil_read(p)
        return apply_shift_slice(arr, shift_dy, shift_dx)

    return read(path, dy, dx)


def _delayed_read_shift_channel(path: Path, channel: int, dy: int, dx: int, layout: str):
    """Delayed: read one RGB channel from interleaved image, apply shift."""
    @dask.delayed
    def read(p, ch, shift_dy, shift_dx):
        if p.suffix.lower() in TIFF_EXTENSIONS:
            arr = tifffile.imread(str(p))
        else:
            arr = _pil_read(p)
        # arr is (H, W, 3) for interleaved
        plane = arr[:, :, ch]
        return apply_shift_slice(plane, shift_dy, shift_dx)

    return read(path, channel, dy, dx)


def _delayed_read_shift_planar(path: Path, dy: int, dx: int):
    """Delayed: read planar RGB image, apply shift per channel."""
    @dask.delayed
    def read(p, shift_dy, shift_dx):
        if p.suffix.lower() in TIFF_EXTENSIONS:
            arr = tifffile.imread(str(p))
        else:
            arr = _pil_read(p)
        # arr is (3, H, W) for planar
        out = np.empty_like(arr)
        for ch in range(3):
            out[ch] = apply_shift_slice(arr[ch], shift_dy, shift_dx)
        return out

    return read(path, dy, dx)
