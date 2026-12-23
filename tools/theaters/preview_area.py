#!/usr/bin/env python3
"""Cheap preview of a candidate area straight from the COG overviews.

  python3 -I tools/theaters/preview_area.py --bbox W S E N --out /tmp/x.jpg \
      [--decim 16] [--nodata-magenta] [--raw-sea] [--look '{"gamma": 1.9}']

Writes a plate-carree (not reprojected) picture with the same colour pipeline
as the real build and prints a few statistics (share of nodata, band
percentiles). Use --decim 16 or 8 to judge a whole candidate area, --decim 1
on a small box to inspect it at full resolution.

  --nodata-magenta  paint pixels that have no source data magenta instead of
                    filling them (shows how far the product covers the sea)
  --raw-sea         switch the sea treatment off (shows the measured water)
"""
from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import color  # noqa: E402
import pipeline  # noqa: E402
import wcsource  # noqa: E402

DEFAULT_CACHE = os.environ.get("THEATER_CACHE_DIR", "/tmp/sky-cordon-theater-cache")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--bbox", nargs=4, type=float, required=True, metavar=("W", "S", "E", "N"))
    ap.add_argument("--decim", type=int, default=16, choices=wcsource.DECIMATIONS)
    ap.add_argument("--out", required=True)
    ap.add_argument("--nodata-magenta", action="store_true")
    ap.add_argument("--raw-sea", action="store_true")
    ap.add_argument("--look", default="{}", help="JSON object of color.Look overrides")
    ap.add_argument("--sea", default="{}", help="JSON object of color.SeaParams overrides")
    ap.add_argument("--cache-dir", default=DEFAULT_CACHE)
    ap.add_argument("--quality", type=int, default=92)
    a = ap.parse_args()

    look = color.with_overrides(color.DEFAULT_LOOK, **json.loads(a.look))
    sea = color.with_overrides(color.DEFAULT_SEA, **json.loads(a.sea))
    src = wcsource.Source(a.cache_dir)
    w, s, e, n = a.bbox
    dn, _, _ = src.read(w, s, e, n, a.decim)
    valid = color.valid_mask(dn)
    print(f"window {dn.shape[2]}x{dn.shape[1]} px at decimation {a.decim}; nodata share {1 - valid.mean():.4f}")
    if valid.any():
        for i, name in enumerate(wcsource.BANDS):
            v = dn[i][valid]
            pcs = np.percentile(v, [1, 5, 25, 50, 75, 95, 99, 99.9])
            print(f"  {name:5s} DN percentiles 1/5/25/50/75/95/99/99.9: " + " ".join(f"{p:6.0f}" for p in pcs)
                  + f"  max {v.max()}")
    model = pipeline.build_sea_model(src, a.bbox, a.bbox, sea)
    rgb, valid = pipeline.render_plate(src, model, a.bbox, a.decim, look, sea, treat=not a.raw_sea)
    src.close()
    if a.nodata_magenta:
        rgb[~valid] = (255, 0, 255)
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    Image.fromarray(rgb).save(a.out, quality=a.quality)
    print("wrote", a.out)


if __name__ == "__main__":
    main()
