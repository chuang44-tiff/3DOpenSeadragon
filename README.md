# 3DOpenSeadragon (3DOSD)

Convert your microscopy data, upload it, send a link -- your collaborator sees it in 3D. No plugins, no downloads, no accounts needed on their end.

## Demo Link: 
https://imstore.circ.rochester.edu/3DOSD/index.html#url=BCCV2.ome.zarr&zoom=0.38

Cleared basal cell carcinoma (BCC) specimen imaged with two-photon fluorescent microscopy (TPFM). 


---

## Quick Start

### 1. Install (one time)

Requires Python 3.10+ (via conda) and Node.js 18+.

```bash
git clone https://github.com/chuang44-tiff/3DOSD.git
cd 3DOSD
conda env create -f environment.yml
conda activate 3dviewer
cd viewer && npm install && npm run build && cd ..
```

### 2. Convert your images

```bash
python -m script.data_pipeline \
    --input-dir /path/to/your/tiff/slices/ \
    --output-path /path/to/my_results/ \
    --pixel-size 0.3 0.3 2.0 \
    --validate
```

Replace `0.3 0.3 2.0` with your microscope's X, Y, Z pixel spacing in micrometers. Omit `--pixel-size` if unknown (a warning will appear on the scale bar).

The output folder is self-contained: it includes `index.html`, viewer assets, and your converted data. Ready to upload as-is.

#### Optional: Z-slice co-registration

If your Z-stack has XY drift between slices (common with serial-section imaging), add `--register` to align them automatically:

```bash
python -m script.data_pipeline \
    --input-dir /path/to/your/tiff/slices/ \
    --output-path /path/to/my_results/ \
    --pixel-size 0.3 0.3 2.0 \
    --register \
    --validate
```

This uses phase correlation to compute sub-pixel shifts between consecutive slices and aligns the entire stack to the middle slice. Only 2 slices are in memory at a time, so it works on large datasets. Use `--max-shift N` (default 50) to cap the allowed shift per axis -- any slice with a larger shift is left unmodified.

### 3. View in your browser

```bash
python -m script.serve /path/to/my_results/
```

Opens automatically at `http://localhost:8080`. That's it.

---

## Features

### 3D Volume Rendering (default for OME-Zarr)

When you open a dataset, it loads directly into a full-viewport 3D view. Drag to rotate, scroll to zoom, right-drag to pan.

**Three render modes:**

- **MIP (Maximum Intensity Projection)** -- shows the brightest voxel along each ray. Best for fluorescence and sparse structures like neurons.
- **Solid** -- first-hit surface rendering. Best for dense tissue and histology where you want to see surfaces.
- **Composite** -- front-to-back alpha blending with adjustable opacity. Best for seeing depth and layering in dense neuron data where MIP collapses everything flat.

**Clip planes** -- six dual-handle sliders (X/Y/Z min and max) let you cut into the volume and isolate a region of interest. A white wireframe outlines the clipped box.

**Progressive loading** -- a coarse preview appears in 1-3 seconds, then automatically refines to full resolution in the background.

**Orientation cube** -- a wireframe cube in the upper-right corner rotates in sync with the 3D volume, showing you which way you are looking.

### 2D Slice Viewing

Click **2D** to switch to slice mode:

- **XY / XZ / YZ axis buttons** -- switch between top-down, front, and side views
- **Z slider** -- scrub through slices with the slider, arrow keys, or mouse wheel
- **Anisotropy correction** -- if your Z spacing differs from X/Y, the viewer stretches XZ and YZ views to show correct proportions

### Contrast and Color

- **Gain slider** -- global brightness multiplier; per-channel R/G/B sliders appear for RGB data
- **Auto button** -- one-click optimal contrast from the data
- **Advanced panel** -- black point and white point sliders for fine-tuning the display window
- **Full RGB support** -- multi-channel fluorescence displayed in color with per-channel control

### Z-Slice Co-Registration

Serial-section imaging often produces XY drift between Z slices. The `--register` flag corrects this during conversion using FFT-based phase correlation:

- **Pairwise alignment** -- each slice is aligned to its neighbor via cross-power spectrum peak detection
- **Middle-slice anchoring** -- cumulative shifts are referenced to the middle of the stack, minimizing total displacement
- **Memory efficient** -- only 2 slices loaded at a time, even for thousands of slices
- **Large-image support** -- images larger than 1024px are automatically downsampled for correlation, then refined at full resolution
- **RGB aware** -- converts to luminance (BT.601) for alignment, applies shifts to all channels
- **Safety cap** -- `--max-shift` prevents runaway corrections from low-contrast or damaged slices

### Sharing and Export

- **Copy Link** -- copies a URL encoding the exact view state (zoom, position, slice, contrast, axis) so your collaborator sees what you see
- **Screenshot** -- exports the current view (2D or 3D) as a PNG file
- **Scale bar** -- shows real physical distance in micrometers (or "uncalibrated" if pixel size was not provided)

---

## Supported Image Formats

| Input | Notes |
|-------|-------|
| TIFF (.tif, .tiff) | One file per Z slice. Recommended. |
| PNG (.png) | Lossless. Also supported. |
| JPEG (.jpg, .jpeg) | Supported, but lossy -- not recommended for quantitative work. |

Grayscale or RGB, 8-bit or 16-bit. One image file per Z plane, all the same dimensions.

---

## CLI Reference

```
python -m script.data_pipeline [OPTIONS]
```

| Flag | What it does | Default |
|------|-------------|---------|
| `--input-dir PATH` | Folder of image Z-stack files | **required** |
| `--output-path PATH` | Output folder (self-contained) | **required** |
| `--pixel-size X Y Z` | Physical pixel spacing in micrometers | uncalibrated |
| `--chunk-size N` | Tile size in pixels (use 256 for images wider than 2048 px) | 64 |
| `--format zarr\|dzi` | Output format | zarr |
| `--compression lz4\|zstd` | Compression codec (OME-Zarr only) | zstd |
| `--register` | Align Z-slices via phase correlation (corrects XY drift) | off |
| `--max-shift N` | Max per-axis shift in pixels for registration | 50 |
| `--overwrite` | Replace existing output | off |
| `--dry-run` | Preview settings without writing | off |
| `--validate` | Check output validity after conversion | off |
| `--verbose` | Detailed debug logging | off |

---

## System Requirements

| Component | Minimum |
|-----------|---------|
| Python | 3.10+ (via conda) |
| Node.js | 18+ (for building the viewer) |
| Browser | Chrome/Edge 90+, Firefox 100+, Safari 15+ (WebGL2 required for 3D) |
| RAM | 4 GB (8+ GB recommended for large datasets) |
| libvips | Only needed for `--format dzi` |

---

## Sharing with Collaborators

The output folder from the convert step is ready to upload. No extra packaging step.

Upload the entire folder to any web hosting (GitHub Pages, Amazon S3, your lab server, etc.). Send the URL. Your collaborator clicks and sees the data -- no software required on their end.

---

## Troubleshooting

**Data looks too dark or washed out** -- Click **Auto** in the controls bar. Open Advanced for fine-tuning.

**XZ or YZ slices look flattened** -- Set `--pixel-size X Y Z` when converting, using your microscope's actual spacing.

**Browser shows blank viewer** -- Refresh the page. Confirm the terminal shows the server running.

**Shared link doesn't work for collaborator** -- The output folder must be served from a web server. Opening `index.html` as a local file does not work. Upload it to hosting first.

**Conversion runs out of memory** -- Try `--chunk-size 256` to reduce in-flight chunks.
