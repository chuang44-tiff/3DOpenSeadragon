"""F5: End-to-end golden path test.

Converts tiny fixtures to OME-Zarr, validates the output structure,
serves via Python http.server, fetches .zattrs over HTTP, and checks
that metadata is correct. Designed to run in CI.
"""
import json
import socket
import threading
import time
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import pytest

try:
    from script.data_pipeline.convert import (
        ValidationError,
        build_dask_array,
        build_omero_metadata,
        compute_scale_factors,
        scan_input,
        validate_ome_zarr,
        write_ome_zarr,
    )
except ImportError as e:
    pytest.skip(f"Pipeline not importable: {e}", allow_module_level=True)


class _QuietHandler(SimpleHTTPRequestHandler):
    """HTTP handler that suppresses log output during tests."""

    def log_message(self, format, *args):
        pass


def _find_free_port() -> int:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("", 0))
            return s.getsockname()[1]
    except OSError as exc:
        pytest.skip(f"Cannot bind socket (restricted env?): {exc}")


@pytest.fixture
def golden_zarr(tiny_tiff_stack, tmp_path):
    """Convert the shared tiny_tiff_stack fixture to OME-Zarr and return its path.

    L17: Uses conftest.py's tiny_tiff_stack fixture instead of duplicating construction.
    """
    output = tmp_path / "golden.ome.zarr"
    scan = scan_input(tiny_tiff_stack)
    data = build_dask_array(scan)
    write_ome_zarr(data, output, scan, pixel_size_um=(0.5, 0.1, 0.1))
    return output


class TestGoldenPath:
    """Full convert -> validate -> serve -> fetch -> verify cycle."""

    def test_output_structure(self, golden_zarr):
        """Converted output passes structural validation."""
        validate_ome_zarr(golden_zarr)

        # .zgroup must exist with zarr_format=2
        zgroup = json.loads((golden_zarr / ".zgroup").read_text())
        assert zgroup["zarr_format"] == 2

        # zarr.json must NOT exist (would indicate zarr v3)
        assert not (golden_zarr / "zarr.json").exists()

    def test_multiscales_metadata(self, golden_zarr):
        """Multiscales metadata is OME-Zarr 0.4 compliant."""
        zattrs = json.loads((golden_zarr / ".zattrs").read_text())
        ms = zattrs["multiscales"][0]

        assert ms["version"] == "0.4"
        assert ms["axes"] == [
            {"name": "t", "type": "time"},
            {"name": "c", "type": "channel"},
            {"name": "z", "type": "space"},
            {"name": "y", "type": "space"},
            {"name": "x", "type": "space"},
        ]

        # At least one dataset (level 0) must exist
        assert len(ms["datasets"]) >= 1

        # Coordinate transforms must carry pixel size
        ct = ms["datasets"][0]["coordinateTransformations"]
        assert ct[0]["type"] == "scale"
        scale = ct[0]["scale"]
        # T=1.0, C=1.0, Z=0.5, Y=0.1, X=0.1
        assert scale[0] == 1.0  # T
        assert scale[1] == 1.0  # C
        assert scale[2] == pytest.approx(0.5)  # Z
        assert scale[3] == pytest.approx(0.1)  # Y
        assert scale[4] == pytest.approx(0.1)  # X

    def test_pyramid_level_zarray(self, golden_zarr):
        """First pyramid level has a valid .zarray with C order."""
        zattrs = json.loads((golden_zarr / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]
        zarray = json.loads((golden_zarr / first_path / ".zarray").read_text())
        assert zarray["order"] == "C"
        assert zarray["shape"] == [1, 1, 4, 4, 4]

    def test_serve_and_fetch_zattrs(self, golden_zarr):
        """Serve the zarr over HTTP and fetch .zattrs to verify metadata."""
        port = _find_free_port()

        # Serve the parent directory so the zarr is accessible
        serve_dir = str(golden_zarr.parent)

        handler = type(
            "_Handler",
            (_QuietHandler,),
            {"__init__": lambda self, *a, **kw: _QuietHandler.__init__(self, *a, directory=serve_dir, **kw)},
        )

        server = HTTPServer(("127.0.0.1", port), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        try:
            zarr_name = golden_zarr.name
            url = f"http://127.0.0.1:{port}/{zarr_name}/.zattrs"

            # Retry briefly in case server needs a moment
            for attempt in range(10):
                try:
                    resp = urlopen(url, timeout=2)
                    break
                except Exception:
                    if attempt == 9:
                        raise
                    time.sleep(0.1)

            body = resp.read()
            zattrs = json.loads(body)

            # Validate key metadata fields via HTTP
            assert "multiscales" in zattrs
            ms = zattrs["multiscales"][0]
            assert ms["version"] == "0.4"
            assert len(ms["axes"]) == 5
            assert len(ms["datasets"]) >= 1

        finally:
            server.shutdown()

    def test_pixel_roundtrip(self, golden_zarr):
        """Pixel values survive the full pipeline."""
        import zarr

        zattrs = json.loads((golden_zarr / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]

        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            store = zarr.storage.LocalStore(str(golden_zarr))
            root = zarr.open_group(store, mode="r")
        else:
            store = zarr.DirectoryStore(str(golden_zarr))
            root = zarr.open_group(store, mode="r")

        arr = root[first_path][:]
        assert arr.shape == (1, 1, 4, 4, 4)

        for z in range(4):
            expected = (z + 1) * 10
            np.testing.assert_array_equal(
                arr[0, 0, z, :, :],
                np.full((4, 4), expected, dtype=np.uint8),
            )

    def test_http_chunk_fetch_and_decode(self, golden_zarr):
        """M12: Fetch an actual chunk over HTTP, decode with Blosc, verify pixel values."""
        import numcodecs

        port = _find_free_port()
        serve_dir = str(golden_zarr.parent)

        handler = type(
            "_Handler",
            (_QuietHandler,),
            {"__init__": lambda self, *a, **kw: _QuietHandler.__init__(self, *a, directory=serve_dir, **kw)},
        )

        server = HTTPServer(("127.0.0.1", port), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        try:
            zarr_name = golden_zarr.name
            # Fetch .zattrs to find first dataset path
            zattrs_url = f"http://127.0.0.1:{port}/{zarr_name}/.zattrs"
            for attempt in range(10):
                try:
                    resp = urlopen(zattrs_url, timeout=2)
                    break
                except Exception:
                    if attempt == 9:
                        raise
                    time.sleep(0.1)
            zattrs = json.loads(resp.read())
            first_path = zattrs["multiscales"][0]["datasets"][0]["path"]

            # Fetch .zarray to get compressor config and chunk info
            zarray_url = f"http://127.0.0.1:{port}/{zarr_name}/{first_path}/.zarray"
            zarray = json.loads(urlopen(zarray_url, timeout=2).read())
            compressor_config = zarray["compressor"]
            codec = numcodecs.get_codec(compressor_config)

            # Fetch the first chunk (0/0/0/0/0)
            dim_sep = zarray.get("dimension_separator", ".")
            chunk_key = dim_sep.join(["0", "0", "0", "0", "0"])
            chunk_url = f"http://127.0.0.1:{port}/{zarr_name}/{first_path}/{chunk_key}"
            chunk_resp = urlopen(chunk_url, timeout=2)
            raw_bytes = chunk_resp.read()

            # Decode with Blosc
            decoded = codec.decode(raw_bytes)
            arr = np.frombuffer(decoded, dtype=zarray["dtype"])

            # The first slice (z=0) should have value 10 everywhere
            # Shape is chunks: [1,1,4,4,4] so 64 elements total
            assert len(arr) > 0
            # First 16 elements are z=0 (4x4), value should be 10
            assert arr[0] == 10, f"Expected pixel value 10, got {arr[0]}"

        finally:
            server.shutdown()

    def test_validate_catches_corrupt_level1(self, tmp_path):
        """Per-level validation catches corrupt .zarray at level > 0."""
        import dask.array as da

        # Create a large enough dataset to produce multiple pyramid levels
        tiff_dir = tmp_path / "big_tiffs"
        tiff_dir.mkdir()
        for z in range(4):
            img = np.full((256, 256), (z + 1) * 10, dtype=np.uint8)
            import tifffile
            tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

        output = tmp_path / "multi_level.ome.zarr"
        scan = scan_input(tiff_dir)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)

        zattrs = json.loads((output / ".zattrs").read_text())
        datasets = zattrs["multiscales"][0]["datasets"]
        assert len(datasets) >= 2, "Need multiple pyramid levels for this test"
        level1_zarray = output / datasets[1]["path"] / ".zarray"
        level1_zarray.unlink()
        with pytest.raises(ValidationError, match=datasets[1]["path"]):
            validate_ome_zarr(output)


class TestOMEROFallback:
    """Tests for OMERO window calc fallback behavior."""

    def test_omero_fallback_zero_z(self, tiny_tiff_stack, tmp_path, caplog):
        """OMERO window calc falls back to dtype max when no zarr_root is given."""
        import logging

        scan = scan_input(tiny_tiff_stack)
        # No zarr_root provided — should fall back to dtype max (no WARNING expected)
        meta = build_omero_metadata(scan)
        assert meta["channels"][0]["window"]["end"] > 0


class TestScaleFactors:
    """Tests for compute_scale_factors behavior."""

    def test_scale_factors_asymmetric(self):
        """Asymmetric shape: levels generated while at least one dim > CHUNK_SIZE."""
        factors = compute_scale_factors((1, 64, 4096))
        # Y=64 is already CHUNK_SIZE, but X=4096 needs downsampling
        assert len(factors) > 0
        last_x = 4096 // factors[-1]["x"]
        last_y = 64 // factors[-1]["y"]
        # Next level would put BOTH below CHUNK_SIZE
        assert last_x >= 64 or last_y >= 64

    def test_scale_factors_symmetric_small(self):
        """Symmetric 128x128: exactly 1 pyramid level before both dims < CHUNK_SIZE."""
        factors = compute_scale_factors((1, 128, 128))
        assert len(factors) == 1
        assert factors[0] == {"z": 1, "y": 2, "x": 2}
