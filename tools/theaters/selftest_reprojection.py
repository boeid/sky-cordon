#!/usr/bin/env python3
"""Cross-check this package's plate-carree -> web-mercator resampling against
GDAL's warper (rasterio.warp.reproject, EPSG:4326 -> EPSG:3857, cubic), on
real source data.

  python3 -I tools/theaters/selftest_reprojection.py --center LON LAT [--tiles 3] [--zoom 13]

Both results are computed on the same pixel grid; the script prints the
residual displacement between them (sub-pixel, estimated from the image
gradients) and their difference. Expect a displacement of a few hundredths of
a pixel: the two differ only in the interpolation kernel details.
"""
from __future__ import annotations

import argparse
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import pipeline  # noqa: E402
import resample  # noqa: E402
import tilemath as tm  # noqa: E402
import wcsource  # noqa: E402

TILE = pipeline.TILE


def global_shift(a: np.ndarray, b: np.ndarray):
    """Translation (dx, dy) such that b(x, y) ~ a(x - dx, y - dy), for small
    shifts, by least squares on the linearised brightness constancy."""
    gy, gx = np.gradient(a)
    d = (b - a)[8:-8, 8:-8].ravel()
    gx, gy = gx[8:-8, 8:-8].ravel(), gy[8:-8, 8:-8].ravel()
    m = np.array([[gx @ gx, gx @ gy], [gx @ gy, gy @ gy]])
    sol = np.linalg.solve(m, -np.array([gx @ d, gy @ d]))
    return float(sol[0]), float(sol[1])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--center", nargs=2, type=float, required=True, metavar=("LON", "LAT"))
    ap.add_argument("--tiles", type=int, default=3)
    ap.add_argument("--zoom", type=int, default=pipeline.NATIVE_ZOOM)
    ap.add_argument("--cache-dir", default=os.environ.get("THEATER_CACHE_DIR", "/tmp/sky-cordon-theater-cache"))
    a = ap.parse_args()
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import Resampling, reproject

    z = a.zoom
    tx = int(float(tm.lon_to_px(a.center[0], z, 1))) - a.tiles // 2
    ty = int(float(tm.lat_to_py(a.center[1], z, 1))) - a.tiles // 2
    X0, Y0, n = tx * TILE, ty * TILE, a.tiles * TILE
    west, east = float(tm.px_to_lon(X0, z, TILE)), float(tm.px_to_lon(X0 + n, z, TILE))
    north, south = float(tm.py_to_lat(Y0, z, TILE)), float(tm.py_to_lat(Y0 + n, z, TILE))
    decim = pipeline.decimation_for_zoom(z)
    ppd = wcsource.PX_PER_DEG // decim
    src = wcsource.Source(a.cache_dir, verbose=False)
    m = 0.01
    dn, x0, y0 = src.read(west - m, south - m, east + m, north + m, decim)
    src.close()
    band = dn[0].astype(np.float32)

    # this package
    lon_c = tm.px_to_lon(X0 + 0.5 + np.arange(n), z, TILE)
    lat_c = tm.py_to_lat(Y0 + 0.5 + np.arange(n), z, TILE)
    mine = resample.resample_2d(band, (90.0 - lat_c) * ppd - 0.5 - y0, (lon_c + 180.0) * ppd - 0.5 - x0, "cubic")

    # GDAL
    src_tr = from_origin(x0 / ppd - 180.0, 90.0 - y0 / ppd, 1.0 / ppd, 1.0 / ppd)
    half = tm.EARTH_CIRCUMFERENCE_M / 2.0
    res = tm.EARTH_CIRCUMFERENCE_M / tm.world_px(z, TILE)
    dst_tr = from_origin(-half + X0 * res, half - Y0 * res, res, res)
    gdal = np.zeros((n, n), dtype=np.float32)
    reproject(band, gdal, src_transform=src_tr, src_crs="EPSG:4326", dst_transform=dst_tr, dst_crs="EPSG:3857",
              resampling=Resampling.cubic, tolerance=0.0)
    dx, dy = global_shift(mine, gdal)
    diff = mine - gdal
    contrast = float(np.std(mine))
    print(f"window: {a.tiles}x{a.tiles} tiles at z{z} around {a.center}, source decimation {decim} "
          f"(rasterio {rasterio.__version__}, GDAL {rasterio.__gdal_version__})")
    print(f"residual displacement GDAL vs this package: dx {dx:+.4f} px, dy {dy:+.4f} px")
    print(f"difference (reflectance DN): mean {diff.mean():+.2f}, RMS {np.sqrt((diff ** 2).mean()):.2f}; "
          f"image standard deviation {contrast:.1f}; correlation {np.corrcoef(mine.ravel(), gdal.ravel())[0, 1]:.6f}")
    # sanity: the method does detect a deliberate one-pixel shift
    sx, sy = global_shift(mine[:, :-1], mine[:, 1:])
    print(f"(control: the same image against itself moved by one column reads dx {sx:+.2f}, dy {sy:+.2f})")
    ok = abs(dx) < 0.1 and abs(dy) < 0.1
    print("OK" if ok else "MISMATCH")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
