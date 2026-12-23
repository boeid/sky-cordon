"""Web-mercator (EPSG:3857) XYZ tile arithmetic.

At zoom z the world is 2**z tiles wide regardless of the tile's pixel size, so
tile indices are the same for the 512-px imagery tiles and the 256-px terrain
tiles; only the pixel grid differs. "Global pixel" coordinates below are
measured from the north-west corner of the world (lon -180, lat +85.0511) in
pixels of the given tile size.
"""
from __future__ import annotations

import math

import numpy as np

EARTH_CIRCUMFERENCE_M = 2.0 * math.pi * 6378137.0
MAX_LAT = 85.0511287798066


def world_px(z: int, tile: int = 512) -> int:
    return tile * (1 << z)


def lon_to_px(lon, z: int, tile: int = 512):
    return (np.asarray(lon, dtype=np.float64) + 180.0) / 360.0 * world_px(z, tile)


def lat_to_py(lat, z: int, tile: int = 512):
    s = np.sin(np.radians(np.asarray(lat, dtype=np.float64)))
    return (0.5 - np.log((1.0 + s) / (1.0 - s)) / (4.0 * math.pi)) * world_px(z, tile)


def px_to_lon(px, z: int, tile: int = 512):
    return np.asarray(px, dtype=np.float64) / world_px(z, tile) * 360.0 - 180.0


def py_to_lat(py, z: int, tile: int = 512):
    n = math.pi * (1.0 - 2.0 * np.asarray(py, dtype=np.float64) / world_px(z, tile))
    return np.degrees(np.arctan(np.sinh(n)))


def tile_range(bbox, z: int):
    """Inclusive (x0, y0, x1, y1) of the tiles that intersect bbox
    [west, south, east, north]. An edge that lies exactly on a tile boundary
    does not pull in the neighbouring tile."""
    w, s, e, n = bbox
    eps = 1e-9
    n_tiles = 1 << z
    fx0 = float(lon_to_px(w, z, 1))
    fx1 = float(lon_to_px(e, z, 1))
    fy0 = float(lat_to_py(n, z, 1))
    fy1 = float(lat_to_py(s, z, 1))
    x0 = int(math.floor(fx0 + eps))
    x1 = int(math.ceil(fx1 - eps)) - 1
    y0 = int(math.floor(fy0 + eps))
    y1 = int(math.ceil(fy1 - eps)) - 1
    x0, y0 = max(x0, 0), max(y0, 0)
    x1, y1 = min(max(x1, x0), n_tiles - 1), min(max(y1, y0), n_tiles - 1)
    return x0, y0, x1, y1


def tile_bounds(x: int, y: int, z: int):
    """[west, south, east, north] of one tile."""
    return [float(px_to_lon(x, z, 1)), float(py_to_lat(y + 1, z, 1)),
            float(px_to_lon(x + 1, z, 1)), float(py_to_lat(y, z, 1))]


def range_bounds(rng, z: int):
    x0, y0, x1, y1 = rng
    return [float(px_to_lon(x0, z, 1)), float(py_to_lat(y1 + 1, z, 1)),
            float(px_to_lon(x1 + 1, z, 1)), float(py_to_lat(y0, z, 1))]


def ground_resolution_m(lat: float, z: int, tile: int = 512) -> float:
    """Ground metres per pixel at latitude `lat`."""
    return EARTH_CIRCUMFERENCE_M / world_px(z, tile) * math.cos(math.radians(lat))


def snap_bbox(bbox, z: int, decimals: int = 4):
    """Move every edge of bbox to the nearest tile boundary of zoom z, then
    round *inwards* to `decimals` so the box sits a hair inside a whole number
    of tiles (no partially used edge tiles, and no risk of a consumer asking
    for the neighbouring tile because of floating-point rounding)."""
    w, s, e, n = bbox
    xw = round(float(lon_to_px(w, z, 1)))
    xe = round(float(lon_to_px(e, z, 1)))
    yn = round(float(lat_to_py(n, z, 1)))
    ys = round(float(lat_to_py(s, z, 1)))
    if xe <= xw:
        xe = xw + 1
    if ys <= yn:
        ys = yn + 1
    q = 10.0 ** decimals
    w2 = math.ceil(float(px_to_lon(xw, z, 1)) * q - 1e-9) / q
    e2 = math.floor(float(px_to_lon(xe, z, 1)) * q + 1e-9) / q
    n2 = math.floor(float(py_to_lat(yn, z, 1)) * q + 1e-9) / q
    s2 = math.ceil(float(py_to_lat(ys, z, 1)) * q - 1e-9) / q
    # make sure rounding did not land exactly on the boundary
    step = 1.0 / q
    if abs(w2 - float(px_to_lon(xw, z, 1))) < 1e-12:
        w2 += step
    if abs(e2 - float(px_to_lon(xe, z, 1))) < 1e-12:
        e2 -= step
    if abs(n2 - float(py_to_lat(yn, z, 1))) < 1e-12:
        n2 -= step
    if abs(s2 - float(py_to_lat(ys, z, 1))) < 1e-12:
        s2 += step
    return [round(w2, decimals), round(s2, decimals), round(e2, decimals), round(n2, decimals)]
