"""Generate a flagship RGB test dataset with 4 TRUE 3D spheres.

Volume: 512 x 512 x 100 slices
Background: dark gray (30, 30, 30)
Spheres:
  - RED   at (Z=50, Y=128, X=128), radius=80
  - GREEN at (Z=50, Y=128, X=384), radius=80
  - BLUE  at (Z=50, Y=384, X=128), radius=80
  - WHITE at (Z=50, Y=384, X=384), radius=80

Each sphere is a true 3D sphere -- the intersection at each Z slice
is a circle with radius = sqrt(R^2 - (z - center_z)^2).
"""

import numpy as np
import tifffile
from pathlib import Path


def create_sphere_dataset():
    out = Path('/tmp/rgb_spheres_raw')
    out.mkdir(exist_ok=True)

    W, H, Z = 512, 512, 100
    sphere_radius = 80

    spheres = [
        # (center_z, center_y, center_x, R, G, B)
        (50, 128, 128, 255, 0, 0),      # Red
        (50, 128, 384, 0, 255, 0),      # Green
        (50, 384, 128, 0, 0, 255),      # Blue
        (50, 384, 384, 255, 255, 255),  # White
    ]

    for z in range(Z):
        img = np.full((H, W, 3), 30, dtype=np.uint8)

        yy, xx = np.ogrid[:H, :W]

        for cz, cy, cx, r, g, b in spheres:
            dz = z - cz
            if abs(dz) < sphere_radius:
                # Circle radius at this Z slice
                slice_radius = np.sqrt(sphere_radius**2 - dz**2)
                mask = ((yy - cy)**2 + (xx - cx)**2) < slice_radius**2
                img[mask, 0] = r
                img[mask, 1] = g
                img[mask, 2] = b

        tifffile.imwrite(str(out / f'Z_{z:04d}.tif'), img)
        if z % 20 == 0:
            print(f'  Z={z}/{Z}')

    print(f'Generated {Z} RGB TIFFs at {out}')


if __name__ == '__main__':
    create_sphere_dataset()
