#!/usr/bin/env python3
"""Generate a ~30GB stress test dataset: 10240x10240x100 RGB with random spheres.

Output: testDataset/stress_10k_raw/ (100 TIFF files, ~29 GB total)
"""

import numpy as np
import tifffile
from pathlib import Path
import time

W, H, Z_SLICES = 10240, 10240, 100
OUTPUT_DIR = Path('testDataset/stress_10k_raw')
SEED = 42

COLORS = {
    'Red':   (255, 0, 0),
    'Green': (0, 255, 0),
    'Blue':  (0, 0, 255),
    'White': (255, 255, 255),
}

COLOR_COUNTS = {'Red': 10, 'Green': 10, 'Blue': 10, 'White': 10}


def generate_spheres(seed=SEED):
    rng = np.random.RandomState(seed)
    spheres = []
    for color_name, count in COLOR_COUNTS.items():
        r, g, b = COLORS[color_name]
        for _ in range(count):
            cx = rng.randint(500, W - 500)
            cy = rng.randint(500, H - 500)
            cz = rng.randint(10, Z_SLICES - 10)
            radius = rng.randint(100, 401)  # 100-400 pixels (bigger for 10K image)
            spheres.append((cz, cy, cx, radius, r, g, b, color_name))
    return spheres


def main():
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    print(f"Generating {Z_SLICES} RGB TIFFs at {W}x{H}...")
    print(f"Output: {OUTPUT_DIR}")
    print(f"Estimated size: {W * H * 3 * Z_SLICES / 1e9:.1f} GB")
    print(f"Per TIFF: {W * H * 3 / 1e6:.0f} MB")

    spheres = generate_spheres()
    print(f"\n{len(spheres)} spheres generated:")
    for i, (cz, cy, cx, radius, r, g, b, name) in enumerate(spheres):
        print(f"  #{i:2d} {name:5s} center=({cx:5d},{cy:5d},{cz:3d}) radius={radius}")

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

        elapsed = time.time() - start
        rate = (z + 1) / elapsed if elapsed > 0 else 0
        eta = (Z_SLICES - z - 1) / rate if rate > 0 else 0
        if z % 10 == 0 or z == Z_SLICES - 1:
            print(f"  Z={z:3d}/{Z_SLICES}  ({elapsed:.0f}s elapsed, ~{eta:.0f}s remaining)")

    elapsed = time.time() - start
    total_bytes = W * H * 3 * Z_SLICES
    print(f"\nDone: {Z_SLICES} TIFFs in {elapsed:.1f}s ({total_bytes/1e9:.1f} GB)")
    print(f"\nNext: convert with:")
    print(f"  python -m script.data_pipeline \\")
    print(f"    --input-dir {OUTPUT_DIR} \\")
    print(f"    --output-path testDataset/stress_10k.ome.zarr \\")
    print(f"    --pixel-size 0.325 0.325 2.0 \\")
    print(f"    --chunk-size 256 \\")
    print(f"    --verbose --validate --overwrite")


if __name__ == '__main__':
    main()
