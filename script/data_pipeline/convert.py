"""Core pipeline logic. All domain functions live here."""
from dataclasses import dataclass
from pathlib import Path
from typing import Optional
import json
import logging
import re

import dask.array as da
import numpy as np
import tifffile
import zarr
from ome_zarr.writer import write_image
from PIL import Image as PILImage

PILImage.MAX_IMAGE_PIXELS = 256_000_000  # 256 MP — handles large microscopy, blocks bombs

from ._constants import (
    FORMAT, CHUNK_SIZE, COMPRESSOR, DEFAULT_CHANNEL_COLORS,
    SUPPORTED_IMAGE_EXTENSIONS, TIFF_EXTENSIONS, make_compressor,
)

logger = logging.getLogger(__name__)

ZARR_MAJOR = int(zarr.__version__.split(".")[0])


class PipelineError(Exception):
    pass


class ScanError(PipelineError):
    pass


class ValidationError(PipelineError):
    pass


@dataclass
class ScanResult:
    """Result of scanning an input directory."""

    image_paths: list[Path]  # sorted image file paths
    shape_yx: tuple[int, int]  # (height, width) of each slice
    dtype: np.dtype  # numpy dtype
    n_slices: int  # number of Z slices
    n_channels: int
    layout: str  # 'grayscale' | 'interleaved_rgb' | 'planar_rgb'


def _pil_read(path: Path) -> np.ndarray:
    """Read a JPG/PNG via Pillow with 16-bit PNG defense."""
    img = PILImage.open(path)
    if img.mode == "I":
        # PIL mode "I" is signed 32-bit int; cast to uint16 for 16-bit PNG
        return np.asarray(img).astype(np.uint16)
    return np.asarray(img)


def _validate_rgb_dtype(dtype, path: Path):
    """Reject non-uint8 RGB data with actionable error messages."""
    if dtype == np.uint8:
        return
    if dtype == np.uint16:
        raise ScanError(
            f"uint16 RGB not supported in {path.name}. "
            f"Divide by 256 and cast to uint8."
        )
    if np.issubdtype(dtype, np.floating):
        raise ScanError(
            f"Float RGB ({dtype}) not supported in {path.name}. "
            f"Multiply by 255 and cast to uint8."
        )
    raise ScanError(f"Unsupported RGB dtype {dtype} in {path.name}.")


def _detect_layout(path: Path) -> tuple[tuple[int, int], int, str]:
    """Detect image layout: grayscale, interleaved RGB, or planar RGB.

    Returns (shape_yx, n_channels, layout).
    """
    is_tiff = path.suffix.lower() in TIFF_EXTENSIONS

    if is_tiff:
        with tifffile.TiffFile(str(path)) as tf:
            n_pages = len(tf.pages)
        ref = tifffile.imread(str(path))
    else:
        ref = _pil_read(path)
        n_pages = 1  # JPG/PNG are always single-image

    # --- Multi-page gate (hard reject) ---
    if n_pages > 1 and ref.ndim >= 3:
        raise ScanError(
            f"Multi-page TIFF ({n_pages} pages) in {path.name}. "
            f"Pipeline expects one Z-slice per file. Split pages first."
        )

    # --- RGBA explicit rejection ---
    if ref.ndim == 3 and ref.shape[-1] == 4:
        raise ScanError(
            f"RGBA not supported in {path.name}. "
            f"Drop the alpha channel and re-export as RGB."
        )

    # --- Interleaved RGB: (H, W, 3) ---
    if ref.ndim == 3 and ref.shape[-1] == 3:
        _validate_rgb_dtype(ref.dtype, path)
        return ref.shape[:2], 3, 'interleaved_rgb'

    # --- Planar RGB: (3, H, W) from single page ---
    if ref.ndim == 3 and ref.shape[0] == 3 and n_pages == 1:
        _validate_rgb_dtype(ref.dtype, path)
        return ref.shape[1:], 3, 'planar_rgb'

    # --- 3-page grayscale masquerading as (3,H,W) ---
    if ref.ndim == 3 and ref.shape[0] == 3 and n_pages == 3:
        raise ScanError(
            f"Multi-page TIFF ({n_pages} pages) in {path.name} "
            f"with shape {ref.shape}. Looks like 3 grayscale slices, "
            f"not planar RGB. One Z-slice per file expected."
        )

    # --- Grayscale: (H, W) ---
    if ref.ndim == 2:
        return ref.shape, 1, 'grayscale'

    # --- Fallthrough ---
    raise ScanError(
        f"Unsupported image shape {ref.shape} in {path.name}. "
        f"Expected (H,W), (H,W,3), or (3,H,W) single-page."
    )


def _numeric_sort_key(path: Path) -> tuple:
    """Extract leading number from filename for natural Z-order sorting.

    Falls back to lexicographic sort for non-numeric filenames (Z_0000.tif style).
    Numeric-named files (e.g. 0.0um.jpg, 10.0um.jpg) sort before non-numeric ones.
    """
    m = re.match(r'^([0-9]+(?:\.[0-9]*)?)', path.stem)
    if m:
        return (0, float(m.group(1)), path.name)
    # Fallback: lexicographic (handles Z_0000.tif, slice_001.tif, etc.)
    return (1, 0.0, path.name)


def scan_input(input_dir: Path) -> ScanResult:
    """Discover images, validate consistency, return ScanResult."""
    input_dir = Path(input_dir)
    if not input_dir.is_dir():
        raise ScanError(f"Input directory does not exist: {input_dir}")

    image_paths = sorted(
        (p for p in input_dir.iterdir()
         if p.suffix.lower() in SUPPORTED_IMAGE_EXTENSIONS),
        key=_numeric_sort_key,
    )

    if not image_paths:
        raise ScanError(f"No supported image files found in {input_dir}")

    # Mixed-format reject
    formats_found = {p.suffix.lower() for p in image_paths}
    normalized = set()
    for ext in formats_found:
        if ext in TIFF_EXTENSIONS:
            normalized.add(".tiff")
        elif ext in (".jpg", ".jpeg"):
            normalized.add(".jpg")
        else:
            normalized.add(ext)
    if len(normalized) > 1:
        raise ScanError(
            f"Mixed image formats in {input_dir}: {sorted(formats_found)}. "
            f"All slices must be the same format. Convert to a single format first."
        )

    # JPG lossy warning
    if formats_found & {".jpg", ".jpeg"}:
        logger.warning(
            "JPG input detected. JPG is lossy -- intensity values may not "
            "match original acquisition data. Consider TIFF or PNG for "
            "quantitative analysis."
        )

    # Detect layout from first image
    ref_shape, n_channels, layout = _detect_layout(image_paths[0])
    if image_paths[0].suffix.lower() in TIFF_EXTENSIONS:
        ref_dtype = tifffile.imread(str(image_paths[0])).dtype
    else:
        ref_dtype = _pil_read(image_paths[0]).dtype

    # Validate ALL images match reference shape/dtype
    for p in image_paths[1:]:
        if layout == 'grayscale':
            if p.suffix.lower() in TIFF_EXTENSIONS:
                # Fast path: read header only for grayscale
                with tifffile.TiffFile(str(p)) as tf:
                    page = tf.pages[0]
                    h, w = page.shape[:2]
                    dt = page.dtype
            else:
                arr = _pil_read(p)
                h, w = arr.shape[:2]
                dt = arr.dtype
        else:
            # RGB: must use _detect_layout to get true spatial shape
            try:
                shape_yx_i, nc_i, layout_i = _detect_layout(p)
            except ScanError:
                raise
            h, w = shape_yx_i
            if p.suffix.lower() in TIFF_EXTENSIONS:
                dt = tifffile.imread(str(p)).dtype
            else:
                dt = _pil_read(p).dtype
            if layout_i != layout:
                raise ScanError(
                    f"Layout mismatch: {image_paths[0].name} is {layout}, "
                    f"{p.name} is {layout_i}"
                )
        if (h, w) != ref_shape:
            raise ScanError(
                f"Shape mismatch: {image_paths[0].name} is {ref_shape}, "
                f"{p.name} is {(h, w)}"
            )
        if dt != ref_dtype:
            raise ScanError(
                f"Dtype mismatch: {image_paths[0].name} is {ref_dtype}, "
                f"{p.name} is {dt}"
            )

    logger.info(
        "Scanned %d images: shape=%s dtype=%s layout=%s",
        len(image_paths),
        ref_shape,
        ref_dtype,
        layout,
    )

    return ScanResult(
        image_paths=image_paths,
        shape_yx=ref_shape,
        dtype=ref_dtype,
        n_slices=len(image_paths),
        n_channels=n_channels,
        layout=layout,
    )


def build_dask_array(scan: ScanResult) -> da.Array:
    """Build a lazy 5D dask array [T=1, C, Z, Y, X] from image files."""
    h, w = scan.shape_yx

    if scan.layout == 'interleaved_rgb':
        # Build per-channel lazy arrays to avoid double moveaxis materialization.
        # Each channel is a delayed slice [z, :, :] so rechunk never pulls the full
        # interleaved buffer into memory.
        channels = []
        for ch in range(3):
            ch_slices = [
                da.from_delayed(
                    _delayed_read_channel(p, ch),
                    shape=(h, w),
                    dtype=scan.dtype,
                )
                for p in scan.image_paths
            ]
            # Stack along Z: (Z, H, W)
            ch_stack = da.stack(ch_slices, axis=0)
            channels.append(ch_stack)
        # Stack channels: (3, Z, H, W)
        stack = da.stack(channels, axis=0)
        stack_5d = stack[np.newaxis, :, :, :, :]  # (1, 3, Z, H, W)

    elif scan.layout == 'planar_rgb':
        slices = [
            da.from_delayed(_delayed_read(p), shape=(3, h, w), dtype=scan.dtype)
            for p in scan.image_paths
        ]
        stack = da.stack(slices, axis=0)          # (Z, 3, H, W)
        stack = da.moveaxis(stack, 0, 1)          # (3, Z, H, W)  -- C before Z
        stack_5d = stack[np.newaxis, :, :, :, :]  # (1, 3, Z, H, W)

    else:  # grayscale
        slices = [
            da.from_delayed(_delayed_read(p), shape=(h, w), dtype=scan.dtype)
            for p in scan.image_paths
        ]
        stack_3d = da.stack(slices, axis=0)
        stack_5d = stack_3d[np.newaxis, np.newaxis, :, :, :]

    # Rechunk to pipeline chunk size
    chunks_5d = (
        1,
        min(CHUNK_SIZE, scan.n_channels),
        min(CHUNK_SIZE, scan.n_slices),
        min(CHUNK_SIZE, h),
        min(CHUNK_SIZE, w),
    )
    stack_5d = stack_5d.rechunk(chunks_5d)

    logger.info("Built 5D dask array: shape=%s chunks=%s", stack_5d.shape, stack_5d.chunksize)
    return stack_5d


def _delayed_read(path: Path):
    """Create a dask.delayed object that reads a single image file."""
    import dask

    @dask.delayed
    def read(p):
        if p.suffix.lower() in TIFF_EXTENSIONS:
            return tifffile.imread(str(p))
        else:
            return _pil_read(p)

    return read(path)


def _delayed_read_channel(path: Path, channel: int):
    """Create a dask.delayed that reads one RGB channel from a single file."""
    import dask

    @dask.delayed
    def read(p, ch):
        if p.suffix.lower() in TIFF_EXTENSIONS:
            arr = tifffile.imread(str(p))
        else:
            arr = _pil_read(p)
        # arr is (H, W, 3) for interleaved; return (H, W)
        return arr[:, :, ch]

    return read(path, channel)


def compute_scale_factors(shape_zyx: tuple[int, int, int]) -> list[dict[str, int]]:
    """Compute pyramid scale factors for ome-zarr 0.14.

    Returns a list of dict-style scale factors for write_image(), e.g.
    ``[{"z": 1, "y": 2, "x": 2}, {"z": 1, "y": 4, "x": 4}]``.

    Strategy (Phase 1): downsample Y and X only; Z is left at factor 1.
    This is intentional -- Phase 1 datasets have small Z depth, so
    Z downsampling wastes levels without helping navigation.  When Phase 2
    introduces large-Z datasets, the dict style makes it trivial to add
    anisotropic Z downsampling (e.g. ``{"z": 2, "y": 4, "x": 4}``).

    Stops when both downsampled Y and X would fall below CHUNK_SIZE.
    """
    z, y, x = shape_zyx
    factors: list[dict[str, int]] = []
    cumulative = 1
    while True:
        cumulative *= 2
        # Stop when the RESULT would be smaller than CHUNK_SIZE in both Y and X
        new_y = y // cumulative
        new_x = x // cumulative
        if new_y < CHUNK_SIZE and new_x < CHUNK_SIZE:
            break
        # Also stop if either dimension drops to zero
        if new_y == 0 or new_x == 0:
            break
        factors.append({"z": 1, "y": cumulative, "x": cumulative})

    logger.info("Scale factors for shape %s: %s", shape_zyx, factors)
    return factors


def build_coordinate_transforms(
    pixel_size_um: tuple[float, float, float],
    scale_factors: list[dict[str, int]],
) -> list[list[dict]]:
    """Build OME-Zarr coordinate transforms for each pyramid level.

    pixel_size_um: (Z, Y, X) in micrometers.
    scale_factors: dict-style, e.g. [{"z": 1, "y": 2, "x": 2}, ...].
    Returns a list of transform lists, one per pyramid level (including level 0).
    """
    pz, py, px = pixel_size_um

    transforms = []
    # Level 0 (full resolution)
    transforms.append(
        [{"type": "scale", "scale": [1.0, 1.0, pz, py, px]}]
    )

    # Downsampled levels - read per-axis factors from dicts
    for sf in scale_factors:
        sz = sf.get("z", 1)
        sy = sf.get("y", 1)
        sx = sf.get("x", 1)
        transforms.append(
            [{"type": "scale", "scale": [1.0, 1.0, pz * sz, py * sy, px * sx]}]
        )

    return transforms


def build_omero_metadata(
    scan: ScanResult,
    n_channels: int = 1,
    zarr_root=None,
    level_path: str = None,
) -> dict:
    """Build the omero metadata block for channel colors/labels.

    If zarr_root and level_path are provided, window.end is computed from the
    99th percentile of the written zarr array (low RSS — reads compressed chunks,
    not the dask graph). Otherwise falls back to dtype max.
    """
    # Compute window end from written zarr if available
    window_end = None
    if zarr_root is not None and level_path is not None:
        try:
            arr = zarr_root[level_path]
            n_z = arr.shape[2]
            z_indices = [0, n_z // 2, n_z - 1] if n_z >= 3 else list(range(n_z))
            sample = np.concatenate(
                [arr[0, :, z, :, :].ravel() for z in z_indices]
            )
            p99 = float(np.percentile(sample, 99))
            window_end = max(1, int(p99))
        except (IndexError, ValueError, KeyError) as exc:
            logger.warning("OMERO window calc fell back to dtype max: %s", exc)
            window_end = None

    if window_end is None:
        # Fallback: use dtype max
        if scan.dtype == np.uint8:
            window_end = 255
        elif scan.dtype == np.uint16:
            window_end = 65535
        else:
            window_end = int(np.iinfo(scan.dtype).max) if np.issubdtype(scan.dtype, np.integer) else 1

    if n_channels == 3:
        rgb = [("FF0000", "Red"), ("00FF00", "Green"), ("0000FF", "Blue")]
        channels = [
            {"color": c, "label": l, "active": True,
             "window": {"start": 0, "end": window_end}}
            for c, l in rgb
        ]
    else:
        channels = []
        for i in range(n_channels):
            channels.append(
                {
                    "color": DEFAULT_CHANNEL_COLORS[i % len(DEFAULT_CHANNEL_COLORS)],
                    "label": f"Channel {i}",
                    "active": True,
                    "window": {"start": 0, "end": window_end},
                }
            )
    return {"channels": channels}


def _open_v2_group(path: str, mode: str = "w") -> zarr.Group:
    """Open a zarr group forcing zarr_format=2, compatible with zarr v2 and v3."""
    if ZARR_MAJOR >= 3:
        store = zarr.storage.LocalStore(path)
        return zarr.open_group(store, mode=mode, zarr_format=2)
    else:
        store = zarr.DirectoryStore(path)
        return zarr.group(store, overwrite=(mode == "w"))


def write_ome_zarr(
    data: da.Array,
    output_path: Path,
    scan: ScanResult,
    pixel_size_um: Optional[tuple[float, float, float]] = None,
    overwrite: bool = False,
    chunk_xy: int = None,
    compressor=None,
) -> None:
    """Write the 5D dask array to OME-Zarr with pyramids.

    CRITICAL: Always pass fmt=FORMAT to write_image().
    CRITICAL: Always use zarr.open_group(..., zarr_format=2), never zarr.group().
    """
    import shutil

    output_path = Path(output_path)

    # Overwrite protection
    if output_path.is_symlink():
        raise PipelineError(
            f"Output path is a symlink: {output_path}. Remove it manually."
        )
    if output_path.exists() and not overwrite:
        raise PipelineError(
            f"Output path already exists: {output_path}. "
            f"Use --overwrite to replace it."
        )

    # Atomic overwrite: write to a temp directory first, then swap on success.
    # This prevents data loss if the write fails partway through.
    use_temp = overwrite and output_path.exists()
    if use_temp:
        temp_path = output_path.with_suffix('.ome.zarr.tmp')
        # Clean up stale temp from a previous failed run
        if temp_path.is_symlink() or temp_path.exists():
            if temp_path.is_file():
                temp_path.unlink()
            elif temp_path.is_dir():
                shutil.rmtree(temp_path)
        write_path = temp_path
    else:
        write_path = output_path

    # Force zarr_format=2 for OME-Zarr 0.4 compatibility
    root = _open_v2_group(str(write_path))

    shape_zyx = (data.shape[2], data.shape[3], data.shape[4])
    scale_factors = compute_scale_factors(shape_zyx)

    # Pixel size defaults
    px = pixel_size_um or (1.0, 1.0, 1.0)

    # Chunk size clamped to data dimensions
    xy = chunk_xy or CHUNK_SIZE
    z_chunk = min(xy, data.shape[2])
    c_chunk = min(xy, data.shape[1])
    chunks_5d = (
        1,
        c_chunk,
        z_chunk,
        min(xy, data.shape[3]),
        min(xy, data.shape[4]),
    )

    logger.info(
        "Writing OME-Zarr: output=%s shape=%s chunks=%s scale_factors=%s",
        output_path,
        data.shape,
        chunks_5d,
        scale_factors,
    )

    # ome-zarr 0.14.0 has two different builds:
    #   - Newer: write_image(scale_factors=...) controls pyramid depth directly
    #   - Older: write_image(scaler=Scaler()) controls depth; scale_factors → metadata only
    # Detect which API is available and adapt.
    import inspect
    _sig = inspect.signature(write_image)
    _has_scale_factors_param = "scale_factors" in _sig.parameters

    write_kwargs = dict(
        image=data,
        group=root,
        axes="tczyx",
        coordinate_transformations=None,
        storage_options=dict(chunks=chunks_5d, compressor=compressor if compressor is not None else COMPRESSOR),
        fmt=FORMAT,
    )

    if _has_scale_factors_param:
        # New API: scale_factors is a real parameter controlling pyramid depth.
        # Pass our dict-style factors directly; Z=1 is respected.
        write_kwargs["scale_factors"] = scale_factors
    else:
        # Old API: must use Scaler to control pyramid depth.
        # Scaler only downsamples Y/X (iterative halving per plane).
        from ome_zarr.scale import Scaler

        write_kwargs["scaler"] = Scaler(max_layer=len(scale_factors), downscale=2)
        write_kwargs["scale_factors"] = scale_factors  # goes to **metadata → .zattrs

    write_image(**write_kwargs)

    # Read the actual dataset paths written by write_image()
    zattrs_path = write_path / ".zattrs"
    zattrs = json.loads(zattrs_path.read_text())
    actual_datasets = zattrs["multiscales"][0]["datasets"]
    first_level_path = actual_datasets[0]["path"]

    # Write OMERO metadata: sample from the written zarr (level s0/0), not from
    # the dask graph, to avoid re-materializing the full pipeline graph.
    omero = build_omero_metadata(
        scan,
        n_channels=scan.n_channels,
        zarr_root=root,
        level_path=first_level_path,
    )
    zattrs = json.loads(zattrs_path.read_text())
    zattrs["omero"] = omero
    zattrs_path.write_text(json.dumps(zattrs, indent=2))

    if pixel_size_um is not None:
        # Post-patch: overwrite coordinate_transformations with physically-calibrated
        # values based on the ACTUAL number of datasets written.
        # Re-read .zattrs (omero write above wrote the file; re-read to get latest).
        # When pixel_size_um is None, skip patching so ome-zarr's auto-generated
        # defaults stand unchanged (viewer will detect uncalibrated via all-ones scale).
        zattrs = json.loads(zattrs_path.read_text())
        actual_datasets = zattrs["multiscales"][0]["datasets"]
        actual_n_levels = len(actual_datasets)

        # Rebuild transforms to match actual level count
        actual_scale_factors = scale_factors[: actual_n_levels - 1]
        coord_transforms = build_coordinate_transforms(px, actual_scale_factors)

        for ds, ct in zip(actual_datasets, coord_transforms):
            ds["coordinateTransformations"] = ct

        zattrs_path.write_text(json.dumps(zattrs, indent=2))

    # Atomic swap: if we wrote to a temp path, replace the original now.
    if use_temp:
        if output_path.is_file():
            output_path.unlink()
        elif output_path.is_dir():
            shutil.rmtree(output_path)
        write_path.rename(output_path)

    logger.info("OME-Zarr written successfully to %s", output_path)


def validate_ome_zarr(output_path: Path, *, registration: bool = False) -> None:
    """Post-write validation. Raises ValidationError on failure."""
    output_path = Path(output_path)

    # Check .zgroup exists (zarr v2 marker)
    zgroup_path = output_path / ".zgroup"
    if not zgroup_path.exists():
        raise ValidationError(f".zgroup not found at {output_path} (zarr v3?)")

    zgroup = json.loads(zgroup_path.read_text())
    if zgroup.get("zarr_format") != 2:
        raise ValidationError(
            f"zarr_format={zgroup.get('zarr_format')}, expected 2"
        )

    # Check zarr.json does NOT exist
    if (output_path / "zarr.json").exists():
        raise ValidationError("zarr.json found (zarr v3 detected)")

    # Check multiscales metadata
    zattrs_path = output_path / ".zattrs"
    if not zattrs_path.exists():
        raise ValidationError(".zattrs not found")

    zattrs = json.loads(zattrs_path.read_text())
    ms_list = zattrs.get("multiscales", [])
    if not ms_list:
        raise ValidationError("No multiscales metadata found")

    ms = ms_list[0]
    if ms.get("version") != "0.4":
        raise ValidationError(
            f"multiscales version={ms.get('version')}, expected 0.4"
        )

    # Check pyramid levels exist (read paths from metadata, never hardcode)
    datasets = ms.get("datasets", [])
    if not datasets:
        raise ValidationError("No datasets in multiscales metadata")

    for ds in datasets:
        level_path = output_path / ds["path"]
        if not level_path.exists():
            raise ValidationError(f"Pyramid level {ds['path']} not found")

        zarray_path = level_path / ".zarray"
        if not zarray_path.exists():
            raise ValidationError(f".zarray not found at {ds['path']}")

        zarray = json.loads(zarray_path.read_text())
        if zarray.get("order") != "C":
            raise ValidationError(f"Level {ds['path']}: order={zarray.get('order')}, expected C")

        zarray_chunks = zarray.get("chunks")
        zarray_shape = zarray.get("shape")
        if not zarray_chunks or len(zarray_chunks) != 5:
            raise ValidationError(f"Level {ds['path']}: expected 5D chunks, got {zarray_chunks}")
        if not zarray_shape or len(zarray_shape) != 5:
            raise ValidationError(f"Level {ds['path']}: expected 5D shape, got {zarray_shape}")

        compressor = zarray.get("compressor")
        if not compressor or compressor.get("id") != "blosc":
            raise ValidationError(f"Level {ds['path']}: expected Blosc compressor, got {compressor}")

        dtype = zarray.get("dtype")
        if not dtype:
            raise ValidationError(f"Level {ds['path']}: dtype not found in .zarray")

        dim_sep = zarray.get("dimension_separator")
        if dim_sep is not None and dim_sep not in ("/", "."):
            raise ValidationError(f"Level {ds['path']}: unexpected dimension_separator='{dim_sep}'")

    # Check axes are tczyx (metadata-level, not per-level)
    axes = ms.get("axes", [])
    axes_names = [a.get("name") for a in axes]
    if axes_names != ["t", "c", "z", "y", "x"]:
        raise ValidationError(f"Expected axes tczyx, got {axes_names}")

    # Check omero metadata block exists
    if "omero" not in zattrs:
        raise ValidationError("omero metadata block not found in .zattrs")

    # Read a pixel from every pyramid level to verify decompression works
    zarr_major = int(zarr.__version__.split(".")[0])
    if zarr_major >= 3:
        store = zarr.storage.LocalStore(str(output_path))
        root = zarr.open_group(store, mode="r")
    else:
        store = zarr.DirectoryStore(str(output_path))
        root = zarr.open_group(store, mode="r")

    for ds in datasets:
        try:
            arr = root[ds["path"]]
            _ = arr[0, 0, 0, 0, 0]
        except Exception as e:
            raise ValidationError(f"Failed to read chunk from {ds['path']}: {e}")

    if registration:
        reg_path = output_path / "_registration.json"
        if not reg_path.exists():
            raise ValidationError("_registration.json not found (--register was used)")
        try:
            reg_meta = json.loads(reg_path.read_text())
        except json.JSONDecodeError as e:
            raise ValidationError(f"_registration.json is not valid JSON: {e}")
        for key in ("version", "anchor_index", "pairwise_shifts", "cumulative_shifts"):
            if key not in reg_meta:
                raise ValidationError(f"_registration.json missing required key: {key}")

        n_cumulative = len(reg_meta.get("cumulative_shifts", []))
        n_pairwise = len(reg_meta.get("pairwise_shifts", []))
        anchor = reg_meta.get("anchor_index", -1)
        if not isinstance(anchor, int):
            raise ValidationError(
                f"_registration.json: anchor_index must be int, got {type(anchor).__name__}"
            )

        if n_cumulative < 1:
            raise ValidationError("_registration.json: cumulative_shifts is empty")
        if not (0 <= anchor < n_cumulative):
            raise ValidationError(
                f"_registration.json: anchor_index={anchor} out of range [0, {n_cumulative - 1}]"
            )
        if n_pairwise != n_cumulative - 1:
            raise ValidationError(
                f"_registration.json: pairwise_shifts length {n_pairwise} != cumulative_shifts length {n_cumulative} - 1"
            )

        # H2: Cross-check registration Z-depth against zarr data
        z_depth = root[datasets[0]["path"]].shape[2]
        if n_cumulative != z_depth:
            raise ValidationError(
                f"_registration.json: cumulative_shifts count {n_cumulative} != Z depth {z_depth}"
            )

        for i, shift in enumerate(reg_meta["cumulative_shifts"]):
            if not (isinstance(shift, (list, tuple)) and len(shift) == 2):
                raise ValidationError(
                    f"_registration.json: cumulative_shifts[{i}] is not a 2-element list: {shift!r}"
                )
            # M3: Numeric type-check for shift values
            if not all(isinstance(v, (int, float)) for v in shift):
                raise ValidationError(
                    f"_registration.json: cumulative_shifts[{i}] contains non-numeric value: {shift!r}"
                )

        for i, shift in enumerate(reg_meta["pairwise_shifts"]):
            if not (isinstance(shift, (list, tuple)) and len(shift) == 2):
                raise ValidationError(
                    f"_registration.json: pairwise_shifts[{i}] is not a 2-element list: {shift!r}"
                )
            if not all(isinstance(v, (int, float)) for v in shift):
                raise ValidationError(
                    f"_registration.json: pairwise_shifts[{i}] contains non-numeric value: {shift!r}"
                )

        # M3: Anchor shift must be [0, 0]
        anchor_shift = reg_meta["cumulative_shifts"][anchor]
        if anchor_shift != [0, 0]:
            raise ValidationError(
                f"_registration.json: cumulative_shifts[anchor_index={anchor}] is {anchor_shift!r}, expected [0, 0]"
            )

    logger.info(
        "Validation passed: %d pyramid levels, zarr_format=2, version=0.4",
        len(datasets),
    )
