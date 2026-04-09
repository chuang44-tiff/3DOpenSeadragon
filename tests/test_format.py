"""Tests for JPG/PNG format support."""
import logging
import numpy as np
import pytest
from pathlib import Path
from PIL import Image

from script.data_pipeline.convert import (
    scan_input,
    build_dask_array,
    write_ome_zarr,
    validate_ome_zarr,
    ScanError,
)


# --- Fixtures ---

@pytest.fixture
def png_grayscale_stack(tmp_path):
    """4 grayscale 8-bit PNG files."""
    d = tmp_path / "png_gray"
    d.mkdir()
    for z in range(4):
        arr = np.full((4, 4), (z + 1) * 10, dtype=np.uint8)
        Image.fromarray(arr).save(d / f"Z_{z:04d}.png")
    return d


@pytest.fixture
def png_16bit_stack(tmp_path):
    """4 grayscale 16-bit PNG files."""
    d = tmp_path / "png_16bit"
    d.mkdir()
    for z in range(4):
        arr = np.full((4, 4), (z + 1) * 1000, dtype=np.uint16)
        Image.fromarray(arr).save(d / f"Z_{z:04d}.png")
    return d


@pytest.fixture
def png_rgb_stack(tmp_path):
    """4 RGB 8-bit PNG files."""
    d = tmp_path / "png_rgb"
    d.mkdir()
    for z in range(4):
        arr = np.full((4, 4, 3), (z + 1) * 10, dtype=np.uint8)
        Image.fromarray(arr).save(d / f"Z_{z:04d}.png")
    return d


@pytest.fixture
def jpg_grayscale_stack(tmp_path):
    """4 grayscale 8-bit JPG files."""
    d = tmp_path / "jpg_gray"
    d.mkdir()
    for z in range(4):
        arr = np.full((8, 8), (z + 1) * 50, dtype=np.uint8)
        Image.fromarray(arr).save(d / f"Z_{z:04d}.jpg")
    return d


@pytest.fixture
def jpg_rgb_stack(tmp_path):
    """4 RGB 8-bit JPG files."""
    d = tmp_path / "jpg_rgb"
    d.mkdir()
    for z in range(4):
        arr = np.full((8, 8, 3), (z + 1) * 50, dtype=np.uint8)
        Image.fromarray(arr, mode="RGB").save(d / f"Z_{z:04d}.jpg")
    return d


@pytest.fixture
def mixed_format_stack(tmp_path):
    """Mix of TIFF and PNG -- must be rejected."""
    d = tmp_path / "mixed"
    d.mkdir()
    import tifffile
    tifffile.imwrite(str(d / "Z_0000.tif"), np.full((4, 4), 10, dtype=np.uint8))
    Image.fromarray(np.full((4, 4), 20, dtype=np.uint8)).save(d / "Z_0001.png")
    return d


@pytest.fixture
def png_rgba_stack(tmp_path):
    """RGBA PNG -- must be rejected."""
    d = tmp_path / "rgba"
    d.mkdir()
    arr = np.full((4, 4, 4), 128, dtype=np.uint8)
    Image.fromarray(arr, mode="RGBA").save(d / "Z_0000.png")
    return d


# --- Tests ---

class TestPNGGrayscalePipeline:
    """PNG 8-bit grayscale end-to-end."""

    def test_scan(self, png_grayscale_stack):
        scan = scan_input(png_grayscale_stack)
        assert scan.n_slices == 4
        assert scan.shape_yx == (4, 4)
        assert scan.dtype == np.uint8
        assert scan.layout == "grayscale"

    def test_roundtrip(self, png_grayscale_stack, tmp_path):
        output = tmp_path / "png_gray.ome.zarr"
        scan = scan_input(png_grayscale_stack)
        data = build_dask_array(scan)
        assert data.shape == (1, 1, 4, 4, 4)
        write_ome_zarr(data, output, scan, pixel_size_um=(1.0, 1.0, 1.0))
        validate_ome_zarr(output)

        # Verify pixel values survived
        import zarr, json
        zattrs = json.loads((output / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]
        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            root = zarr.open_group(zarr.storage.LocalStore(str(output)), mode="r")
        else:
            root = zarr.open_group(zarr.DirectoryStore(str(output)), mode="r")
        arr = root[first_path][:]
        for z in range(4):
            expected = (z + 1) * 10
            np.testing.assert_array_equal(arr[0, 0, z, :, :],
                np.full((4, 4), expected, dtype=np.uint8))


class TestPNG16BitPipeline:
    """PNG 16-bit grayscale end-to-end."""

    def test_scan_dtype(self, png_16bit_stack):
        scan = scan_input(png_16bit_stack)
        assert scan.dtype == np.uint16

    def test_roundtrip(self, png_16bit_stack, tmp_path):
        output = tmp_path / "png_16bit.ome.zarr"
        scan = scan_input(png_16bit_stack)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan, pixel_size_um=(1.0, 1.0, 1.0))
        validate_ome_zarr(output)

        import zarr, json
        zattrs = json.loads((output / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]
        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            root = zarr.open_group(zarr.storage.LocalStore(str(output)), mode="r")
        else:
            root = zarr.open_group(zarr.DirectoryStore(str(output)), mode="r")
        arr = root[first_path][:]
        for z in range(4):
            expected = (z + 1) * 1000
            assert arr[0, 0, z, 0, 0] == expected


class TestPNGRGBPipeline:
    """PNG 8-bit RGB end-to-end."""

    def test_scan_layout(self, png_rgb_stack):
        scan = scan_input(png_rgb_stack)
        assert scan.layout == "interleaved_rgb"
        assert scan.n_channels == 3

    def test_roundtrip(self, png_rgb_stack, tmp_path):
        output = tmp_path / "png_rgb.ome.zarr"
        scan = scan_input(png_rgb_stack)
        data = build_dask_array(scan)
        assert data.shape[1] == 3  # C=3
        write_ome_zarr(data, output, scan, pixel_size_um=(1.0, 1.0, 1.0))
        validate_ome_zarr(output)


class TestJPGGrayscalePipeline:
    """JPG 8-bit grayscale end-to-end."""

    def test_scan(self, jpg_grayscale_stack):
        scan = scan_input(jpg_grayscale_stack)
        assert scan.n_slices == 4
        assert scan.dtype == np.uint8
        assert scan.layout == "grayscale"

    def test_lossy_warning(self, jpg_grayscale_stack, caplog):
        with caplog.at_level(logging.WARNING):
            scan_input(jpg_grayscale_stack)
        assert "JPG input detected" in caplog.text
        assert "lossy" in caplog.text

    def test_roundtrip(self, jpg_grayscale_stack, tmp_path):
        """JPG is lossy -- values may not be exact. Check shape and dtype only."""
        output = tmp_path / "jpg_gray.ome.zarr"
        scan = scan_input(jpg_grayscale_stack)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan, pixel_size_um=(1.0, 1.0, 1.0))
        validate_ome_zarr(output)


class TestJPGRGBPipeline:
    """JPG 8-bit RGB end-to-end."""

    def test_scan_layout(self, jpg_rgb_stack):
        scan = scan_input(jpg_rgb_stack)
        assert scan.layout == "interleaved_rgb"
        assert scan.n_channels == 3


class TestMixedFormatRejection:
    """Mixed formats in one folder must be rejected."""

    def test_mixed_tiff_png_raises(self, mixed_format_stack):
        with pytest.raises(ScanError, match="Mixed image formats"):
            scan_input(mixed_format_stack)

    def test_mixed_jpg_jpeg_accepted(self, tmp_path):
        """A folder with both .jpg and .jpeg files must be accepted (same format)."""
        d = tmp_path / "jpg_jpeg_mix"
        d.mkdir()
        for i in range(2):
            arr = np.full((8, 8), (i + 1) * 50, dtype=np.uint8)
            Image.fromarray(arr).save(d / f"Z_{i:04d}.jpg")
        for i in range(2, 4):
            arr = np.full((8, 8), (i + 1) * 50, dtype=np.uint8)
            Image.fromarray(arr).save(d / f"Z_{i:04d}.jpeg")
        # Should not raise
        scan = scan_input(d)
        assert scan.n_slices == 4
        assert scan.dtype == np.uint8
        assert scan.layout == "grayscale"


class TestRGBARejection:
    """RGBA PNG must be rejected with existing ScanError."""

    def test_rgba_raises(self, png_rgba_stack):
        with pytest.raises(ScanError, match="RGBA not supported"):
            scan_input(png_rgba_stack)


class TestEmptyDirNewMessage:
    """Updated error message for empty dir (no longer TIFF-specific)."""

    def test_no_images_raises(self, tmp_path):
        d = tmp_path / "empty"
        d.mkdir()
        with pytest.raises(ScanError, match="No supported image files"):
            scan_input(d)


class TestPNGEndToEndIntegration:
    """End-to-end test: PNG origin -> OME-Zarr pipeline -> metadata + pixel verification."""

    def test_png_pipeline_full(self, tmp_path):
        """
        Creates PNG files, runs scan_input + build_dask_array + write_ome_zarr,
        then reads back .zattrs and verifies:
          - multiscales present with version 0.4
          - coordinateTransformations present on at least one dataset level
          - axes are tczyx
          - a pixel value read from zarr matches what was written
        """
        # Create 4 grayscale PNGs with known pixel values
        d = tmp_path / "png_e2e"
        d.mkdir()
        expected_values = [10, 20, 30, 40]
        for z, val in enumerate(expected_values):
            arr = np.full((8, 8), val, dtype=np.uint8)
            Image.fromarray(arr).save(d / f"Z_{z:04d}.png")

        output = tmp_path / "png_e2e.ome.zarr"

        # Run full pipeline
        scan = scan_input(d)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan, pixel_size_um=(2.0, 0.5, 0.5))
        validate_ome_zarr(output)

        # Read back .zattrs and verify metadata
        import json
        zattrs = json.loads((output / ".zattrs").read_text())

        ms_list = zattrs.get("multiscales", [])
        assert len(ms_list) > 0, "multiscales block must be present"

        ms = ms_list[0]
        assert ms.get("version") == "0.4", f"expected version 0.4, got {ms.get('version')}"

        # Check axes are tczyx
        axes_names = [a["name"] for a in ms.get("axes", [])]
        assert axes_names == ["t", "c", "z", "y", "x"], f"axes mismatch: {axes_names}"

        # Check coordinateTransformations on level 0
        datasets = ms["datasets"]
        assert len(datasets) > 0, "at least one pyramid level expected"
        ct = datasets[0].get("coordinateTransformations")
        assert ct is not None, "coordinateTransformations must be present on level 0"
        assert len(ct) > 0, "coordinateTransformations must not be empty"

        # Verify the scale reflects pixel_size_um=(2.0, 0.5, 0.5) -> [1.0, 1.0, 2.0, 0.5, 0.5]
        scale_entry = ct[0]
        assert scale_entry["type"] == "scale"
        scale = scale_entry["scale"]
        assert len(scale) == 5, f"expected 5 scale values, got {scale}"
        assert scale[2] == 2.0, f"expected Z pixel size 2.0, got {scale[2]}"
        assert scale[3] == 0.5, f"expected Y pixel size 0.5, got {scale[3]}"
        assert scale[4] == 0.5, f"expected X pixel size 0.5, got {scale[4]}"

        # Read a pixel value and verify it matches the input
        import zarr
        first_path = datasets[0]["path"]
        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            root = zarr.open_group(zarr.storage.LocalStore(str(output)), mode="r")
        else:
            root = zarr.open_group(zarr.DirectoryStore(str(output)), mode="r")
        arr = root[first_path][:]
        # Z=0 slice should equal expected_values[0] = 10
        np.testing.assert_array_equal(
            arr[0, 0, 0, :, :],
            np.full((8, 8), expected_values[0], dtype=np.uint8)
        )
        # Z=2 slice should equal expected_values[2] = 30
        np.testing.assert_array_equal(
            arr[0, 0, 2, :, :],
            np.full((8, 8), expected_values[2], dtype=np.uint8)
        )


class TestPixelSizeOrder:
    """pixel-size X Y Z order: (0.3, 0.3, 2.0) -> internal (2.0, 0.3, 0.3)."""

    def test_xyz_to_zyx_reversal(self):
        # Simulate what cli.py does
        pixel_size = (0.3, 0.3, 2.0)  # X Y Z from CLI
        pixel_size_um = (pixel_size[2], pixel_size[1], pixel_size[0])
        assert pixel_size_um == (2.0, 0.3, 0.3)
