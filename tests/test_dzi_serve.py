"""Tests for DZI serve integration.

Verifies that script/serve.py correctly serves DZI output:
  - datasets.json returns ["dzi"] sentinel
  - dzi_manifest.json is served as JSON
  - .dzi files are served as application/xml
  - JPEG tile files are served as image/jpeg

Requires pyvips + libvips installed.
"""

import json
import socket
import threading
import time
from http.server import HTTPServer
from pathlib import Path
from urllib.request import urlopen, Request
from urllib.error import URLError

import numpy as np
import pytest
import tifffile

# Skip the entire module if pyvips is not available
pyvips = pytest.importorskip("pyvips")

from script.data_pipeline.convert import scan_input
from script.data_pipeline.dzi_writer import (
    require_pyvips,
    write_dzi_xy,
    write_dzi_xz,
    write_dzi_yz,
    write_dzi_manifest,
)
from script.serve import ZarrViewerHandler, ThreadedHTTPServer

# Skip if pyvips smoke test fails (e.g., GLib conflict between Homebrew and conda)
try:
    require_pyvips()
except (RuntimeError, Exception):
    pytest.skip("pyvips smoke test failed (likely GLib library conflict)", allow_module_level=True)


def _find_free_port() -> int:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("", 0))
            return s.getsockname()[1]
    except OSError as exc:
        pytest.skip(f"Cannot bind socket (restricted env?): {exc}")


@pytest.fixture(scope="module")
def dzi_bundle(tmp_path_factory):
    """Generate a tiny DZI output bundle for serving tests."""
    tiff_dir = tmp_path_factory.mktemp("tiffs")
    for z in range(4):
        img = np.full((4, 4), (z + 1) * 10, dtype=np.uint8)
        tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

    output_dir = tmp_path_factory.mktemp("dzi_bundle")
    scan = scan_input(tiff_dir)
    write_dzi_xy(scan, output_dir)
    write_dzi_xz(scan, output_dir)
    write_dzi_yz(scan, output_dir)
    write_dzi_manifest(scan, output_dir, pixel_size=(0.75, 0.75, 5.0))

    # Write datasets.json with DZI sentinel (as the CLI does)
    (output_dir / "datasets.json").write_text(json.dumps(["dzi"]))

    return output_dir


@pytest.fixture(scope="module")
def serve_dzi(dzi_bundle):
    """Start a threaded HTTP server serving the DZI bundle, yield (port, base_url)."""
    port = _find_free_port()

    server = ThreadedHTTPServer(("", port), ZarrViewerHandler)
    server.zarr_path = dzi_bundle
    server.is_dir_mode = True
    server.zarr_names = ["dzi"]
    server.single_bundle_name = "dzi"
    server.port = port
    server.viewer_dir = dzi_bundle  # serve from bundle dir itself

    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    # Wait for server to be ready
    base = f"http://localhost:{port}"
    for _ in range(20):
        try:
            urlopen(f"{base}/datasets.json", timeout=1)
            break
        except (URLError, ConnectionRefusedError):
            time.sleep(0.1)

    yield port, base

    server.shutdown()


class TestDziServe:
    """Integration tests: DZI output served via script/serve.py handler."""

    def test_datasets_json_returns_dzi_sentinel(self, serve_dzi):
        """datasets.json returns ["dzi"] to trigger DZI mode in viewer."""
        _, base = serve_dzi
        resp = urlopen(f"{base}/datasets.json", timeout=5)
        assert resp.status == 200
        data = json.loads(resp.read())
        assert data == ["dzi"]

    def test_dzi_manifest_returns_json(self, serve_dzi):
        """dzi_manifest.json is served with valid JSON content."""
        _, base = serve_dzi
        resp = urlopen(f"{base}/dzi_manifest.json", timeout=5)
        assert resp.status == 200
        manifest = json.loads(resp.read())
        assert manifest["format"] == "dzi"
        assert "axes" in manifest
        assert manifest["axes"]["xy"]["slices"] == 4

    def test_dzi_file_served_as_xml(self, serve_dzi):
        """XY DZI file is served with application/xml content type."""
        _, base = serve_dzi
        resp = urlopen(f"{base}/dzi/xy/z0000.dzi", timeout=5)
        assert resp.status == 200
        ct = resp.headers.get("Content-Type", "")
        assert "xml" in ct.lower(), f"Expected XML content type, got: {ct}"
        body = resp.read()
        assert b"Image" in body  # DZI XML contains <Image> element

    def test_tile_jpeg_served(self, serve_dzi):
        """JPEG tile file is served with image/jpeg content type."""
        _, base = serve_dzi
        # The 4x4 image produces a small pyramid; level 0 tile should exist
        resp = urlopen(f"{base}/dzi/xy/z0000_files/0/0_0.jpg", timeout=5)
        assert resp.status == 200
        ct = resp.headers.get("Content-Type", "")
        assert "jpeg" in ct.lower() or "jpg" in ct.lower(), f"Expected JPEG content type, got: {ct}"
        body = resp.read()
        assert len(body) > 0, "JPEG tile should be non-empty"
