"""Source windows -> finished RGB, either on the source grid (previews) or on
the web-mercator pixel grid of a zoom level (tiles)."""
from __future__ import annotations

import math
import time

import numpy as np

import color
import resample
import tilemath as tm
import wcsource

TILE = 512
NATIVE_ZOOM = 13  # 512-px zoom whose pixel is closest to the 0.3 arc-second source pixel


def decimation_for_zoom(z: int) -> int:
    return int(min(wcsource.DECIMATIONS[-1], 2 ** max(0, NATIVE_ZOOM - z)))


def build_sea_model(src: wcsource.Source, context_bounds, focus_bounds, sea: color.SeaParams, log=print) -> color.SeaModel:
    w, s, e, n = context_bounds
    pad = 0.25  # degrees of extra context so the field is well defined at the edges
    return color.SeaModel(src, (w - pad, s - pad, e + pad, n + pad), focus_bounds, sea, log)


def render_plate(src, model, bounds, decim: int, look: color.Look, sea: color.SeaParams, treat: bool = True):
    """Plate-carree picture of a lon/lat box at one decimation. Returns
    (rgb uint8 [H, W, 3], valid [H, W])."""
    w, s, e, n = bounds
    dn, x0, y0 = src.read(w, s, e, n, decim)
    valid = color.valid_mask(dn)
    refl = color.to_reflectance(dn)
    lat = 0.5 * (s + n)
    sea_w = None
    if treat:
        rgb, sea_w = color.treat_sea(refl, valid, x0, y0, decim, lat, model, sea)
    else:
        rgb = refl[:3]
    enc = color.tone_curve(rgb, look)
    px_m = color.pixel_size_m(decim, lat)
    return color.finish(enc, float(np.sqrt(px_m[0] * px_m[1])), look, sea_w), valid


def render_mercator(src, model, z: int, rng, look: color.Look, sea: color.SeaParams, log=print,
                    stats: dict | None = None, stat_bbox=None):
    """Finished RGB uint8 [H, W, 3] for the inclusive tile range rng =
    (x0, y0, x1, y1) of 512-px tiles at zoom z. With stat_bbox, stats also
    gets the share of source pixels inside that lon/lat box that have no data
    (and are therefore filled), plus the share of sea."""
    t0 = time.time()
    tx0, ty0, tx1, ty1 = rng
    X0, Y0 = tx0 * TILE, ty0 * TILE
    W, H = (tx1 - tx0 + 1) * TILE, (ty1 - ty0 + 1) * TILE
    lon_c = tm.px_to_lon(X0 + 0.5 + np.arange(W), z, TILE)
    lat_c = tm.py_to_lat(Y0 + 0.5 + np.arange(H), z, TILE)
    west, east = float(tm.px_to_lon(X0, z, TILE)), float(tm.px_to_lon(X0 + W, z, TILE))
    north, south = float(tm.py_to_lat(Y0, z, TILE)), float(tm.py_to_lat(Y0 + H, z, TILE))
    lat_mid = 0.5 * (north + south)
    decim = decimation_for_zoom(z)
    ppd = wcsource.PX_PER_DEG // decim
    # margin: resampling kernel (also when minifying) + context for the sea-treatment blurs
    tgt_deg = 360.0 / tm.world_px(z, TILE)
    margin = max(6.0 / ppd, 4.0 * tgt_deg) + 1000.0 / 111000.0
    margin_lon = margin / max(0.2, math.cos(math.radians(lat_mid)))
    south_r, north_r = max(south - margin, -89.9), min(north + margin, 89.9)
    dn, x0, y0 = src.read(west - margin_lon, south_r, east + margin_lon, north_r, decim)
    valid = color.valid_mask(dn)
    refl = color.to_reflectance(dn)
    del dn
    st: dict = {}
    rgb, sea_w = color.treat_sea(refl, valid, x0, y0, decim, lat_mid, model, sea, st)
    del refl
    enc = color.tone_curve(rgb, look)
    del rgb
    cols = (lon_c + 180.0) * ppd - 0.5 - x0
    rows = (90.0 - lat_c) * ppd - 0.5 - y0
    out = np.stack([resample.resample_2d(enc[c], rows, cols, "cubic") for c in range(3)])
    del enc
    sea_w = resample.resample_2d(sea_w, rows, cols, "linear")
    px_m = tm.ground_resolution_m(lat_mid, z, TILE)
    img = color.finish(out, px_m, look, sea_w)
    if stats is not None:
        stats.update(st)
        stats["source_px"] = int(valid.size)
        stats["decim"] = decim
        if stat_bbox is not None:
            bw, bs, be, bn = stat_bbox
            c0, c1 = int(round((bw + 180.0) * ppd)) - x0, int(round((be + 180.0) * ppd)) - x0
            r0, r1 = int(round((90.0 - bn) * ppd)) - y0, int(round((90.0 - bs) * ppd)) - y0
            inside = valid[max(r0, 0):r1, max(c0, 0):c1]
            stats["nodata_share_in_bbox"] = float(1.0 - inside.mean()) if inside.size else None
            stats["nodata_px_in_bbox"] = int(inside.size - inside.sum())
    log(f"  [render] z{z} {W}x{H} px from decimation {decim} ({valid.shape[1]}x{valid.shape[0]} source px, "
        f"nodata {100.0 * (1 - valid.mean()):.1f}%) in {time.time() - t0:.1f}s")
    return img
