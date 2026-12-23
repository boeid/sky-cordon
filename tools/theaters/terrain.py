"""Mapzen / Tilezen "terrarium" elevation tiles (AWS Open Data).

  https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png

256 x 256 px web-mercator PNG tiles, standard XYZ numbering,
height in metres = (R * 256 + G + B / 256) - 32768.

The tiles are copied byte for byte, with one exception: the tile set contains
isolated garbage pixels (single pixels hundreds or thousands of metres above
or below everything around them, e.g. a 4967 m pixel next to the Derwent). In
3-D those are needles and pits, so despike() replaces them with the median of
their neighbours and only the affected tiles are re-encoded (losslessly, all
other pixels keep their exact values).

What the sea looks like differs by region and zoom: in some tiles it is
exactly 0 m (with a ripple of a few centimetres next to the shore), in others
it carries bathymetry (negative), and where the source DEM has no flattened
water (e.g. the Derwent estuary) the water surface is interpolated between
the shores and can lie a few metres above 0.
"""
from __future__ import annotations

import io
import os
import struct
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image
from scipy import ndimage

import tilemath as tm
import wcsource

URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
TILE = 256
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def check_png(data: bytes, what: str = "") -> None:
    """Cheap structural check: PNG signature and a 256 x 256 IHDR."""
    if len(data) < 33 or data[:8] != PNG_MAGIC or data[12:16] != b"IHDR":
        raise ValueError(f"{what}: not a PNG")
    w, h = struct.unpack(">II", data[16:24])
    if (w, h) != (TILE, TILE):
        raise ValueError(f"{what}: unexpected size {w}x{h}")


def fetch(z: int, x: int, y: int, cache_dir: str) -> bytes:
    path = os.path.join(cache_dir, "terrarium", str(z), str(x), f"{y}.png")
    if os.path.isfile(path):
        with open(path, "rb") as f:
            data = f.read()
        check_png(data, path)
        return data
    data = wcsource.http_get(URL.format(z=z, x=x, y=y))
    check_png(data, f"terrarium {z}/{x}/{y}")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        f.write(data)
    os.replace(tmp, path)
    return data


def fetch_many(keys, cache_dir: str, threads: int = 6) -> dict:
    """keys: iterable of (z, x, y). Returns {(z, x, y): bytes}."""
    keys = list(keys)
    with ThreadPoolExecutor(max_workers=threads) as ex:
        blobs = list(ex.map(lambda k: fetch(k[0], k[1], k[2], cache_dir), keys))
    return dict(zip(keys, blobs))


def decode(data: bytes) -> np.ndarray:
    """PNG bytes -> float32 [256, 256] heights in metres."""
    a = np.asarray(Image.open(io.BytesIO(data)).convert("RGB"), dtype=np.float32)
    return a[..., 0] * 256.0 + a[..., 1] + a[..., 2] / 256.0 - 32768.0


def tiles_for_bbox(bbox, zmin: int, zmax: int):
    out = []
    for z in range(zmin, zmax + 1):
        x0, y0, x1, y1 = tm.tile_range(bbox, z)
        out += [(z, x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]
    return out


def mosaic(get_bytes, z: int, rng) -> np.ndarray:
    """Heights for the inclusive tile range rng at zoom z. get_bytes(z, x, y)
    returns the PNG bytes of one tile."""
    x0, y0, x1, y1 = rng
    out = np.zeros(((y1 - y0 + 1) * TILE, (x1 - x0 + 1) * TILE), dtype=np.float32)
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            out[(y - y0) * TILE:(y - y0 + 1) * TILE, (x - x0) * TILE:(x - x0 + 1) * TILE] = decode(get_bytes(z, x, y))
    return out


def encode(height: np.ndarray) -> np.ndarray:
    """Heights in metres -> terrarium RGB uint8 [..., 3]."""
    v = np.clip(np.asarray(height, dtype=np.float64) + 32768.0, 0.0, 65535.996)
    r = np.floor(v / 256.0)
    g = np.floor(v - r * 256.0)
    b = np.floor((v - np.floor(v)) * 256.0)
    return np.stack([r, g, b], axis=-1).astype(np.uint8)


_NEIGHBOURS = np.ones((3, 3), dtype=bool)
_NEIGHBOURS[1, 1] = False


def despike(dem: np.ndarray, pixel_m: float, slope: float = 0.75, floor_m: float = 15.0, max_iter: int = 12):
    """Replace pixels that stick out of their surroundings by more than
    max(floor_m, slope * pixel size): above the second highest or below the
    second lowest of the 8 neighbours by that margin (the second one, so two
    garbage pixels side by side do not hide each other). Real terrain does
    not do that - it would need a slope steeper than about 37 degrees on every
    side of a single pixel. Returns (cleaned copy, mask of changed pixels)."""
    t = max(floor_m, slope * pixel_m)
    out = dem.astype(np.float32, copy=True)
    changed = np.zeros(dem.shape, dtype=bool)
    for _ in range(max_iter):
        lo2 = ndimage.rank_filter(out, rank=1, footprint=_NEIGHBOURS, mode="nearest")
        hi2 = ndimage.rank_filter(out, rank=6, footprint=_NEIGHBOURS, mode="nearest")
        bad = (out > hi2 + t) | (out < lo2 - t)
        if not bad.any():
            break
        # median of the 8 neighbours = mean of the 4th and 5th of them
        m4 = ndimage.rank_filter(out, rank=3, footprint=_NEIGHBOURS, mode="nearest")
        m5 = ndimage.rank_filter(out, rank=4, footprint=_NEIGHBOURS, mode="nearest")
        out[bad] = 0.5 * (m4[bad] + m5[bad])
        changed |= bad
    return out, changed


def despike_tiles(blobs: dict, z: int, rng, lat: float, **kw):
    """Despike the mosaic of one zoom level (so neighbours across tile edges
    count). Returns ({(z, x, y): new PNG bytes} for the tiles that changed,
    list of (lon, lat, old height, new height))."""
    x0, y0, x1, y1 = rng
    dem = mosaic(lambda zz, x, y: blobs[(zz, x, y)], z, rng)
    fixed, changed = despike(dem, tm.ground_resolution_m(lat, z, TILE), **kw)
    new_blobs, log = {}, []
    if not changed.any():
        return new_blobs, log
    ys, xs = np.nonzero(changed)
    for y, x in zip(ys, xs):
        log.append((round(float(tm.px_to_lon(x0 * TILE + x + 0.5, z, TILE)), 5),
                    round(float(tm.py_to_lat(y0 * TILE + y + 0.5, z, TILE)), 5),
                    round(float(dem[y, x]), 1), round(float(fixed[y, x]), 1)))
    for ty in sorted(set((ys // TILE).tolist())):
        for tx in sorted(set((xs[ys // TILE == ty] // TILE).tolist())):
            sl = (slice(ty * TILE, (ty + 1) * TILE), slice(tx * TILE, (tx + 1) * TILE))
            key = (z, x0 + tx, y0 + ty)
            rgb = np.array(Image.open(io.BytesIO(blobs[key])).convert("RGB"))
            m = changed[sl]
            rgb[m] = encode(fixed[sl][m])
            buf = io.BytesIO()
            Image.fromarray(rgb).save(buf, "PNG", optimize=True)
            new_blobs[key] = buf.getvalue()
    return new_blobs, log
