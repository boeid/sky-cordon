#!/usr/bin/env python3
"""Cut a lon/lat box out of the shipped imagery tiles of a theater, at any of
its zoom levels, for looking at the result.

  python3 -I tools/theaters/crop_tiles.py --id tenerife --bbox W S E N --out /tmp/x.png [--zoom 13] [--scale 2]
  python3 -I tools/theaters/crop_tiles.py --id tenerife --center LON LAT --size 1500 1000 --out /tmp/x.png

--scale N enlarges the crop N times with nearest-neighbour sampling (pixel peeping).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys

import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import tilemath as tm  # noqa: E402

REPO = os.path.dirname(os.path.dirname(HERE))
TILE = 512


def load_window(root: str, z: int, px0: int, py0: int, px1: int, py1: int) -> np.ndarray:
    """Global pixel window [px0, px1) x [py0, py1) at zoom z from the tiles
    under root/img; missing tiles show up magenta."""
    out = np.zeros((py1 - py0, px1 - px0, 3), dtype=np.uint8)
    out[:] = (255, 0, 255)
    for ty in range(py0 // TILE, (py1 - 1) // TILE + 1):
        for tx in range(px0 // TILE, (px1 - 1) // TILE + 1):
            p = os.path.join(root, "img", str(z), str(tx), f"{ty}.jpg")
            if not os.path.isfile(p):
                continue
            t = np.asarray(Image.open(p).convert("RGB"))
            gx0, gy0 = tx * TILE, ty * TILE
            ax0, ay0 = max(px0, gx0), max(py0, gy0)
            ax1, ay1 = min(px1, gx0 + TILE), min(py1, gy0 + TILE)
            out[ay0 - py0:ay1 - py0, ax0 - px0:ax1 - px0] = t[ay0 - gy0:ay1 - gy0, ax0 - gx0:ax1 - gx0]
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--id", required=True)
    ap.add_argument("--out-root", default=os.path.join(REPO, "public", "theaters"))
    ap.add_argument("--bbox", nargs=4, type=float, metavar=("W", "S", "E", "N"))
    ap.add_argument("--center", nargs=2, type=float, metavar=("LON", "LAT"))
    ap.add_argument("--size", nargs=2, type=int, default=(1500, 1000), metavar=("W", "H"))
    ap.add_argument("--zoom", type=int)
    ap.add_argument("--scale", type=int, default=1)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    root = os.path.join(a.out_root, a.id)
    with open(os.path.join(root, "meta.json")) as f:
        meta = json.load(f)
    z = a.zoom if a.zoom is not None else meta["imagery"]["maxZoom"]
    if a.bbox:
        w, s, e, n = a.bbox
        px0 = int(math.floor(float(tm.lon_to_px(w, z, TILE))))
        px1 = int(math.ceil(float(tm.lon_to_px(e, z, TILE))))
        py0 = int(math.floor(float(tm.lat_to_py(n, z, TILE))))
        py1 = int(math.ceil(float(tm.lat_to_py(s, z, TILE))))
    elif a.center:
        cx = float(tm.lon_to_px(a.center[0], z, TILE))
        cy = float(tm.lat_to_py(a.center[1], z, TILE))
        px0, py0 = int(round(cx - a.size[0] / 2)), int(round(cy - a.size[1] / 2))
        px1, py1 = px0 + a.size[0], py0 + a.size[1]
    else:
        raise SystemExit("give --bbox or --center")
    img = Image.fromarray(load_window(root, z, px0, py0, px1, py1))
    if a.scale > 1:
        img = img.resize((img.size[0] * a.scale, img.size[1] * a.scale), Image.Resampling.NEAREST)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    img.save(a.out, quality=95)
    print(f"wrote {a.out}: {img.size[0]}x{img.size[1]} px, zoom {z}, global px x {px0}..{px1} y {py0}..{py1}")


if __name__ == "__main__":
    main()
