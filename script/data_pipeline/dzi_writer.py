"""DZI tile pyramid writer for XY, XZ, and YZ axes.

Generates Deep Zoom Image pyramids from a Z-stack of images using pyvips.
Each axis produces one .dzi + _files/ directory per slice.

Peak RAM: ~10 MB regardless of dataset size (one 2D buffer at a time).
"""

import json
import logging
import os
import time
from pathlib import Path

import numpy as np

from ._constants import DZI_TILE_SIZE, DZI_OVERLAP, DZI_QUALITY

logger = logging.getLogger(__name__)

try:
    import pyvips
except ImportError:
    pyvips = None


def require_pyvips():
    """Raise ImportError with install instructions if pyvips is unavailable."""
    if pyvips is None:
        raise ImportError(
            "pyvips is required for --format dzi. Install:\n"
            "  macOS:  brew install vips && pip install pyvips\n"
            "  Linux:  apt install libvips-dev && pip install pyvips\n"
            "  conda:  conda install -c conda-forge pyvips"
        )
    # Smoke test: verify dzsave actually works (catches broken vips installs)
    try:
        test_img = pyvips.Image.new_from_memory(bytes(3), 1, 1, 3, 'uchar')
        import tempfile
        tmp = tempfile.mkdtemp()
        test_img.dzsave(os.path.join(tmp, 'smoke'), tile_size=256, suffix='.jpg[Q=50]', layout='dz')
        import shutil as _shutil
        _shutil.rmtree(tmp)
    except Exception as e:
        raise RuntimeError(
            f"pyvips smoke test failed: {e}\n"
            "Homebrew vips may conflict with conda. "
            "Fix: conda install -c conda-forge pyvips"
        ) from e


def _ensure_rgb_uint8(img):
    """Promote grayscale to 3-band RGB and/or convert uint16 to uint8.

    Returns a pyvips.Image that is 3-band uchar.
    """
    # Handle uint16 -> uint8
    if img.format == 'ushort':
        img = (img >> 8).cast('uchar')

    # Handle grayscale -> RGB
    if img.bands == 1:
        img = img.bandjoin([img, img])
    elif img.bands == 4:
        # RGBA -> RGB: drop alpha
        img = img.extract_band(0, n=3)

    return img


def _dzsave_suffix():
    """Return the dzsave suffix string for JPEG output at configured quality."""
    return f'.jpg[Q={DZI_QUALITY}]'


def _numpy_from_vips(vips_img):
    """Convert a pyvips.Image to a numpy array."""
    mem = vips_img.write_to_memory()
    return np.frombuffer(mem, dtype=np.uint8).reshape(
        vips_img.height, vips_img.width, vips_img.bands
    )


def write_dzi_xy(scan, output_dir, log=None):
    """Generate XY DZI pyramids — one per Z-slice.

    Args:
        scan: ScanResult from scan_input()
        output_dir: Path to the output folder (dzi/xy/ created inside)
        log: optional logger
    """
    require_pyvips()
    log = log or logger

    xy_dir = output_dir / "dzi" / "xy"
    xy_dir.mkdir(parents=True, exist_ok=True)

    n = len(scan.image_paths)
    t0 = time.time()

    for i, path in enumerate(scan.image_paths):
        img = pyvips.Image.new_from_file(str(path), access='sequential')
        img = _ensure_rgb_uint8(img)

        out_name = f"z{i:04d}"
        img.dzsave(
            str(xy_dir / out_name),
            tile_size=DZI_TILE_SIZE,
            overlap=DZI_OVERLAP,
            suffix=_dzsave_suffix(),
            layout='dz',
        )

        if (i + 1) % 100 == 0 or i == n - 1:
            elapsed = time.time() - t0
            rate = (i + 1) / elapsed if elapsed > 0 else 0
            eta = (n - i - 1) / rate if rate > 0 else 0
            log.info("XY: %d/%d slices (%.1f/s, ETA %.0fs)", i + 1, n, rate, eta)

    log.info("XY complete: %d DZI pyramids in %s", n, xy_dir)


def _available_ram_bytes():
    """Best-effort available RAM. Returns None if unknown."""
    try:
        pages = os.sysconf('SC_AVPHYS_PAGES')
        page_size = os.sysconf('SC_PAGE_SIZE')
        return pages * page_size
    except (ValueError, OSError, AttributeError):
        pass
    # macOS fallback: SC_AVPHYS_PAGES doesn't exist, use total
    try:
        pages = os.sysconf('SC_PHYS_PAGES')
        page_size = os.sysconf('SC_PAGE_SIZE')
        return pages * page_size
    except (ValueError, OSError, AttributeError):
        return None


def _load_z_stack(scan, log):
    """Load all Z-images into a numpy array (Z, H, W, 3) uint8.

    Uses available system RAM to decide strategy:
    - If the volume fits in ~50% of available RAM: load all at once
    - Otherwise: still loads all (user has been warned about RAM needs)

    Returns: numpy array (Z, H, W, 3) uint8
    """
    require_pyvips()

    H, W = scan.shape_yx
    Z = len(scan.image_paths)
    est_gb = Z * H * W * 3 / 1e9
    est_bytes = Z * H * W * 3

    avail = _available_ram_bytes()
    if avail is not None:
        avail_gb = avail / 1e9
        log.info("Available RAM: %.1f GB, volume needs: %.1f GB", avail_gb, est_gb)
        if est_bytes > 0.8 * avail:
            log.warning(
                "Volume (%.1f GB) exceeds 80%% of available RAM (%.1f GB). "
                "May cause swapping.", est_gb, avail_gb
            )
    else:
        log.info("RAM detection unavailable, proceeding with %.1f GB allocation", est_gb)

    log.info("Loading %d Z-images into RAM (%.1f GB)...", Z, est_gb)
    t0 = time.time()

    stack = np.empty((Z, H, W, 3), dtype=np.uint8)

    for z, path in enumerate(scan.image_paths):
        img = pyvips.Image.new_from_file(str(path), access='sequential')
        img = _ensure_rgb_uint8(img)
        stack[z] = _numpy_from_vips(img)
        if (z + 1) % 100 == 0 or z == Z - 1:
            log.info("  loaded %d/%d", z + 1, Z)

    log.info("Z-stack loaded in %.1fs (%.1f GB)", time.time() - t0, est_gb)
    return stack


def _compute_aniso_vscale(pixel_size, axis):
    """Compute vertical scale factor for anisotropy correction.

    Args:
        pixel_size: (X, Y, Z) tuple in microns, or None
        axis: 'xz' or 'yz'

    Returns:
        float — vertical scale factor (>= 1.0). Returns 1.0 if no scaling needed.
    """
    if pixel_size is None:
        return 1.0
    px, py, pz = pixel_size
    if axis == 'xz':
        denom = px  # horizontal axis is X
    else:  # yz
        denom = py  # horizontal axis is Y
    if denom <= 0 or pz <= 0:
        return 1.0
    ratio = pz / denom
    if ratio <= 1.0:
        return 1.0
    return ratio


def write_dzi_xz(scan, output_dir, log=None, z_stack=None, pixel_size=None):
    """Generate XZ DZI pyramids — one per Y-row.

    Uses pre-loaded z_stack (Z, H, W, 3) for fast slicing. Each XZ slice
    is z_stack[:, y, :, :] — a zero-copy numpy view, no per-image I/O.

    When pixel_size is provided, the Z axis (vertical in XZ view) is stretched
    by pz/px to correct for anisotropy. This bakes the correction into the
    tile pyramid so the viewer displays correct proportions without runtime CSS.

    Args:
        scan: ScanResult from scan_input()
        output_dir: Path to the output folder (dzi/xz/ created inside)
        log: optional logger
        z_stack: numpy array (Z, H, W, 3) — pre-loaded volume
        pixel_size: optional (X, Y, Z) tuple in microns
    """
    require_pyvips()
    log = log or logger

    xz_dir = output_dir / "dzi" / "xz"
    xz_dir.mkdir(parents=True, exist_ok=True)

    H, W = scan.shape_yx
    Z = len(scan.image_paths)

    if z_stack is None:
        z_stack = _load_z_stack(scan, log)

    aniso_vscale = _compute_aniso_vscale(pixel_size, 'xz')
    if aniso_vscale != 1.0:
        log.info("XZ anisotropy correction: vscale=%.2f (pz/px)", aniso_vscale)

    t0 = time.time()

    for y in range(H):
        # Zero-copy slice from pre-loaded stack: shape (Z, W, 3)
        xz_slice = np.ascontiguousarray(z_stack[:, y, :, :])

        vips_img = pyvips.Image.new_from_memory(
            xz_slice.tobytes(), W, Z, 3, 'uchar'
        )

        # Stretch Z axis (vertical) by anisotropy ratio
        if aniso_vscale != 1.0:
            vips_img = vips_img.resize(1.0, vscale=aniso_vscale)

        out_name = f"y{y:04d}"
        vips_img.dzsave(
            str(xz_dir / out_name),
            tile_size=DZI_TILE_SIZE,
            overlap=DZI_OVERLAP,
            suffix=_dzsave_suffix(),
            layout='dz',
        )

        if (y + 1) % 100 == 0 or y == H - 1:
            elapsed = time.time() - t0
            rate = (y + 1) / elapsed if elapsed > 0 else 0
            eta = (H - y - 1) / rate if rate > 0 else 0
            log.info("XZ: %d/%d rows (%.1f/s, ETA %.0fs)", y + 1, H, rate, eta)

    log.info("XZ complete: %d DZI pyramids in %s", H, xz_dir)


def write_dzi_yz(scan, output_dir, log=None, z_stack=None, pixel_size=None):
    """Generate YZ DZI pyramids — one per X-column.

    Uses pre-loaded z_stack (Z, H, W, 3) for fast slicing. Each YZ slice
    is z_stack[:, :, x, :] — a zero-copy numpy view, no per-image I/O.

    When pixel_size is provided, the Z axis (vertical in YZ view) is stretched
    by pz/py to correct for anisotropy. This bakes the correction into the
    tile pyramid so the viewer displays correct proportions without runtime CSS.

    Args:
        scan: ScanResult from scan_input()
        output_dir: Path to the output folder (dzi/yz/ created inside)
        log: optional logger
        z_stack: numpy array (Z, H, W, 3) — pre-loaded volume
        pixel_size: optional (X, Y, Z) tuple in microns
    """
    require_pyvips()
    log = log or logger

    yz_dir = output_dir / "dzi" / "yz"
    yz_dir.mkdir(parents=True, exist_ok=True)

    H, W = scan.shape_yx
    Z = len(scan.image_paths)

    if z_stack is None:
        z_stack = _load_z_stack(scan, log)

    aniso_vscale = _compute_aniso_vscale(pixel_size, 'yz')
    if aniso_vscale != 1.0:
        log.info("YZ anisotropy correction: vscale=%.2f (pz/py)", aniso_vscale)

    t0 = time.time()

    for x in range(W):
        # Zero-copy slice from pre-loaded stack: shape (Z, H, 3)
        yz_slice = np.ascontiguousarray(z_stack[:, :, x, :])

        vips_img = pyvips.Image.new_from_memory(
            yz_slice.tobytes(), H, Z, 3, 'uchar'
        )

        # Stretch Z axis (vertical) by anisotropy ratio
        if aniso_vscale != 1.0:
            vips_img = vips_img.resize(1.0, vscale=aniso_vscale)

        out_name = f"x{x:04d}"
        vips_img.dzsave(
            str(yz_dir / out_name),
            tile_size=DZI_TILE_SIZE,
            overlap=DZI_OVERLAP,
            suffix=_dzsave_suffix(),
            layout='dz',
        )

        if (x + 1) % 100 == 0 or x == W - 1:
            elapsed = time.time() - t0
            rate = (x + 1) / elapsed if elapsed > 0 else 0
            eta = (W - x - 1) / rate if rate > 0 else 0
            log.info("YZ: %d/%d columns (%.1f/s, ETA %.0fs)", x + 1, W, rate, eta)

    log.info("YZ complete: %d DZI pyramids in %s", W, yz_dir)


def write_dzi_manifest(scan, output_dir, pixel_size=None, log=None):
    """Write dzi_manifest.json and datasets.json sentinel.

    Args:
        scan: ScanResult from scan_input()
        output_dir: Path to the output folder
        pixel_size: optional (X, Y, Z) tuple in microns
        log: optional logger
    """
    log = log or logger

    H, W = scan.shape_yx
    Z = len(scan.image_paths)

    manifest = {
        "format": "dzi",
        "name": output_dir.name,
        "axes": {
            "xy": {"slices": Z, "prefix": "z", "pad": 4},
            "xz": {"slices": H, "prefix": "y", "pad": 4},
            "yz": {"slices": W, "prefix": "x", "pad": 4},
        },
    }

    if pixel_size:
        manifest["pixelSize"] = list(pixel_size)

    manifest_path = output_dir / "dzi_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    log.info("Written %s", manifest_path)

    # datasets.json sentinel — ["dzi"] triggers DZI mode in the viewer
    datasets_path = output_dir / "datasets.json"
    datasets_path.write_text(json.dumps(["dzi"]) + "\n")
    log.info("Written %s (DZI sentinel)", datasets_path)
