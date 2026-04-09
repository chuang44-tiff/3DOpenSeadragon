"""Shared test fixtures."""
import numpy as np
import pytest
import tifffile
from pathlib import Path


@pytest.fixture
def tiny_tiff_stack(tmp_path):
    """Create 4x 4x4 uint8 TIFFs in a temp directory.

    Pixel values are deterministic: slice z has all pixels set to (z + 1) * 10.
    """
    tiff_dir = tmp_path / "tiffs"
    tiff_dir.mkdir()

    for z in range(4):
        img = np.full((4, 4), (z + 1) * 10, dtype=np.uint8)
        tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

    return tiff_dir


@pytest.fixture
def mixed_shape_stack(tmp_path):
    """Create TIFFs with different shapes -- slice 2 is a different size.

    Used to verify that scan_input() detects shape mismatches.
    """
    tiff_dir = tmp_path / "mixed_shape"
    tiff_dir.mkdir()

    for z in range(4):
        if z == 2:
            img = np.full((8, 8), 50, dtype=np.uint8)  # different shape
        else:
            img = np.full((4, 4), (z + 1) * 10, dtype=np.uint8)
        tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

    return tiff_dir


@pytest.fixture
def uint16_stack(tmp_path):
    """Create 4x 4x4 uint16 TIFFs.

    Pixel values are deterministic: slice z has all pixels set to (z + 1) * 1000.
    """
    tiff_dir = tmp_path / "uint16"
    tiff_dir.mkdir()

    for z in range(4):
        img = np.full((4, 4), (z + 1) * 1000, dtype=np.uint16)
        tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

    return tiff_dir


@pytest.fixture
def nonuniform_intensity(tmp_path):
    """Create 4x 4x4 uint8 TIFFs with gradient intensity patterns.

    Each slice has a gradient from 0 to 255 across the X axis.
    """
    tiff_dir = tmp_path / "nonuniform"
    tiff_dir.mkdir()

    for z in range(4):
        img = np.zeros((4, 4), dtype=np.uint8)
        for col in range(4):
            img[:, col] = min(255, col * 85 + z * 10)
        tifffile.imwrite(str(tiff_dir / f"Z_{z:04d}.tif"), img)

    return tiff_dir
