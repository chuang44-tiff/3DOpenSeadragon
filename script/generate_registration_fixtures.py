#!/usr/bin/env python3
"""Generate test fixtures for Z-slice co-registration tests.

Creates 4 fixture directories in testDataset/:
  - registration_shifted: 8 slices, 64x64, grayscale, known drift
  - registration_clamped: 4 slices, 64x64, grayscale, large jump triggers clamping
  - registration_rgb: 4 slices, 64x64, RGB, known drift
  - registration_single: 1 slice, 64x64, grayscale, no-op test

Run once before running tests/test_registration.py.
"""
import shutil
from pathlib import Path

import numpy as np
import tifffile

FIXTURE_ROOT = Path(__file__).parent.parent / "testDataset"


def _write_gray_slice(path: Path, image: np.ndarray):
    """Write a single grayscale uint8 TIFF."""
    tifffile.imwrite(str(path), image)


def _write_rgb_slice(path: Path, image: np.ndarray):
    """Write a single RGB uint8 TIFF (H, W, 3)."""
    tifffile.imwrite(str(path), image)


def generate_shifted():
    """8 slices, 64x64, bright 16x16 square drifting (2, 1) per slice."""
    out = FIXTURE_ROOT / "registration_shifted"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    for z in range(8):
        img = np.zeros((64, 64), dtype=np.uint8)
        y0 = 24 + 2 * z
        x0 = 24 + z
        # Clamp to image bounds
        y1 = min(y0 + 16, 64)
        x1 = min(x0 + 16, 64)
        y0 = max(y0, 0)
        x0 = max(x0, 0)
        img[y0:y1, x0:x1] = 200
        _write_gray_slice(out / f"Z_{z:04d}.tif", img)

    print(f"  registration_shifted: 8 slices in {out}")


def generate_clamped():
    """4 slices, 64x64, 6x6 squares with a large jump between slices 1 and 2."""
    out = FIXTURE_ROOT / "registration_clamped"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    positions = [(5, 5), (6, 6), (58, 58), (59, 59)]
    for z, (y0, x0) in enumerate(positions):
        img = np.zeros((64, 64), dtype=np.uint8)
        y1 = min(y0 + 6, 64)
        x1 = min(x0 + 6, 64)
        img[y0:y1, x0:x1] = 200
        _write_gray_slice(out / f"Z_{z:04d}.tif", img)

    print(f"  registration_clamped: 4 slices in {out}")


def generate_rgb():
    """4 slices, 64x64, RGB, 12x12 colored square drifting (3, 2) per slice."""
    out = FIXTURE_ROOT / "registration_rgb"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    for z in range(4):
        img = np.full((64, 64, 3), 10, dtype=np.uint8)  # bg=10
        y0 = 20 + 3 * z
        x0 = 20 + 2 * z
        y1 = min(y0 + 12, 64)
        x1 = min(x0 + 12, 64)
        y0 = max(y0, 0)
        x0 = max(x0, 0)
        img[y0:y1, x0:x1] = [200, 100, 50]
        _write_rgb_slice(out / f"Z_{z:04d}.tif", img)

    print(f"  registration_rgb: 4 slices in {out}")


def generate_single():
    """1 slice, 64x64, grayscale. Registration is a no-op."""
    out = FIXTURE_ROOT / "registration_single"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    img = np.zeros((64, 64), dtype=np.uint8)
    img[24:40, 24:40] = 200
    _write_gray_slice(out / "Z_0000.tif", img)

    print(f"  registration_single: 1 slice in {out}")


def main():
    print("Generating registration fixtures...")
    FIXTURE_ROOT.mkdir(parents=True, exist_ok=True)
    generate_shifted()
    generate_clamped()
    generate_rgb()
    generate_single()
    print("Done.")


if __name__ == "__main__":
    main()
