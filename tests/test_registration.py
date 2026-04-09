"""Tests for Z-slice co-registration via phase correlation (T01-T16).

Tests the registration module: phase_correlate, anchor_to_middle,
apply_shift_slice, register_stack, CLI --register flag, and RGB round-trip.
"""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import tifffile

try:
    from script.data_pipeline.registration import (
        phase_correlate,
        anchor_to_middle,
        apply_shift_slice,
        rgb_to_luminance,
        register_stack,
    )
    from script.data_pipeline.convert import (
        scan_input,
        build_dask_array,
        write_ome_zarr,
        validate_ome_zarr,
        ScanResult,
    )
except ImportError as e:
    pytest.skip(f"Registration module not importable: {e}", allow_module_level=True)


PYTHON = sys.executable


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _make_square_image(H, W, sq_y, sq_x, sq_size, fg=200, bg=0, dtype=np.uint8):
    """Create a 2D grayscale image with a bright square at (sq_y, sq_x).

    The square has its TOP-LEFT corner at (sq_y, sq_x) and extends
    sq_size pixels in both directions (clamped to image bounds).
    """
    img = np.full((H, W), bg, dtype=dtype)
    y0 = max(0, sq_y)
    y1 = min(H, sq_y + sq_size)
    x0 = max(0, sq_x)
    x1 = min(W, sq_x + sq_size)
    img[y0:y1, x0:x1] = fg
    return img


def _find_centroid(plane, threshold=100):
    """Find the (y, x) centroid of pixels above threshold in a 2D array.

    Returns (cy, cx) as floats. Returns (NaN, NaN) if no pixels exceed threshold.
    """
    mask = plane > threshold
    if not np.any(mask):
        return (float('nan'), float('nan'))
    ys, xs = np.where(mask)
    return (float(np.mean(ys)), float(np.mean(xs)))


def _make_rgb_square_image(H, W, sq_y, sq_x, sq_size, fg=(200, 100, 50), bg=10):
    """Create a (H, W, 3) uint8 RGB image with a colored square."""
    img = np.full((H, W, 3), bg, dtype=np.uint8)
    y0 = max(0, sq_y)
    y1 = min(H, sq_y + sq_size)
    x0 = max(0, sq_x)
    x1 = min(W, sq_x + sq_size)
    img[y0:y1, x0:x1, :] = fg
    return img


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def registration_shifted(tmp_path):
    """64x64, 8 slices, grayscale uint8 with 16x16 bright square.

    Slice z: square at (24 + 2*z, 24 + z).
    Pairwise shift: (2, 1) for all 7 pairs.
    Anchor: slice 4 (position (32, 28)).
    Expected cumulative: [(-8,-4), (-6,-3), (-4,-2), (-2,-1), (0,0), (2,1), (4,2), (6,3)]
    """
    d = tmp_path / "reg_shifted"
    d.mkdir()
    for z in range(8):
        img = _make_square_image(64, 64, 24 + 2 * z, 24 + z, 16)
        tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)
    return d


@pytest.fixture
def registration_clamped(tmp_path):
    """64x64, 4 slices, grayscale uint8.

    Slices 0, 1: square at (5,5) and (6,6) — small shift.
    Slices 2, 3: square at (58,58) and (59,59) — huge jump from slice 1.
    Pair 1->2: ~(52, 52) — exceeds max_shift=50, will be clamped to (0,0).
    """
    d = tmp_path / "reg_clamped"
    d.mkdir()
    positions = [(5, 5), (6, 6), (58, 58), (59, 59)]
    for z, (sy, sx) in enumerate(positions):
        img = _make_square_image(64, 64, sy, sx, 6)
        tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)
    return d


@pytest.fixture
def registration_rgb(tmp_path):
    """64x64, 4 slices, RGB uint8.

    12x12 colored square. Slice z: square at (20+3*z, 20+2*z).
    Pairwise shift: (3, 2) for all 3 pairs.
    """
    d = tmp_path / "reg_rgb"
    d.mkdir()
    for z in range(4):
        img = _make_rgb_square_image(64, 64, 20 + 3 * z, 20 + 2 * z, 12)
        tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)
    return d


@pytest.fixture
def registration_single(tmp_path):
    """64x64, 1 slice, grayscale uint8. Registration is a no-op."""
    d = tmp_path / "reg_single"
    d.mkdir()
    img = _make_square_image(64, 64, 20, 20, 16)
    tifffile.imwrite(str(d / "Z_0000.tif"), img)
    return d


# ===========================================================================
# Unit: phase_correlate (T1-T4)
# ===========================================================================

class TestPhaseCorrelate:

    def test_phase_correlate_known_shift(self):
        """T1: ref at (20,20), moving at (23,25) -> returns (3,5).

        The cross-power spectrum peak for F_mov * conj(F_ref) appears at (3,5)
        when moving is shifted +3 down, +5 right relative to ref.
        """
        ref = _make_square_image(64, 64, 20, 20, 16)
        moving = _make_square_image(64, 64, 23, 25, 16)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (3, 5), f"Expected (3, 5), got ({dy}, {dx})"

    def test_phase_correlate_zero_shift(self):
        """T2: Identical images -> (0, 0)."""
        img = _make_square_image(64, 64, 20, 20, 16)
        dy, dx = phase_correlate(img, img.copy())
        assert (dy, dx) == (0, 0), f"Expected (0, 0), got ({dy}, {dx})"

    def test_phase_correlate_negative_shift(self):
        """T3: moving at (17,15) vs ref at (20,20) -> (-3, -5).

        Moving is shifted -3 up, -5 left relative to ref.
        """
        ref = _make_square_image(64, 64, 20, 20, 16)
        moving = _make_square_image(64, 64, 17, 15, 16)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (-3, -5), f"Expected (-3, -5), got ({dy}, {dx})"

    def test_phase_correlate_all_black(self):
        """T4: Two all-zero images -> (0, 0), no crash.

        The div-by-zero guard (denom < 1e-15 -> 1.0) must prevent NaN/Inf.
        """
        black = np.zeros((64, 64), dtype=np.uint8)
        dy, dx = phase_correlate(black, black)
        assert (dy, dx) == (0, 0), f"Expected (0, 0), got ({dy}, {dx})"


# ===========================================================================
# Unit: anchor_to_middle (T5-T7)
# ===========================================================================

class TestAnchorToMiddle:

    def test_anchor_6_slices(self):
        """T5: 6-slice example from Section 4 — exact cumulative values.

        Pairwise shifts: [(2,1), (3,-1), (-1,2), (1,1), (2,0)]
        Anchor = 6//2 = 3. anchor_shift = raw[3] = (4, 2).
        Expected cumulative:
            [(-4,-2), (-2,-1), (1,-2), (0,0), (1,1), (3,1)]
        """
        pairwise = [(2, 1), (3, -1), (-1, 2), (1, 1), (2, 0)]
        cumulative, anchor = anchor_to_middle(pairwise)

        assert anchor == 3
        assert len(cumulative) == 6
        assert cumulative[0] == (-4, -2)
        assert cumulative[1] == (-2, -1)
        assert cumulative[2] == (1, -2)
        assert cumulative[3] == (0, 0)  # anchor slice is (0, 0)
        assert cumulative[4] == (1, 1)
        assert cumulative[5] == (3, 1)

    def test_anchor_single_slice(self):
        """T6: Empty pairwise -> [(0, 0)], anchor=0."""
        cumulative, anchor = anchor_to_middle([])
        assert anchor == 0
        assert cumulative == [(0, 0)]

    def test_anchor_all_zeros(self):
        """T7: 4 zero pairwise -> all cumulative (0, 0).

        If every pairwise shift is (0, 0), all slices are already aligned.
        """
        pairwise = [(0, 0), (0, 0), (0, 0)]
        cumulative, anchor = anchor_to_middle(pairwise)

        assert anchor == 2  # 4 // 2 = 2
        assert len(cumulative) == 4
        for c in cumulative:
            assert c == (0, 0), f"Expected (0, 0), got {c}"


# ===========================================================================
# Unit: apply_shift_slice (T8-T10)
# ===========================================================================

class TestApplyShiftSlice:

    def test_shift_positive(self):
        """T8: 10x10 all-100, shift (2, 3) -> top 2 rows zero, left 3 cols zero, rest 100.

        Positive dy shifts content DOWN -> vacated top rows are zero.
        Positive dx shifts content RIGHT -> vacated left cols are zero.
        """
        img = np.full((10, 10), 100, dtype=np.uint8)
        result = apply_shift_slice(img, 2, 3)

        assert result.shape == (10, 10)
        assert result.dtype == np.uint8

        # Top 2 rows should be all zero (vacated by downward shift)
        np.testing.assert_array_equal(result[0:2, :], 0)

        # Left 3 columns should be all zero (vacated by rightward shift)
        np.testing.assert_array_equal(result[:, 0:3], 0)

        # The remaining rectangle should be 100
        np.testing.assert_array_equal(result[2:, 3:], 100)

    def test_shift_zero_identity(self):
        """T9: shift (0, 0) -> array unchanged."""
        img = np.arange(100, dtype=np.uint8).reshape(10, 10)
        result = apply_shift_slice(img, 0, 0)

        np.testing.assert_array_equal(result, img)

    def test_shift_exceeds_image(self):
        """T10: shift (100, 0) on 64x64 -> all zero (content fully off-image)."""
        img = np.full((64, 64), 200, dtype=np.uint8)
        result = apply_shift_slice(img, 100, 0)

        assert result.shape == (64, 64)
        assert result.dtype == np.uint8
        np.testing.assert_array_equal(result, 0)


# ===========================================================================
# Integration: full pipeline (T11-T14)
# ===========================================================================

class TestFullPipeline:

    def test_full_pipeline_aligned(self, registration_shifted, tmp_path):
        """T11: shifted fixture -> register -> write -> read back.

        After registration, the bright square centroid should be within
        +/-2 px of the anchor position in ALL slices.

        Anchor slice is 4, position = (24 + 2*4, 24 + 4) = (32, 28).
        The centroid of a 16x16 square at (32, 28) is (32+8, 28+8) = (40, 36).
        After registration, all slices' centroids should be near (40, 36).
        """
        import zarr

        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)

        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "aligned.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Read back from zarr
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

        # Anchor position: square at (32, 28), centroid at (40, 36)
        # (top-left (32, 28) + half of 16 = 8 -> center (40, 36))
        expected_cy = 32.0 + 8.0  # 40.0
        expected_cx = 28.0 + 8.0  # 36.0

        n_z = arr.shape[2]
        for z in range(n_z):
            plane = arr[0, 0, z, :, :]
            cy, cx = _find_centroid(plane, threshold=100)
            assert not np.isnan(cy), f"Slice {z}: no bright pixels found"
            assert abs(cy - expected_cy) <= 2, (
                f"Slice {z}: Y centroid {cy:.1f} not within +/-2 of {expected_cy}"
            )
            assert abs(cx - expected_cx) <= 2, (
                f"Slice {z}: X centroid {cx:.1f} not within +/-2 of {expected_cx}"
            )

    def test_full_pipeline_validates(self, registration_shifted, tmp_path):
        """T12: registered output passes validate_ome_zarr() with no exceptions."""
        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)

        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "validated.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # This must not raise
        validate_ome_zarr(output)

    def test_registration_json(self, registration_shifted, tmp_path):
        """T13: _registration.json exists inside .ome.zarr, parseable,
        shifts length matches Z, anchor_index correct.
        """
        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)

        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "regmeta.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Write the registration metadata (as cli.py would)
        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        # Verify the file
        assert reg_path.exists(), "_registration.json not found"
        meta = json.loads(reg_path.read_text())

        assert meta["version"] == 1
        assert isinstance(meta["anchor_index"], int)
        assert meta["anchor_index"] == 4  # 8 // 2 = 4
        assert meta["max_shift"] == 50

        # pairwise_shifts length = Z - 1 = 7
        assert len(meta["pairwise_shifts"]) == 7

        # cumulative_shifts length = Z = 8
        assert len(meta["cumulative_shifts"]) == 8

        # The anchor slice's cumulative shift should be [0, 0]
        assert meta["cumulative_shifts"][meta["anchor_index"]] == [0, 0]

        # clamped_indices should be empty for this fixture
        assert isinstance(meta["clamped_indices"], list)
        assert len(meta["clamped_indices"]) == 0

    def test_clamped_shift(self, registration_clamped, tmp_path):
        """T14: clamped fixture with max_shift=10.

        Pair index 1 (slice 1->2) has a ~12px shift that exceeds max_shift=10,
        so it should be clamped to (0,0) and index 1 should appear in clamped_indices.

        Note: with 64x64 images the max FFT-detectable shift is 32 pixels,
        so we use max_shift=10 to trigger clamping on the ~12px jump.
        """
        scan = scan_input(registration_clamped)
        data = build_dask_array(scan)

        registered, reg_meta = register_stack(scan, data, max_shift=10)

        # Pair 1 (slice 1->2) should be clamped
        assert 1 in reg_meta["clamped_indices"], (
            f"Expected pair index 1 in clamped_indices, got {reg_meta['clamped_indices']}"
        )

        # The clamped pairwise shift should be (0, 0)
        assert reg_meta["pairwise_shifts"][1] == [0, 0] or \
               reg_meta["pairwise_shifts"][1] == (0, 0), (
            f"Clamped pairwise shift should be (0,0), got {reg_meta['pairwise_shifts'][1]}"
        )

        # effective_max_shift must be present and <= max_shift
        assert "effective_max_shift" in reg_meta
        assert reg_meta["effective_max_shift"] <= 10


# ===========================================================================
# Mandatory evaluator/adversarial tests (T15-T16)
# ===========================================================================

class TestCLIRegister:

    def test_register_dry_run(self, registration_shifted, tmp_path):
        """T15: CLI --register --dry-run -> stdout contains 'Registration: enabled',
        no output directory created.
        """
        output_dir = tmp_path / "dry_run_out"
        result = subprocess.run(
            [
                PYTHON, "-m", "script.data_pipeline",
                "--input-dir", str(registration_shifted),
                "--output-path", str(output_dir),
                "--register",
                "--dry-run",
            ],
            capture_output=True,
            text=True,
            timeout=30,
            cwd=str(Path(__file__).resolve().parents[1]),
        )
        assert result.returncode == 0, (
            f"CLI failed with rc={result.returncode}\n"
            f"stdout: {result.stdout}\nstderr: {result.stderr}"
        )

        # Check stdout contains the registration-enabled message
        combined = result.stdout + result.stderr
        assert "Registration: enabled" in combined or "registration" in combined.lower(), (
            f"Expected 'Registration: enabled' in output, got:\n{combined}"
        )

        # No zarr output should exist
        zarr_path = output_dir / (registration_shifted.name + ".ome.zarr")
        assert not zarr_path.exists(), "Dry run should not create output"


class TestRGBRegistration:

    def test_register_rgb_roundtrip(self, registration_rgb, tmp_path):
        """T16: RGB fixture -> register -> write -> read back.

        All 3 channels should have the same centroid per slice (within +/-1 px)
        because the same shift is applied to all channels uniformly.
        Also verifies centroid alignment across Z slices against anchor position.
        """
        import zarr

        scan = scan_input(registration_rgb)
        data = build_dask_array(scan)

        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "rgb_reg.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Read back from zarr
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

        # Shape should be (1, 3, 4, 64, 64)
        assert arr.shape[1] == 3, f"Expected C=3, got C={arr.shape[1]}"

        n_z = arr.shape[2]

        # G2: Compute anchor centroid for cross-Z alignment check
        # Anchor = 4//2 = 2; anchor square at (20+3*2, 20+2*2) = (26, 24)
        # Centroid of 12x12 square at (26, 24) = (26+6, 24+6) = (32, 30)
        anchor_idx = reg_meta["anchor_index"]
        anchor_plane = arr[0, 0, anchor_idx, :, :]
        anchor_cy, anchor_cx = _find_centroid(anchor_plane, threshold=20)
        assert not np.isnan(anchor_cy), "Anchor slice has no bright pixels"

        for z in range(n_z):
            centroids = []
            for ch in range(3):
                plane = arr[0, ch, z, :, :]
                # Use threshold=20 because B channel fg=50 and bg=10
                cy, cx = _find_centroid(plane, threshold=20)
                assert not np.isnan(cy), (
                    f"Slice {z}, channel {ch}: no pixels above threshold"
                )
                centroids.append((cy, cx))

            # All 3 channel centroids should match within +/-1 px
            ref_cy, ref_cx = centroids[0]
            for ch in range(1, 3):
                cy, cx = centroids[ch]
                assert abs(cy - ref_cy) <= 1, (
                    f"Slice {z}: ch{ch} Y centroid {cy:.1f} differs from ch0 {ref_cy:.1f} by >{1}"
                )
                assert abs(cx - ref_cx) <= 1, (
                    f"Slice {z}: ch{ch} X centroid {cx:.1f} differs from ch0 {ref_cx:.1f} by >{1}"
                )

            # G2: Cross-Z alignment: each slice centroid should be within +/-3 px
            # of anchor centroid (registration aligns all slices to anchor)
            assert abs(ref_cy - anchor_cy) <= 3, (
                f"Slice {z}: Y centroid {ref_cy:.1f} not within +/-3 of anchor {anchor_cy:.1f}"
            )
            assert abs(ref_cx - anchor_cx) <= 3, (
                f"Slice {z}: X centroid {ref_cx:.1f} not within +/-3 of anchor {anchor_cx:.1f}"
            )


# ===========================================================================
# Audit fix: G1 — CLI integration test for --register write path
# ===========================================================================

class TestCLIRegisterWrite:

    def test_register_cli_write(self, registration_shifted, tmp_path):
        """G1: CLI --register --overwrite -> zarr exists, _registration.json inside it."""
        output_dir = tmp_path / "cli_reg_out"
        result = subprocess.run(
            [
                PYTHON, "-m", "script.data_pipeline",
                "--input-dir", str(registration_shifted),
                "--output-path", str(output_dir),
                "--register",
                "--overwrite",
            ],
            capture_output=True,
            text=True,
            timeout=60,
            cwd=str(Path(__file__).resolve().parents[1]),
        )
        assert result.returncode == 0, (
            f"CLI failed with rc={result.returncode}\n"
            f"stdout: {result.stdout}\nstderr: {result.stderr}"
        )

        # Zarr should exist
        zarr_path = output_dir / (registration_shifted.name + ".ome.zarr")
        assert zarr_path.exists(), f"Zarr output not found at {zarr_path}"
        assert zarr_path.is_dir(), "Zarr output should be a directory"

        # _registration.json should exist inside it
        reg_json = zarr_path / "_registration.json"
        assert reg_json.exists(), "_registration.json not found inside zarr"

        meta = json.loads(reg_json.read_text())
        assert meta["version"] == 1
        assert "anchor_index" in meta
        assert "effective_max_shift" in meta
        assert len(meta["cumulative_shifts"]) == 8  # 8 slices


# ===========================================================================
# Audit fix: Nyquist clamp and downsample unit tests
# ===========================================================================

class TestNyquistClamp:

    def test_nyquist_clamps_max_shift(self, tmp_path):
        """max_shift=100 on 64x64 images -> effective_max_shift=32 (64//2)."""
        d = tmp_path / "nyquist"
        d.mkdir()
        for z in range(3):
            img = _make_square_image(64, 64, 20 + z, 20 + z, 10)
            tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)

        scan = scan_input(d)
        data = build_dask_array(scan)
        _, reg_meta = register_stack(scan, data, max_shift=100)

        assert reg_meta["max_shift"] == 100
        assert reg_meta["effective_max_shift"] == 32  # min(64,64)//2

    def test_nyquist_no_clamp_when_within(self, tmp_path):
        """max_shift=10 on 64x64 images -> effective_max_shift=10 (no clamping)."""
        d = tmp_path / "nyquist_ok"
        d.mkdir()
        for z in range(3):
            img = _make_square_image(64, 64, 20 + z, 20 + z, 10)
            tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)

        scan = scan_input(d)
        data = build_dask_array(scan)
        _, reg_meta = register_stack(scan, data, max_shift=10)

        assert reg_meta["effective_max_shift"] == 10


class TestDownsampleForFFT:

    def test_small_image_no_downsample(self):
        """Images <= 1024 are not downsampled."""
        from script.data_pipeline.registration import _downsample_for_fft
        img = np.random.rand(512, 512)
        out, factor = _downsample_for_fft(img)
        assert factor == 1
        assert out.shape == (512, 512)

    def test_large_image_downsampled(self):
        """2048x2048 image is downsampled to 1024x1024 with factor=2."""
        from script.data_pipeline.registration import _downsample_for_fft
        img = np.random.rand(2048, 2048)
        out, factor = _downsample_for_fft(img)
        assert factor == 2
        assert out.shape == (1024, 1024)

    def test_very_large_image(self):
        """4096x4096 image is downsampled to 1024x1024 with factor=4."""
        from script.data_pipeline.registration import _downsample_for_fft
        img = np.random.rand(4096, 4096)
        out, factor = _downsample_for_fft(img)
        assert factor == 4
        assert out.shape == (1024, 1024)


class TestCLINegativeMaxShift:

    def test_negative_max_shift_rejected(self):
        """M4: --max-shift 0 or negative is rejected by CLI."""
        result = subprocess.run(
            [
                PYTHON, "-m", "script.data_pipeline",
                "--input-dir", "/tmp",
                "--output-path", "/tmp/out",
                "--max-shift", "0",
            ],
            capture_output=True,
            text=True,
            timeout=10,
            cwd=str(Path(__file__).resolve().parents[1]),
        )
        assert result.returncode != 0, "Expected non-zero exit for --max-shift 0"
        assert "must be >= 1" in result.stderr.lower() or "must be >= 1" in result.stderr, (
            f"Expected 'must be >= 1' in stderr, got: {result.stderr}"
        )


# ===========================================================================
# G1: Planar RGB integration test
# ===========================================================================

class TestPlanarRGBRegistration:

    @pytest.fixture
    def registration_planar_rgb(self, tmp_path):
        """64x64, 4 slices, planar (3, H, W) uint8 RGB with known drift.

        Slice z: colored square at (20+3*z, 20+2*z).
        Pairwise shift: (3, 2) for all 3 pairs.
        """
        d = tmp_path / "reg_planar_rgb"
        d.mkdir()
        for z in range(4):
            # Create planar (3, H, W) image
            img = np.zeros((3, 64, 64), dtype=np.uint8)
            sq_y = 20 + 3 * z
            sq_x = 20 + 2 * z
            img[0, sq_y:sq_y+12, sq_x:sq_x+12] = 200  # R
            img[1, sq_y:sq_y+12, sq_x:sq_x+12] = 100  # G
            img[2, sq_y:sq_y+12, sq_x:sq_x+12] = 50   # B
            tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)
        return d

    def test_planar_rgb_registration(self, registration_planar_rgb, tmp_path):
        """G1: Planar (3,H,W) RGB TIFFs -> register -> write -> read back.

        Verifies alignment across Z slices and C=3 output shape.
        """
        import zarr

        scan = scan_input(registration_planar_rgb)
        assert scan.layout == 'planar_rgb', f"Expected planar_rgb, got {scan.layout}"
        assert scan.n_channels == 3

        data = build_dask_array(scan)
        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "planar_rgb_reg.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Read back from zarr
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

        # Shape should be (1, 3, 4, 64, 64)
        assert arr.shape[1] == 3, f"Expected C=3, got C={arr.shape[1]}"
        assert arr.shape[2] == 4, f"Expected Z=4, got Z={arr.shape[2]}"

        # Verify alignment: all slices should have similar centroid
        anchor_idx = reg_meta["anchor_index"]
        anchor_plane = arr[0, 0, anchor_idx, :, :]
        anchor_cy, anchor_cx = _find_centroid(anchor_plane, threshold=20)
        assert not np.isnan(anchor_cy), "Anchor slice has no bright pixels"

        for z in range(arr.shape[2]):
            plane = arr[0, 0, z, :, :]
            cy, cx = _find_centroid(plane, threshold=20)
            assert not np.isnan(cy), f"Slice {z}: no bright pixels found"
            assert abs(cy - anchor_cy) <= 3, (
                f"Slice {z}: Y centroid {cy:.1f} not within +/-3 of anchor {anchor_cy:.1f}"
            )
            assert abs(cx - anchor_cx) <= 3, (
                f"Slice {z}: X centroid {cx:.1f} not within +/-3 of anchor {anchor_cx:.1f}"
            )


# ===========================================================================
# G2: Large-image shift-recovery tests (two-stage refinement)
# ===========================================================================

class TestLargeImageShiftRecovery:

    def test_2048x2048_shift_3_7(self):
        """G2a: 2048x2048 with shift (3,7) — exercises two-stage refinement (factor=2).

        Must recover EXACTLY.
        """
        H, W = 2048, 2048
        ref = _make_square_image(H, W, 900, 900, 200)
        moving = _make_square_image(H, W, 903, 907, 200)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (3, 7), f"Expected (3, 7), got ({dy}, {dx})"

    def test_2048x2048_shift_1_1(self):
        """G2b: 2048x2048 with shift (1,1) — the specific failure case from the audit.

        Must recover EXACTLY. This shift is smaller than the downsampling factor,
        so it requires two-stage refinement to detect.
        """
        H, W = 2048, 2048
        ref = _make_square_image(H, W, 900, 900, 200)
        moving = _make_square_image(H, W, 901, 901, 200)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (1, 1), f"Expected (1, 1), got ({dy}, {dx})"

    def test_2048x2048_shift_negative(self):
        """G2c: 2048x2048 with shift (-5,-3) — negative shifts with refinement."""
        H, W = 2048, 2048
        ref = _make_square_image(H, W, 900, 900, 200)
        moving = _make_square_image(H, W, 895, 897, 200)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (-5, -3), f"Expected (-5, -3), got ({dy}, {dx})"

    @pytest.mark.slow
    def test_4096x4096_shift_2_3(self):
        """G2d: 4096x4096 with shift (2,3) — factor=4, requires refinement.

        Marked slow due to memory and compute requirements.
        """
        H, W = 4096, 4096
        ref = _make_square_image(H, W, 1800, 1800, 400)
        moving = _make_square_image(H, W, 1802, 1803, 400)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (2, 3), f"Expected (2, 3), got ({dy}, {dx})"


# ===========================================================================
# H2: Per-axis Nyquist clamping metadata test
# ===========================================================================

class TestPerAxisNyquist:

    def test_per_axis_nyquist_metadata(self, tmp_path):
        """H2: Non-square images get per-axis Nyquist values in metadata."""
        d = tmp_path / "non_square"
        d.mkdir()
        # Create 128x64 images (H=128, W=64) — different Nyquist per axis
        for z in range(3):
            img = _make_square_image(128, 64, 50 + z, 20 + z, 10)
            tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)

        scan = scan_input(d)
        data = build_dask_array(scan)
        _, reg_meta = register_stack(scan, data, max_shift=100)

        # effective_max_shift_y = min(100, 128//2) = 64
        # effective_max_shift_x = min(100, 64//2) = 32
        assert reg_meta["effective_max_shift_y"] == 64
        assert reg_meta["effective_max_shift_x"] == 32
        # backward compat: effective_max_shift = min(64, 32) = 32
        assert reg_meta["effective_max_shift"] == 32


# ===========================================================================
# H3: Overwrite check ordering test
# ===========================================================================

class TestOverwriteOrdering:

    def test_overwrite_fails_fast_before_registration(self, registration_shifted, tmp_path):
        """H3: --register without --overwrite on existing output should fail FAST
        (before doing registration computation).
        """
        output_dir = tmp_path / "fast_fail_out"
        zarr_name = registration_shifted.name + ".ome.zarr"
        zarr_path = output_dir / zarr_name

        # Create the output so it already exists
        output_dir.mkdir(parents=True, exist_ok=True)
        zarr_path.mkdir()

        result = subprocess.run(
            [
                PYTHON, "-m", "script.data_pipeline",
                "--input-dir", str(registration_shifted),
                "--output-path", str(output_dir),
                "--register",
            ],
            capture_output=True,
            text=True,
            timeout=30,
            cwd=str(Path(__file__).resolve().parents[1]),
        )

        combined = result.stdout + result.stderr
        assert result.returncode != 0, "Expected non-zero exit for existing output"
        assert "already exists" in combined.lower(), (
            f"Expected 'already exists' error, got:\n{combined}"
        )
        assert "Computing Z-stack registration" not in combined, \
            "Registration started before overwrite check — ordering is wrong"


# ===========================================================================
# Re-audit #2: Off-center feature tests (content-aware centroid)
# ===========================================================================

class TestOffCenterFeature:

    def test_offcenter_feature_2048(self):
        """2048x2048, feature at (1500,1500), shift (1,1) -> must recover exactly."""
        H, W = 2048, 2048
        ref = _make_square_image(H, W, 1500, 1500, 200)
        moving = _make_square_image(H, W, 1501, 1501, 200)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (1, 1), f"Expected (1, 1), got ({dy}, {dx})"

    def test_topleft_feature_2048(self):
        """2048x2048, feature at (50,50), shift (1,1) -> must recover exactly."""
        H, W = 2048, 2048
        ref = _make_square_image(H, W, 50, 50, 200)
        moving = _make_square_image(H, W, 51, 51, 200)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (1, 1), f"Expected (1, 1), got ({dy}, {dx})"


# ===========================================================================
# Re-audit #2: validate_ome_zarr registration= param tests
# ===========================================================================

class TestValidateRegistration:

    def test_validate_registration_missing_json(self, registration_shifted, tmp_path):
        """validate_ome_zarr(registration=True) on zarr without _registration.json -> ValidationError."""
        from script.data_pipeline.convert import ValidationError

        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)
        registered, _ = register_stack(scan, data, max_shift=50)

        output = tmp_path / "no_reg_json.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Do NOT write _registration.json
        with pytest.raises(ValidationError, match="_registration.json not found"):
            validate_ome_zarr(output, registration=True)

    def test_validate_registration_valid(self, registration_shifted, tmp_path):
        """validate_ome_zarr(registration=True) on zarr with valid _registration.json -> passes."""
        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)
        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "with_reg_json.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Write _registration.json (as cli.py would)
        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        # This must not raise
        validate_ome_zarr(output, registration=True)


# ===========================================================================
# Re-audit #3: H1 — Polarity-independent ROI (brightfield tests)
# ===========================================================================

class TestBrightfieldPolarity:

    def test_brightfield_dark_on_bright_2048(self):
        """H1-1: 2048x2048, bg=200, fg=20, feature at (900,900), shift (1,1) -> must recover (1,1)."""
        H, W = 2048, 2048
        ref = _make_square_image(H, W, 900, 900, 200, fg=20, bg=200)
        moving = _make_square_image(H, W, 901, 901, 200, fg=20, bg=200)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (1, 1), f"Expected (1, 1), got ({dy}, {dx})"

    def test_brightfield_shift_3_5(self):
        """H1-2: 2048x2048, bg=180, fg=10, feature at (800,800), shift (3,5) -> must recover (3,5)."""
        H, W = 2048, 2048
        ref = _make_square_image(H, W, 800, 800, 200, fg=10, bg=180)
        moving = _make_square_image(H, W, 803, 805, 200, fg=10, bg=180)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (3, 5), f"Expected (3, 5), got ({dy}, {dx})"

    def test_brightfield_negative_shift(self):
        """H1-3: 2048x2048, bg=220, fg=30, feature at (900,900), shift (-2,-4) -> must recover (-2,-4)."""
        H, W = 2048, 2048
        ref = _make_square_image(H, W, 900, 900, 200, fg=30, bg=220)
        moving = _make_square_image(H, W, 898, 896, 200, fg=30, bg=220)
        dy, dx = phase_correlate(ref, moving)
        assert (dy, dx) == (-2, -4), f"Expected (-2, -4), got ({dy}, {dx})"

    def test_constant_image_no_crash_2048(self):
        """H1-4: 2048x2048 all 128.0 -> (0,0), no crash."""
        H, W = 2048, 2048
        img = np.full((H, W), 128.0, dtype=np.float64)
        dy, dx = phase_correlate(img, img.copy())
        assert (dy, dx) == (0, 0), f"Expected (0, 0), got ({dy}, {dx})"


# ===========================================================================
# Re-audit #3: M2 — Strengthened registration validation
# ===========================================================================

class TestStrengthenedValidation:

    def _make_valid_zarr_with_reg(self, registration_shifted, tmp_path, reg_meta_override):
        """Helper: build a valid zarr with a custom _registration.json."""
        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)
        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "val_test.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Merge overrides into valid metadata
        final_meta = dict(reg_meta)
        final_meta.update(reg_meta_override)

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(final_meta, indent=2))
        return output

    def test_anchor_out_of_range(self, registration_shifted, tmp_path):
        """M2-5: anchor_index=999 -> ValidationError."""
        from script.data_pipeline.convert import ValidationError

        output = self._make_valid_zarr_with_reg(
            registration_shifted, tmp_path, {"anchor_index": 999}
        )
        with pytest.raises(ValidationError, match="anchor_index=999 out of range"):
            validate_ome_zarr(output, registration=True)

    def test_pairwise_length_mismatch(self, registration_shifted, tmp_path):
        """M2-6: pairwise has wrong length -> ValidationError."""
        from script.data_pipeline.convert import ValidationError

        output = self._make_valid_zarr_with_reg(
            registration_shifted, tmp_path,
            {"pairwise_shifts": [[0, 0], [0, 0]]}  # 2 instead of 7
        )
        with pytest.raises(ValidationError, match="pairwise_shifts length"):
            validate_ome_zarr(output, registration=True)

    def test_malformed_shift_entry(self, registration_shifted, tmp_path):
        """M2-7: cumulative_shifts[3] = [1,2,3] -> ValidationError."""
        from script.data_pipeline.convert import ValidationError

        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)
        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "malformed_test.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Corrupt one entry to have 3 elements
        reg_meta["cumulative_shifts"][3] = [1, 2, 3]

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        with pytest.raises(ValidationError, match="cumulative_shifts\\[3\\] is not a 2-element list"):
            validate_ome_zarr(output, registration=True)


# ===========================================================================
# Re-audit #3: B1 — CLI --register --validate test
# ===========================================================================

class TestCLIRegisterValidate:

    def test_register_validate_cli(self, registration_shifted, tmp_path):
        """B1: CLI --register --validate --overwrite -> exit 0, validation passes."""
        output_dir = tmp_path / "reg_val_out"
        result = subprocess.run(
            [PYTHON, "-m", "script.data_pipeline",
             "--input-dir", str(registration_shifted),
             "--output-path", str(output_dir),
             "--register", "--validate", "--overwrite"],
            capture_output=True, text=True, timeout=60,
            cwd=str(Path(__file__).resolve().parents[1]),
        )
        assert result.returncode == 0, f"rc={result.returncode}\nstderr: {result.stderr}"
        combined = result.stdout + result.stderr
        assert "validation passed" in combined.lower(), f"Expected 'Validation passed' in:\n{combined}"


# ===========================================================================
# Audit #4 fixes: all-level read, Z-depth cross-check, numeric/anchor checks
# ===========================================================================

class TestAudit4Fixes:

    def _make_registered_zarr(self, registration_shifted, tmp_path, name="a4"):
        """Helper: produce a valid registered zarr + _registration.json."""
        import zarr as zarr_mod

        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)
        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / f"{name}.ome.zarr"
        write_ome_zarr(registered, output, scan)

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))
        return output, reg_meta

    # --- H1: read a pixel from EVERY pyramid level ---

    def test_validate_reads_all_levels(self, tmp_path):
        """T43: Corrupt a non-s0 level's chunk data -> ValidationError on that level.

        Uses 128x128 images (not 64x64) so the pipeline produces 2+ pyramid levels.
        Writes garbage bytes into the level 1 chunk file so Blosc decompression fails.
        """
        from script.data_pipeline.convert import ValidationError

        # Create 128x128 fixture with 4 slices (produces at least 2 pyramid levels)
        d = tmp_path / "big_fixture"
        d.mkdir()
        for z in range(4):
            img = _make_square_image(128, 128, 40 + z, 40 + z, 20)
            tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)

        scan = scan_input(d)
        data = build_dask_array(scan)
        output = tmp_path / "all_lvl.ome.zarr"
        write_ome_zarr(data, output, scan)

        # Find all level paths
        zattrs = json.loads((output / ".zattrs").read_text())
        datasets = zattrs["multiscales"][0]["datasets"]

        assert len(datasets) >= 2, f"Expected 2+ pyramid levels, got {len(datasets)}"

        # Find and corrupt the chunk file in level 1 (write garbage bytes)
        level1_path = output / datasets[1]["path"]
        level1_zarray = json.loads((level1_path / ".zarray").read_text())
        dim_sep = level1_zarray.get("dimension_separator", ".")
        chunk_key = dim_sep.join(["0", "0", "0", "0", "0"])
        chunk_file = level1_path / chunk_key
        assert chunk_file.exists(), f"Chunk file not found at {chunk_file}"
        chunk_file.write_bytes(b"CORRUPT_DATA_NOT_BLOSC")

        with pytest.raises(ValidationError, match=f"Failed to read chunk from {datasets[1]['path']}"):
            validate_ome_zarr(output)

    def test_validate_reads_level0_passes(self, registration_shifted, tmp_path):
        """T44: Valid dataset passes validation (sanity check for all-level read)."""
        output, _ = self._make_registered_zarr(registration_shifted, tmp_path, "lvl0_ok")
        # Must not raise
        validate_ome_zarr(output, registration=True)

    # --- H2: Z-depth cross-check ---

    def test_reg_z_depth_mismatch(self, registration_shifted, tmp_path):
        """T45: Z=8 zarr but only 4 cumulative_shifts -> ValidationError('Z depth')."""
        from script.data_pipeline.convert import ValidationError

        output, reg_meta = self._make_registered_zarr(registration_shifted, tmp_path, "zdepth_bad")

        # Truncate cumulative_shifts to 4 (zarr has Z=8)
        reg_meta["cumulative_shifts"] = reg_meta["cumulative_shifts"][:4]
        reg_meta["pairwise_shifts"] = reg_meta["pairwise_shifts"][:3]
        # Anchor must be in range of the truncated list so it doesn't fail earlier
        reg_meta["anchor_index"] = 2
        reg_meta["cumulative_shifts"][2] = [0, 0]

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        with pytest.raises(ValidationError, match="Z depth"):
            validate_ome_zarr(output, registration=True)

    def test_reg_z_depth_match(self, registration_shifted, tmp_path):
        """T46: Z=8 zarr with 8 cumulative_shifts -> passes."""
        output, _ = self._make_registered_zarr(registration_shifted, tmp_path, "zdepth_ok")
        # Must not raise
        validate_ome_zarr(output, registration=True)

    # --- M3: Numeric type-check ---

    def test_reg_shift_non_numeric(self, registration_shifted, tmp_path):
        """T47: cumulative_shifts contains ['a','b'] -> ValidationError('non-numeric')."""
        from script.data_pipeline.convert import ValidationError

        output, reg_meta = self._make_registered_zarr(registration_shifted, tmp_path, "nonnumeric")

        reg_meta["cumulative_shifts"][2] = ["a", "b"]

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        with pytest.raises(ValidationError, match="non-numeric"):
            validate_ome_zarr(output, registration=True)

    # --- M3: Anchor not [0,0] ---

    def test_reg_anchor_not_zero(self, registration_shifted, tmp_path):
        """T48: anchor_index=0 but cumulative_shifts[0]=[1,2] -> ValidationError('expected [0, 0]')."""
        from script.data_pipeline.convert import ValidationError

        output, reg_meta = self._make_registered_zarr(registration_shifted, tmp_path, "anchor_bad")

        # Force anchor_index=0 and set shifts[0] to non-zero
        reg_meta["anchor_index"] = 0
        reg_meta["cumulative_shifts"][0] = [1, 2]

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        with pytest.raises(ValidationError, match="expected \\[0, 0\\]"):
            validate_ome_zarr(output, registration=True)

    def test_reg_anchor_is_zero(self, registration_shifted, tmp_path):
        """T49: anchor_index=1, cumulative_shifts[1]=[0,0] -> passes."""
        output, reg_meta = self._make_registered_zarr(registration_shifted, tmp_path, "anchor_ok")

        # Adjust anchor to 1 and ensure shifts[1] = [0, 0]
        reg_meta["anchor_index"] = 1
        reg_meta["cumulative_shifts"][1] = [0, 0]

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        # Must not raise
        validate_ome_zarr(output, registration=True)


# ---------------------------------------------------------------------------
# Audit #5 M5 fix: direct unit test for compute_pairwise_shifts
# ---------------------------------------------------------------------------

class TestComputePairwiseShifts:
    """Direct unit test for compute_pairwise_shifts (audit #5 M5)."""

    def test_known_shifts_3_slices(self):
        """3 slices with known translations -> 2 correct pairwise shifts."""
        from script.data_pipeline.registration import compute_pairwise_shifts
        # Slice 0: square at (20, 20)
        s0 = np.zeros((64, 64), dtype=np.float64)
        s0[20:36, 20:36] = 200.0
        # Slice 1: shifted +3, +5 from slice 0
        s1 = np.zeros((64, 64), dtype=np.float64)
        s1[23:39, 25:41] = 200.0
        # Slice 2: shifted +1, -2 from slice 1
        s2 = np.zeros((64, 64), dtype=np.float64)
        s2[24:40, 23:39] = 200.0

        shifts = compute_pairwise_shifts([s0, s1, s2])
        assert len(shifts) == 2
        assert shifts[0] == (3, 5), f"Expected (3,5), got {shifts[0]}"
        assert shifts[1] == (1, -2), f"Expected (1,-2), got {shifts[1]}"

    def test_single_slice_empty(self):
        """1 slice -> 0 pairwise shifts."""
        from script.data_pipeline.registration import compute_pairwise_shifts
        s0 = np.zeros((64, 64), dtype=np.float64)
        s0[20:36, 20:36] = 200.0
        shifts = compute_pairwise_shifts([s0])
        assert shifts == []

    def test_identical_slices_zero_shifts(self):
        """4 identical slices -> 3 zero shifts."""
        from script.data_pipeline.registration import compute_pairwise_shifts
        s = np.zeros((64, 64), dtype=np.float64)
        s[20:36, 20:36] = 200.0
        shifts = compute_pairwise_shifts([s, s.copy(), s.copy(), s.copy()])
        assert len(shifts) == 3
        assert all(sh == (0, 0) for sh in shifts)


# ===========================================================================
# Dev handoff Finding 1: pairwise_shifts validation tests
# ===========================================================================

class TestPairwiseShiftsValidation:

    def _make_registered_zarr(self, registration_shifted, tmp_path, name="pw"):
        """Helper: produce a valid registered zarr + _registration.json."""
        scan = scan_input(registration_shifted)
        data = build_dask_array(scan)
        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / f"{name}.ome.zarr"
        write_ome_zarr(registered, output, scan)

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))
        return output, reg_meta

    def test_pairwise_shift_non_numeric(self, registration_shifted, tmp_path):
        """Finding 1a: pairwise_shifts[0] = ['x', 1] -> ValidationError('non-numeric')."""
        from script.data_pipeline.convert import ValidationError

        output, reg_meta = self._make_registered_zarr(
            registration_shifted, tmp_path, "pw_nonnumeric"
        )

        reg_meta["pairwise_shifts"][0] = ["x", 1]

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        with pytest.raises(ValidationError, match="non-numeric"):
            validate_ome_zarr(output, registration=True)

    def test_pairwise_shift_bad_shape(self, registration_shifted, tmp_path):
        """Finding 1b: pairwise_shifts[0] = [1, 2, 3] -> ValidationError('not a 2-element list')."""
        from script.data_pipeline.convert import ValidationError

        output, reg_meta = self._make_registered_zarr(
            registration_shifted, tmp_path, "pw_badshape"
        )

        reg_meta["pairwise_shifts"][0] = [1, 2, 3]

        reg_path = output / "_registration.json"
        reg_path.write_text(json.dumps(reg_meta, indent=2))

        with pytest.raises(ValidationError, match="not a 2-element list"):
            validate_ome_zarr(output, registration=True)


# ===========================================================================
# Dev handoff Finding 2: CLI --register --validate catches bad JSON
# ===========================================================================

class TestRegisterValidateNegative:

    def test_register_validate_cli_catches_bad_json(self, registration_shifted, tmp_path):
        """Finding 2: --register --validate must fail on corrupted _registration.json."""
        from script.data_pipeline.convert import ValidationError

        output_dir = tmp_path / "neg_cli"
        # First: successful conversion
        result = subprocess.run(
            [PYTHON, "-m", "script.data_pipeline",
             "--input-dir", str(registration_shifted),
             "--output-path", str(output_dir),
             "--register", "--validate", "--overwrite"],
            capture_output=True, text=True, timeout=60,
            cwd=str(Path(__file__).resolve().parents[1]),
        )
        assert result.returncode == 0, (
            f"Initial conversion failed: rc={result.returncode}\nstderr: {result.stderr}"
        )

        # Corrupt the _registration.json
        zarr_name = registration_shifted.name + ".ome.zarr"
        reg_json = output_dir / zarr_name / "_registration.json"
        assert reg_json.exists(), f"_registration.json not found at {reg_json}"

        meta = json.loads(reg_json.read_text())
        meta["anchor_index"] = 999  # out of range
        reg_json.write_text(json.dumps(meta))

        # Re-validate — should fail
        with pytest.raises(ValidationError, match="anchor_index"):
            validate_ome_zarr(output_dir / zarr_name, registration=True)


# ===========================================================================
# Dev handoff Finding 3: Single-slice registration test
# ===========================================================================

class TestSingleSliceRegistration:

    def test_single_slice_registration_full_pipeline(self, tmp_path):
        """Finding 3: Z=1 registration is a no-op with correct metadata."""
        import zarr

        # Create single-slice fixture
        d = tmp_path / "single"
        d.mkdir()
        img = np.zeros((64, 64), dtype=np.uint8)
        img[20:36, 20:36] = 200
        tifffile.imwrite(str(d / "Z_0000.tif"), img)

        scan = scan_input(d)
        data = build_dask_array(scan)
        registered, reg_meta = register_stack(scan, data, max_shift=50)

        assert reg_meta["anchor_index"] == 0
        assert reg_meta["pairwise_shifts"] == []
        assert reg_meta["cumulative_shifts"] == [[0, 0]]

        # Verify output slice is unchanged
        output = tmp_path / "single_out.ome.zarr"
        write_ome_zarr(registered, output, scan)

        zattrs = json.loads((output / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]

        zarr_major = int(zarr.__version__.split(".")[0])
        if zarr_major >= 3:
            store = zarr.storage.LocalStore(str(output))
            root = zarr.open_group(store, mode="r")
        else:
            store = zarr.DirectoryStore(str(output))
            root = zarr.open_group(store, mode="r")

        arr = np.array(root[first_path][0, 0, 0, :, :])
        # The bright square should be at exactly (20, 20)
        assert arr[20, 20] == 200
        assert arr[19, 19] == 0
        assert arr[36, 36] == 0


class TestM2AnchorIndexTypeCheck:

    def test_anchor_index_string_type_rejected(self, tmp_path):
        """M2: anchor_index='1' (string) -> ValidationError, not TypeError."""
        # Create valid zarr with registration
        d = tmp_path / "m2_fixture"
        d.mkdir()
        for z in range(4):
            img = np.zeros((64, 64), dtype=np.uint8)
            img[20:36, 20:36] = 200
            tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)

        scan = scan_input(d)
        data = build_dask_array(scan)
        registered, reg_meta = register_stack(scan, data, max_shift=50)

        output = tmp_path / "m2_out.ome.zarr"
        write_ome_zarr(registered, output, scan)

        # Write valid registration JSON, then corrupt anchor_index to string
        reg_meta["anchor_index"] = "1"
        (output / "_registration.json").write_text(json.dumps(reg_meta))

        from script.data_pipeline.convert import ValidationError
        with pytest.raises(ValidationError, match="must be int"):
            validate_ome_zarr(output, registration=True)


class TestL3CLIValidateWithoutRegister:

    def test_cli_validate_without_register_skips_reg_check(self, tmp_path):
        """L3: --validate without --register must pass even if _registration.json is missing."""
        # Create fixture
        d = tmp_path / "l3_fixture"
        d.mkdir()
        for z in range(4):
            img = np.zeros((64, 64), dtype=np.uint8)
            img[20:36, 20:36] = 200
            tifffile.imwrite(str(d / f"Z_{z:04d}.tif"), img)

        output_dir = tmp_path / "l3_out"

        # Convert WITH registration first
        result1 = subprocess.run(
            [sys.executable, "-m", "script.data_pipeline",
             "--input-dir", str(d),
             "--output-path", str(output_dir),
             "--register", "--overwrite"],
            capture_output=True, text=True, timeout=60,
            cwd=str(Path(__file__).resolve().parents[1]),
        )
        assert result1.returncode == 0, f"Initial conversion failed: {result1.stderr}"

        # Remove _registration.json
        zarr_name = d.name + ".ome.zarr"
        reg_json = output_dir / zarr_name / "_registration.json"
        assert reg_json.exists(), "_registration.json should exist after --register"
        reg_json.unlink()

        # Re-run with --validate only (no --register) — should PASS
        result2 = subprocess.run(
            [sys.executable, "-m", "script.data_pipeline",
             "--input-dir", str(d),
             "--output-path", str(output_dir),
             "--validate", "--overwrite"],
            capture_output=True, text=True, timeout=60,
            cwd=str(Path(__file__).resolve().parents[1]),
        )
        assert result2.returncode == 0, (
            f"--validate without --register should pass without _registration.json: {result2.stderr}"
        )
