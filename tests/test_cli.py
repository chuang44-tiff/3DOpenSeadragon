"""Tests for CLI behavior."""
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
import tifffile

PYTHON = sys.executable


def run_cli(*args, check=False):
    """Run the CLI as a subprocess and return the CompletedProcess."""
    return subprocess.run(
        [PYTHON, "-m", "script.data_pipeline", *args],
        capture_output=True,
        text=True,
        check=check,
        cwd=str(Path(__file__).resolve().parents[1]),
    )


class TestCLIHelp:
    def test_help_exits_zero(self):
        result = run_cli("--help")
        assert result.returncode == 0
        assert "Convert an image Z-stack" in result.stdout


class TestZarrNameFromInput:
    def test_name_with_spaces(self):
        from script.data_pipeline.cli import _zarr_name_from_input
        assert _zarr_name_from_input(Path("/tmp/mouse brain")) == "mouse brain.ome.zarr"

    def test_name_with_dots(self):
        from script.data_pipeline.cli import _zarr_name_from_input
        assert _zarr_name_from_input(Path("/tmp/data.v2")) == "data.v2.ome.zarr"

    def test_dot_fallback(self):
        from script.data_pipeline.cli import _zarr_name_from_input
        assert _zarr_name_from_input(Path(".")) == "dataset.ome.zarr"


class TestCLIDryRun:
    def test_dry_run_produces_no_output_file(self, tiny_tiff_stack, tmp_path):
        output_dir = tmp_path / "dry_run_out"
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
            "--dry-run",
        )
        assert result.returncode == 0
        # dry-run: output folder should not be created
        zarr_path = output_dir / (tiny_tiff_stack.name + ".ome.zarr")
        assert not zarr_path.exists()


class TestCLIValidate:
    def test_validate_checks_output(self, tiny_tiff_stack, tmp_path):
        output_dir = tmp_path / "validated_out"
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
            "--validate",
        )
        assert result.returncode == 0
        zarr_path = output_dir / (tiny_tiff_stack.name + ".ome.zarr")
        assert zarr_path.exists()


class TestCLIPixelSize:
    def test_pixel_size_parsed(self, tiny_tiff_stack, tmp_path):
        output_dir = tmp_path / "px_out"
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
            "--pixel-size", "0.5", "0.1", "0.1",
            "--validate",
        )
        assert result.returncode == 0


class TestCLIMissingInput:
    def test_missing_input_dir_errors(self, tmp_path):
        result = run_cli(
            "--input-dir", str(tmp_path / "nonexistent"),
            "--output-path", str(tmp_path / "out"),
        )
        assert result.returncode != 0


class TestCLIOverwrite:
    def test_overwrite_protection(self, tiny_tiff_stack, tmp_path):
        output_dir = tmp_path / "protected_out"
        zarr_path = output_dir / (tiny_tiff_stack.name + ".ome.zarr")
        # First write
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        assert result.returncode == 0
        assert zarr_path.exists()

        # Second write without --overwrite should fail
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        assert result.returncode != 0
        assert "already exists" in result.stderr

    def test_overwrite_flag_succeeds(self, tiny_tiff_stack, tmp_path):
        output_dir = tmp_path / "overwriteable_out"
        # First write
        run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        # Second write with --overwrite should succeed
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
            "--overwrite",
        )
        assert result.returncode == 0


class TestCLIChunkSize:
    def test_chunk_size_flag(self, tiny_tiff_stack, tmp_path):
        """Test --chunk-size 128 produces correct chunks (clamped to data dims)."""
        output_dir = tmp_path / "chunked_out"
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
            "--chunk-size", "128",
        )
        assert result.returncode == 0
        zarr_path = output_dir / (tiny_tiff_stack.name + ".ome.zarr")
        assert zarr_path.exists()

        zattrs = json.loads((zarr_path / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]
        zarray = json.loads((zarr_path / first_path / ".zarray").read_text())
        chunks = zarray["chunks"]
        shape = zarray["shape"]
        # Each chunk dim should be min(128, corresponding shape dim)
        assert chunks[0] == 1  # T
        for i in range(1, 5):
            assert chunks[i] == min(128, shape[i])


class TestCLIOutputFolder:
    def test_output_folder_structure(self, tiny_tiff_stack, tmp_path):
        """--output-path creates a self-contained folder with zarr, datasets.json, and viewer."""
        output_dir = tmp_path / "my_output"
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        assert result.returncode == 0
        assert output_dir.is_dir()

        # zarr folder named after input dir
        zarr_name = tiny_tiff_stack.name + ".ome.zarr"
        zarr_path = output_dir / zarr_name
        assert zarr_path.is_dir(), f"Expected {zarr_path} to exist"
        assert (zarr_path / ".zattrs").exists()
        assert (zarr_path / ".zgroup").exists()

        # datasets.json present
        manifest_path = output_dir / "datasets.json"
        assert manifest_path.exists()

    def test_zarr_name_matches_input_dir(self, tiny_tiff_stack, tmp_path):
        """Zarr store name inside the output folder derives from the input dir name."""
        output_dir = tmp_path / "named_out"
        run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        expected_zarr = output_dir / (tiny_tiff_stack.name + ".ome.zarr")
        assert expected_zarr.is_dir()

    def test_datasets_json_content(self, tiny_tiff_stack, tmp_path):
        """datasets.json lists exactly the zarr store name."""
        output_dir = tmp_path / "json_out"
        run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        manifest_path = output_dir / "datasets.json"
        assert manifest_path.exists()
        datasets = json.loads(manifest_path.read_text())
        expected_name = tiny_tiff_stack.name + ".ome.zarr"
        assert datasets == [expected_name]

    def test_validate_works_on_zarr_inside_output_folder(self, tiny_tiff_stack, tmp_path):
        """--validate succeeds when zarr lives inside the output folder."""
        output_dir = tmp_path / "valid_out"
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
            "--validate",
        )
        assert result.returncode == 0
        zarr_path = output_dir / (tiny_tiff_stack.name + ".ome.zarr")
        assert zarr_path.is_dir()

    def test_viewer_files_copied_when_dist_exists(self, tiny_tiff_stack, tmp_path):
        """index.html and assets/ are copied from viewer/dist/ when it exists."""
        output_dir = tmp_path / "viewer_out"
        run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        # viewer/dist exists in this repo, so these should be present
        repo_dist = Path(__file__).resolve().parents[1] / "viewer" / "dist"
        if repo_dist.exists() and (repo_dist / "index.html").exists():
            assert (output_dir / "index.html").exists()
            assert (output_dir / "assets").is_dir()

    def test_overwrite_replaces_zarr_inside(self, tiny_tiff_stack, tmp_path):
        """--overwrite removes and rewrites the zarr inside the output folder."""
        output_dir = tmp_path / "overwrite_inside"
        zarr_name = tiny_tiff_stack.name + ".ome.zarr"
        zarr_path = output_dir / zarr_name

        # First write
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        assert result.returncode == 0
        assert zarr_path.is_dir()
        # Plant a sentinel file inside the zarr so we can confirm it was replaced
        sentinel = zarr_path / "_sentinel.txt"
        sentinel.write_text("old")

        # Second write with --overwrite should remove the old zarr and write a new one
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
            "--overwrite",
        )
        assert result.returncode == 0
        assert zarr_path.is_dir()
        # Sentinel must be gone — the zarr was fully replaced
        assert not sentinel.exists(), "Old zarr content should have been removed"

    def test_no_overwrite_errors_if_zarr_exists(self, tiny_tiff_stack, tmp_path):
        """Without --overwrite, a second run errors when the zarr already exists."""
        output_dir = tmp_path / "no_overwrite_folder"
        zarr_name = tiny_tiff_stack.name + ".ome.zarr"
        zarr_path = output_dir / zarr_name

        # First write succeeds
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        assert result.returncode == 0
        assert zarr_path.is_dir()

        # Second write without --overwrite must fail with a clear message
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        assert result.returncode != 0
        assert "already exists" in result.stderr

    def test_bundled_output_has_datasets_json(self, tiny_tiff_stack, tmp_path):
        """Pipeline output folder must contain datasets.json for viewer auto-discovery."""
        output_dir = tmp_path / "upload_test"
        result = run_cli("--input-dir", str(tiny_tiff_stack), "--output-path", str(output_dir))
        assert result.returncode == 0
        # datasets.json must exist as a sibling file (main.js discoverDataset() fetches it)
        assert (output_dir / "datasets.json").exists(), "datasets.json missing from output folder"
        # index.html must NOT contain injected location.replace redirect (FM-2 fix)
        repo_dist = Path(__file__).resolve().parents[1] / "viewer" / "dist"
        if repo_dist.exists() and (repo_dist / "index.html").exists():
            html = (output_dir / "index.html").read_text()
            assert "location.replace" not in html, "Injected redirect still present"

    def test_next_steps_in_stdout(self, tiny_tiff_stack, tmp_path):
        """Conversion prints serve command to stdout."""
        output_dir = tmp_path / "next_steps_test"
        result = run_cli("--input-dir", str(tiny_tiff_stack), "--output-path", str(output_dir))
        assert result.returncode == 0
        assert "python -m script.serve" in result.stdout
        assert "To view locally:" in result.stdout

    def test_viewer_missing_warns_not_fails(self, tmp_path, monkeypatch):
        """If viewer/dist/ is absent, _bundle_viewer returns False and logs a warning."""
        import logging
        import script.data_pipeline.cli as cli_module
        from script.data_pipeline.cli import _bundle_viewer

        # Redirect _DIST_DIR to a non-existent path; monkeypatch restores it after the test.
        monkeypatch.setattr(cli_module, "_DIST_DIR", tmp_path / "nonexistent_dist")

        class CapturingHandler(logging.Handler):
            def __init__(self):
                super().__init__()
                self.records = []
            def emit(self, record):
                self.records.append(record)

        handler = CapturingHandler()
        log = logging.getLogger("test_viewer_missing")
        log.addHandler(handler)
        log.setLevel(logging.WARNING)

        output_dir = tmp_path / "no_viewer_out"
        output_dir.mkdir()

        result = _bundle_viewer(output_dir, log)
        assert result is False
        assert not (output_dir / "index.html").exists()
        assert any("not bundled" in r.getMessage() for r in handler.records), \
            "Expected a warning about missing viewer files"


class TestDeployPerf:
    """Tests verifying deploy/perf spec (deploy_perf_LOCKED_SPEC.md Section 6.1)."""

    def test_no_auto_discovery_script_constant(self):
        """T-DEPLOY-1: _AUTO_DISCOVERY_SCRIPT must not exist in cli.py — FM-2 fix."""
        import script.data_pipeline.cli as cli_module
        assert not hasattr(cli_module, '_AUTO_DISCOVERY_SCRIPT'), \
            "_AUTO_DISCOVERY_SCRIPT still present; FM-2 fix was not applied"

    def test_bundle_viewer_no_script_injection(self, tmp_path):
        """T-DEPLOY-2: Bundled index.html must NOT contain location.replace injection."""
        from unittest.mock import patch, MagicMock
        # Create a minimal fake dist dir
        dist = tmp_path / "viewer" / "dist"
        dist.mkdir(parents=True)
        (dist / "index.html").write_text("<html><head></head><body></body></html>")
        (dist / "assets").mkdir()
        log = MagicMock()
        output_dir = tmp_path / "output"
        output_dir.mkdir()
        with patch("script.data_pipeline.cli._DIST_DIR", dist):
            from script.data_pipeline.cli import _bundle_viewer
            _bundle_viewer(output_dir, log)
        html = (output_dir / "index.html").read_text()
        assert "location.replace" not in html, \
            "Absolute redirect still injected into bundled index.html"

    def test_bundle_viewer_writes_helper_files(self, tmp_path):
        """T-DEPLOY-3: _bundle_viewer must generate .htaccess, _headers, SERVE_INSTRUCTIONS.txt."""
        from unittest.mock import patch, MagicMock
        dist = tmp_path / "viewer" / "dist"
        dist.mkdir(parents=True)
        (dist / "index.html").write_text("<html><head></head><body></body></html>")
        (dist / "assets").mkdir()
        log = MagicMock()
        output_dir = tmp_path / "output"
        output_dir.mkdir()
        with patch("script.data_pipeline.cli._DIST_DIR", dist):
            from script.data_pipeline.cli import _bundle_viewer
            _bundle_viewer(output_dir, log, zarr_name="test.ome.zarr")
        assert (output_dir / ".htaccess").exists(), ".htaccess not written"
        assert (output_dir / "_headers").exists(), "_headers not written"
        assert (output_dir / "SERVE_INSTRUCTIONS.txt").exists(), \
            "SERVE_INSTRUCTIONS.txt not written"
        htaccess = (output_dir / ".htaccess").read_text()
        assert "Access-Control-Allow-Origin" in htaccess
        assert "ForceType application/octet-stream" in htaccess
        headers = (output_dir / "_headers").read_text()
        assert "Access-Control-Allow-Origin" in headers
        instructions = (output_dir / "SERVE_INSTRUCTIONS.txt").read_text()
        assert "Upload the CONTENTS" in instructions

    def test_serve_root_no_redirect_injection(self):
        """T-DEPLOY-4: _serve_root and cmd_package must not inject location.replace."""
        import inspect
        from script import serve as serve_module
        from script.serve import ZarrViewerHandler
        source_root = inspect.getsource(ZarrViewerHandler._serve_root)
        assert "location.replace" not in source_root, \
            "serve.py _serve_root still injects location.replace redirect"
        assert '/#url=' not in source_root, \
            "serve.py _serve_root still contains root-relative /#url= redirect"
        # Also check cmd_package
        source_pkg = inspect.getsource(serve_module.cmd_package)
        assert "location.replace" not in source_pkg, \
            "serve.py cmd_package still injects location.replace redirect"
        assert "discovery_script" not in source_pkg, \
            "serve.py cmd_package still contains discovery_script injection block"


class TestCLICompression:
    """Tests for --compression CLI flag."""

    def test_compression_default_zstd(self, tiny_tiff_stack, tmp_path):
        """Default compression (no flag) produces zstd in .zarray."""
        output_dir = tmp_path / "default_codec"
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
        )
        assert result.returncode == 0
        zarr_path = output_dir / (tiny_tiff_stack.name + ".ome.zarr")
        zattrs = json.loads((zarr_path / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]
        zarray = json.loads((zarr_path / first_path / ".zarray").read_text())
        comp = zarray["compressor"]
        assert comp["id"] == "blosc"
        assert comp["cname"] == "zstd"

    def test_compression_lz4(self, tiny_tiff_stack, tmp_path):
        """--compression lz4 writes lz4 codec in .zarray."""
        output_dir = tmp_path / "lz4_codec"
        result = run_cli(
            "--input-dir", str(tiny_tiff_stack),
            "--output-path", str(output_dir),
            "--compression", "lz4",
        )
        assert result.returncode == 0
        zarr_path = output_dir / (tiny_tiff_stack.name + ".ome.zarr")
        zattrs = json.loads((zarr_path / ".zattrs").read_text())
        first_path = zattrs["multiscales"][0]["datasets"][0]["path"]
        zarray = json.loads((zarr_path / first_path / ".zarray").read_text())
        comp = zarray["compressor"]
        assert comp["id"] == "blosc"
        assert comp["cname"] == "lz4"

    def test_compression_invalid_rejected(self):
        """--compression jpeg is rejected by Click with non-zero exit."""
        result = run_cli(
            "--input-dir", "/tmp",
            "--output-path", "/tmp/out",
            "--compression", "jpeg",
        )
        assert result.returncode != 0
        assert "jpeg" in result.stderr.lower() or "invalid" in result.stderr.lower()

    def test_make_compressor_rejects_invalid(self):
        """make_compressor raises ValueError on unknown codec."""
        from script.data_pipeline._constants import make_compressor
        import pytest
        with pytest.raises(ValueError, match="Unknown compression codec"):
            make_compressor("brotli")



class TestCLIRegisterDziGuard:
    def test_register_dzi_incompatible(self, tmp_path):
        """MF-1: --register --format dzi must be rejected."""
        # Create minimal fixture
        d = tmp_path / "mf1"
        d.mkdir()
        img = np.zeros((64, 64), dtype=np.uint8)
        img[20:36, 20:36] = 200
        tifffile.imwrite(str(d / "Z_0000.tif"), img)

        result = subprocess.run(
            [PYTHON, "-m", "script.data_pipeline",
             "--input-dir", str(d),
             "--output-path", str(tmp_path / "out"),
             "--register", "--format", "dzi"],
            capture_output=True, text=True, timeout=30,
            cwd=str(Path(__file__).resolve().parents[1]),
        )
        assert result.returncode != 0
