"""Tests for DZI pipeline (--format dzi).

Uses the tiny_uint8 fixture (4x 4x4 uint8 TIFFs) for fast, deterministic testing.
Requires pyvips + libvips installed.
"""

import json
import xml.etree.ElementTree as ET
from pathlib import Path
from unittest.mock import patch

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
    _ensure_rgb_uint8,
    _compute_aniso_vscale,
)

# Skip if pyvips smoke test fails (e.g., GLib conflict between Homebrew and conda)
try:
    require_pyvips()
except (RuntimeError, Exception):
    pytest.skip("pyvips smoke test failed (likely GLib library conflict)", allow_module_level=True)
from script.data_pipeline._constants import DZI_TILE_SIZE, DZI_OVERLAP


@pytest.fixture
def dzi_tiny_stack(tmp_path):
    """Create 4x 4x4 uint8 TIFFs for DZI testing."""
    tiff_dir = tmp_path / "tiffs"
    tiff_dir.mkdir()
    for z in range(4):
        img = np.full((4, 4), (z + 1) * 10, dtype=np.uint8)
        tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)
    return tiff_dir


@pytest.fixture
def dzi_output(tmp_path, dzi_tiny_stack):
    """Run full DZI generation on tiny stack and return (output_dir, scan)."""
    output_dir = tmp_path / "output"
    output_dir.mkdir()
    scan = scan_input(dzi_tiny_stack)
    write_dzi_xy(scan, output_dir)
    write_dzi_xz(scan, output_dir)
    write_dzi_yz(scan, output_dir)
    write_dzi_manifest(scan, output_dir, pixel_size=(0.75, 0.75, 5.0))
    return output_dir, scan


class TestDziXY:
    """Test 1-2: XY DZI generation."""

    def test_dzi_file_exists_and_valid_xml(self, dzi_output):
        """Test 1: XY DZI .dzi file exists and is valid XML."""
        output_dir, scan = dzi_output
        dzi_file = output_dir / "dzi" / "xy" / "z0000.dzi"
        assert dzi_file.exists(), f"Expected {dzi_file} to exist"

        # Parse as XML
        tree = ET.parse(dzi_file)
        root = tree.getroot()
        # DZI XML has a Size element with Width and Height
        ns = root.tag.split('}')[0] + '}' if '}' in root.tag else ''
        size_el = root.find(f'{ns}Size')
        assert size_el is not None, "DZI XML should have a Size element"
        assert int(size_el.get('Width')) == 4
        assert int(size_el.get('Height')) == 4

    def test_correct_slice_count(self, dzi_output):
        """Test 2: XY DZI correct slice count (4 slices -> 4 DZIs)."""
        output_dir, scan = dzi_output
        xy_dir = output_dir / "dzi" / "xy"
        dzi_files = sorted(xy_dir.glob("*.dzi"))
        assert len(dzi_files) == 4, f"Expected 4 XY DZIs, got {len(dzi_files)}"


class TestDziXZ:
    """Test 3: XZ DZI generation."""

    def test_xz_dzi_exists_for_y0(self, dzi_output):
        """Test 3: XZ DZI .dzi file exists for y=0."""
        output_dir, scan = dzi_output
        dzi_file = output_dir / "dzi" / "xz" / "y0000.dzi"
        assert dzi_file.exists(), f"Expected {dzi_file} to exist"
        # Should have H (4) DZIs total
        xz_dir = output_dir / "dzi" / "xz"
        dzi_files = sorted(xz_dir.glob("*.dzi"))
        assert len(dzi_files) == 4, f"Expected 4 XZ DZIs (H=4), got {len(dzi_files)}"


class TestDziYZ:
    """Test 4: YZ DZI generation."""

    def test_yz_dzi_exists_for_x0(self, dzi_output):
        """Test 4: YZ DZI .dzi file exists for x=0."""
        output_dir, scan = dzi_output
        dzi_file = output_dir / "dzi" / "yz" / "x0000.dzi"
        assert dzi_file.exists(), f"Expected {dzi_file} to exist"
        # Should have W (4) DZIs total
        yz_dir = output_dir / "dzi" / "yz"
        dzi_files = sorted(yz_dir.glob("*.dzi"))
        assert len(dzi_files) == 4, f"Expected 4 YZ DZIs (W=4), got {len(dzi_files)}"


class TestDziRGB:
    """Test 5-6: RGB output and grayscale promotion."""

    def test_jpeg_tiles_are_rgb(self, dzi_output):
        """Test 5: JPEG tiles are 3-band RGB output."""
        output_dir, scan = dzi_output
        # Find any JPEG tile file
        tiles_dir = output_dir / "dzi" / "xy" / "z0000_files"
        assert tiles_dir.exists(), f"Expected tiles dir {tiles_dir}"
        jpg_files = list(tiles_dir.rglob("*.jpg")) + list(tiles_dir.rglob("*.jpeg"))
        assert len(jpg_files) > 0, "Expected at least one JPEG tile"

        # Read a tile and check it's RGB
        tile_img = pyvips.Image.new_from_file(str(jpg_files[0]))
        assert tile_img.bands == 3, f"Expected 3-band tile, got {tile_img.bands}"

    def test_grayscale_promoted_to_rgb(self, tmp_path):
        """Test 6: Grayscale images are promoted to 3-band RGB."""
        # Create a single-band grayscale image in pyvips
        gray = pyvips.Image.new_from_memory(
            bytes([128] * 4 * 4), 4, 4, 1, 'uchar'
        )
        assert gray.bands == 1
        rgb = _ensure_rgb_uint8(gray)
        assert rgb.bands == 3


class TestDziManifest:
    """Test 7-8: Manifest files."""

    def test_manifest_schema(self, dzi_output):
        """Test 7: dzi_manifest.json has correct schema."""
        output_dir, scan = dzi_output
        manifest_path = output_dir / "dzi_manifest.json"
        assert manifest_path.exists()

        manifest = json.loads(manifest_path.read_text())
        assert manifest["format"] == "dzi"
        assert "axes" in manifest
        assert manifest["axes"]["xy"]["slices"] == 4
        assert manifest["axes"]["xy"]["prefix"] == "z"
        assert manifest["axes"]["xy"]["pad"] == 4
        assert manifest["axes"]["xz"]["slices"] == 4  # H=4
        assert manifest["axes"]["xz"]["prefix"] == "y"
        assert manifest["axes"]["yz"]["slices"] == 4  # W=4
        assert manifest["axes"]["yz"]["prefix"] == "x"
        assert manifest["pixelSize"] == [0.75, 0.75, 5.0]

    def test_datasets_json_sentinel(self, dzi_output):
        """Test 8: datasets.json contains "dzi" sentinel string."""
        output_dir, scan = dzi_output
        ds_path = output_dir / "datasets.json"
        assert ds_path.exists()

        ds = json.loads(ds_path.read_text())
        assert isinstance(ds, list)
        assert len(ds) == 1
        assert ds[0] == "dzi"


class TestDziImportGuard:
    """Test 9: require_pyvips error when missing."""

    def test_require_pyvips_error_when_missing(self):
        """Test 9: require_pyvips raises ImportError with install instructions."""
        import script.data_pipeline.dzi_writer as dzi_mod
        original = dzi_mod.pyvips
        try:
            dzi_mod.pyvips = None
            with pytest.raises(ImportError, match="pyvips is required"):
                require_pyvips()
        finally:
            dzi_mod.pyvips = original


class TestDziJpgInput:
    """Test 10: JPG input reads correctly."""

    def test_jpg_input_reads(self, tmp_path):
        """Test 10: JPG input files can be read by the DZI writer."""
        # Create a small JPG using pyvips
        jpg_dir = tmp_path / "jpgs"
        jpg_dir.mkdir()
        for z in range(2):
            img = pyvips.Image.new_from_memory(
                bytes([(z + 1) * 50] * 4 * 4 * 3), 4, 4, 3, 'uchar'
            )
            img.write_to_file(str(jpg_dir / f"slice_{z:04d}.jpg[Q=95]"))

        # Use scan_input to read them
        scan = scan_input(jpg_dir)
        assert scan.n_slices == 2

        # Generate XY DZI
        output_dir = tmp_path / "output"
        output_dir.mkdir()
        write_dzi_xy(scan, output_dir)
        dzi_file = output_dir / "dzi" / "xy" / "z0000.dzi"
        assert dzi_file.exists()


class TestAnisotropyVscale:
    """Tests 11-16: Anisotropy correction in XZ/YZ DZI tiles."""

    def test_compute_aniso_vscale_xz(self):
        """Test 11: _compute_aniso_vscale returns pz/px for xz axis."""
        # pixel_size = (X, Y, Z) = (0.75, 0.75, 5.0)
        ratio = _compute_aniso_vscale((0.75, 0.75, 5.0), 'xz')
        assert abs(ratio - 5.0 / 0.75) < 0.01, f"Expected ~6.67, got {ratio}"

    def test_compute_aniso_vscale_yz(self):
        """Test 12: _compute_aniso_vscale returns pz/py for yz axis."""
        ratio = _compute_aniso_vscale((0.5, 1.0, 5.0), 'yz')
        assert abs(ratio - 5.0 / 1.0) < 0.01, f"Expected 5.0, got {ratio}"

    def test_compute_aniso_vscale_none(self):
        """Test 13: _compute_aniso_vscale returns 1.0 when pixel_size is None."""
        ratio = _compute_aniso_vscale(None, 'xz')
        assert ratio == 1.0

    def test_compute_aniso_vscale_isotropic(self):
        """Test 14: _compute_aniso_vscale returns 1.0 for isotropic data."""
        ratio = _compute_aniso_vscale((1.0, 1.0, 1.0), 'xz')
        assert ratio == 1.0

    def test_compute_aniso_vscale_z_smaller(self):
        """Test 15: _compute_aniso_vscale returns 1.0 when pz < px (ratio < 1)."""
        ratio = _compute_aniso_vscale((5.0, 5.0, 1.0), 'xz')
        assert ratio == 1.0

    def test_xz_dzi_stretched_by_anisotropy(self, tmp_path):
        """Test 16: XZ DZI tiles are vertically stretched when pixel_size given."""
        # Create 8x 8x8 TIFFs (Z=8, H=8, W=8)
        tiff_dir = tmp_path / "tiffs"
        tiff_dir.mkdir()
        for z in range(8):
            img = np.full((8, 8), (z + 1) * 10, dtype=np.uint8)
            tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

        scan = scan_input(tiff_dir)
        output_dir = tmp_path / "output"
        output_dir.mkdir()

        # pixel_size = (X=1.0, Y=1.0, Z=4.0) → XZ vscale = 4.0
        write_dzi_xz(scan, output_dir, pixel_size=(1.0, 1.0, 4.0))

        # Check the DZI XML: Height should be Z * vscale = 8 * 4 = 32
        dzi_file = output_dir / "dzi" / "xz" / "y0000.dzi"
        assert dzi_file.exists()
        tree = ET.parse(dzi_file)
        root = tree.getroot()
        ns = root.tag.split('}')[0] + '}' if '}' in root.tag else ''
        size_el = root.find(f'{ns}Size')
        height = int(size_el.get('Height'))
        width = int(size_el.get('Width'))
        # Width should stay 8 (W), height should be ~32 (Z * 4.0)
        assert width == 8, f"Expected width=8, got {width}"
        assert height == 32, f"Expected height=32 (8*4), got {height}"

    def test_yz_dzi_stretched_by_anisotropy(self, tmp_path):
        """Test 17: YZ DZI tiles are vertically stretched when pixel_size given."""
        tiff_dir = tmp_path / "tiffs"
        tiff_dir.mkdir()
        for z in range(8):
            img = np.full((8, 8), (z + 1) * 10, dtype=np.uint8)
            tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

        scan = scan_input(tiff_dir)
        output_dir = tmp_path / "output"
        output_dir.mkdir()

        # pixel_size = (X=1.0, Y=1.0, Z=3.0) → YZ vscale = 3.0
        write_dzi_yz(scan, output_dir, pixel_size=(1.0, 1.0, 3.0))

        dzi_file = output_dir / "dzi" / "yz" / "x0000.dzi"
        assert dzi_file.exists()
        tree = ET.parse(dzi_file)
        root = tree.getroot()
        ns = root.tag.split('}')[0] + '}' if '}' in root.tag else ''
        size_el = root.find(f'{ns}Size')
        height = int(size_el.get('Height'))
        # Height should be Z * 3.0 = 8 * 3 = 24
        assert height == 24, f"Expected height=24 (8*3), got {height}"

    def test_xz_no_stretch_without_pixel_size(self, tmp_path):
        """Test 18: XZ DZI tiles are NOT stretched when pixel_size is None."""
        tiff_dir = tmp_path / "tiffs"
        tiff_dir.mkdir()
        for z in range(4):
            img = np.full((4, 4), (z + 1) * 10, dtype=np.uint8)
            tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

        scan = scan_input(tiff_dir)
        output_dir = tmp_path / "output"
        output_dir.mkdir()

        # No pixel_size → no scaling
        write_dzi_xz(scan, output_dir, pixel_size=None)

        dzi_file = output_dir / "dzi" / "xz" / "y0000.dzi"
        tree = ET.parse(dzi_file)
        root = tree.getroot()
        ns = root.tag.split('}')[0] + '}' if '}' in root.tag else ''
        size_el = root.find(f'{ns}Size')
        height = int(size_el.get('Height'))
        # Z=4, no scaling → height should be 4
        assert height == 4, f"Expected height=4 (no scaling), got {height}"
