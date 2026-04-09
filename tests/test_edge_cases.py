"""F12: Edge-case tests for fixture matrix extensions.

Tests chunk-boundary misalignment and malformed metadata scenarios.
"""
import json

import numpy as np
import pytest
import tifffile

try:
    from script.data_pipeline.convert import (
        build_dask_array,
        scan_input,
        validate_ome_zarr,
        write_ome_zarr,
        ValidationError,
    )
except ImportError as e:
    pytest.skip(f"Pipeline not importable: {e}", allow_module_level=True)


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def chunk_boundary_tiffs(tmp_path):
    """4x 65x65 uint8 TIFFs -- not aligned to the 64-chunk boundary."""
    tiff_dir = tmp_path / "chunk_boundary"
    tiff_dir.mkdir()
    for z in range(4):
        img = np.full((65, 65), (z + 1) * 5, dtype=np.uint8)
        tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)
    return tiff_dir


@pytest.fixture
def malformed_tiffs(tmp_path):
    """4x 4x4 uint8 TIFFs for malformed-metadata testing."""
    tiff_dir = tmp_path / "malformed"
    tiff_dir.mkdir()
    for z in range(4):
        img = np.full((4, 4), (z + 1) * 10, dtype=np.uint8)
        tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)
    return tiff_dir


# ---------------------------------------------------------------------------
# Chunk-boundary tests
# ---------------------------------------------------------------------------

class TestChunkBoundary:
    """65x65 images straddle the 64-chunk boundary."""

    def test_converts_successfully(self, chunk_boundary_tiffs, tmp_path):
        """Pipeline handles non-aligned dimensions without error."""
        output = tmp_path / "chunk_boundary.ome.zarr"
        scan = scan_input(chunk_boundary_tiffs)
        assert scan.shape_yx == (65, 65)

        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)
        validate_ome_zarr(output)

    def test_pixel_integrity_at_boundary(self, chunk_boundary_tiffs, tmp_path):
        """Pixels at row/col 64 (the boundary) survive conversion."""
        import zarr

        output = tmp_path / "chunk_boundary.ome.zarr"
        scan = scan_input(chunk_boundary_tiffs)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)

        zattrs = json.loads((output / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]

        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            store = zarr.storage.LocalStore(str(output))
            root = zarr.open_group(store, mode="r")
        else:
            store = zarr.DirectoryStore(str(output))
            root = zarr.open_group(store, mode="r")

        arr = root[first_path][:]
        # Check pixel at position (64, 64) -- the boundary pixel
        for z in range(4):
            expected = (z + 1) * 5
            assert arr[0, 0, z, 64, 64] == expected
            # Also check pixel at (0, 0)
            assert arr[0, 0, z, 0, 0] == expected

    def test_zarray_shape_matches(self, chunk_boundary_tiffs, tmp_path):
        """.zarray shape must reflect the full 65x65 dimension."""
        output = tmp_path / "chunk_boundary.ome.zarr"
        scan = scan_input(chunk_boundary_tiffs)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)

        zattrs = json.loads((output / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]
        zarray = json.loads((output / first_path / ".zarray").read_text())
        assert zarray["shape"] == [1, 1, 4, 65, 65]


# ---------------------------------------------------------------------------
# Malformed metadata tests
# ---------------------------------------------------------------------------

class TestMalformedMetadata:
    """Convert valid TIFFs, then corrupt .zattrs to test validation."""

    def _convert(self, tiff_dir, output):
        scan = scan_input(tiff_dir)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)
        return output

    def test_missing_multiscales_detected(self, malformed_tiffs, tmp_path):
        """Validation catches .zattrs with no multiscales key."""
        output = self._convert(malformed_tiffs, tmp_path / "bad1.ome.zarr")

        # Corrupt: remove multiscales
        zattrs_path = output / ".zattrs"
        zattrs = json.loads(zattrs_path.read_text())
        del zattrs["multiscales"]
        zattrs_path.write_text(json.dumps(zattrs))

        with pytest.raises(ValidationError, match="No multiscales"):
            validate_ome_zarr(output)

    def test_wrong_version_detected(self, malformed_tiffs, tmp_path):
        """Validation catches version != 0.4."""
        output = self._convert(malformed_tiffs, tmp_path / "bad2.ome.zarr")

        zattrs_path = output / ".zattrs"
        zattrs = json.loads(zattrs_path.read_text())
        zattrs["multiscales"][0]["version"] = "0.3"
        zattrs_path.write_text(json.dumps(zattrs))

        with pytest.raises(ValidationError, match="version=0.3"):
            validate_ome_zarr(output)

    def test_missing_zgroup_detected(self, malformed_tiffs, tmp_path):
        """Validation catches missing .zgroup file."""
        output = self._convert(malformed_tiffs, tmp_path / "bad3.ome.zarr")

        (output / ".zgroup").unlink()

        with pytest.raises(ValidationError, match=".zgroup not found"):
            validate_ome_zarr(output)

    def test_empty_datasets_detected(self, malformed_tiffs, tmp_path):
        """Validation catches empty datasets list."""
        output = self._convert(malformed_tiffs, tmp_path / "bad4.ome.zarr")

        zattrs_path = output / ".zattrs"
        zattrs = json.loads(zattrs_path.read_text())
        zattrs["multiscales"][0]["datasets"] = []
        zattrs_path.write_text(json.dumps(zattrs))

        with pytest.raises(ValidationError, match="No datasets"):
            validate_ome_zarr(output)
