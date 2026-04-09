#!/usr/bin/env python3
"""Generate RGB test fixture TIFFs for viewer testing.

Creates:
  tests/fixtures/rgb_interleaved/  - 4x 64x64 RGB interleaved (H,W,3)
  tests/fixtures/rgb_planar/       - 4x 64x64 RGB planar (3,H,W)
  tests/fixtures/rgb_rejected/     - Edge-case TIFFs that should be rejected

Pattern per slice: 4 colored circles in quadrants on dark gray background.
  Top-left:     Red   (255,0,0)
  Top-right:    Green (0,255,0)
  Bottom-left:  Blue  (0,0,255)
  Bottom-right: White (255,255,255)

Circles grow from radius 4 (Z=0) to radius 12 (Z=3).
"""

from pathlib import Path
import numpy as np
import tifffile

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "testDataset"

SIZE = 64
HALF = SIZE // 2
BG = (30, 30, 30)
QUADRANT_COLORS = [
    (16, 16, (255, 0, 0)),      # top-left red
    (48, 16, (0, 255, 0)),      # top-right green  (x=48 means col 48)
    (16, 48, (0, 0, 255)),      # bottom-left blue
    (48, 48, (255, 255, 255)),  # bottom-right white
]
RADII = [4, 6, 9, 12]  # one per Z slice


def make_slice(radius: int) -> np.ndarray:
    """Return a (64, 64, 3) uint8 image with colored circles."""
    img = np.full((SIZE, SIZE, 3), BG, dtype=np.uint8)
    yy, xx = np.ogrid[:SIZE, :SIZE]
    for cx, cy, color in QUADRANT_COLORS:
        mask = (xx - cx) ** 2 + (yy - cy) ** 2 <= radius ** 2
        img[mask] = color
    return img


def save_interleaved(out_dir: Path):
    """Save 4 slices as interleaved (H,W,3) TIFFs."""
    out_dir.mkdir(parents=True, exist_ok=True)
    for z, r in enumerate(RADII):
        img = make_slice(r)
        path = out_dir / f"Z_{z:04d}.tif"
        tifffile.imwrite(str(path), img, photometric="rgb")
        print(f"  wrote {path}  shape={img.shape} dtype={img.dtype}")


def save_planar(out_dir: Path):
    """Save 4 slices as planar (3,H,W) TIFFs."""
    out_dir.mkdir(parents=True, exist_ok=True)
    for z, r in enumerate(RADII):
        img = make_slice(r)  # (H,W,3)
        planar = np.transpose(img, (2, 0, 1))  # (3,H,W)
        path = out_dir / f"Z_{z:04d}.tif"
        tifffile.imwrite(str(path), planar, photometric="rgb", planarconfig="separate")
        print(f"  wrote {path}  shape={planar.shape} dtype={planar.dtype}")


def save_rejected(out_dir: Path):
    """Save edge-case TIFFs that the viewer should reject."""
    out_dir.mkdir(parents=True, exist_ok=True)

    # RGBA 4-channel
    rgba = np.zeros((SIZE, SIZE, 4), dtype=np.uint8)
    rgba[..., :3] = make_slice(RADII[2])
    rgba[..., 3] = 255
    path = out_dir / "rgba_4chan.tif"
    tifffile.imwrite(str(path), rgba)
    print(f"  wrote {path}  shape={rgba.shape} dtype={rgba.dtype}")

    # RGB uint16
    img16 = make_slice(RADII[2]).astype(np.uint16) * 257  # scale to 16-bit range
    path = out_dir / "rgb_uint16.tif"
    tifffile.imwrite(str(path), img16, photometric="rgb")
    print(f"  wrote {path}  shape={img16.shape} dtype={img16.dtype}")

    # Multi-page RGB TIFF (all slices in one file)
    stack = np.stack([make_slice(r) for r in RADII])  # (4,64,64,3)
    path = out_dir / "multipage_rgb.tif"
    with tifffile.TiffWriter(str(path)) as tw:
        for i in range(stack.shape[0]):
            tw.write(stack[i], photometric="rgb")
    print(f"  wrote {path}  pages={stack.shape[0]} shape={stack.shape[1:]} dtype={stack.dtype}")

    # 3-page grayscale TIFF -- the (3,H,W) ambiguity trap
    # Written as a single 3D array so imread returns (3,64,64),
    # which looks identical to planar RGB from a single-page TIFF.
    path = out_dir / "grayscale_3page.tif"
    stack = np.stack([
        np.full((SIZE, SIZE), fill_value=50 * (i + 1), dtype=np.uint8)
        for i in range(3)
    ])  # (3, 64, 64)
    tifffile.imwrite(str(path), stack, photometric="minisblack", imagej=True)
    print(f"  wrote {path}  pages=3 per-page=(64,64) dtype=uint8")


def main():
    print("=== Generating RGB test fixtures ===\n")

    print("[interleaved]")
    save_interleaved(FIXTURES / "rgb_interleaved")

    print("\n[planar]")
    save_planar(FIXTURES / "rgb_planar")

    print("\n[rejected edge cases]")
    save_rejected(FIXTURES / "rgb_rejected")

    print("\nDone.")


if __name__ == "__main__":
    main()
