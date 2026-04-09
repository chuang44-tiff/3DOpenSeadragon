"""Centralized constants. FormatV04 is defined HERE and NOWHERE ELSE."""
import numcodecs
from ome_zarr.format import FormatV04

FORMAT = FormatV04()
CHUNK_SIZE = 64

_DEFAULT_LEVELS = {"lz4": 5, "zstd": 3}


def make_compressor(codec: str = "zstd", level: int | None = None) -> numcodecs.Blosc:
    """Create a Blosc compressor for the given codec.

    Args:
        codec: "lz4" or "zstd" (case-insensitive).
        level: Compression level override.  Defaults: lz4=5, zstd=3.

    Returns:
        A ``numcodecs.Blosc`` instance configured with BYTESHUFFLE.

    Raises:
        ValueError: If *codec* is not "lz4" or "zstd".
    """
    codec = codec.lower()
    if codec not in _DEFAULT_LEVELS:
        raise ValueError(
            f"Unknown compression codec '{codec}'. Choose 'lz4' or 'zstd'."
        )
    clevel = level if level is not None else _DEFAULT_LEVELS[codec]
    return numcodecs.Blosc(cname=codec, clevel=clevel, shuffle=numcodecs.blosc.SHUFFLE)


COMPRESSOR = make_compressor()  # backward-compat default: zstd/3
DEFAULT_CHANNEL_COLORS = ["FF00FF", "00FFFF", "FFFF00", "FFFFFF"]

SUPPORTED_IMAGE_EXTENSIONS = (".tif", ".tiff", ".jpg", ".jpeg", ".png")
TIFF_EXTENSIONS = (".tif", ".tiff")

# DZI (Deep Zoom Image) constants — used by --format dzi
DZI_TILE_SIZE = 1024
DZI_OVERLAP = 1
DZI_QUALITY = 90
