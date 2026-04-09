"""Tests for the data pipeline conversion."""
import io
import json
import os
import subprocess
import sys
import numpy as np
import pytest
import tifffile
from pathlib import Path

try:
    from script.data_pipeline.convert import (
        scan_input,
        build_dask_array,
        write_ome_zarr,
        validate_ome_zarr,
        ScanError,
        ScanResult,
        ValidationError,
    )
except ImportError as e:
    pytest.skip(f"Pipeline not importable: {e}", allow_module_level=True)


class TestHappyPath:
    """Convert tiny test fixtures to OME-Zarr and validate."""

    def test_full_pipeline(self, tiny_tiff_stack, tmp_path):
        output = tmp_path / "output.ome.zarr"

        # Scan
        scan = scan_input(tiny_tiff_stack)
        assert scan.n_slices == 4
        assert scan.shape_yx == (4, 4)
        assert scan.dtype == np.uint8

        # Build dask array
        data = build_dask_array(scan)
        assert data.shape == (1, 1, 4, 4, 4)

        # Write
        write_ome_zarr(data, output, scan, pixel_size_um=(1.0, 1.0, 1.0))

        # Validate structure
        validate_ome_zarr(output)

        # Check .zgroup
        zgroup = json.loads((output / ".zgroup").read_text())
        assert zgroup["zarr_format"] == 2

        # Check multiscales metadata
        zattrs = json.loads((output / ".zattrs").read_text())
        ms = zattrs["multiscales"][0]
        assert ms["version"] == "0.4"
        assert ms["axes"] == [
            {"name": "t", "type": "time"},
            {"name": "c", "type": "channel"},
            {"name": "z", "type": "space"},
            {"name": "y", "type": "space"},
            {"name": "x", "type": "space"},
        ]

        # Check at least one pyramid level exists
        datasets = ms["datasets"]
        assert len(datasets) >= 1

        # Read paths from metadata (never hardcode)
        first_path = datasets[0]["path"]
        zarray = json.loads((output / first_path / ".zarray").read_text())
        assert zarray["order"] == "C"


class TestEmptyDir:
    """scan_input on empty dir raises ScanError."""

    def test_empty_dir_raises(self, tmp_path):
        empty = tmp_path / "empty"
        empty.mkdir()
        with pytest.raises(ScanError, match="No supported image files"):
            scan_input(empty)

    def test_nonexistent_dir_raises(self, tmp_path):
        with pytest.raises(ScanError, match="does not exist"):
            scan_input(tmp_path / "nonexistent")


class TestRoundTripIntegrity:
    """Pixel values survive TIFF -> zarr conversion."""

    def test_pixel_values_preserved(self, tiny_tiff_stack, tmp_path):
        output = tmp_path / "roundtrip.ome.zarr"

        scan = scan_input(tiny_tiff_stack)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)

        # Read back from zarr and check pixel values
        import zarr

        zattrs = json.loads((output / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]

        # Open the first pyramid level
        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            store = zarr.storage.LocalStore(str(output))
            root = zarr.open_group(store, mode="r")
        else:
            store = zarr.DirectoryStore(str(output))
            root = zarr.open_group(store, mode="r")

        arr = root[first_path][:]

        # Check shape is 5D [T=1, C=1, Z=4, Y=4, X=4]
        assert arr.shape == (1, 1, 4, 4, 4)

        # Check pixel values: slice z should have value (z+1)*10
        for z in range(4):
            expected = (z + 1) * 10
            actual = arr[0, 0, z, 0, 0]
            assert actual == expected, (
                f"Pixel mismatch at z={z}: expected {expected}, got {actual}"
            )

        # Check entire slice is uniform
        for z in range(4):
            expected = (z + 1) * 10
            np.testing.assert_array_equal(
                arr[0, 0, z, :, :],
                np.full((4, 4), expected, dtype=np.uint8),
            )


class TestPyramidPathConsistency:
    """F4: Verify that pyramid paths declared in metadata exist on disk.

    This ensures the path convention (0/1/2 vs s0/s1/s2) is self-consistent:
    a viewer reading .zattrs can discover every pyramid level without
    hardcoding any naming convention.
    """

    def test_all_metadata_paths_exist_on_disk(self, tiny_tiff_stack, tmp_path):
        """Every path listed in multiscales[0].datasets must exist on disk."""
        output = tmp_path / "pathcheck.ome.zarr"

        scan = scan_input(tiny_tiff_stack)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)

        zattrs = json.loads((output / ".zattrs").read_text())
        datasets = zattrs["multiscales"][0]["datasets"]

        assert len(datasets) >= 1, "Must have at least one pyramid level"

        for ds in datasets:
            level_path = ds["path"]
            level_dir = output / level_path

            # The directory for this pyramid level must exist
            assert level_dir.exists(), (
                f"Pyramid path '{level_path}' declared in .zattrs but "
                f"does not exist on disk at {level_dir}"
            )

            # It must contain a .zarray (valid zarr array)
            assert (level_dir / ".zarray").exists(), (
                f"Pyramid level '{level_path}' exists but has no .zarray"
            )

    def test_viewer_discovers_paths_from_metadata(self, tiny_tiff_stack, tmp_path):
        """A viewer can open every pyramid level using only metadata paths.

        Simulates what a viewer does: read .zattrs, iterate datasets,
        open each array by its declared path. No hardcoded 0/1/2 or s0/s1/s2.
        """
        import zarr

        output = tmp_path / "discover.ome.zarr"

        scan = scan_input(tiny_tiff_stack)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)

        # Read metadata exactly as a viewer would
        zattrs = json.loads((output / ".zattrs").read_text())
        datasets = zattrs["multiscales"][0]["datasets"]

        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            store = zarr.storage.LocalStore(str(output))
            root = zarr.open_group(store, mode="r")
        else:
            store = zarr.DirectoryStore(str(output))
            root = zarr.open_group(store, mode="r")

        for ds in datasets:
            level_path = ds["path"]
            # This must not raise -- the viewer can open this level
            arr = root[level_path]
            shape = arr.shape
            assert len(shape) == 5, (
                f"Pyramid level '{level_path}' should be 5D, got {len(shape)}D"
            )
            assert shape[0] == 1 and shape[1] == 1, (
                f"T and C dims should be 1 for level '{level_path}'"
            )


class TestMixedShapeStack:
    """scan_input() must detect shape mismatches in ALL slices, not just endpoints."""

    def test_mixed_shape_raises(self, mixed_shape_stack):
        with pytest.raises(ScanError, match="Shape mismatch"):
            scan_input(mixed_shape_stack)


class TestUint16Stack:
    """Pipeline handles uint16 TIFFs."""

    def test_uint16_pipeline(self, uint16_stack, tmp_path):
        output = tmp_path / "uint16.ome.zarr"
        scan = scan_input(uint16_stack)
        assert scan.dtype == np.uint16

        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)
        validate_ome_zarr(output)

    def test_uint16_pixel_values(self, uint16_stack, tmp_path):
        import zarr

        output = tmp_path / "uint16_px.ome.zarr"
        scan = scan_input(uint16_stack)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)

        import json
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
        for z in range(4):
            expected = (z + 1) * 1000
            assert arr[0, 0, z, 0, 0] == expected


class TestNonuniformIntensity:
    """Pipeline handles non-uniform intensity patterns."""

    def test_nonuniform_pipeline(self, nonuniform_intensity, tmp_path):
        output = tmp_path / "nonuniform.ome.zarr"
        scan = scan_input(nonuniform_intensity)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan)
        validate_ome_zarr(output)


class TestM9Gate3ExitCode:
    """M9: gate3 exits 2 on missing pipeline dependency."""

    def test_gate3_exits_2_on_import_failure(self):
        """Run gate3_compat_check.py with tifffile hidden; expect exit code 2."""
        script = str(Path(__file__).resolve().parent.parent / "script" / "gate3_compat_check.py")
        # Run gate3 in a subprocess where tifffile cannot be imported.
        # We use builtins.__import__ hook to block tifffile.
        wrapper = (
            "import builtins, sys\n"
            "_real_import = builtins.__import__\n"
            "def _block_import(name, *args, **kwargs):\n"
            "    if name == 'tifffile': raise ImportError('blocked by test')\n"
            "    return _real_import(name, *args, **kwargs)\n"
            "builtins.__import__ = _block_import\n"
            "for k in list(sys.modules):\n"
            "    if k == 'tifffile' or k.startswith('tifffile.'): del sys.modules[k]\n"
            f"__file__ = {script!r}\n"
            f"exec(compile(open({script!r}).read(), {script!r}, 'exec'))\n"
        )
        result = subprocess.run(
            [sys.executable, "-c", wrapper],
            capture_output=True,
            text=True,
            timeout=30,
        )
        assert result.returncode == 2, (
            f"Expected exit code 2, got {result.returncode}.\n"
            f"stdout: {result.stdout}\nstderr: {result.stderr}"
        )


class TestM10Overwrite:
    """M10: overwrite handling for files, dirs, and symlinks."""

    def test_overwrite_removes_existing_file(self, tiny_tiff_stack, tmp_path):
        """M10: overwrite removes existing regular file."""
        output = tmp_path / "output.ome.zarr"
        # Create a regular file at output_path
        output.write_text("placeholder")
        assert output.is_file()

        scan = scan_input(tiny_tiff_stack)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan, overwrite=True)
        validate_ome_zarr(output)

    def test_overwrite_removes_existing_directory(self, tiny_tiff_stack, tmp_path):
        """M10: overwrite removes existing directory."""
        output = tmp_path / "output.ome.zarr"
        output.mkdir()
        (output / "dummy").write_text("placeholder")
        assert output.is_dir()

        scan = scan_input(tiny_tiff_stack)
        data = build_dask_array(scan)
        write_ome_zarr(data, output, scan, overwrite=True)
        validate_ome_zarr(output)

    def test_overwrite_rejects_symlink(self, tmp_path):
        """M10: symlink at output path is rejected."""
        from script.data_pipeline.convert import PipelineError

        target = tmp_path / "real_dir"
        target.mkdir()
        link = tmp_path / "output.ome.zarr"
        link.symlink_to(target)

        with pytest.raises(PipelineError, match="symlink"):
            import dask.array as da
            dummy_data = da.zeros((1, 1, 1, 4, 4), dtype=np.uint8, chunks=(1, 1, 1, 4, 4))
            scan_result = ScanResult(
                image_paths=[],
                shape_yx=(4, 4),
                dtype=np.dtype("uint8"),
                n_slices=1,
                n_channels=1,
                layout='grayscale',
            )
            write_ome_zarr(dummy_data, link, scan_result, overwrite=True)


def _write_tiny_jpg(path: Path) -> None:
    """Write a minimal valid 4x4 uint8 JPEG using PIL."""
    from PIL import Image as PILImage
    img = PILImage.fromarray(np.full((4, 4), 128, dtype=np.uint8), mode="L")
    img.save(str(path), format="JPEG")


def _write_tiny_tiff(path: Path) -> None:
    """Write a minimal valid 4x4 uint8 TIFF using tifffile."""
    tifffile.imwrite(str(path), np.full((4, 4), 128, dtype=np.uint8))


class TestNumericSort:
    """Bug 1 fix: numeric sort key produces correct Z order."""

    def test_numeric_sort_float_names(self, tmp_path):
        """Files named 0.0um.jpg, 5.0um.jpg, 10.0um.jpg sort numerically."""
        for name in ["10.0um.jpg", "0.0um.jpg", "100.0um.jpg", "5.0um.jpg", "50.0um.jpg"]:
            _write_tiny_jpg(tmp_path / name)
        scan = scan_input(tmp_path)
        stems = [p.stem for p in scan.image_paths]
        assert stems == ["0.0um", "5.0um", "10.0um", "50.0um", "100.0um"]

    def test_lexicographic_sort_z_prefix(self, tmp_path):
        """Files named Z_0000.tif, Z_0001.tif sort correctly (alphabetical = numeric)."""
        for name in ["Z_0002.tif", "Z_0000.tif", "Z_0001.tif"]:
            _write_tiny_tiff(tmp_path / name)
        scan = scan_input(tmp_path)
        stems = [p.stem for p in scan.image_paths]
        assert stems == ["Z_0000", "Z_0001", "Z_0002"]

    def test_mixed_naming_numeric_first(self, tmp_path):
        """Numeric-prefix files sort before non-numeric files."""
        # Create a mix: numeric-prefix TIFFs and a Z_-prefix TIFF.
        # Numeric files should come first (sort group 0), then non-numeric (group 1).
        for name in ["Z_0000.tif", "10.tif", "2.tif"]:
            _write_tiny_tiff(tmp_path / name)
        scan = scan_input(tmp_path)
        stems = [p.stem for p in scan.image_paths]
        # numeric-prefix files (2, 10) before non-numeric (Z_0000)
        assert stems == ["2", "10", "Z_0000"]
