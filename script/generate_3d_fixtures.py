#!/usr/bin/env python3
"""Generate 3D test fixtures for volume-assembler tests.

Creates:
  testDataset/gradient_cube.ome.zarr/   - 32x32x32 grayscale, voxel value = z-index
  testDataset/rgb_cube.ome.zarr/        - 32x32x32 RGB, R=x*8, G=y*8, B=z*8
  testDataset/aniso_slab.ome.zarr/      - 16x64x64 grayscale, sphere at center [8,32,32]

Pattern: writes TIFF slices to a temp dir, then runs the full pipeline
  (scan_input → build_dask_array → write_ome_zarr) — identical to generate_rgb_fixtures.py.
"""

import tempfile
from pathlib import Path

import numpy as np
import tifffile
import zarr

from script.data_pipeline.convert import build_dask_array, scan_input, validate_ome_zarr, write_ome_zarr

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "testDataset"


def generate_gradient_cube() -> None:
    """Dataset 2: 32x32x32 grayscale where voxel[z][y][x] = z.

    Single pyramid level (32 < 2*chunk_xy=64 → no downsampling).
    Expected: buf[z*32*32 + y*32 + x] == z for all z, y, x.
    MIP top-view pixel = 31 (max z).
    """
    Z, Y, X = 32, 32, 32
    out = FIXTURES / "gradient_cube.ome.zarr"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        for z in range(Z):
            slc = np.full((Y, X), z, dtype=np.uint8)
            tifffile.imwrite(str(tmp_path / f"Z_{z:04d}.tif"), slc)

        scan = scan_input(tmp_path)
        data = build_dask_array(scan)
        write_ome_zarr(
            data,
            out,
            scan,
            pixel_size_um=(1.0, 1.0, 1.0),
            chunk_xy=32,
            overwrite=True,
        )

    print(f"Written {out}")
    validate_ome_zarr(out)
    print(f"  validate_ome_zarr: PASS")
    # Semantic read-back assertions (F6)
    z_store = zarr.open(str(out), mode='r')
    level_path = z_store.attrs['multiscales'][0]['datasets'][0]['path']
    arr = z_store[level_path][0, 0]  # t=0, c=0 → shape (Z, Y, X)
    # voxel[z][y][x] == z for all positions
    for zz in [0, 15, 31]:
        val = int(arr[zz, 0, 0])
        assert val == zz, f"gradient_cube: arr[{zz},0,0]={val}, expected {zz}"
    print(f"  semantic assertions: PASS (gradient values z=0,15,31 correct)")
    print(f"  shape: {data.shape}  chunk_xy=32")


def generate_rgb_cube() -> None:
    """Dataset 3: 32x32x32 RGB where R=x*8, G=y*8, B=z*8.

    Interleaved (H,W,3) TIFFs → pipeline detects as RGB.
    Expected: buf[ch * 32*32*32 + z*32*32 + y*32 + x]:
      ch=0 (R): x*8
      ch=1 (G): y*8
      ch=2 (B): z*8
    Test 7 key value: R at [z=0,y=0,x=15] = 15*8 = 120.
    """
    Z, Y, X = 32, 32, 32
    out = FIXTURES / "rgb_cube.ome.zarr"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        for z in range(Z):
            slc = np.zeros((Y, X, 3), dtype=np.uint8)
            # R = x*8 (broadcast along y axis)
            slc[:, :, 0] = np.arange(X, dtype=np.uint8) * 8  # shape (X,) broadcasts to (Y,X)
            # G = y*8 (broadcast along x axis)
            slc[:, :, 1] = (np.arange(Y, dtype=np.uint8) * 8).reshape(Y, 1)
            # B = z*8 (constant for this slice)
            slc[:, :, 2] = z * 8
            tifffile.imwrite(
                str(tmp_path / f"Z_{z:04d}.tif"),
                slc,
                photometric="rgb",
            )

        scan = scan_input(tmp_path)
        data = build_dask_array(scan)
        write_ome_zarr(
            data,
            out,
            scan,
            pixel_size_um=(1.0, 1.0, 1.0),
            chunk_xy=32,
            overwrite=True,
        )

    print(f"Written {out}")
    validate_ome_zarr(out)
    print(f"  validate_ome_zarr: PASS")
    # Semantic read-back assertions (F6)
    z_store = zarr.open(str(out), mode='r')
    level_path = z_store.attrs['multiscales'][0]['datasets'][0]['path']
    # Pipeline writes [T=1, C=3, Z, Y, X] — C-major in zarr
    arr = z_store[level_path]  # shape (1, 3, Z, Y, X)
    # R channel (c=0): value = x*8
    val_r = int(arr[0, 0, 0, 0, 15])  # z=0, y=0, x=15 → 15*8 = 120
    assert val_r == 120, f"rgb_cube: R at x=15={val_r}, expected 120"
    # G channel (c=1): value = y*8
    val_g = int(arr[0, 1, 0, 15, 0])  # z=0, y=15, x=0 → 15*8 = 120
    assert val_g == 120, f"rgb_cube: G at y=15={val_g}, expected 120"
    # B channel (c=2): value = z*8
    val_b = int(arr[0, 2, 15, 0, 0])  # z=15, y=0, x=0 → 15*8 = 120
    assert val_b == 120, f"rgb_cube: B at z=15={val_b}, expected 120"
    print(f"  semantic assertions: PASS (R@x=15=120, G@y=15=120, B@z=15=120)")
    print(f"  shape: {data.shape}  chunk_xy=32")


def generate_aniso_slab() -> None:
    """Dataset 4: 16x64x64 grayscale with a sphere at center [z=8, y=32, x=32].

    Background = 10.  Sphere (radius=6, center=[8,32,32]) = 200.
    pixel_size_um = (4.0, 1.0, 1.0) — anisotropic Z (4 µm per slice).
    chunk_xy=64 → single chunk in Y/X; 1 chunk in Z (16 ≤ 64).

    Expected:
      buf[8*64*64 + 32*64 + 32] == 200  (sphere center)
      buf[0] == 10                        (background corner)
      total buffer length == 16*64*64 == 65536
    """
    Z, Y, X = 16, 64, 64
    out = FIXTURES / "aniso_slab.ome.zarr"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)

        # Pre-compute sphere mask using vectorized distance
        zz, yy, xx = np.ogrid[:Z, :Y, :X]
        sphere_mask = (zz - 8) ** 2 + (yy - 32) ** 2 + (xx - 32) ** 2 <= 36  # r=6, r²=36

        for z in range(Z):
            slc = np.full((Y, X), 10, dtype=np.uint8)
            slc[sphere_mask[z]] = 200
            tifffile.imwrite(str(tmp_path / f"Z_{z:04d}.tif"), slc)

        scan = scan_input(tmp_path)
        data = build_dask_array(scan)
        write_ome_zarr(
            data,
            out,
            scan,
            pixel_size_um=(4.0, 1.0, 1.0),
            chunk_xy=64,
            overwrite=True,
        )

    print(f"Written {out}")
    validate_ome_zarr(out)
    print(f"  validate_ome_zarr: PASS")
    # Semantic read-back assertions (F6)
    z_store = zarr.open(str(out), mode='r')
    level_path = z_store.attrs['multiscales'][0]['datasets'][0]['path']
    arr = z_store[level_path][0, 0]  # t=0, c=0 → shape (Z, Y, X)
    # Sphere center must be 200
    val_center = int(arr[8, 32, 32])
    assert val_center == 200, f"aniso_slab: sphere center={val_center}, expected 200"
    # Background corner must be 10
    val_bg = int(arr[0, 0, 0])
    assert val_bg == 10, f"aniso_slab: background corner={val_bg}, expected 10"
    # Total buffer length
    total = arr.size
    assert total == 16 * 64 * 64, f"aniso_slab: size={total}, expected {16*64*64}"
    print(f"  semantic assertions: PASS (sphere=200, bg=10, size=65536)")
    print(f"  shape: {data.shape}  chunk_xy=64  pixel_size_um=(4.0, 1.0, 1.0)")


def generate_mip_demo() -> None:
    """Dataset 5 (MIP demo): 128x128x128 grayscale with 4 bright spheres at different Z-depths.

    Background = 5 (dark, not pure black).
    Spheres:
      Sphere 1: center (z=16,  y=64,  x=64),  radius=18, value=200  (front, shallow Z)
      Sphere 2: center (z=48,  y=40,  x=40),  radius=15, value=160  (mid-front)
      Sphere 3: center (z=80,  y=88,  x=88),  radius=15, value=120  (mid-back)
      Sphere 4: center (z=112, y=64,  x=64),  radius=18, value=80   (back, deep Z)
    pixel_size_um = (1.0, 1.0, 1.0) — isotropic.
    chunk_xy=64 → 2 chunks per Y/X axis.

    Manual verification: MIP top-view (looking down Z) should show 4 distinct bright
    circles (Sphere 1 brightest at value 200). MIP side-view (along X) should show
    4 spheres stacked at different Z positions.
    """
    Z, Y, X = 128, 128, 128
    out = FIXTURES / "mip_demo.ome.zarr"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)

        # Pre-compute sphere masks using vectorized distance (all 4 in one pass)
        zz, yy, xx = np.ogrid[:Z, :Y, :X]

        sphere1_mask = (zz - 16) ** 2 + (yy - 64) ** 2 + (xx - 64) ** 2 <= 18 ** 2
        sphere2_mask = (zz - 48) ** 2 + (yy - 40) ** 2 + (xx - 40) ** 2 <= 15 ** 2
        sphere3_mask = (zz - 80) ** 2 + (yy - 88) ** 2 + (xx - 88) ** 2 <= 15 ** 2
        sphere4_mask = (zz - 112) ** 2 + (yy - 64) ** 2 + (xx - 64) ** 2 <= 18 ** 2

        for z in range(Z):
            slc = np.full((Y, X), 5, dtype=np.uint8)
            slc[sphere1_mask[z]] = 200
            slc[sphere2_mask[z]] = 160
            slc[sphere3_mask[z]] = 120
            slc[sphere4_mask[z]] = 80
            tifffile.imwrite(str(tmp_path / f"Z_{z:04d}.tif"), slc)

        scan = scan_input(tmp_path)
        data = build_dask_array(scan)
        write_ome_zarr(
            data,
            out,
            scan,
            pixel_size_um=(1.0, 1.0, 1.0),
            chunk_xy=64,
            overwrite=True,
        )

    print(f"Written {out}")
    validate_ome_zarr(out)
    print(f"  validate_ome_zarr: PASS")
    # Semantic read-back assertions (F6)
    z_store = zarr.open(str(out), mode='r')
    level_path = z_store.attrs['multiscales'][0]['datasets'][0]['path']
    arr = z_store[level_path][0, 0]  # t=0, c=0 → shape (Z, Y, X)
    # Sphere 1 center (z=16, y=64, x=64) = 200
    assert int(arr[16, 64, 64]) == 200, f"mip_demo: sphere1={int(arr[16,64,64])}, expected 200"
    # Sphere 4 center (z=112, y=64, x=64) = 80
    assert int(arr[112, 64, 64]) == 80, f"mip_demo: sphere4={int(arr[112,64,64])}, expected 80"
    # Background (far corner) = 5
    assert int(arr[0, 0, 0]) == 5, f"mip_demo: background={int(arr[0,0,0])}, expected 5"
    print(f"  semantic assertions: PASS (sphere1=200, sphere4=80, bg=5)")
    print(f"  shape: {data.shape}  chunk_xy=64  (4 spheres, z=16/48/80/112, values=200/160/120/80)")


def generate_seam_cube() -> None:
    """Dataset 5: 65x65x65 grayscale where voxel[z][y][x] = x.

    chunk_xy=32 → ceil(65/32)=3 chunks per axis → 27 total chunks.
    This deliberately crosses chunk seams at x=31→32 and x=63→64 (edge).

    Key assertions:
      buf[z*65*65 + y*65 + x] == x  for all valid (z, y, x)
      buf at x=31 == 31  (last voxel of chunk xc=0)
      buf at x=32 == 32  (first voxel of chunk xc=1 — the seam)
      buf at x=64 == 64  (edge voxel, chunk xc=2 with lX=1)
      buffer length == 65*65*65 == 274625
    """
    Z, Y, X = 65, 65, 65
    out = FIXTURES / "seam_cube.ome.zarr"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        for z in range(Z):
            # voxel value = x-index (broadcast across y and z)
            slc = np.tile(np.arange(X, dtype=np.uint8), (Y, 1))  # shape (Y, X)
            tifffile.imwrite(str(tmp_path / f"Z_{z:04d}.tif"), slc)

        scan = scan_input(tmp_path)
        data = build_dask_array(scan)
        write_ome_zarr(
            data,
            out,
            scan,
            pixel_size_um=(1.0, 1.0, 1.0),
            chunk_xy=32,
            overwrite=True,
        )

    print(f"Written {out}")
    validate_ome_zarr(out)
    print(f"  validate_ome_zarr: PASS")
    # Semantic read-back assertions (F6)
    z_store = zarr.open(str(out), mode='r')
    level_path = z_store.attrs['multiscales'][0]['datasets'][0]['path']
    arr = z_store[level_path][0, 0]  # t=0, c=0 → shape (Z, Y, X)
    # voxel[z][y][x] == x; check seam boundary values
    assert int(arr[0, 0, 31]) == 31, f"seam_cube: arr[0,0,31]={int(arr[0,0,31])}, expected 31"
    assert int(arr[0, 0, 32]) == 32, f"seam_cube: arr[0,0,32]={int(arr[0,0,32])}, expected 32"
    assert int(arr[0, 0, 64]) == 64, f"seam_cube: arr[0,0,64]={int(arr[0,0,64])}, expected 64"
    assert arr.size == 65 * 65 * 65, f"seam_cube: size={arr.size}, expected {65*65*65}"
    print(f"  semantic assertions: PASS (seam x=31/32/64 correct, size=274625)")
    print(f"  shape: {data.shape}  chunk_xy=32  (65³, 27 chunks, seam at x=31→32)")


def generate_flat_2slice() -> None:
    """Dataset 6: 32x32x2 grayscale — Z=2, below the Z<4 guard threshold.

    Used to test that the 3D panel correctly rejects datasets with too few Z slices.
    voxel[z][y][x] = z * 100.  Slice 0 = 0, Slice 1 = 100.
    """
    Z, Y, X = 2, 32, 32
    out = FIXTURES / "flat_2slice.ome.zarr"

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        for z in range(Z):
            slc = np.full((Y, X), z * 100, dtype=np.uint8)
            tifffile.imwrite(str(tmp_path / f"Z_{z:04d}.tif"), slc)

        scan = scan_input(tmp_path)
        data = build_dask_array(scan)
        write_ome_zarr(
            data,
            out,
            scan,
            pixel_size_um=(1.0, 1.0, 1.0),
            chunk_xy=32,
            overwrite=True,
        )

    print(f"Written {out}")
    validate_ome_zarr(out)
    print(f"  validate_ome_zarr: PASS")
    z_store = zarr.open(str(out), mode='r')
    level_path = z_store.attrs['multiscales'][0]['datasets'][0]['path']
    arr = z_store[level_path][0, 0]  # t=0, c=0 → shape (Z, Y, X)
    assert arr.shape[0] == 2, f"flat_2slice: Z={arr.shape[0]}, expected 2"
    assert int(arr[0, 0, 0]) == 0, f"flat_2slice: arr[0,0,0]={int(arr[0,0,0])}, expected 0"
    assert int(arr[1, 0, 0]) == 100, f"flat_2slice: arr[1,0,0]={int(arr[1,0,0])}, expected 100"
    print(f"  semantic assertions: PASS (Z=2, values 0/100)")
    print(f"  shape: {data.shape}  chunk_xy=32")


def main() -> None:
    print("=== Generating 3D test fixtures ===\n")

    print("[gradient_cube]  32x32x32 grayscale, voxel value = z-index")
    generate_gradient_cube()

    print("\n[rgb_cube]  32x32x32 RGB, R=x*8 G=y*8 B=z*8")
    generate_rgb_cube()

    print("\n[aniso_slab]  16x64x64 grayscale, sphere at center")
    generate_aniso_slab()

    print("\n[seam_cube]  65x65x65 grayscale, voxel value = x-index, chunk=32")
    generate_seam_cube()

    print("\n[mip_demo]  128x128x128 grayscale, 4 spheres at z=16/48/80/112 for manual MIP verification")
    generate_mip_demo()

    print("\n[flat_2slice]  32x32x2 grayscale, Z=2 (below Z<4 guard threshold)")
    generate_flat_2slice()

    print("\nDone.")
    print()
    print("Verify outputs:")
    for name in ("gradient_cube.ome.zarr", "rgb_cube.ome.zarr", "aniso_slab.ome.zarr", "seam_cube.ome.zarr", "mip_demo.ome.zarr", "flat_2slice.ome.zarr"):
        p = FIXTURES / name
        if p.exists():
            zattrs = p / ".zattrs"
            print(f"  {p}  (.zattrs {'present' if zattrs.exists() else 'MISSING'})")
        else:
            print(f"  {p}  MISSING — generation failed")


if __name__ == "__main__":
    main()
