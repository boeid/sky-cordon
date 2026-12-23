#!/usr/bin/env python3
"""Build one bundled "demo theater": real ~10 m satellite imagery tiles plus
terrain tiles for a small area, for offline use in the app.

  python3 -I tools/theaters/build_theater.py --id tenerife            # from theaters.json
  python3 -I tools/theaters/build_theater.py --all
  python3 -I tools/theaters/build_theater.py --id myplace --name "My Place" \
        --bbox W S E N [--snap] [--preview-center LON LAT] [--camera LON LAT H HEADING PITCH]

Outputs, under public/theaters/<id>/ :
  img/{z}/{x}/{y}.jpg   512-px web-mercator XYZ tiles, zoom 7..13
  dem/{z}/{x}/{y}.png   original terrarium elevation tiles, zoom 6..12
  meta.json, preview_4k.jpg, thumb.jpg
and public/theaters/index.json is rewritten from all meta.json files found.

Imagery: ESA WorldCover 10 m 2021 v200 Sentinel-2 RGBNIR composites (CC BY 4.0).
Terrain: Mapzen / Tilezen terrain tiles on AWS Open Data.
Needs numpy, scipy and Pillow (selftest_reprojection.py also needs rasterio).
Credits and licences: docs/LICENSING.md.
"""
from __future__ import annotations

import argparse
import datetime
import io
import json
import math
import os
import shutil
import sys
import time

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import color  # noqa: E402
import pipeline  # noqa: E402
import terrain  # noqa: E402
import tilemath as tm  # noqa: E402
import wcsource  # noqa: E402

REPO = os.path.dirname(os.path.dirname(HERE))
DEFAULT_OUT = os.path.join(REPO, "public", "theaters")
DEFAULT_CACHE = os.environ.get("THEATER_CACHE_DIR", "/tmp/sky-cordon-theater-cache")
REGISTRY = os.path.join(HERE, "theaters.json")
TILE = pipeline.TILE

ATTRIBUTION = ("(c) ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) "
               "processed by ESA WorldCover consortium, CC BY 4.0 "
               "(https://creativecommons.org/licenses/by/4.0/); colours and tiling modified")
TERRAIN_ATTRIBUTION_FILE = os.path.join(HERE, "terrain_attribution.txt")


def log(msg: str) -> None:
    print(msg, flush=True)


# ---------------------------------------------------------------------------
def encode_jpeg(arr: np.ndarray, quality: int) -> bytes:
    """Baseline (sequential, non-progressive) JPEG with 4:2:0 chroma."""
    buf = io.BytesIO()
    Image.fromarray(arr).save(buf, "JPEG", quality=quality, optimize=True, progressive=False, subsampling="4:2:0")
    return buf.getvalue()


def downsample2(arr: np.ndarray) -> np.ndarray:
    h, w = arr.shape[:2]
    return np.asarray(Image.fromarray(arr).resize((w // 2, h // 2), Image.Resampling.LANCZOS))


def cut_tiles(canvas: np.ndarray, rng):
    x0, y0, x1, y1 = rng
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            yield tx, ty, canvas[(ty - y0) * TILE:(ty - y0 + 1) * TILE, (tx - x0) * TILE:(tx - x0 + 1) * TILE]


def clean_dir(path: str) -> None:
    """Remove a directory this script owns (only ever .../<id>/img or .../<id>/dem)."""
    if os.path.basename(path) not in ("img", "dem"):
        raise RuntimeError(f"refusing to clean {path}")
    if os.path.isdir(path):
        shutil.rmtree(path)


def write_bytes(path: str, data: bytes) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(data)


def window_in(canvas_origin, canvas_shape, bbox, z, center, size):
    """Top-left corner (in canvas pixels) of a size=(w, h) window centred on
    `center` (lon, lat) and kept inside the bbox where it fits, otherwise
    inside the canvas."""
    X0, Y0 = canvas_origin
    H, W = canvas_shape[:2]
    w, h = size
    cx = float(tm.lon_to_px(center[0], z, TILE)) - X0
    cy = float(tm.lat_to_py(center[1], z, TILE)) - Y0
    bx0 = float(tm.lon_to_px(bbox[0], z, TILE)) - X0
    bx1 = float(tm.lon_to_px(bbox[2], z, TILE)) - X0
    by0 = float(tm.lat_to_py(bbox[3], z, TILE)) - Y0
    by1 = float(tm.lat_to_py(bbox[1], z, TILE)) - Y0
    lo_x, hi_x = (math.ceil(bx0), math.floor(bx1) - w) if bx1 - bx0 >= w + 2 else (0, W - w)
    lo_y, hi_y = (math.ceil(by0), math.floor(by1) - h) if by1 - by0 >= h + 2 else (0, H - h)
    if hi_x < lo_x or hi_y < lo_y or W < w or H < h:
        raise RuntimeError(f"a {w}x{h} window does not fit (canvas {W}x{H})")
    x = int(min(max(round(cx - w / 2), lo_x), hi_x))
    y = int(min(max(round(cy - h / 2), lo_y), hi_y))
    return x, y


def save_jpeg_under(arr: np.ndarray, path: str, max_bytes: int, q_start: int = 92, q_min: int = 70) -> tuple[int, int]:
    for q in range(q_start, q_min - 1, -2):
        data = encode_jpeg(arr, q)
        if len(data) <= max_bytes:
            break
    write_bytes(path, data)
    return len(data), q


# ---------------------------------------------------------------------------
def build_imagery(cfg: dict, out_dir: str, a) -> dict:
    bbox = cfg["bbox"]
    zmin, zmax = a.min_zoom, a.max_zoom
    look = color.with_overrides(color.DEFAULT_LOOK, **cfg.get("look", {}))
    sea = color.with_overrides(color.DEFAULT_SEA, **cfg.get("sea", {}))
    ranges = {z: tm.tile_range(bbox, z) for z in range(zmin, zmax + 1)}
    src = wcsource.Source(a.cache_dir, verbose=a.verbose)
    context = tm.range_bounds(ranges[zmin], zmin)
    focus = (bbox[0] - 0.15, bbox[1] - 0.15, bbox[2] + 0.15, bbox[3] + 0.15)
    log(f"[{cfg['id']}] sea model over {[round(v, 3) for v in context]}")
    model = pipeline.build_sea_model(src, context, focus, sea, log)

    canvases = {}
    stats = {}
    st: dict = {}
    canvases[zmax] = pipeline.render_mercator(src, model, zmax, ranges[zmax], look, sea, log, st, stat_bbox=bbox)
    stats[zmax] = st
    for z in range(zmax - 1, zmin - 1, -1):
        st = {}
        fresh = pipeline.render_mercator(src, model, z, ranges[z], look, sea, log, st)
        stats[z] = st
        # everything the finer level covers comes from that level, downsampled
        small = downsample2(canvases[z + 1])
        px0, py0 = ranges[z + 1][0] * TILE // 2 - ranges[z][0] * TILE, ranges[z + 1][1] * TILE // 2 - ranges[z][1] * TILE
        fresh = fresh.copy()
        fresh[py0:py0 + small.shape[0], px0:px0 + small.shape[1]] = small
        canvases[z] = fresh
    src.close()

    # encode at the best quality that fits the budget
    budget = int(a.image_budget_mb * 1e6)
    quality = a.quality
    while True:
        blobs = {}
        for z, canvas in canvases.items():
            for tx, ty, tile in cut_tiles(canvas, ranges[z]):
                blobs[(z, tx, ty)] = encode_jpeg(np.ascontiguousarray(tile), quality)
        total = sum(len(b) for b in blobs.values())
        log(f"[{cfg['id']}] imagery at JPEG quality {quality}: {len(blobs)} tiles, {total / 1e6:.2f} MB")
        if total <= budget or quality <= a.min_quality:
            break
        quality -= 1
    if total > budget:
        log(f"[{cfg['id']}] WARNING: imagery is over the {a.image_budget_mb} MB budget even at quality {quality}")

    img_dir = os.path.join(out_dir, "img")
    clean_dir(img_dir)
    for (z, tx, ty), data in blobs.items():
        write_bytes(os.path.join(img_dir, str(z), str(tx), f"{ty}.jpg"), data)

    # previews from the top zoom at native resolution
    top = canvases[zmax]
    origin = (ranges[zmax][0] * TILE, ranges[zmax][1] * TILE)
    center = cfg["center"]
    px, py = window_in(origin, top.shape, bbox, zmax, cfg.get("previewCenter", center), (3840, 2160))
    prev_bytes, prev_q = save_jpeg_under(np.ascontiguousarray(top[py:py + 2160, px:px + 3840]),
                                         os.path.join(out_dir, "preview_4k.jpg"), int(3e6))
    preview_bounds = [float(tm.px_to_lon(origin[0] + px, zmax, TILE)), float(tm.py_to_lat(origin[1] + py + 2160, zmax, TILE)),
                      float(tm.px_to_lon(origin[0] + px + 3840, zmax, TILE)), float(tm.py_to_lat(origin[1] + py, zmax, TILE))]
    # thumbnail: the largest 16:9 window inside the extent
    bw = float(tm.lon_to_px(bbox[2], zmax, TILE) - tm.lon_to_px(bbox[0], zmax, TILE))
    bh = float(tm.lat_to_py(bbox[1], zmax, TILE) - tm.lat_to_py(bbox[3], zmax, TILE))
    tw = int(min(bw - 2, (bh - 2) * 16 / 9)) // 16 * 16
    th = tw * 9 // 16
    tx0, ty0 = window_in(origin, top.shape, bbox, zmax, cfg.get("thumbCenter", center), (tw, th))
    thumb = Image.fromarray(np.ascontiguousarray(top[ty0:ty0 + th, tx0:tx0 + tw])).resize((960, 540), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    thumb.save(buf, "JPEG", quality=88, optimize=True, progressive=False, subsampling="4:2:0")
    write_bytes(os.path.join(out_dir, "thumb.jpg"), buf.getvalue())

    per_zoom = {}
    for (z, _, _), data in blobs.items():
        d = per_zoom.setdefault(z, {"tiles": 0, "bytes": 0})
        d["tiles"] += 1
        d["bytes"] += len(data)
    lat_c = center[1]
    return {
        "ranges": ranges, "quality": quality, "bytes": total, "tiles": len(blobs), "per_zoom": per_zoom,
        "pixels": [int(round(bw)), int(round(bh))],
        "mosaic_pixels": [int(top.shape[1]), int(top.shape[0])],
        "ground_res": tm.ground_resolution_m(lat_c, zmax, TILE),
        "preview_bytes": prev_bytes, "preview_quality": prev_q, "preview_bounds": preview_bounds,
        "thumb_bytes": len(buf.getvalue()), "thumb_source_px": [tw, th],
        "stats": stats, "look": look, "sea": sea, "sea_reference_green": model.g_ref,
    }


def build_terrain(cfg: dict, out_dir: str, a) -> dict:
    bbox = cfg["bbox"]
    zmin, zmax = a.dem_min_zoom, a.dem_max_zoom
    budget = int(a.dem_budget_mb * 1e6)
    while True:
        keys = terrain.tiles_for_bbox(bbox, zmin, zmax)
        t0 = time.time()
        blobs = terrain.fetch_many(keys, a.cache_dir)
        total = sum(len(b) for b in blobs.values())
        log(f"[{cfg['id']}] terrain z{zmin}..{zmax}: {len(blobs)} tiles, {total / 1e6:.2f} MB ({time.time() - t0:.1f}s)")
        if total <= budget or zmax <= zmin:
            break
        log(f"[{cfg['id']}] terrain is over the {a.dem_budget_mb} MB budget: dropping zoom {zmax}")
        zmax -= 1
    # isolated garbage pixels in the tile set would be needles and pits in 3-D
    repairs = {}
    if not a.keep_terrain_spikes:
        for z in range(zmin, zmax + 1):
            new_blobs, fixes = terrain.despike_tiles(blobs, z, tm.tile_range(bbox, z), cfg["center"][1])
            if fixes:
                blobs.update(new_blobs)
                repairs[z] = {"pixels": len(fixes), "tiles": sorted(f"{k[0]}/{k[1]}/{k[2]}" for k in new_blobs),
                              "largest": sorted(fixes, key=lambda f: -abs(f[2] - f[3]))[:5]}
                log(f"[{cfg['id']}] terrain z{z}: replaced {len(fixes)} spike pixel(s) in {len(new_blobs)} tile(s); "
                    f"largest: {repairs[z]['largest'][0]}")
        total = sum(len(b) for b in blobs.values())
    dem_dir = os.path.join(out_dir, "dem")
    clean_dir(dem_dir)
    for (z, x, y), data in blobs.items():
        write_bytes(os.path.join(dem_dir, str(z), str(x), f"{y}.png"), data)
    # height range inside the extent, from the finest level
    rng = tm.tile_range(bbox, zmax)
    dem = terrain.mosaic(lambda z, x, y: blobs[(z, x, y)], zmax, rng)
    c0 = int(math.floor(float(tm.lon_to_px(bbox[0], zmax, terrain.TILE)))) - rng[0] * terrain.TILE
    c1 = int(math.ceil(float(tm.lon_to_px(bbox[2], zmax, terrain.TILE)))) - rng[0] * terrain.TILE
    r0 = int(math.floor(float(tm.lat_to_py(bbox[3], zmax, terrain.TILE)))) - rng[1] * terrain.TILE
    r1 = int(math.ceil(float(tm.lat_to_py(bbox[1], zmax, terrain.TILE)))) - rng[1] * terrain.TILE
    inside = dem[max(r0, 0):r1, max(c0, 0):c1]
    per_zoom = {}
    for (z, _, _), data in blobs.items():
        d = per_zoom.setdefault(z, {"tiles": 0, "bytes": 0})
        d["tiles"] += 1
        d["bytes"] += len(data)
    return {
        "min_zoom": zmin, "max_zoom": zmax, "bytes": total, "tiles": len(blobs), "per_zoom": per_zoom,
        "ranges": {z: tm.tile_range(bbox, z) for z in range(zmin, zmax + 1)},
        "height_range": [float(inside.min()), float(inside.max())],
        "land_share": float((inside > 0).mean()),
        "repairs": repairs,
    }


def ranges_json(ranges: dict) -> dict:
    return {str(z): {"x": [r[0], r[2]], "y": [r[1], r[3]]} for z, r in sorted(ranges.items())}


def write_meta(cfg: dict, out_dir: str, img: dict | None, dem: dict | None, a) -> dict:
    path = os.path.join(out_dir, "meta.json")
    old = {}
    if os.path.isfile(path):
        with open(path) as f:
            old = json.load(f)
    tid = cfg["id"]
    meta = {
        "id": tid,
        "name": cfg["name"],
        "bbox": cfg["bbox"],
        "center": cfg["center"],
    }
    if img is not None:
        nodata_share = img["stats"][a.max_zoom].get("nodata_share_in_bbox")
        meta["imagery"] = {
            "urlTemplate": f"theaters/{tid}/img/{{z}}/{{x}}/{{y}}.jpg",
            "tileSize": TILE,
            "minZoom": a.min_zoom,
            "maxZoom": a.max_zoom,
            "projection": "webmercator",
            "pixelsAtMaxZoom": img["pixels"],
            "groundResolutionM": round(img["ground_res"], 3),
            "format": "jpg",
            "jpegQuality": img["quality"],
            "tileCount": img["tiles"],
            "bytes": img["bytes"],
            "mosaicPixelsAtMaxZoom": img["mosaic_pixels"],
            "tileRanges": ranges_json(img["ranges"]),
            "noDataShareInBbox": None if nodata_share is None else round(nodata_share, 6),
            "source": "ESA WorldCover 10 m 2021 v200 Sentinel-2 RGBNIR annual median composite",
            "processing": ("True colour from surface reflectance (bands B04/B03/B02) with a highlight-compressing tone curve. "
                           "Deep open water is smoothed towards the locally measured deep-sea colour; sea that the "
                           "source does not cover (outside its coastal buffer) is filled with that colour."),
        }
    elif "imagery" in old:
        meta["imagery"] = old["imagery"]
    if dem is not None:
        meta["terrain"] = {
            "urlTemplate": f"theaters/{tid}/dem/{{z}}/{{x}}/{{y}}.png",
            "encoding": "terrarium",
            "tileSize": terrain.TILE,
            "minZoom": dem["min_zoom"],
            "maxZoom": dem["max_zoom"],
            "tileCount": dem["tiles"],
            "bytes": dem["bytes"],
            "tileRanges": ranges_json(dem["ranges"]),
            "heightRangeM": [round(v, 1) for v in dem["height_range"]],
            "source": "Mapzen / Tilezen terrain tiles (AWS Open Data), original PNG files",
            "repairedSpikes": {str(z): {"pixels": r["pixels"], "tiles": r["tiles"]} for z, r in sorted(dem["repairs"].items())},
        }
        if dem["repairs"]:
            meta["terrain"]["source"] += ("; isolated garbage pixels replaced by the median of their neighbours "
                                         "in the tiles listed under repairedSpikes (those tiles are re-encoded, "
                                         "all other tiles are byte-identical copies)")
    elif "terrain" in old:
        meta["terrain"] = old["terrain"]
    meta["attribution"] = ATTRIBUTION
    if os.path.isfile(TERRAIN_ATTRIBUTION_FILE):
        with open(TERRAIN_ATTRIBUTION_FILE) as f:
            meta["terrainAttribution"] = " ".join(f.read().split())
    meta["suggestedCamera"] = cfg["suggestedCamera"]
    meta["preview"] = f"theaters/{tid}/preview_4k.jpg"
    meta["thumb"] = f"theaters/{tid}/thumb.jpg"
    if img is not None:
        meta["previewBbox"] = [round(v, 5) for v in img["preview_bounds"]]
    elif "previewBbox" in old:
        meta["previewBbox"] = old["previewBbox"]
    meta["generated"] = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d")
    with open(path, "w") as f:
        json.dump(meta, f, indent=2)
        f.write("\n")
    return meta


def write_index(out_root: str) -> None:
    entries = []
    for name in sorted(os.listdir(out_root)):
        p = os.path.join(out_root, name, "meta.json")
        if os.path.isfile(p):
            with open(p) as f:
                m = json.load(f)
            entries.append({"id": m["id"], "name": m["name"], "bbox": m["bbox"], "center": m["center"],
                            "meta": f"theaters/{m['id']}/meta.json",
                            "thumb": f"theaters/{m['id']}/thumb.jpg",
                            "preview": f"theaters/{m['id']}/preview_4k.jpg"})
    with open(os.path.join(out_root, "index.json"), "w") as f:
        json.dump({"theaters": entries}, f, indent=2)
        f.write("\n")
    log(f"index.json lists {[e['id'] for e in entries]}")


def default_camera(bbox) -> dict:
    """Oblique view from south of the extent, looking north across it."""
    w, s, e, n = bbox
    span_km = (n - s) * 111.0
    return {"lon": round(0.5 * (w + e), 4), "lat": round(s - 0.35 * (n - s), 4),
            "height": round(span_km * 1000 * 0.3, -2), "heading": 0.0, "pitch": -22.0}


def resolve_config(a) -> list[dict]:
    registry = []
    if os.path.isfile(a.config):
        with open(a.config) as f:
            registry = json.load(f)["theaters"]
    if a.all:
        todo = registry
    else:
        if not a.id:
            raise SystemExit("give --id or --all")
        base = next((dict(t) for t in registry if t["id"] == a.id), {"id": a.id})
        if a.bbox:
            base["bbox"] = list(a.bbox)
        if a.name:
            base["name"] = a.name
        if a.preview_center:
            base["previewCenter"] = list(a.preview_center)
        if a.thumb_center:
            base["thumbCenter"] = list(a.thumb_center)
        if a.camera:
            base["suggestedCamera"] = dict(zip(("lon", "lat", "height", "heading", "pitch"), a.camera))
        if a.look:
            base["look"] = {**base.get("look", {}), **json.loads(a.look)}
        if a.sea:
            base["sea"] = {**base.get("sea", {}), **json.loads(a.sea)}
        if "bbox" not in base:
            raise SystemExit(f"theater {a.id!r} is not in {a.config}: give --bbox W S E N")
        todo = [base]
    out = []
    for t in todo:
        t = dict(t)
        if not all(c.islower() or c.isdigit() or c == "-" for c in t["id"]):
            raise SystemExit(f"id {t['id']!r}: use lowercase letters, digits and '-'")
        if a.snap:
            t["bbox"] = tm.snap_bbox(t["bbox"], a.max_zoom)
        w, s, e, n = t["bbox"]
        if not (w < e and s < n):
            raise SystemExit("bbox must be W S E N with W < E and S < N")
        t.setdefault("name", t["id"])
        t["center"] = [round(0.5 * (w + e), 5), round(0.5 * (s + n), 5)]
        t.setdefault("suggestedCamera", default_camera(t["bbox"]))
        out.append(t)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--id")
    ap.add_argument("--all", action="store_true", help="build every theater in the registry")
    ap.add_argument("--name")
    ap.add_argument("--bbox", nargs=4, type=float, metavar=("W", "S", "E", "N"))
    ap.add_argument("--snap", action="store_true",
                    help="move the bbox edges to the nearest top-zoom tile boundaries (then a hair inwards)")
    ap.add_argument("--config", default=REGISTRY)
    ap.add_argument("--out-root", default=DEFAULT_OUT)
    ap.add_argument("--cache-dir", default=DEFAULT_CACHE)
    ap.add_argument("--min-zoom", type=int, default=7)
    ap.add_argument("--max-zoom", type=int, default=pipeline.NATIVE_ZOOM)
    ap.add_argument("--dem-min-zoom", type=int, default=6)
    ap.add_argument("--dem-max-zoom", type=int, default=12)
    ap.add_argument("--quality", type=int, default=88, help="JPEG quality to start from")
    ap.add_argument("--min-quality", type=int, default=82)
    ap.add_argument("--image-budget-mb", type=float, default=14.0)
    ap.add_argument("--dem-budget-mb", type=float, default=6.0)
    ap.add_argument("--preview-center", nargs=2, type=float, metavar=("LON", "LAT"))
    ap.add_argument("--thumb-center", nargs=2, type=float, metavar=("LON", "LAT"))
    ap.add_argument("--camera", nargs=5, type=float, metavar=("LON", "LAT", "HEIGHT", "HEADING", "PITCH"))
    ap.add_argument("--look", help="JSON object of color.Look overrides")
    ap.add_argument("--sea", help="JSON object of color.SeaParams overrides")
    ap.add_argument("--keep-terrain-spikes", action="store_true",
                    help="copy every terrain tile untouched, including the isolated garbage pixels")
    ap.add_argument("--skip-imagery", action="store_true")
    ap.add_argument("--skip-terrain", action="store_true")
    ap.add_argument("--verbose", action="store_true")
    a = ap.parse_args()
    if a.max_zoom > pipeline.NATIVE_ZOOM:
        raise SystemExit(f"--max-zoom above {pipeline.NATIVE_ZOOM} would only upsample the 10 m source")

    for cfg in resolve_config(a):
        t0 = time.time()
        out_dir = os.path.join(a.out_root, cfg["id"])
        os.makedirs(out_dir, exist_ok=True)
        w, s, e, n = cfg["bbox"]
        km_x = (e - w) * 111.32 * math.cos(math.radians(0.5 * (s + n)))
        km_y = (n - s) * 110.95
        log(f"[{cfg['id']}] {cfg['name']}: bbox {cfg['bbox']} = {km_x:.1f} x {km_y:.1f} km")
        img = None if a.skip_imagery else build_imagery(cfg, out_dir, a)
        dem = None if a.skip_terrain else build_terrain(cfg, out_dir, a)
        meta = write_meta(cfg, out_dir, img, dem, a)
        if img is not None:
            log(f"[{cfg['id']}] imagery: {img['tiles']} tiles, {img['bytes'] / 1e6:.2f} MB at quality {img['quality']}; "
                f"extent {img['pixels'][0]}x{img['pixels'][1]} px at zoom {a.max_zoom} "
                f"(tile mosaic {img['mosaic_pixels'][0]}x{img['mosaic_pixels'][1]}), {img['ground_res']:.2f} m/px")
            for z in sorted(img["per_zoom"]):
                d = img["per_zoom"][z]
                log(f"    z{z}: {d['tiles']:4d} tiles {d['bytes'] / 1e6:6.2f} MB")
            log(f"    nodata share inside the bbox: {meta['imagery']['noDataShareInBbox']}")
            log(f"    preview_4k.jpg {img['preview_bytes'] / 1e6:.2f} MB (quality {img['preview_quality']}), "
                f"thumb.jpg {img['thumb_bytes'] / 1e3:.0f} kB from a {img['thumb_source_px'][0]}x{img['thumb_source_px'][1]} px window")
        if dem is not None:
            log(f"[{cfg['id']}] terrain: {dem['tiles']} tiles, {dem['bytes'] / 1e6:.2f} MB, zoom {dem['min_zoom']}..{dem['max_zoom']}, "
                f"heights {dem['height_range'][0]:.0f}..{dem['height_range'][1]:.0f} m, land share {dem['land_share']:.2f}")
        log(f"[{cfg['id']}] done in {time.time() - t0:.0f}s -> {out_dir}")
    write_index(a.out_root)


if __name__ == "__main__":
    main()
