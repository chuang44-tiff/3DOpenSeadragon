VENV := venv/bin
PYTHON := $(VENV)/python
PYTEST := $(PYTHON) -m pytest
NPM := npm

.PHONY: setup test test-spike-foundations test-spike-proof-of-life convert serve serve-data spike lint fixtures clean build check-bundle package playwright-install

## setup: install Python + JS dependencies and generate test fixtures
setup:
	$(PYTHON) -m pip install -e . || echo "Note: editable install skipped (no setup.py/pyproject.toml)"
	$(PYTHON) -m pip install pytest tifffile numpy dask zarr ome-zarr numcodecs click pillow
	cd viewer && $(NPM) install
	$(MAKE) fixtures

## fixtures: regenerate test fixture TIFFs
fixtures:
	$(PYTHON) script/generate_test_fixtures.py

## test: run the full pytest suite
test:
	$(PYTEST) tests/ -v

## convert: run the pipeline on a sample dataset (override INPUT_DIR / OUTPUT_PATH)
INPUT_DIR ?= testDataset/tiff_stack
OUTPUT_PATH ?= output.ome.zarr
convert:
	$(PYTHON) -m script.data_pipeline --input-dir $(INPUT_DIR) --output-path $(OUTPUT_PATH) --validate

## serve: serve a zarr dataset + viewer in one terminal (ZARR= path to .ome.zarr or datasets dir)
## Examples:
##   make serve ZARR=/path/to/brain.ome.zarr
##   make serve ZARR=/path/to/datasets/
##   make serve ZARR=/path/to/data.ome.zarr PORT=9090
PORT ?= 8080
serve:
	$(PYTHON) -m script.serve $(or $(ZARR),.) --port $(PORT)

## package: copy viewer + zarr data into an upload-ready folder
## Examples:
##   make package ZARR=/path/to/brain.ome.zarr
##   make package ZARR=/path/to/datasets/ OUT=my-upload/
OUT ?= upload
package:
	$(PYTHON) -m script.serve --package $(or $(ZARR),.) --output $(OUT)

## lint: run linters (ruff for Python, placeholder for JS)
lint:
	$(PYTHON) -m ruff check script/ tests/ || true
	@echo "JS lint: not yet configured (Phase 2)"

## test-spike-foundations: run spike Stage 1 foundation tests (Node.js, no browser)
test-spike-foundations:
	node viewer/tests/test_spike_foundations.mjs

## test-spike-proof-of-life: run Stage 2 proof-of-life test (starts its own HTTP server)
test-spike-proof-of-life:
	node viewer/tests/test_spike_proof_of_life.mjs

## serve-data: serve zarr data with CORS on port 9090
serve-data:
	cd /tmp/spike_data.ome.zarr && npx serve --cors -l 9090

## spike: instructions for running the proof-of-life spike
spike:
	@echo "1. Run 'make serve-data' in another terminal"
	@echo "2. Run 'cd viewer && npm run dev' to start Vite"
	@echo "3. Open http://localhost:3000/spike/spike.html"

## playwright-install: install Playwright Chromium browser (required before running e2e tests)
playwright-install:
	cd viewer && npx playwright install chromium

## build: production build of viewer
build:
	cd viewer && npx vite build

## check-bundle: verify bundle sizes are within budget (IMPL-DECISION 16)
check-bundle:
	bash viewer/scripts/check-bundle-size.sh

## clean: remove generated artifacts
clean:
	rm -rf testDataset/tiny_uint8 testDataset/tiny_uint16 testDataset/anisotropic testDataset/chunk_boundary testDataset/malformed_metadata testDataset/rgb_interleaved testDataset/rgb_planar testDataset/rgb_rejected testDataset/rgb_large output.ome.zarr viewer/dist viewer/node_modules
