#!/usr/bin/env python3
"""Check a built theater using only the files that ship in public/theaters/<id>.

  python3 -I tools/theaters/verify_theater.py --id tenerife --report-dir /tmp/verify

Checks and prints:
  * meta.json has the agreed keys; every tile named by the tile ranges exists,
    nothing else lies around, every imagery tile is a 512x512 baseline JPEG
    and every terrain tile a 256x256 PNG; sizes against the budgets
  * the top-zoom tiles mosaicked back into one picture: pixel size, seam
    metric across tile boundaries and across the 1-degree source cell
    boundaries (step across the line divided by the step between ordinary
    neighbouring rows / columns; 1.0 = invisible)
  * pyramid consistency: every lower zoom against the top zoom downsampled
  * georeferencing: the coastline derived from the terrain tiles against the
    imagery, in top-zoom pixels:
      - distance from the shoreline seen in the imagery (blue water) to the
        terrain coastline, for all shores and for steep shores only (on flat
        shores a height contour is not a sharp proxy for the shoreline)
      - signed offsets along N-S and E-W transects, averaged over shores that
        face opposite ways, which separates a real displacement from the
        coarser terrain pixels merely making the land look fatter
      - best-fit shift of the two land/sea masks
  * isolated spike pixels left in the terrain tiles

and writes pictures to --report-dir for a human to look at: the mosaic of
every zoom level, full-resolution crops, and overlays with the terrain
coastline drawn on the imagery.
"""
from __future__ import annotations

import argparse
import io
import json
import math
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import terrain  # noqa: E402
import tilemath as tm  # noqa: E402

REPO = os.path.dirname(os.path.dirname(HERE))
TILE = 512
Image.MAX_IMAGE_PIXELS = None

problems: list[str] = []


def problem(msg: str) -> None:
    problems.append(msg)
    print("  PROBLEM:", msg)


def read(path: str) -> bytes:
    with open(path, "rb") as f:
        return f.read()


def is_baseline_jpeg(data: bytes) -> bool:
    """True if the first start-of-frame marker is SOF0 (baseline sequential)."""
    i = 2
    while i + 4 <= len(data):
        if data[i] != 0xFF:
            return False
        marker = data[i + 1]
        if marker in (0xC0,):
            return True
        if marker in (0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            return False
        i += 2 + int.from_bytes(data[i + 2:i + 4], "big")
    return False


def rng_of(d: dict):
    return d["x"][0], d["y"][0], d["x"][1], d["y"][1]


def listing(root: str) -> set[str]:
    out = set()
    for dp, _, fns in os.walk(root):
        for fn in fns:
            out.add(os.path.relpath(os.path.join(dp, fn), root))
    return out


def seam_ratio(img: np.ndarray, lines, axis: int, ref_offset: int = 8) -> tuple[float, float]:
    """Mean |step| across the given row (axis 0) / column (axis 1) boundaries
    divided by the mean |step| across the lines ref_offset px to either side.
    With ref_offset 8 the reference lines are ordinary 8x8 JPEG block
    boundaries inside the tiles, so 1.0 means: a tile boundary shows no more
    than any other block boundary."""
    a = img.astype(np.float32).mean(axis=2)
    if axis == 1:
        a = a.T
    across, inside = [], []
    o = ref_offset
    for ln in lines:
        if ln < o + 2 or ln > a.shape[0] - o - 2:
            continue
        across.append(np.abs(a[ln] - a[ln - 1]).mean())
        inside.append(0.5 * (np.abs(a[ln - o] - a[ln - o - 1]).mean() + np.abs(a[ln + o] - a[ln + o - 1]).mean()))
    if not across:
        return float("nan"), float("nan")
    r = np.array(across) / np.maximum(np.array(inside), 1e-6)
    return float(np.mean(across) / max(np.mean(inside), 1e-6)), float(r.max())


def save_jpg(arr: np.ndarray, path: str, max_side: int | None = None, quality: int = 92) -> None:
    im = Image.fromarray(arr)
    if max_side and max(im.size) > max_side:
        f = max_side / max(im.size)
        im = im.resize((max(1, round(im.size[0] * f)), max(1, round(im.size[1] * f))), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path, quality=quality)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--id", required=True)
    ap.add_argument("--out-root", default=os.path.join(REPO, "public", "theaters"))
    ap.add_argument("--report-dir", required=True)
    ap.add_argument("--image-budget-mb", type=float, default=14.0)
    ap.add_argument("--dem-budget-mb", type=float, default=6.0)
    ap.add_argument("--crops", type=int, default=6, help="number of full-resolution coast overlay crops")
    ap.add_argument("--land-mask", choices=("auto", "level", "integer"), default="auto",
                    help="how to tell land from sea in the terrain: 'level' = height above --sea-level; 'integer' = "
                         "integer-valued heights are land (for tiles whose water is an interpolated, fractional surface); "
                         "'auto' picks 'integer' when more than 90%% of the heights above 5 m are integers")
    ap.add_argument("--steep-m", type=float, default=10.0,
                    help="a shore counts as steep where the terrain reaches this height within 2 terrain pixels of the coastline; "
                         "only there is the height contour a sharp proxy for the shoreline")
    ap.add_argument("--sea-level", type=float, default=0.5,
                    help="terrain at or below this height (m) counts as sea. The tiles hold exactly 0 m over the sea, "
                         "with a ripple of a few centimetres next to the shore, so a strict <= 0 gives a ragged line")
    a = ap.parse_args()
    root = os.path.join(a.out_root, a.id)
    rep = os.path.join(a.report_dir, a.id)
    os.makedirs(rep, exist_ok=True)
    report: dict = {"id": a.id}

    # ---- meta ---------------------------------------------------------------
    meta = json.loads(read(os.path.join(root, "meta.json")))
    for k in ("id", "name", "bbox", "center", "imagery", "terrain", "attribution", "suggestedCamera"):
        if k not in meta:
            problem(f"meta.json lacks {k!r}")
    im, te = meta["imagery"], meta["terrain"]
    for k in ("urlTemplate", "tileSize", "minZoom", "maxZoom", "projection", "pixelsAtMaxZoom", "groundResolutionM"):
        if k not in im:
            problem(f"meta.imagery lacks {k!r}")
    for k in ("urlTemplate", "encoding", "tileSize", "minZoom", "maxZoom"):
        if k not in te:
            problem(f"meta.terrain lacks {k!r}")
    for k in ("lon", "lat", "height", "heading", "pitch"):
        if k not in meta["suggestedCamera"]:
            problem(f"meta.suggestedCamera lacks {k!r}")
    if im["urlTemplate"] != f"theaters/{a.id}/img/{{z}}/{{x}}/{{y}}.jpg" or te["urlTemplate"] != f"theaters/{a.id}/dem/{{z}}/{{x}}/{{y}}.png":
        problem("unexpected urlTemplate")
    bbox = meta["bbox"]
    zmax, zmin = im["maxZoom"], im["minZoom"]
    print(f"[{a.id}] {meta['name']}  bbox {bbox}")

    # ---- imagery tiles --------------------------------------------------------
    expected = set()
    total_img = 0
    per_zoom = {}
    mosaics = {}
    for z in range(zmin, zmax + 1):
        rng = tm.tile_range(bbox, z)
        if im.get("tileRanges") and rng_of(im["tileRanges"][str(z)]) != rng:
            problem(f"imagery tileRanges z{z} in meta.json differ from the bbox-derived range")
        x0, y0, x1, y1 = rng
        mos = np.zeros(((y1 - y0 + 1) * TILE, (x1 - x0 + 1) * TILE, 3), dtype=np.uint8)
        nbytes = 0
        for ty in range(y0, y1 + 1):
            for tx in range(x0, x1 + 1):
                rel = os.path.join(str(z), str(tx), f"{ty}.jpg")
                expected.add(rel)
                p = os.path.join(root, "img", rel)
                if not os.path.isfile(p):
                    problem(f"missing imagery tile {rel}")
                    continue
                data = read(p)
                nbytes += len(data)
                if not is_baseline_jpeg(data):
                    problem(f"{rel} is not a baseline JPEG")
                t = Image.open(io.BytesIO(data))
                if t.size != (TILE, TILE) or t.mode != "RGB":
                    problem(f"{rel}: {t.size} {t.mode}")
                    continue
                mos[(ty - y0) * TILE:(ty - y0 + 1) * TILE, (tx - x0) * TILE:(tx - x0 + 1) * TILE] = np.asarray(t)
        mosaics[z] = (mos, rng)
        per_zoom[z] = {"tiles": (x1 - x0 + 1) * (y1 - y0 + 1), "bytes": nbytes}
        total_img += nbytes
    extra = listing(os.path.join(root, "img")) - expected
    if extra:
        problem(f"{len(extra)} unexpected files under img/, e.g. {sorted(extra)[:3]}")
    print(f"  imagery: {len(expected)} tiles, {total_img} bytes = {total_img / 1e6:.2f} MB (budget {a.image_budget_mb} MB)")
    for z in sorted(per_zoom):
        print(f"    z{z}: {per_zoom[z]['tiles']:4d} tiles {per_zoom[z]['bytes']:9d} bytes")
    if total_img > a.image_budget_mb * 1e6:
        problem("imagery over budget")
    report["imagery"] = {"bytes": total_img, "tiles": len(expected), "per_zoom": per_zoom}

    top, rng = mosaics[zmax]
    X0, Y0 = rng[0] * TILE, rng[1] * TILE
    bx0 = float(tm.lon_to_px(bbox[0], zmax, TILE)) - X0
    bx1 = float(tm.lon_to_px(bbox[2], zmax, TILE)) - X0
    by0 = float(tm.lat_to_py(bbox[3], zmax, TILE)) - Y0
    by1 = float(tm.lat_to_py(bbox[1], zmax, TILE)) - Y0
    ext_px = [bx1 - bx0, by1 - by0]
    print(f"  top zoom z{zmax}: tile mosaic {top.shape[1]}x{top.shape[0]} px, extent inside it {ext_px[0]:.0f}x{ext_px[1]:.0f} px "
          f"(meta says {im['pixelsAtMaxZoom']}), {im['groundResolutionM']} m/px")
    if ext_px[0] < 3840 or ext_px[1] < 2160:
        problem("extent smaller than 3840x2160 px at the top zoom")
    if abs(ext_px[0] - im["pixelsAtMaxZoom"][0]) > 1.5 or abs(ext_px[1] - im["pixelsAtMaxZoom"][1]) > 1.5:
        problem("pixelsAtMaxZoom in meta.json is wrong")
    gr = tm.ground_resolution_m(meta["center"][1], zmax, TILE)
    if abs(gr - im["groundResolutionM"]) > 0.01:
        problem("groundResolutionM in meta.json is wrong")
    black = (top.max(axis=2) < 4).mean()
    print(f"  share of (near) black pixels in the top-zoom mosaic: {black:.5f}")
    if black > 0.001:
        problem("black areas in the top-zoom mosaic")
    report["top"] = {"mosaic_px": [int(top.shape[1]), int(top.shape[0])], "extent_px": [round(v, 1) for v in ext_px], "black_share": float(black)}

    # seams between tiles
    v_lines = [k * TILE for k in range(1, top.shape[1] // TILE)]
    h_lines = [k * TILE for k in range(1, top.shape[0] // TILE)]
    sv, sv_max = seam_ratio(top, v_lines, 1)
    sh, sh_max = seam_ratio(top, h_lines, 0)
    print(f"  tile seam metric z{zmax} (1.0 = invisible): vertical boundaries mean {sv:.3f} max {sv_max:.3f}; "
          f"horizontal mean {sh:.3f} max {sh_max:.3f}")
    report["tile_seams"] = {"vertical_mean": sv, "vertical_max": sv_max, "horizontal_mean": sh, "horizontal_max": sh_max}
    if max(sv_max, sh_max) > 1.5:
        problem("visible step at a tile boundary")
    # seams between 1-degree source cells
    cell = {}
    for lon in range(math.ceil(bbox[0]), math.floor(bbox[2]) + 1):
        c = int(round(float(tm.lon_to_px(lon, zmax, TILE)) - X0))
        cell[f"lon {lon}"] = seam_ratio(top, [c - 1, c, c + 1], 1, 5)[1]
    for lat in range(math.ceil(bbox[1]), math.floor(bbox[3]) + 1):
        r = int(round(float(tm.lat_to_py(lat, zmax, TILE)) - Y0))
        cell[f"lat {lat}"] = seam_ratio(top, [r - 1, r, r + 1], 0, 5)[1]
        y_a, y_b = max(r - 400, 0), min(r + 400, top.shape[0])
        x_a = max(0, min(top.shape[1] - 1400, int((bx0 + bx1) / 2) - 700))
        save_jpg(top[y_a:y_b, x_a:x_a + 1400], os.path.join(rep, f"sourcecell_lat{lat}.jpg"))
    print(f"  source cell boundaries inside the extent: {cell if cell else 'none'}")
    report["source_cell_seams"] = cell
    if any(v > 1.5 for v in cell.values()):
        problem("visible step at a source cell boundary")

    # pyramid consistency
    pyr = {}
    for z in range(zmax - 1, zmin - 1, -1):
        low, lrng = mosaics[z]
        k = 2 ** (zmax - z)
        ref = np.asarray(Image.fromarray(top).resize((top.shape[1] // k, top.shape[0] // k), Image.Resampling.BOX))
        ox, oy = X0 // k - lrng[0] * TILE, Y0 // k - lrng[1] * TILE
        part = low[oy:oy + ref.shape[0], ox:ox + ref.shape[1]]
        pyr[z] = float(np.abs(part.astype(np.int16) - ref.astype(np.int16)).mean())
        outside = np.ones(low.shape[:2], dtype=bool)
        outside[oy:oy + ref.shape[0], ox:ox + ref.shape[1]] = False
        blk = float((low.max(axis=2) < 4)[outside].mean()) if outside.any() else 0.0
        if blk > 0.001:
            problem(f"z{z}: black pixels outside the top-zoom cover ({blk:.4f})")
        save_jpg(low, os.path.join(rep, f"mosaic_z{z}.jpg"), 2600)
    print("  mean |difference| between each zoom and the top zoom box-downsampled (grey levels): "
          + ", ".join(f"z{z} {v:.2f}" for z, v in sorted(pyr.items(), reverse=True)))
    report["pyramid_mean_abs_diff"] = pyr
    save_jpg(top, os.path.join(rep, f"mosaic_z{zmax}_overview.jpg"), 3000)

    # previews
    for name, size, cap in (("preview_4k.jpg", (3840, 2160), 3e6), ("thumb.jpg", (960, 540), None)):
        p = os.path.join(root, name)
        data = read(p)
        t = Image.open(io.BytesIO(data))
        print(f"  {name}: {t.size[0]}x{t.size[1]}, {len(data)} bytes")
        if t.size != size:
            problem(f"{name} has size {t.size}")
        if cap and len(data) > cap:
            problem(f"{name} is over {cap / 1e6:.0f} MB")
        report[name] = {"bytes": len(data), "size": list(t.size)}

    # ---- terrain ----------------------------------------------------------------
    expected = set()
    blobs = {}
    total_dem = 0
    dz = {}
    for z in range(te["minZoom"], te["maxZoom"] + 1):
        x0, y0, x1, y1 = tm.tile_range(bbox, z)
        nb = 0
        for ty in range(y0, y1 + 1):
            for tx in range(x0, x1 + 1):
                rel = os.path.join(str(z), str(tx), f"{ty}.png")
                expected.add(rel)
                p = os.path.join(root, "dem", rel)
                if not os.path.isfile(p):
                    problem(f"missing terrain tile {rel}")
                    continue
                data = read(p)
                try:
                    terrain.check_png(data, rel)
                except ValueError as e:
                    problem(str(e))
                blobs[(z, tx, ty)] = data
                nb += len(data)
        dz[z] = {"tiles": (x1 - x0 + 1) * (y1 - y0 + 1), "bytes": nb}
        total_dem += nb
    extra = listing(os.path.join(root, "dem")) - expected
    if extra:
        problem(f"{len(extra)} unexpected files under dem/")
    print(f"  terrain: {len(expected)} tiles, {total_dem} bytes = {total_dem / 1e6:.2f} MB (budget {a.dem_budget_mb} MB), "
          f"zoom {te['minZoom']}..{te['maxZoom']}")
    for z in sorted(dz):
        print(f"    z{z}: {dz[z]['tiles']:4d} tiles {dz[z]['bytes']:9d} bytes")
    if total_dem > a.dem_budget_mb * 1e6:
        problem("terrain over budget")
    report["terrain"] = {"bytes": total_dem, "tiles": len(expected), "per_zoom": dz}

    # ---- georeferencing ---------------------------------------------------------------
    zt = te["maxZoom"]
    trng = tm.tile_range(bbox, zt)
    dem = terrain.mosaic(lambda z, x, y: blobs[(z, x, y)], zt, trng)
    print(f"  terrain heights at z{zt}: min {dem.min():.0f} m, max {dem.max():.0f} m")
    spikes = terrain.despike(dem, tm.ground_resolution_m(meta["center"][1], zt, terrain.TILE))[1]
    print(f"  isolated spike pixels left in the z{zt} terrain: {int(spikes.sum())}")
    for z in range(te["minZoom"], zt):
        zr = tm.tile_range(bbox, z)
        n = int(terrain.despike(terrain.mosaic(lambda zz, x, y: blobs[(zz, x, y)], z, zr),
                                tm.ground_resolution_m(meta["center"][1], z, terrain.TILE))[1].sum())
        if n:
            problem(f"{n} isolated spike pixel(s) in the z{z} terrain")
    if spikes.any():
        problem(f"{int(spikes.sum())} isolated spike pixel(s) in the z{zt} terrain")
    # one terrain pixel = f imagery pixels; both grids share the tile corners
    f = (TILE << zmax) // (terrain.TILE << zt)
    ox = trng[0] * terrain.TILE * f - X0   # imagery-pixel offset of the terrain mosaic origin
    oy = trng[1] * terrain.TILE * f - Y0
    r_, g_, b_ = (top[..., i].astype(np.int16) for i in range(3))
    water_img = (b_ - r_ > 10) & (b_ * 4 > g_ * 3)
    water_img = ndimage.binary_opening(water_img, iterations=1)
    inb = np.zeros(top.shape[:2], dtype=bool)
    inb[max(int(by0), 0):int(by1), max(int(bx0), 0):int(bx1)] = True

    # which terrain pixels are land? Where the sea is flat (0 m) a height
    # threshold does it. Some regions (e.g. Hobart) have no flattened water:
    # the water surface is interpolated between the shores and reaches several
    # metres; there the land comes from an integer-metre DEM while the
    # interpolated water has fractional heights, and that is the boundary.
    high = dem >= 5.0
    int_share = float((dem[high] == np.rint(dem[high])).mean()) if high.any() else 0.0
    mode = a.land_mask
    if mode == "auto":
        mode = "integer" if int_share > 0.9 else "level"
    if mode == "integer":
        sea_small = ~((dem == np.rint(dem)) & (dem >= 1.0))
        how = f"land = integer-valued heights >= 1 m ({int_share:.3f} of the heights above 5 m are integers; water is interpolated, fractional)"
    else:
        sea_small = dem <= a.sea_level
        how = f"sea = height <= {a.sea_level} m"
    level_small = dem <= a.sea_level
    steep_small = ndimage.maximum_filter(dem, size=5) >= a.steep_m
    print(f"  terrain land/sea mask: {how}")
    print(f"  terrain sea share {sea_small.mean():.4f} of the terrain mosaic (height <= {a.sea_level} m: {level_small.mean():.4f}; "
          f"height <= 0: {(dem <= 0).mean():.4f}; exactly 0: {(dem == 0).mean():.4f})")

    def up(mask_small):
        out = np.zeros(top.shape[:2], dtype=bool)
        big = np.repeat(np.repeat(mask_small, f, axis=0), f, axis=1)
        a0, b0 = max(oy, 0), max(ox, 0)
        a1, b1 = min(oy + big.shape[0], top.shape[0]), min(ox + big.shape[1], top.shape[1])
        out[a0:a1, b0:b1] = big[a0 - oy:a1 - oy, b0 - ox:b1 - ox]
        return out

    sea_dem = up(sea_small)
    covered = up(np.ones_like(sea_small))
    inb &= covered
    agree0 = float((sea_dem == water_img)[inb].mean())
    print(f"  land/sea agreement between terrain and imagery (blue water) inside the extent: {agree0:.4f}")
    edge = (sea_dem ^ ndimage.binary_erosion(sea_dem, border_value=1)) & covered
    edge_steep = edge & up(steep_small)
    level_big = up(level_small)
    edge_level = (level_big ^ ndimage.binary_erosion(level_big, border_value=1)) & covered
    print(f"  terrain coastline: {int((edge & inb).sum())} px inside the extent, of which on steep shores (terrain reaches "
          f"{a.steep_m:.0f} m within 2 terrain px): {int((edge_steep & inb).sum())} px")
    # (a) distance from the shoreline seen in the imagery to the terrain coastline
    edge_img = (water_img ^ ndimage.binary_erosion(water_img, border_value=1)) & inb
    dist, (iy_n, ix_n) = ndimage.distance_transform_edt(~edge, return_indices=True)
    near = edge_img & (dist <= 40)
    dd = dist[near]
    steep_near = edge_steep[iy_n[near], ix_n[near]]
    coast = {}
    for name, sel in (("all shores", np.ones(dd.shape, dtype=bool)), ("steep shores", steep_near)):
        if sel.sum() > 50:
            q = np.percentile(dd[sel], [50, 75, 90])
            coast[name] = {"median": float(q[0]), "p75": float(q[1]), "p90": float(q[2]), "n": int(sel.sum())}
            print(f"  distance from the imagery shoreline to the terrain coastline, {name}: median {q[0]:.1f} px, "
                  f"75% {q[1]:.1f} px, 90% {q[2]:.1f} px ({int(sel.sum())} shoreline pixels)")
    report["coast_distance_px"] = coast
    # (b) signed offsets along transects. Along every pixel column (row) each
    # land/sea transition of the terrain mask is paired with the nearest
    # transition of the same sense in the imagery mask. A displacement of the
    # imagery moves north- and south-facing shores the same way; a mask that is
    # merely "fatter" (terrain pixels are 4 imagery pixels wide) moves them
    # in opposite ways and cancels in the mean of the two.
    sh = {}
    for axis, names in ((0, ("north-facing", "south-facing")), (1, ("west-facing", "east-facing"))):
        A = sea_dem if axis == 0 else sea_dem.T
        B = water_img if axis == 0 else water_img.T
        ok = inb if axis == 0 else inb.T
        n = A.shape[0] - 1
        rows = np.arange(n, dtype=np.int32)[:, None]
        meds = []
        for name, to_sea in zip(names, (False, True)):
            # to_sea False: going down the axis the sea ends (sea -> land): the shore faces north / west
            ta = (A[1:] != A[:-1]) & (A[1:] == to_sea) & ok[1:] & ok[:-1]
            tb = (B[1:] != B[:-1]) & (B[1:] == to_sea)
            prev = np.maximum.accumulate(np.where(tb, rows, -10 ** 6), axis=0)
            nxt = np.minimum.accumulate(np.where(tb, rows, 10 ** 6)[::-1], axis=0)[::-1]
            ii, jj = np.nonzero(ta)
            d_prev = prev[ii, jj] - ii
            d_next = nxt[ii, jj] - ii
            dsel = np.where(-d_prev <= d_next, d_prev, d_next)
            dsel = dsel[np.abs(dsel) <= 12]
            if dsel.size > 200:
                meds.append((name, float(np.mean(dsel)), float(np.median(dsel)), int(dsel.size)))
        if len(meds) == 2:
            shift = 0.5 * (meds[0][1] + meds[1][1])
            sh["dy" if axis == 0 else "dx"] = shift
            print(f"  transects along {'columns (N-S)' if axis == 0 else 'rows (E-W)'}: imagery shoreline minus terrain coastline = "
                  + ", ".join(f"{m[1]:+.2f} px mean / {m[2]:+.1f} median on {m[0]} shores (n={m[3]})" for m in meds)
                  + f" -> displacement {shift:+.2f} px ({shift * im['groundResolutionM']:+.1f} m)")
    e_dx, e_dy = sh.get("dx", 0.0), sh.get("dy", 0.0)
    use = (edge_steep if (edge_steep & inb).sum() > 3000 else edge) & inb
    H, W = water_img.shape
    # (c) best-fit shift of the two land/sea masks in the band around the terrain coastline
    band = ndimage.binary_dilation(use, iterations=24) & inb
    yy, xx = np.nonzero(band)
    sel = slice(None, None, max(1, yy.size // 2_000_000))
    yy, xx = yy[sel], xx[sel]
    ref = sea_dem[yy, xx]
    best = (-1.0, 0, 0)
    score0 = 0.0
    for dy in range(-10, 11):
        for dx in range(-10, 11):
            v = float((water_img[np.clip(yy + dy, 0, H - 1), np.clip(xx + dx, 0, W - 1)] == ref).mean())
            if dx == 0 and dy == 0:
                score0 = v
            if v > best[0]:
                best = (v, dx, dy)
    print(f"  best-fit shift of the imagery water mask against the terrain sea mask: dx {best[1]:+d} px, "
          f"dy {best[2]:+d} px (agreement {best[0]:.4f}; at zero shift {score0:.4f})")
    report["georef"] = {"land_mask_mode": mode, "agreement": agree0, "transect_shift_px": [round(e_dx, 2), round(e_dy, 2)],
                        "mask_best_shift_px": [best[1], best[2]], "mask_best_agreement": best[0],
                        "mask_zero_shift_agreement": score0}
    if max(abs(e_dx), abs(e_dy)) > 2.0:
        problem(f"transects: imagery shoreline displaced by ({e_dx:+.1f}, {e_dy:+.1f}) px against the terrain coastline")
    key = "steep shores" if "steep shores" in coast else "all shores"
    if key in coast and coast[key]["median"] > f + 1:
        problem(f"imagery shoreline is a median {coast[key]['median']:.1f} px from the terrain coastline ({key})")

    # overlays: terrain coastline on the imagery (yellow; steep shores orange-red)
    # yellow = terrain coastline (red-orange where the shore is steep); in "integer" mode
    # the plain height contour is drawn too, in cyan, to show why it is not used
    over = top.copy()
    if mode == "integer":
        over[ndimage.binary_dilation(edge_level, iterations=1) & covered] = (0, 255, 255)
    over[ndimage.binary_dilation(edge, iterations=1) & covered] = (255, 255, 0)
    over[ndimage.binary_dilation(edge_steep, iterations=1) & covered] = (255, 60, 0)
    save_jpg(over, os.path.join(rep, "coast_overlay_overview.jpg"), 3000)
    # full-resolution crops where there is most coastline
    cw, ch = 1500, 1000
    dens = ndimage.uniform_filter(((edge_steep if edge_steep.sum() > 2000 else edge) & inb).astype(np.float32), size=(ch, cw), mode="constant")
    crops = []
    thin = top.copy()
    if mode == "integer":
        thin[edge_level] = (0, 255, 255)
    thin[edge] = (255, 255, 0)
    thin[edge_steep] = (255, 60, 0)
    for i in range(a.crops):
        cy, cx = np.unravel_index(int(np.argmax(dens)), dens.shape)
        y0c = int(min(max(cy - ch // 2, 0), top.shape[0] - ch))
        x0c = int(min(max(cx - cw // 2, 0), top.shape[1] - cw))
        save_jpg(thin[y0c:y0c + ch, x0c:x0c + cw], os.path.join(rep, f"coast_overlay_crop{i + 1}.jpg"), quality=95)
        save_jpg(top[y0c:y0c + ch, x0c:x0c + cw], os.path.join(rep, f"crop{i + 1}.jpg"), quality=95)
        lon = float(tm.px_to_lon(X0 + x0c + cw / 2, zmax, TILE))
        lat = float(tm.py_to_lat(Y0 + y0c + ch / 2, zmax, TILE))
        crops.append([round(lon, 4), round(lat, 4)])
        dens[max(y0c - ch // 2, 0):y0c + ch + ch // 2, max(x0c - cw // 2, 0):x0c + cw + cw // 2] = -1
    print(f"  wrote overlay crops centred at {crops}")

    report["problems"] = problems
    with open(os.path.join(rep, "verify_report.json"), "w") as fjs:
        json.dump(report, fjs, indent=2)
    print(f"[{a.id}] {'OK' if not problems else str(len(problems)) + ' PROBLEM(S)'}; pictures and verify_report.json in {rep}")
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
