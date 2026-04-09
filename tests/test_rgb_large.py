"""Large dataset stress tests (T15-T19).

Uses fixtures from testDataset/rgb_large/ (50x 512x512x3 uint8).
"""
import json
import os
import platform
import subprocess
import sys
try:
    import resource
except ImportError:
    resource = None  # Unix-only; test skips on Windows
import socket
import threading
import time
from http.server import HTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.request import urlopen

import numpy as np
import pytest
import zarr

from script.data_pipeline.convert import (
    build_dask_array,
    scan_input,
    write_ome_zarr,
)

FIXTURES = Path(__file__).resolve().parent.parent / "testDataset"
RGB_LARGE = FIXTURES / "rgb_large"


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


def _find_free_port() -> int:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("", 0))
            return s.getsockname()[1]
    except OSError as exc:
        pytest.skip(f"Cannot bind socket (restricted env?): {exc}")


# ---------------------------------------------------------------------------
# Session-scoped fixture: convert once, reuse across T15-T19
# ---------------------------------------------------------------------------

@pytest.fixture(scope="module")
def large_rgb_output(tmp_path_factory):
    """Convert rgb_large/ to OME-Zarr once for the whole module."""
    if not RGB_LARGE.exists():
        pytest.skip("rgb_large fixtures not generated; run script/generate_rgb_fixtures.py")
    output = tmp_path_factory.mktemp("large_rgb") / "large_rgb.ome.zarr"
    scan = scan_input(RGB_LARGE)
    data = build_dask_array(scan)
    write_ome_zarr(data, output, scan, pixel_size_um=(1.0, 1.0, 1.0))
    return output, scan, data


# ---------------------------------------------------------------------------
# T15: Convert 50x 512x512 RGB to OME-Zarr without OOM
# ---------------------------------------------------------------------------

@pytest.mark.slow
class TestRGBLarge:

    def test_large_rgb_pipeline_converts(self, large_rgb_output):
        """T15: Full pipeline completes without error on 50-slice RGB dataset."""
        output, scan, data = large_rgb_output
        assert scan.n_slices == 50
        assert scan.n_channels == 3
        assert scan.layout == "interleaved_rgb"
        assert scan.shape_yx == (512, 512)
        assert data.shape == (1, 3, 50, 512, 512)
        assert (output / ".zattrs").exists()
        assert (output / ".zgroup").exists()

    # -----------------------------------------------------------------------
    # T16: Output validation + pixel round-trip
    # -----------------------------------------------------------------------

    def test_large_rgb_output_validation(self, large_rgb_output):
        """T16: Output has C=3, correct chunks, and 5 pixel round-trip checks."""
        output, scan, data = large_rgb_output

        zattrs = json.loads((output / ".zattrs").read_text())
        axes = zattrs["multiscales"][0]["axes"]
        axes_names = [a["name"] for a in axes]
        assert axes_names == ["t", "c", "z", "y", "x"]

        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]

        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            store = zarr.storage.LocalStore(str(output))
            root = zarr.open_group(store, mode="r")
        else:
            store = zarr.DirectoryStore(str(output))
            root = zarr.open_group(store, mode="r")

        arr = root[first_path]
        assert arr.shape == (1, 3, 50, 512, 512)

        # C-dimension chunk size == 3
        zarray = json.loads((output / first_path / ".zarray").read_text())
        assert zarray["chunks"][1] == 3

        # Pixel round-trip: 5 specific assertions from spec
        # Red channel: horizontal gradient 0-255
        assert arr[0, 0, 25, 0, 0] == 0, "R=0 at left edge"
        assert arr[0, 0, 25, 0, 511] == 255, "R=255 at right edge"
        # Green channel: vertical gradient 0-255
        assert arr[0, 1, 25, 511, 0] == 255, "G=255 at bottom edge"
        # Blue channel: 100x100 solid blue square at (200:300, 200:300)
        assert arr[0, 2, 25, 250, 250] == 255, "Blue square center"
        assert arr[0, 2, 25, 100, 100] == 0, "Blue absent outside square"

    # -----------------------------------------------------------------------
    # T17: Peak memory < 1 GB
    # -----------------------------------------------------------------------

    def test_large_rgb_memory_budget(self, tmp_path):
        """T17: Peak memory < 1 GB during conversion (subprocess-isolated)."""
        if resource is None:
            pytest.skip("resource module not available")
        if not RGB_LARGE.exists():
            pytest.skip("rgb_large fixtures not generated")

        output = tmp_path / "mem_test.ome.zarr"
        script = tmp_path / "measure_mem.py"
        # Use forward slashes to avoid Windows backslash escaping issues
        input_str = str(RGB_LARGE).replace("\\", "/")
        output_str = str(output).replace("\\", "/")
        script.write_text(
            "import json, resource, platform\n"
            "from pathlib import Path\n"
            "from script.data_pipeline.convert import scan_input, build_dask_array, write_ome_zarr\n"
            f'scan = scan_input(Path("{input_str}"))\n'
            "data = build_dask_array(scan)\n"
            f'write_ome_zarr(data, Path("{output_str}"), scan, pixel_size_um=(1,1,1))\n'
            "rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss\n"
            "system = platform.system()\n"
            'print(json.dumps({"rss": rss, "system": system}))\n'
        )
        project_root = str(Path(__file__).resolve().parent.parent)
        env = {**os.environ, "PYTHONPATH": project_root}
        result = subprocess.run(
            [sys.executable, str(script)],
            capture_output=True, text=True, timeout=120, env=env,
        )
        assert result.returncode == 0, f"Subprocess failed: {result.stderr}"
        data = json.loads(result.stdout.strip())
        # macOS: ru_maxrss in bytes; Linux: in KB
        divisor = 1 if data["system"] == "Darwin" else 1024
        rss_bytes = data["rss"] * divisor
        assert rss_bytes < 1_000_000_000, f"Peak RSS {rss_bytes/1e6:.0f} MB exceeds 1 GB"

    # -----------------------------------------------------------------------
    # T18: Serve and fetch .zattrs via HTTP
    # -----------------------------------------------------------------------

    def test_large_rgb_serve_zattrs(self, large_rgb_output):
        """T18: OME-Zarr is servable as static files; .zattrs is valid JSON."""
        output, _, _ = large_rgb_output
        port = _find_free_port()
        serve_dir = str(output.parent)

        handler = type(
            "_Handler",
            (_QuietHandler,),
            {"__init__": lambda self, *a, **kw: _QuietHandler.__init__(self, *a, directory=serve_dir, **kw)},
        )

        server = HTTPServer(("127.0.0.1", port), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        try:
            zarr_name = output.name
            url = f"http://127.0.0.1:{port}/{zarr_name}/.zattrs"

            for attempt in range(10):
                try:
                    resp = urlopen(url, timeout=2)
                    break
                except Exception:
                    if attempt == 9:
                        raise
                    time.sleep(0.1)

            body = json.loads(resp.read())
            assert "multiscales" in body
            assert len(body["multiscales"]) >= 1
            assert len(body["multiscales"][0]["axes"]) == 5
            assert "omero" in body
            assert len(body["omero"]["channels"]) == 3
        finally:
            server.shutdown()

    # -----------------------------------------------------------------------
    # T19: Chunk fetch + decode in < 2 seconds
    # -----------------------------------------------------------------------

    def test_large_rgb_chunk_latency(self, large_rgb_output):
        """T19: Chunk fetch + decompress completes in under 2 seconds."""
        import numcodecs

        output, _, _ = large_rgb_output
        port = _find_free_port()
        serve_dir = str(output.parent)

        handler = type(
            "_Handler",
            (_QuietHandler,),
            {"__init__": lambda self, *a, **kw: _QuietHandler.__init__(self, *a, directory=serve_dir, **kw)},
        )

        server = HTTPServer(("127.0.0.1", port), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        try:
            zarr_name = output.name
            first_path = json.loads((output / ".zattrs").read_text())["multiscales"][0]["datasets"][0]["path"]
            zarray = json.loads((output / first_path / ".zarray").read_text())
            sep = zarray.get("dimension_separator", ".")
            chunk_path = f"0{sep}0{sep}0{sep}0{sep}0"

            url = f"http://127.0.0.1:{port}/{zarr_name}/{first_path}/{chunk_path}"

            # Wait for server to be ready
            for attempt in range(10):
                try:
                    start = time.perf_counter()
                    resp = urlopen(url, timeout=5)
                    raw_bytes = resp.read()
                    elapsed = time.perf_counter() - start
                    break
                except Exception:
                    if attempt == 9:
                        raise
                    time.sleep(0.1)

            assert elapsed < 2.0, f"Chunk fetch took {elapsed:.2f}s, exceeds 2s budget"
            assert len(raw_bytes) > 0

            # Verify decodability
            compressor_config = zarray.get("compressor", None)
            if compressor_config:
                compressor = numcodecs.get_codec(compressor_config)
                decoded = compressor.decode(raw_bytes)
            else:
                decoded = raw_bytes
            assert len(decoded) > 0

        finally:
            server.shutdown()
