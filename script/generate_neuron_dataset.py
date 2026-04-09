"""Generate a synthetic neuron simulation dataset for composite render testing.

Volume: 512 x 512 x 128 slices, RGB uint8
500 spheres total:
  - 350 random positions (20-voxel margin from edges)
  - 150 clustered: 5 cluster centers, 30 spheres each within +/-15 voxels
Sphere radius: 3-15 voxels
Sphere brightness: random [80-255]
RGB channel emphasis: 25% Red, 25% Green, 25% Blue, 25% White
Background: ~10 with +/-5 random noise
Deterministic: np.random.RandomState(42)
"""

import numpy as np
import tifffile
from pathlib import Path


def generate_neuron_dataset():
    out = Path('testDataset/neuron_sim_raw')
    out.mkdir(parents=True, exist_ok=True)

    W, H, Z = 512, 512, 128
    margin = 20
    rng = np.random.RandomState(42)

    # RGB type palettes: (R, G, B) base color
    color_types = [
        (255, 80, 80),    # Red emphasis
        (80, 255, 80),    # Green emphasis
        (80, 80, 255),    # Blue emphasis
        (220, 220, 220),  # White
    ]

    # Generate sphere parameters: (cz, cy, cx, radius, brightness, color_type_index)
    spheres = []

    # 350 uniform random spheres
    for _ in range(350):
        cz = rng.randint(margin, Z - margin)
        cy = rng.randint(margin, H - margin)
        cx = rng.randint(margin, W - margin)
        radius = rng.randint(3, 16)  # [3, 15]
        brightness = rng.randint(80, 256)  # [80, 255]
        color_idx = rng.randint(0, 4)
        spheres.append((cz, cy, cx, radius, brightness, color_idx))

    # 5 cluster centers, 30 spheres each = 150
    for _ in range(5):
        center_z = rng.randint(margin, Z - margin)
        center_y = rng.randint(margin, H - margin)
        center_x = rng.randint(margin, W - margin)
        for _ in range(30):
            cz = int(np.clip(center_z + rng.randint(-15, 16), 0, Z - 1))
            cy = int(np.clip(center_y + rng.randint(-15, 16), 0, H - 1))
            cx = int(np.clip(center_x + rng.randint(-15, 16), 0, W - 1))
            radius = rng.randint(3, 16)
            brightness = rng.randint(80, 256)
            color_idx = rng.randint(0, 4)
            spheres.append((cz, cy, cx, radius, brightness, color_idx))

    print(f'Generated {len(spheres)} spheres (350 random + 150 clustered)')

    yy, xx = np.ogrid[:H, :W]

    for z in range(Z):
        # Background with noise
        img = np.full((H, W, 3), 10, dtype=np.int16)
        noise = rng.randint(-5, 6, size=(H, W), dtype=np.int16)
        img[:, :, 0] += noise
        img[:, :, 1] += noise
        img[:, :, 2] += noise

        # Paint spheres intersecting this Z slice
        for cz, cy, cx, radius, brightness, color_idx in spheres:
            dz = z - cz
            if abs(dz) >= radius:
                continue
            # Circle radius at this Z slice
            slice_radius = np.sqrt(radius**2 - dz**2)
            dist_sq = (yy - cy)**2 + (xx - cx)**2
            mask = dist_sq < slice_radius**2

            if not np.any(mask):
                continue

            # Scale base color by brightness factor
            base_r, base_g, base_b = color_types[color_idx]
            factor = brightness / 255.0
            # Additive blending
            img[mask, 0] += int(base_r * factor)
            img[mask, 1] += int(base_g * factor)
            img[mask, 2] += int(base_b * factor)

        # Clamp to [0, 255] and write
        img_u8 = np.clip(img, 0, 255).astype(np.uint8)
        tifffile.imwrite(str(out / f'Z_{z:04d}.tif'), img_u8)

        if z % 20 == 0:
            print(f'  Z={z}/{Z}')

    print(f'Generated {Z} RGB TIFFs ({H}x{W}) at {out}')
    print(f'Total spheres: {len(spheres)}')
    print()
    print('Convert with:')
    print('  python -m script.data_pipeline \\')
    print('    --input-dir testDataset/neuron_sim_raw \\')
    print('    --output-path testDataset/neuron_sim \\')
    print('    --chunk-size 64 \\')
    print('    --pixel-size 0.325 0.325 2.0 \\')
    print('    --verbose --validate --overwrite')


if __name__ == '__main__':
    generate_neuron_dataset()
