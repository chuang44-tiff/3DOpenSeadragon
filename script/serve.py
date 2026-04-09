"""
serve.py — Single-terminal serve + package tool for OME-Zarr datasets.

Usage:
  python -m script.serve /path/to/brain.ome.zarr        # serve single dataset
  python -m script.serve /path/to/datasets/             # serve directory with picker
  python -m script.serve /path/to/data.ome.zarr --port 8080
  python -m script.serve --package /path/to/data.ome.zarr --output upload/
  python -m script.serve --package /path/to/datasets/   --output upload/
"""

import argparse
import html
import json
import os
import shutil
import socketserver
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

# Import deployment helper writers from cli.py.
# Guard with try/except: serve.py may be run standalone in environments where
# data_pipeline is not importable (e.g. viewer-only install).
try:
    from script.data_pipeline.cli import (
        _write_htaccess,
        _write_netlify_headers,
        _write_serve_instructions,
    )
    _HAS_CLI_HELPERS = True
except ImportError:
    _HAS_CLI_HELPERS = False

# ---------------------------------------------------------------------------
# Paths
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).parent.parent
DIST_DIR = REPO_ROOT / "viewer" / "dist"


def _safe_resolve(root: Path, candidate: Path) -> "Path | None":
    """Return resolved path only if it is inside root. Return None on traversal."""
    try:
        resolved = candidate.resolve()
        root_resolved = root.resolve()
        resolved.relative_to(root_resolved)
        return resolved
    except (ValueError, OSError):
        return None


def _detect_viewer_dir(served_path: Path) -> Path:
    """Return the viewer dist directory to serve from.

    Preference order:
    1. If served_path itself has index.html + assets/ → use it (packaged bundle).
    2. If served_path is a .ome.zarr and its parent has index.html + assets/ →
       use parent (CLI --output-path bundle containing the zarr).
    3. Fall back to DIST_DIR (repo dev build).
    """
    def _has_viewer(d: Path) -> bool:
        return (d / "index.html").exists() and (d / "assets").is_dir()

    if _has_viewer(served_path):
        return served_path
    if served_path.name.endswith(".ome.zarr") and _has_viewer(served_path.parent):
        return served_path.parent
    return DIST_DIR


def _check_dist(viewer_dir: Path = DIST_DIR):
    if not viewer_dir.exists() or not (viewer_dir / "index.html").exists():
        print(
            "ERROR: Viewer not built. Run:\n"
            "  cd viewer && npm run build\n"
            "  (or: make build)",
            file=sys.stderr,
        )
        sys.exit(1)


# ---------------------------------------------------------------------------
# Content-type helpers
# ---------------------------------------------------------------------------

def _content_type(path: str) -> str:
    """Return MIME type for a zarr/viewer/DZI file path."""
    name = os.path.basename(path)
    if name in (".zattrs", ".zarray", ".zgroup") or name.endswith(".json"):
        return "application/json"
    if path.endswith(".js"):
        return "application/javascript"
    if path.endswith(".css"):
        return "text/css"
    if path.endswith(".html"):
        return "text/html; charset=utf-8"
    if path.endswith(".dzi"):
        return "application/xml"
    if path.endswith((".jpeg", ".jpg")):
        return "image/jpeg"
    if path.endswith(".png"):
        return "image/png"
    # zarr chunk files have no extension
    return "application/octet-stream"


# ---------------------------------------------------------------------------
# Picker HTML (directory mode)
# ---------------------------------------------------------------------------

def _picker_html(zarr_names: list[str], port: int) -> str:
    items = "\n".join(
        f'      <li><a href="/#url=/data/{html.escape(name)}">{html.escape(name)}</a></li>'
        for name in zarr_names
    )
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>OME-Zarr Datasets</title>
  <style>
    body {{ font-family: system-ui, sans-serif; background: #111; color: #eee;
           max-width: 600px; margin: 60px auto; padding: 0 20px; }}
    h1 {{ font-size: 1.4em; margin-bottom: 1em; color: #6af; }}
    ul {{ list-style: none; padding: 0; }}
    li {{ margin: 8px 0; }}
    a {{ color: #8cf; text-decoration: none; font-size: 1.1em; }}
    a:hover {{ color: #adf; text-decoration: underline; }}
    p {{ color: #888; font-size: 0.9em; margin-top: 2em; }}
  </style>
</head>
<body>
  <h1>OME-Zarr Datasets</h1>
  <ul>
{items}
  </ul>
  <p>Serving on port {port} — pick a dataset to open in the viewer.</p>
</body>
</html>"""


# ---------------------------------------------------------------------------
# Request handler
# ---------------------------------------------------------------------------

class ZarrViewerHandler(BaseHTTPRequestHandler):
    """
    Attributes set by the server constructor:
      zarr_path   : Path   — resolved zarr root (single dataset) or datasets dir
      is_dir_mode : bool   — True when zarr_path is a directory of datasets
      zarr_names  : list   — list of *.ome.zarr folder names (dir mode only)
      port        : int
    """

    def log_message(self, fmt, *args):  # suppress default request logging
        pass

    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Range, Content-Type")
        self.send_header("Access-Control-Expose-Headers", "Content-Length, Content-Range")

    def do_OPTIONS(self):
        self.send_response(200)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        # Root redirect
        if path in ("/", ""):
            return self._serve_root()

        # Synthetic datasets.json for single-dataset and single-bundle modes
        if path == "/datasets.json":
            return self._serve_datasets_json()

        # Viewer HTML
        if path == "/index.html":
            return self._serve_file(self.server.viewer_dir / "index.html", "text/html; charset=utf-8")

        # Viewer assets — guard against path traversal (e.g. /assets/../../etc/passwd)
        if path.startswith("/assets/"):
            rel = path[len("/assets/"):]
            assets_root = self.server.viewer_dir / "assets"
            candidate = assets_root / rel
            safe = _safe_resolve(assets_root, candidate)
            if safe is None:
                return self._send_403()
            return self._serve_file(safe, _content_type(rel))

        # Zarr data
        if path.startswith("/data"):
            return self._serve_data(path[len("/data"):])

        # Fallback: serve any file from viewer_dir (DZI tiles, manifest, etc.)
        rel = path.lstrip("/")
        if rel:
            candidate = self.server.viewer_dir / rel
            safe = _safe_resolve(self.server.viewer_dir, candidate)
            if safe is not None and safe.is_file():
                return self._serve_file(safe, _content_type(str(safe)))

        self._send_404()

    # ------------------------------------------------------------------

    def _serve_root(self):
        if self.server.is_dir_mode and not self.server.single_bundle_name:
            html = _picker_html(self.server.zarr_names, self.server.port).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)
        elif self.server.single_bundle_name:
            # Single-dataset bundle: serve index.html unmodified.
            # main.js discoverDataset() fetches ./datasets.json (relative) and
            # sets #url= hash correctly for all deployment topologies.
            self._serve_file(self.server.viewer_dir / "index.html", "text/html; charset=utf-8")
        else:
            # Single dataset: serve index.html unmodified.
            # main.js discoverDataset() fetches ./datasets.json (relative) and
            # sets #url= hash correctly for all deployment topologies.
            self._serve_file(self.server.viewer_dir / "index.html", "text/html; charset=utf-8")

    def _serve_datasets_json(self):
        """Synthesize datasets.json for single-dataset and single-bundle modes."""
        if self.server.single_bundle_name:
            names = [self.server.single_bundle_name]
        elif not self.server.is_dir_mode:
            names = [self.server.zarr_path.name]
        else:
            # dir mode: read from disk (already handled by _serve_data, but be safe)
            names = self.server.zarr_names
        names = [n if n == "dzi" else "/data/" + n for n in names]
        data = json.dumps(names).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(data)

    def _serve_file(self, fpath: Path, content_type: str):
        if not fpath.exists() or not fpath.is_file():
            return self._send_404()
        data = fpath.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(data)

    def _serve_data(self, rel_path: str):
        """Serve zarr chunk/metadata files from the zarr root."""
        # Strip leading slash
        rel_path = rel_path.lstrip("/")

        if self.server.is_dir_mode:
            # rel_path is "dataset_name/..." — resolve inside datasets dir
            candidate = self.server.zarr_path / rel_path
        else:
            # Single dataset mode: rel_path is "zarr_name/..." — strip dataset name prefix
            parts = rel_path.split("/", 1)
            if len(parts) == 2:
                candidate = self.server.zarr_path / parts[1]
            else:
                candidate = self.server.zarr_path

        target = _safe_resolve(self.server.zarr_path, candidate)
        if target is None:
            return self._send_403()

        if not target.exists():
            return self._send_404()

        if target.is_dir():
            # List directory as JSON (helps with debugging)
            entries = [p.name for p in sorted(target.iterdir())]
            body = json.dumps(entries).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(body)
            return

        data = target.read_bytes()
        ct = _content_type(str(target))
        self.send_response(200)
        self.send_header("Content-Type", ct)
        self.send_header("Content-Length", str(len(data)))
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(data)

    def _send_403(self):
        self.send_response(403)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"Forbidden")

    def _send_404(self):
        self.send_response(404)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"Not found")


# ---------------------------------------------------------------------------
# Threaded server
# ---------------------------------------------------------------------------

class ThreadedHTTPServer(socketserver.ThreadingMixIn, HTTPServer):
    """Handle requests in a new thread."""
    daemon_threads = True
    zarr_path: Path = None
    is_dir_mode: bool = False
    zarr_names: list = []
    single_bundle_name: str = None
    port: int = 8080
    viewer_dir: Path = DIST_DIR


# ---------------------------------------------------------------------------
# Serve mode
# ---------------------------------------------------------------------------

def _find_zarr_datasets(directory: Path) -> list[str]:
    """Return sorted list of *.ome.zarr subfolder names in directory."""
    names = sorted(
        p.name for p in directory.iterdir()
        if p.is_dir() and p.name.endswith(".ome.zarr")
    )
    return names


def cmd_serve(zarr_path: Path, port: int, no_open: bool):
    zarr_path = zarr_path.resolve()
    if not zarr_path.exists():
        print(f"ERROR: Path does not exist: {zarr_path}", file=sys.stderr)
        sys.exit(1)

    # Detect viewer dir before checking dist, so packaged bundles skip the check.
    viewer_dir = _detect_viewer_dir(zarr_path)
    _check_dist(viewer_dir)

    # Determine mode
    is_dir_mode = zarr_path.is_dir() and not zarr_path.name.endswith(".ome.zarr")
    zarr_names = []

    if is_dir_mode:
        zarr_names = _find_zarr_datasets(zarr_path)
        if not zarr_names:
            print(
                f"WARNING: No *.ome.zarr folders found in {zarr_path}\n"
                "Convert data first with: make convert",
                file=sys.stderr,
            )
        # If datasets.json exists with exactly 1 entry, auto-redirect (no picker)
        # but KEEP dir_mode=True so data routing resolves correctly.
        datasets_json = zarr_path / "datasets.json"
        single_bundle_name = None
        if datasets_json.exists():
            manifest = json.loads(datasets_json.read_text())
            if len(manifest) == 1:
                single_bundle_name = manifest[0]
                zarr_names = manifest
        if single_bundle_name:
            print(f"Bundle mode: {single_bundle_name} in {zarr_path}")
        else:
            print(f"Directory mode: {len(zarr_names)} dataset(s) found in {zarr_path}")
        url = f"http://localhost:{port}/"
    else:
        single_bundle_name = None
        if not zarr_path.name.endswith(".ome.zarr"):
            print(
                f"WARNING: Path does not end in .ome.zarr: {zarr_path}\n"
                "Treating as single zarr dataset.",
                file=sys.stderr,
            )
        zarr_name = zarr_path.name
        print(f"Single dataset mode: {zarr_path.name}")
        url = f"http://localhost:{port}/"

    try:
        server = ThreadedHTTPServer(("", port), ZarrViewerHandler)
    except OSError as e:
        if "Address already in use" in str(e) or e.errno == 48:
            print(f"ERROR: Port {port} is already in use.")
            print(f"Try:   python -m script.serve {zarr_path} --port {port + 1}")
            raise SystemExit(1)
        raise
    server.zarr_path = zarr_path
    server.is_dir_mode = is_dir_mode
    server.zarr_names = zarr_names
    server.single_bundle_name = single_bundle_name if is_dir_mode else None
    server.port = port
    server.viewer_dir = viewer_dir

    print(f"Serving at {url}")
    print("Press Ctrl+C to stop.\n")

    if not no_open:
        # Brief delay so server is ready before browser opens
        def _open():
            time.sleep(0.5)
            webbrowser.open(url)
        threading.Thread(target=_open, daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")


# ---------------------------------------------------------------------------
# Package mode
# ---------------------------------------------------------------------------

def cmd_package(source_path: Path, output_dir: Path):
    _check_dist()

    source_path = source_path.resolve()
    if not source_path.exists():
        print(f"ERROR: Path does not exist: {source_path}", file=sys.stderr)
        sys.exit(1)

    output_dir = output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    # Copy viewer dist files
    print(f"Copying viewer assets -> {output_dir}/")
    shutil.copy2(DIST_DIR / "index.html", output_dir / "index.html")
    assets_out = output_dir / "assets"
    if assets_out.exists():
        shutil.rmtree(assets_out)
    shutil.copytree(DIST_DIR / "assets", assets_out)

    # Determine datasets to copy
    is_dir_mode = source_path.is_dir() and not source_path.name.endswith(".ome.zarr")

    if is_dir_mode:
        zarr_names = _find_zarr_datasets(source_path)
        if not zarr_names:
            print(f"ERROR: No *.ome.zarr folders found in {source_path}", file=sys.stderr)
            sys.exit(1)
        datasets_root = source_path
    else:
        zarr_names = [source_path.name]
        datasets_root = source_path.parent

    # Copy zarr data (copytree — no symlinks, so S3 upload works)
    for name in zarr_names:
        src = datasets_root / name
        dst = output_dir / name
        if dst.exists():
            print(f"  Removing existing {dst.name}/")
            shutil.rmtree(dst)

        size_mb = sum(
            f.stat().st_size for f in src.rglob("*") if f.is_file()
        ) / (1024 * 1024)
        if size_mb > 500:
            print(
                f"  WARNING: {name} is {size_mb:.0f} MB — this copy may take a while.\n"
                f"  Consider uploading the zarr folder directly to S3 instead."
            )
        print(f"  Copying {name}/ ({size_mb:.1f} MB)...")
        shutil.copytree(src, dst)

    # Write datasets.json manifest
    manifest_path = output_dir / "datasets.json"
    manifest_path.write_text(json.dumps(zarr_names, indent=2) + "\n")
    print(f"Written datasets.json: {zarr_names}")

    # Write deployment helpers if available
    if _HAS_CLI_HELPERS:
        import logging as _logging
        _log = _logging.getLogger("serve")
        _write_htaccess(output_dir, _log)
        _write_netlify_headers(output_dir, _log)
        _write_serve_instructions(output_dir, zarr_names[0] if zarr_names else "", _log)
    else:
        print("Note: deployment helpers (.htaccess, _headers) not written — "
              "data_pipeline package not available.")

    print(f"\nPackage ready: {output_dir}/")
    print("Upload the entire folder to S3, Nginx, or any static file host.")
    print("Open index.html in a browser (served over HTTP, not file://).")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(
        description="Serve or package OME-Zarr datasets with the 3D viewer.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__,
    )
    parser.add_argument(
        "path",
        nargs="?",
        default=".",
        help="Path to a .ome.zarr dataset or a directory of datasets (serve mode).",
    )
    parser.add_argument(
        "--port", "-p",
        type=int,
        default=8080,
        metavar="PORT",
        help="Port to serve on (default: 8080).",
    )
    parser.add_argument(
        "--no-open",
        action="store_true",
        help="Do not auto-open the browser.",
    )
    parser.add_argument(
        "--package",
        metavar="PATH",
        help="Package mode: copy viewer + zarr data into --output folder.",
    )
    parser.add_argument(
        "--output",
        metavar="DIR",
        default="upload",
        help="Output directory for package mode (default: upload/).",
    )

    args = parser.parse_args()

    if args.package:
        cmd_package(Path(args.package), Path(args.output))
    else:
        cmd_serve(Path(args.path), args.port, args.no_open)


if __name__ == "__main__":
    main()
