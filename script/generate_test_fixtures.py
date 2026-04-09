#!/usr/bin/env python3
"""Generate test fixture TIFF stacks for the test suite.

Creates deterministic tiny datasets used by pytest fixtures.
Run once to populate tests/fixtures/; outputs are gitignored
because they can always be regenerated.

Usage:
    python -m script.generate_test_fixtures
    # or
    venv/bin/python script/generate_test_fixtures.py
"""
import json
import shutil
from pathlib import Path

import numpy as np
import tifffile

FIXTURES_DIR = Path(__file__).resolve().parent.parent / "testDataset"


def _write_tiffs(out_dir: Path, n_slices: int, height: int, width: int, dtype, value_fn):
    """Write a stack of TIFFs with deterministic pixel values.

    value_fn(z) -> scalar fill value for slice z.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    for z in range(n_slices):
        img = np.full((height, width), value_fn(z), dtype=dtype)
        tifffile.imwrite(str(out_dir / f"Z_{z:04d}.tif"), img)


def generate_tiny_uint8():
    """4x 4x4 uint8 TIFFs. Slice z has value (z+1)*10."""
    _write_tiffs(
        FIXTURES_DIR / "tiny_uint8",
        n_slices=4, height=4, width=4,
        dtype=np.uint8,
        value_fn=lambda z: (z + 1) * 10,
    )
    print("  Created: tiny_uint8 (4x 4x4 uint8)")


def generate_tiny_uint16():
    """4x 4x4 uint16 TIFFs. Slice z has value (z+1)*1000."""
    _write_tiffs(
        FIXTURES_DIR / "tiny_uint16",
        n_slices=4, height=4, width=4,
        dtype=np.uint16,
        value_fn=lambda z: (z + 1) * 1000,
    )
    print("  Created: tiny_uint16 (4x 4x4 uint16)")


def generate_anisotropic():
    """4x 8x4 TIFFs (anisotropic Z -- taller Y dimension).

    Slice z has value (z+1)*20.
    """
    _write_tiffs(
        FIXTURES_DIR / "anisotropic",
        n_slices=4, height=8, width=4,
        dtype=np.uint8,
        value_fn=lambda z: (z + 1) * 20,
    )
    print("  Created: anisotropic (4x 8x4 uint8)")


def generate_chunk_boundary():
    """65x65 TIFFs -- not aligned to the 64-chunk boundary.

    4 slices, uint8. Slice z has value (z+1)*5.
    """
    _write_tiffs(
        FIXTURES_DIR / "chunk_boundary",
        n_slices=4, height=65, width=65,
        dtype=np.uint8,
        value_fn=lambda z: (z + 1) * 5,
    )
    print("  Created: chunk_boundary (4x 65x65 uint8)")


def generate_malformed_metadata():
    """Valid TIFFs, but the zarr output will get corrupted .zattrs after conversion.

    We create the TIFFs here; the test itself will convert and then
    corrupt the .zattrs to simulate malformed metadata.
    """
    _write_tiffs(
        FIXTURES_DIR / "malformed_metadata",
        n_slices=4, height=4, width=4,
        dtype=np.uint8,
        value_fn=lambda z: (z + 1) * 10,
    )
    print("  Created: malformed_metadata (4x 4x4 uint8, for post-conversion corruption)")


def main():
    print(f"Generating test fixtures in {FIXTURES_DIR}")
    # Only remove generated subdirs; preserve RawTIff, OME-Zarr, and RGB fixtures
    for subdir in ("tiny_uint8", "tiny_uint16", "anisotropic", "chunk_boundary", "malformed_metadata"):
        target = FIXTURES_DIR / subdir
        if target.exists():
            shutil.rmtree(target)
    FIXTURES_DIR.mkdir(parents=True, exist_ok=True)

    generate_tiny_uint8()
    generate_tiny_uint16()
    generate_anisotropic()
    generate_chunk_boundary()
    generate_malformed_metadata()

    print("Done.")


if __name__ == "__main__":
    main()
