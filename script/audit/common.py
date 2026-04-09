"""Common helpers for setup and audit scripts.

NOTE (L16): These audit utility functions are currently untested.
This is an accepted risk -- they are internal tooling, not user-facing pipeline code.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import subprocess


REPO_ROOT = Path(__file__).resolve().parents[2]


@dataclass
class CheckResult:
    """Result for a single audit check."""

    name: str
    ok: bool
    summary: str
    details: str = ""


def run_command(name: str, args: list[str]) -> CheckResult:
    """Run a command from the repository root and capture stdout/stderr."""
    proc = subprocess.run(
        args,
        cwd=REPO_ROOT,
        text=True,
        capture_output=True,
        check=False,
    )
    ok = proc.returncode == 0
    summary = f"exit={proc.returncode}"
    details = proc.stdout.strip()
    if proc.stderr.strip():
        details = f"{details}\n{proc.stderr.strip()}".strip()
    return CheckResult(name=name, ok=ok, summary=summary, details=details)


def parse_environment_dependencies(path: Path) -> list[str]:
    """Extract simple conda dependencies from environment.yml."""
    deps: list[str] = []
    in_dependencies = False
    for raw_line in path.read_text().splitlines():
        line = raw_line.rstrip()
        if not line:
            continue
        if line.strip() == "dependencies:":
            in_dependencies = True
            continue
        if in_dependencies:
            if not raw_line.startswith("  - "):
                break
            dep = raw_line.split("- ", 1)[1].split("#", 1)[0].strip()
            if dep:
                deps.append(dep)
    return deps


def dependency_name(dep: str) -> str:
    """Normalize a conda dependency entry to its package name."""
    name_chars: list[str] = []
    for char in dep.strip():
        if char.isalnum() or char in ("-", "_", "."):
            name_chars.append(char)
            continue
        break
    return "".join(name_chars)


def render_markdown(results: list[CheckResult]) -> str:
    """Render check results as a short markdown report."""
    lines = ["# Current Setup Audit", ""]
    for result in results:
        status = "PASS" if result.ok else "FAIL"
        lines.append(f"## {status}: {result.name}")
        lines.append(result.summary)
        if result.details:
            lines.append("")
            lines.append("```text")
            lines.append(result.details)
            lines.append("```")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"
