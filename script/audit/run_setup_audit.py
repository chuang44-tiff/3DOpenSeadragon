#!/usr/bin/env python3
"""Run a practical audit suite against the current repository setup."""
from __future__ import annotations

import argparse
from pathlib import Path
import sys
import tempfile

from .common import (
    CheckResult,
    REPO_ROOT,
    dependency_name,
    parse_environment_dependencies,
    render_markdown,
    run_command,
)


def check_expected_paths() -> CheckResult:
    expected = [
        "environment.yml",
        "script/data_pipeline/convert.py",
        "script/data_pipeline/cli.py",
        "script/gate3_compat_check.py",
        "tests/test_convert.py",
        "testDataset/RawTIff",
    ]
    missing = [path for path in expected if not (REPO_ROOT / path).exists()]
    return CheckResult(
        name="expected-paths",
        ok=not missing,
        summary="all required setup paths present" if not missing else "missing required repo paths",
        details="\n".join(missing),
    )


def check_environment_file() -> CheckResult:
    deps = parse_environment_dependencies(REPO_ROOT / "environment.yml")
    dep_names = {dependency_name(dep) for dep in deps}
    required = ["python", "numpy", "dask", "tifffile", "zarr", "ome-zarr", "numcodecs", "click", "pillow", "pytest"]
    missing = [dep for dep in required if dep not in dep_names]
    return CheckResult(
        name="environment-file",
        ok=not missing,
        summary="environment.yml contains required direct dependencies" if not missing else "environment.yml is missing direct dependencies",
        details="Declared:\n" + "\n".join(deps) + ("\n\nMissing:\n" + "\n".join(missing) if missing else ""),
    )


def check_import_coupling() -> CheckResult:
    convert_source = (REPO_ROOT / "script/data_pipeline/convert.py").read_text()
    cli_source = (REPO_ROOT / "script/data_pipeline/cli.py").read_text()
    problems: list[str] = []
    if "import dask.array as da" in convert_source:
        problems.append("convert.py imports dask.array at module import time")
    if "from .convert import (" in cli_source:
        problems.append("cli.py imports convert.py at module import time")
    return CheckResult(
        name="import-coupling",
        ok=not problems,
        summary="CLI import path defers heavy scientific imports" if not problems else "CLI/help path is tightly coupled to heavy scientific imports",
        details="\n".join(problems),
    )


def check_scan_validation_strategy() -> CheckResult:
    convert_source = (REPO_ROOT / "script/data_pipeline/convert.py").read_text()
    problems: list[str] = []
    if "image_paths[-1]" in convert_source and "for p in image_paths" not in convert_source:
        problems.append("scan_input() validates only the last image explicitly")
    if "for p in image_paths" not in convert_source and "for path in image_paths" not in convert_source:
        problems.append("scan_input() does not iterate across all images for validation")
    return CheckResult(
        name="scan-validation-strategy",
        ok=not problems,
        summary="scan_input() validates every TIFF in the stack" if not problems else "scan_input() uses partial stack validation",
        details="\n".join(problems),
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Run setup audit checks")
    parser.add_argument(
        "--python",
        default=sys.executable,
        help="Python executable to use for subprocess checks (default: current interpreter)",
    )
    args = parser.parse_args()
    python_exe = args.python

    # Print interpreter provenance
    print(f"Python executable: {python_exe}")
    import subprocess as _sp
    ver = _sp.run([python_exe, "--version"], capture_output=True, text=True)
    print(f"Python version: {ver.stdout.strip() or ver.stderr.strip()}")
    print()

    # Use a unique temp path instead of hardcoded /tmp path (L18)
    tmp_output = Path(tempfile.mkdtemp()) / "setup-audit.ome.zarr"

    results = [
        check_expected_paths(),
        check_environment_file(),
        check_import_coupling(),
        check_scan_validation_strategy(),
        run_command(
            "python-import-smoke",
            [
                python_exe,
                "-c",
                (
                    "import numpy, dask, tifffile, zarr, click, numcodecs, PIL; "
                    "import ome_zarr; "
                    "print('imports-ok')"
                ),
            ],
        ),
        run_command("gate3-compat-check", [python_exe, "script/gate3_compat_check.py"]),
        run_command("pytest", [python_exe, "-m", "pytest", "-q"]),
        run_command("cli-help", [python_exe, "-m", "script.data_pipeline", "--help"]),
        run_command(
            "pipeline-validate-sample",
            [
                python_exe,
                "-m",
                "script.data_pipeline",
                "--input-dir",
                "testDataset/RawTIff",
                "--output-path",
                str(tmp_output),
                "--validate",
            ],
        ),
    ]

    report = render_markdown(results)
    print(report, end="")
    return 0 if all(result.ok for result in results) else 1


if __name__ == "__main__":
    sys.exit(main())
