#!/usr/bin/env python3
"""Generate a ~5GB stress test dataset with 30 random RGB 3D spheres.

Volume: 2048 x 2048 x 400, RGB uint8
Spheres: 8 Red, 8 Green, 7 Blue, 7 White, random positions/radii
Seed: 42 (reproducible)

Output: /tmp/stress_spheres_raw/ (400 TIFF files, ~4.8 GB total)
"""

import numpy as np
import tifffile
from pathlib import Path
import time

W, H, Z_SLICES = 2048, 2048, 400
OUTPUT_DIR = Path('/tmp/stress_spheres_raw')
SEED = 42

# Sphere colors: (R, G, B)
COLORS = {
    'Red':   (255, 0, 0),
    'Green': (0, 255, 0),
    'Blue':  (0, 0, 255),
    'White': (255, 255, 255),
}

# Distribution: 8R, 8G, 7B, 7W = 30 spheres
COLOR_COUNTS = {'Red': 8, 'Green': 8, 'Blue': 7, 'White': 7}


def generate_spheres(seed=SEED):
    """Generate random sphere positions and radii."""
    rng = np.random.RandomState(seed)
    spheres = []
    for color_name, count in COLOR_COUNTS.items():
        r, g, b = COLORS[color_name]
        for _ in range(count):
            cx = rng.randint(150, W - 150)
            cy = rng.randint(150, H - 150)
            cz = rng.randint(40, Z_SLICES - 40)
            radius = rng.randint(40, 121)  # 40-120
            spheres.append((cz, cy, cx, radius, r, g, b, color_name))
    return spheres


def generate_slice(z, spheres, yy_sq, xx_sq):
    """Generate one 2048x2048 RGB slice."""
    img = np.full((H, W, 3), 30, dtype=np.uint8)

    for cz, cy, cx, radius, r, g, b, _ in spheres:
        dz = z - cz
        if abs(dz) >= radius:
            continue
        # Circle radius at this Z slice
        slice_radius_sq = radius ** 2 - dz ** 2
        # Distance from sphere center in YX
        dist_sq = (yy_sq - 2 * cy * np.arange(H).reshape(H, 1) + cy ** 2 +
                   xx_sq - 2 * cx * np.arange(W).reshape(1, W) + cx ** 2)
        # Simplified: just recompute
        yy, xx = np.ogrid[:H, :W]
        mask = ((yy - cy) ** 2 + (xx - cx) ** 2) < slice_radius_sq
        img[mask, 0] = r
        img[mask, 1] = g
        img[mask, 2] = b

    return img


def main():
    OUTPUT_DIR.mkdir(exist_ok=True)

    print(f"Generating {Z_SLICES} RGB TIFFs at {W}x{H}...")
    print(f"Output: {OUTPUT_DIR}")
    print(f"Estimated size: {W * H * 3 * Z_SLICES / 1e9:.1f} GB")

    spheres = generate_spheres()
    print(f"\n{len(spheres)} spheres generated:")
    for i, (cz, cy, cx, radius, r, g, b, name) in enumerate(spheres):
        print(f"  #{i:2d} {name:5s} center=({cx:4d},{cy:4d},{cz:3d}) radius={radius}")

    # Pre-compute grid (not used in simplified version but kept for reference)
    start = time.time()

    for z in range(Z_SLICES):
        img = np.full((H, W, 3), 30, dtype=np.uint8)

        yy, xx = np.ogrid[:H, :W]
        for cz, cy, cx, radius, r, g, b, _ in spheres:
            dz = z - cz
            if abs(dz) >= radius:
                continue
            slice_radius_sq = radius ** 2 - dz ** 2
            mask = ((yy - cy) ** 2 + (xx - cx) ** 2) < slice_radius_sq
            img[mask, 0] = r
            img[mask, 1] = g
            img[mask, 2] = b

        tifffile.imwrite(str(OUTPUT_DIR / f'Z_{z:04d}.tif'), img)

        if z % 50 == 0 or z == Z_SLICES - 1:
            elapsed = time.time() - start
            rate = (z + 1) / elapsed if elapsed > 0 else 0
            eta = (Z_SLICES - z - 1) / rate if rate > 0 else 0
            print(f"  Z={z:3d}/{Z_SLICES}  ({elapsed:.0f}s elapsed, ~{eta:.0f}s remaining)")

    elapsed = time.time() - start
    total_bytes = W * H * 3 * Z_SLICES
    print(f"\nDone: {Z_SLICES} TIFFs in {elapsed:.1f}s ({total_bytes/1e9:.1f} GB)")


if __name__ == '__main__':
    main()
