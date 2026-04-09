/**
 * ome-zarr-metadata.js — Fetch + Parse OME-Zarr Metadata
 *
 * Fetches .zattrs and per-level .zarray files, returns a structured
 * metadata object. No dependencies (pure fetch + JSON).
 *
 * Exports: loadMetadata
 */

/**
 * Fetch JSON from a URL with error handling.
 * @param {string} url
 * @returns {Promise<object>}
 */
async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Metadata fetch failed (${res.status}): ${url}`);
  }
  return JSON.parse(await res.text());
}

/**
 * Load OME-Zarr metadata from a base URL.
 *
 * Fetches .zattrs (multiscales), then .zarray for each pyramid level
 * in parallel. Returns a structured metadata object.
 *
 * @param {string} baseUrl - Root URL of the OME-Zarr dataset.
 * @returns {Promise<object>} Metadata object with levels, axes, voxelSize, etc.
 */
export async function loadMetadata(baseUrl) {
  // 1. Fetch and parse .zattrs
  const zattrs = await fetchJSON(`${baseUrl}/.zattrs`);
  if (!Array.isArray(zattrs.multiscales) || zattrs.multiscales.length === 0) {
    throw new Error(`Invalid OME-Zarr: .zattrs missing "multiscales" array at ${baseUrl}`);
  }
  const multiscales = zattrs.multiscales[0];
  if (!Array.isArray(multiscales.datasets) || multiscales.datasets.length === 0) {
    throw new Error(`Invalid OME-Zarr: multiscales[0] has no "datasets" at ${baseUrl}`);
  }
  const datasets = multiscales.datasets;
  const numLevels = datasets.length;

  // 2. Parse axes (OME-Zarr v0.4+)
  const axes = multiscales.axes || [
    { name: 't', type: 'time' },
    { name: 'c', type: 'channel' },
    { name: 'z', type: 'space' },
    { name: 'y', type: 'space' },
    { name: 'x', type: 'space' },
  ];

  // 3. Fetch .zarray for all levels in parallel
  const zarrays = await Promise.all(
    datasets.map(ds => fetchJSON(`${baseUrl}/${ds.path}/.zarray`))
  );

  // 4. Build per-level info
  const levels = datasets.map((ds, i) => {
    const za = zarrays[i];
    if (!za.shape || !za.chunks || !za.dtype) {
      throw new Error(`Level ${ds.path}: .zarray missing shape, chunks, or dtype`);
    }
    return {
      path: ds.path,
      shape: za.shape,
      chunks: za.chunks,
      dtype: za.dtype,
      compressor: za.compressor,
      dimensionSeparator: za.dimension_separator || '.',
    };
  });

  // 5. Extract full-resolution shape
  const fullShape = levels[0].shape;

  // 6. Parse voxel size from coordinateTransformations if available
  let voxelSize = null;
  if (datasets[0].coordinateTransformations) {
    const transforms = datasets[0].coordinateTransformations;
    const scaleTransform = transforms.find(t => t.type === 'scale');
    if (scaleTransform) {
      voxelSize = scaleTransform.scale;
    }
  }

  return {
    baseUrl,
    levels,
    axes,
    voxelSize,
    numLevels,
    fullShape,
    nChannels: fullShape[1] || 1,
    datasets,
  };
}
