#!/usr/bin/env python3
"""Gate 3: Verify ome-zarr writes zarr v2 (FormatV04), not zarr v3.

Works with BOTH:
  - zarr v2 (2.18.x) + ome-zarr 0.10.x  (conda env)
  - zarr v3 (3.x)    + ome-zarr 0.14.x  (venv)
"""
import json
import sys
import tempfile
from pathlib import Path

# Add project root to path so we can import script.data_pipeline
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

try:
    import numpy as np
except ImportError:
    print("FAIL: numpy is not installed. Install it with: pip install numpy")
    sys.exit(1)

try:
    import zarr
except ImportError:
    print("FAIL: zarr is not installed. Install it with: pip install zarr")
    sys.exit(1)

try:
    from ome_zarr.format import FormatV04
    from ome_zarr.writer import write_image
except ImportError:
    print("FAIL: ome-zarr is not installed. Install it with: pip install ome-zarr")
    sys.exit(1)

ZARR_MAJOR = int(zarr.__version__.split(".")[0])


def open_v2_group(path: str) -> zarr.Group:
    """Open a zarr group forcing zarr_format=2, compatible with zarr v2 and v3."""
    if ZARR_MAJOR >= 3:
        store = zarr.storage.LocalStore(path)
        return zarr.open_group(store, mode="w", zarr_format=2)
    else:
        store = zarr.DirectoryStore(path)
        return zarr.group(store, overwrite=True)


def call_write_image(data, group):
    """Call write_image with the correct API for the installed ome-zarr version."""
    import inspect
    sig = inspect.signature(write_image)

    if "scale_factors" in sig.parameters:
        # ome-zarr >= 0.13 API
        write_image(
            image=data,
            group=group,
            axes="tczyx",
            storage_options=dict(chunks=(1, 1, 4, 64, 64)),
            fmt=FormatV04(),
            scale_factors=[2, 2],
        )
    else:
        # ome-zarr 0.10.x API (uses scaler + chunks)
        from ome_zarr.scale import Scaler
        write_image(
            image=data,
            group=group,
            axes="tczyx",
            chunks=(1, 1, 4, 64, 64),
            fmt=FormatV04(),
            scaler=Scaler(max_layer=2),
        )


def main():
    print(f"zarr=={zarr.__version__} (major={ZARR_MAJOR})")
    try:
        import ome_zarr
        print(f"ome-zarr=={getattr(ome_zarr, '__version__', 'unknown')}")
    except AttributeError:
        pass

    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "test.ome.zarr"
        root = open_v2_group(str(out))

        data = np.random.randint(0, 255, (1, 1, 4, 64, 64), dtype=np.uint8)
        call_write_image(data, root)

        # CHECK 1: .zgroup exists (zarr v2 marker)
        zgroup = out / ".zgroup"
        assert zgroup.exists(), f"FAIL: {zgroup} not found (zarr v3?)"
        zg = json.loads(zgroup.read_text())
        assert zg.get("zarr_format") == 2, f"FAIL: zarr_format={zg.get('zarr_format')}"
        print("[PASS] .zgroup exists, zarr_format=2")

        # CHECK 2: zarr.json does NOT exist (zarr v3 marker)
        zarr_json = out / "zarr.json"
        assert not zarr_json.exists(), "FAIL: zarr.json found (zarr v3 detected)"
        print("[PASS] zarr.json absent (not zarr v3)")

        # CHECK 3: .zattrs has multiscales v0.4
        zattrs = json.loads((out / ".zattrs").read_text())
        ms = zattrs.get("multiscales", [{}])[0]
        assert ms.get("version") == "0.4", f"FAIL: multiscales version={ms.get('version')}"
        print("[PASS] multiscales version=0.4")

        # CHECK 4: Pyramid level paths exist
        paths = [d["path"] for d in ms.get("datasets", [])]
        for p in paths:
            assert (out / p).exists(), f"FAIL: pyramid level {p} not found"
        print(f"[PASS] Pyramid levels found: {paths}")

        # CHECK 5: .zarray has correct layout
        first_level = paths[0] if paths else "s0"
        zarray = json.loads((out / first_level / ".zarray").read_text())
        sep = zarray.get("dimension_separator", "NOT SET")
        print(f"[INFO] dimension_separator={sep}")
        assert zarray.get("order") == "C", f"FAIL: order={zarray.get('order')}"
        print("[PASS] order=C")

        print("\n=== GATE 3 (synthetic write_image) PASSED ===")

    # CHECK 6: Test via actual write_ome_zarr() pipeline function
    print("\n--- Testing via write_ome_zarr() ---")
    try:
        import tifffile as _tifffile
        import dask.array as da
        from script.data_pipeline.convert import (
            write_ome_zarr as _write_ome_zarr,
            validate_ome_zarr as _validate_ome_zarr,
            ScanResult,
        )
    except ImportError as exc:
        print(f"FAIL: Cannot import pipeline dependency: {exc}")
        print("Install with: pip install tifffile dask")
        sys.exit(2)

    with tempfile.TemporaryDirectory() as tmp2:
        pipe_out = Path(tmp2) / "pipeline_test.ome.zarr"
        tiny_data = da.from_array(
            np.random.randint(0, 255, (1, 1, 4, 64, 64), dtype=np.uint8),
            chunks=(1, 1, 4, 64, 64),
        )
        scan_result = ScanResult(
            image_paths=[],
            shape_yx=(64, 64),
            dtype=np.dtype("uint8"),
            n_slices=4,
            n_channels=1,
            layout="grayscale",
        )
        _write_ome_zarr(tiny_data, pipe_out, scan_result, pixel_size_um=(1.0, 1.0, 1.0))
        _validate_ome_zarr(pipe_out)
        print("[PASS] write_ome_zarr() + validate_ome_zarr() succeeded")

        # Verify the output is readable
        pipe_zattrs = json.loads((pipe_out / ".zattrs").read_text())
        pipe_ms = pipe_zattrs.get("multiscales", [{}])[0]
        assert pipe_ms.get("version") == "0.4"
        pipe_paths = [d["path"] for d in pipe_ms.get("datasets", [])]
        assert len(pipe_paths) >= 1
        print(f"[PASS] Pipeline output has {len(pipe_paths)} pyramid level(s)")

        # CHECK 7: RGB smoke path — write C=3 via pipeline, verify metadata
        print("\n--- Testing RGB smoke path ---")
        rgb_data = da.from_array(
            np.random.randint(0, 255, (1, 3, 2, 4, 4), dtype=np.uint8),
            chunks=(1, 3, 2, 4, 4),
        )
        rgb_out = Path(tmp2) / "rgb_smoke.ome.zarr"
        rgb_scan = ScanResult(
            image_paths=[],
            shape_yx=(4, 4),
            dtype=np.dtype("uint8"),
            n_slices=2,
            n_channels=3,
            layout="interleaved_rgb",
        )
        _write_ome_zarr(rgb_data, rgb_out, rgb_scan, pixel_size_um=(1.0, 1.0, 1.0))
        rgb_zattrs = json.loads((rgb_out / ".zattrs").read_text())
        rgb_omero = rgb_zattrs.get("omero", {})
        assert len(rgb_omero.get("channels", [])) == 3, "FAIL: RGB smoke path does not have 3 OMERO channels"
        print("[PASS] RGB smoke path: C=3 metadata verified")

        print("\n=== GATE 3 PASSED ===")


if __name__ == "__main__":
    main()
