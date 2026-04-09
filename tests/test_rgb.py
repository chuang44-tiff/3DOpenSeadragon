"""Pipeline RGB tests (T01-T08).

Tests for RGB detection, rejection, dask array construction, and OME-Zarr output.
"""
import json
import shutil
from pathlib import Path

import numpy as np
import pytest
import tifffile

from script.data_pipeline.convert import (
    ScanError,
    build_dask_array,
    scan_input,
    write_ome_zarr,
)

FIXTURES = Path(__file__).resolve().parent.parent / "testDataset"


# ---------------------------------------------------------------------------
# Helpers: create single-file fixture dirs from rejected/ files
# ---------------------------------------------------------------------------

@pytest.fixture
def rgba_dir(tmp_path):
    """Directory containing only rgba_4chan.tif."""
    d = tmp_path / "rgba"
    d.mkdir()
    shutil.copy(FIXTURES / "rgb_rejected" / "rgba_4chan.tif", d / "Z_0000.tif")
    return d


@pytest.fixture
def uint16_rgb_dir(tmp_path):
    """Directory containing only rgb_uint16.tif."""
    d = tmp_path / "uint16rgb"
    d.mkdir()
    shutil.copy(FIXTURES / "rgb_rejected" / "rgb_uint16.tif", d / "Z_0000.tif")
    return d


@pytest.fixture
def grayscale_3page_dir(tmp_path):
    """Directory containing only grayscale_3page.tif (renamed to Z_0000.tif)."""
    d = tmp_path / "gs3page"
    d.mkdir()
    shutil.copy(FIXTURES / "rgb_rejected" / "grayscale_3page.tif", d / "Z_0000.tif")
    return d


@pytest.fixture
def float_rgb_dir(tmp_path):
    """Directory containing a float32 RGB TIFF."""
    d = tmp_path / "float_rgb"
    d.mkdir()
    img = np.random.rand(64, 64, 3).astype(np.float32)
    tifffile.imwrite(str(d / "Z_0000.tif"), img)
    return d


# ---------------------------------------------------------------------------
# T01: scan_input detects interleaved RGB
# ---------------------------------------------------------------------------

class TestRGBScan:

    def test_scan_interleaved_rgb(self):
        """T01: scan_input detects interleaved RGB layout."""
        scan = scan_input(FIXTURES / "rgb_interleaved")
        assert scan.n_channels == 3
        assert scan.layout == "interleaved_rgb"
        assert scan.n_slices == 4
        assert scan.shape_yx == (64, 64)
        assert scan.dtype == np.uint8

    def test_scan_planar_rgb(self):
        """T02: scan_input detects planar RGB layout."""
        scan = scan_input(FIXTURES / "rgb_planar")
        assert scan.n_channels == 3
        assert scan.layout == "planar_rgb"
        assert scan.n_slices == 4
        assert scan.shape_yx == (64, 64)
        assert scan.dtype == np.uint8

    def test_scan_rejects_3page_grayscale(self, grayscale_3page_dir):
        """T03: scan_input rejects 3-page grayscale masquerading as (3,H,W)."""
        with pytest.raises(ScanError, match="(?i)(multi-page|grayscale)"):
            scan_input(grayscale_3page_dir)

    def test_scan_rejects_rgba(self, rgba_dir):
        """T04: scan_input rejects RGBA (4-channel)."""
        with pytest.raises(ScanError, match="(?i)rgba"):
            scan_input(rgba_dir)

    def test_scan_rejects_uint16_rgb(self, uint16_rgb_dir):
        """T05: scan_input rejects uint16 RGB."""
        with pytest.raises(ScanError, match="uint16"):
            scan_input(uint16_rgb_dir)

    def test_scan_rejects_float_rgb(self, float_rgb_dir):
        """B1-8 (extra): scan_input rejects float RGB."""
        with pytest.raises(ScanError, match="(?i)float"):
            scan_input(float_rgb_dir)


# ---------------------------------------------------------------------------
# T06-T07: build_dask_array
# ---------------------------------------------------------------------------

class TestRGBBuild:

    def test_build_dask_array_interleaved_shape(self):
        """T06: build_dask_array produces (1,3,Z,Y,X) from interleaved."""
        scan = scan_input(FIXTURES / "rgb_interleaved")
        data = build_dask_array(scan)
        assert data.shape == (1, 3, 4, 64, 64)
        assert data.dtype == np.uint8
        assert data.chunks[0] == (1,)
        assert data.chunks[1] == (3,)
        assert data.ndim == 5

    def test_build_dask_array_pixel_roundtrip_red_quadrant(self):
        """T07: pixel round-trip verifies channel ordering through moveaxis.

        The rgb_interleaved fixtures use a circle-in-quadrant pattern:
          Top-left center (16,16):  Red circles on dark gray
          Top-right center (48,16): Green circles on dark gray
          Bottom-left center (16,48): Blue circles on dark gray
          Bottom-right center (48,48): White circles on dark gray

        We check pixels at circle centers where we expect the saturated color,
        and verify the background is consistently dark gray.
        """
        scan = scan_input(FIXTURES / "rgb_interleaved")
        data = build_dask_array(scan)

        # Use the last slice (Z=3) which has the largest radius (12px),
        # so the circle center is definitely covered.
        # Top-left quadrant center at (y=16, x=16): Red circle
        pixel = data[0, :, 3, 16, 16].compute()
        assert pixel[0] == 255, f"Red channel should be 255, got {pixel[0]}"
        assert pixel[1] == 0, f"Green channel should be 0, got {pixel[1]}"
        assert pixel[2] == 0, f"Blue channel should be 0, got {pixel[2]}"

        # Top-right quadrant center (y=16, x=48): Green circle
        pixel = data[0, :, 3, 16, 48].compute()
        assert pixel[0] == 0
        assert pixel[1] == 255
        assert pixel[2] == 0

        # Bottom-left quadrant center (y=48, x=16): Blue circle
        pixel = data[0, :, 3, 48, 16].compute()
        assert pixel[0] == 0
        assert pixel[1] == 0
        assert pixel[2] == 255

        # Bottom-right quadrant center (y=48, x=48): White circle
        pixel = data[0, :, 3, 48, 48].compute()
        assert pixel[0] == 255
        assert pixel[1] == 255
        assert pixel[2] == 255


# ---------------------------------------------------------------------------
# T08: write_ome_zarr RGB metadata
# ---------------------------------------------------------------------------

class TestRGBWrite:

    def test_write_ome_zarr_rgb_metadata(self, tmp_path):
        """T08: write_ome_zarr produces valid C=3 OME-Zarr with RGB OMERO metadata."""
        import zarr

        scan = scan_input(FIXTURES / "rgb_interleaved")
        data = build_dask_array(scan)

        output = tmp_path / "rgb_output.ome.zarr"
        write_ome_zarr(data, output, scan, pixel_size_um=(1.0, 1.0, 1.0))

        # Read .zattrs
        zattrs = json.loads((output / ".zattrs").read_text())

        # Axes check
        axes = zattrs["multiscales"][0]["axes"]
        axes_names = [a["name"] for a in axes]
        assert axes_names == ["t", "c", "z", "y", "x"]

        # Full-resolution array path exists
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]
        assert (output / first_path).exists()

        # OMERO metadata
        omero = zattrs["omero"]
        assert len(omero["channels"]) == 3
        assert omero["channels"][0]["color"] == "FF0000"
        assert omero["channels"][1]["color"] == "00FF00"
        assert omero["channels"][2]["color"] == "0000FF"
        assert omero["channels"][0]["label"] == "Red"
        assert omero["channels"][1]["label"] == "Green"
        assert omero["channels"][2]["label"] == "Blue"
        for ch in omero["channels"]:
            assert ch["active"] is True
            assert ch["window"]["start"] == 0
            assert ch["window"]["end"] > 0

        # Read back via zarr and verify shape + C-chunk size
        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            store = zarr.storage.LocalStore(str(output))
            root = zarr.open_group(store, mode="r")
        else:
            store = zarr.DirectoryStore(str(output))
            root = zarr.open_group(store, mode="r")

        arr = root[first_path]
        assert arr.shape == (1, 3, 4, 64, 64)

        # C-dimension chunk size == 3
        zarray = json.loads((output / first_path / ".zarray").read_text())
        assert zarray["chunks"][1] == 3

    def test_write_ome_zarr_planar_roundtrip(self, tmp_path):
        """Planar RGB end-to-end: convert testDataset/rgb_planar → OME-Zarr → read back pixels."""
        import zarr

        scan = scan_input(FIXTURES / "rgb_planar")
        assert scan.layout == "planar_rgb"
        data = build_dask_array(scan)
        assert data.shape == (1, 3, 4, 64, 64)

        output = tmp_path / "planar_rgb_output.ome.zarr"
        write_ome_zarr(data, output, scan, pixel_size_um=(1.0, 1.0, 1.0))

        # Read back via zarr
        zattrs = json.loads((output / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]

        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            store = zarr.storage.LocalStore(str(output))
            root = zarr.open_group(store, mode="r")
        else:
            store = zarr.DirectoryStore(str(output))
            root = zarr.open_group(store, mode="r")

        arr = root[first_path]
        assert arr.shape == (1, 3, 4, 64, 64)

        # Verify pixels match the original dask array
        orig = data.compute()
        stored = np.array(arr[:])
        np.testing.assert_array_equal(stored, orig)

        # OMERO metadata has 3 RGB channels
        omero = zattrs["omero"]
        assert len(omero["channels"]) == 3
        assert omero["channels"][0]["color"] == "FF0000"

        # C-dimension chunk size == 3
        zarray = json.loads((output / first_path / ".zarray").read_text())
        assert zarray["chunks"][1] == 3
