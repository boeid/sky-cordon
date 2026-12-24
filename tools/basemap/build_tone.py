#!/usr/bin/env python3
"""Build public/basemap/tone.png: where the streamed imagery needs repair, and with which colours.

The streamed pictures (EOX Sentinel-2 cloudless 2016) have two regional faults:

* Bright sand is over-exposed.  Red and green stand at the maximum, so deserts look
  glaring yellow, but blue still holds the detail.
* Along dusty coasts the sea is grey haze that ends, some 40 km out, at a hard edge.

src/terrain/regionTone.ts repairs both in the game.  What it needs to know about a region is
in this small map, made from two pictures of the whole world: the bundled map (NASA Blue
Marble, public/basemap/6) and level 5 of the service (1,792 tiles, about 20 MB, once).

The picture holds two maps of COLUMNS x ROWS cells, one above the other:

    upper half   red, green, blue   what over-exposed ground around here looks like in the
                                    bundled map (black far from any such ground)
    lower half   red                how much blue that same ground has in the service's pictures
                 green              how over-exposed the region is: 0 leave alone, 255 repair fully
                 blue               how far a pixel may be taken for haze: 0 on land, near the
                                    coast and along clear coasts, 255 on hazy open sea

Run it isolated from the current directory (it needs numpy, SciPy and Pillow):

    python3 -I tools/basemap/build_tone.py --cache DIR      # DIR keeps the downloaded tiles

It takes about a minute once the tiles are there.  The numbers for size and position must be
those of `TONE_MAP` in src/terrain/regionTone.ts.
"""

from __future__ import annotations

import argparse
import importlib.util
import sys
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter, gaussian_filter1d, maximum_filter

HERE = Path(__file__).resolve().parent
BASEMAP = HERE.parents[1] / "public" / "basemap"

HOST = "tiles.maps.eox.at"
PATH = "/wmts/1.0.0/s2cloudless/default/WGS84/{z}/{y}/{x}.jpg"

LEVEL = 5  # of the service: 64 x 32 tiles of 256 px
TILE = 256
COLUMNS_OF_TILES = 64
FIRST_ROW, LAST_ROW = 2, 30  # rows of tiles read: 78.75 N to 78.75 S
PIXEL = 180 / 2**LEVEL / TILE  # degrees
KM_PER_DEGREE = 111.2
BASE_ZOOM = 6  # of the bundled map: the same width in pixels
BASE_SIZE = 64 * TILE

CELL = 8  # pixels of level 5 to a cell of the result
SKIPPED_ROWS, ROWS = 21, 768  # of cells: the result reaches from 75 N to 60 S
GAMMA = 2.2
BASE_GAMMA = 1.2  # the bundled map is drawn about this much lighter
SAND_KM = 20  # over which distance the numbers of a desert are averaged
# West, east, south, north of regions left as they are. In the red centre of Australia only some pale
# dunes are over-exposed, and the bundled map shows them much duller than the service their surroundings.
LEFT_ALONE = [(112, 154, -39, -11)]


def smoothstep(edge0, edge1, value):
    t = np.clip((value - edge0) / (edge1 - edge0), 0, 1)
    return t * t * (3 - 2 * t)


def pool(values, size, how=np.mean):
    """One value for every square of `size` pixels."""
    rows, columns = values.shape[0] // size, values.shape[1] // size
    return how(how(values.reshape(rows, size, columns, size, *values.shape[2:]), axis=3), axis=1)


def latitudes(first_tile, count):
    return 90 - (np.arange(count * TILE) + first_tile * TILE + 0.5) * PIXEL


def base_rows(lats):
    """The bundled map at the service's pixels: the columns are the same, the rows are not (web mercator)."""
    strips = {}

    def row(index):
        index = min(max(index, 0), BASE_SIZE - 1)
        y = index // TILE
        if y not in strips:
            tiles = [Image.open(BASEMAP / str(BASE_ZOOM) / str(x) / f"{y}.jpg").convert("RGB") for x in range(64)]
            strips[y] = np.concatenate([np.asarray(tile) for tile in tiles], axis=1)
        return strips[y][index % TILE].astype(np.float32)

    s = np.sin(np.radians(lats))
    at = (0.5 - np.log((1 + s) / (1 - s)) / (4 * np.pi)) * BASE_SIZE - 0.5
    return np.stack([row(int(y)) * (1 - y % 1) + row(int(y) + 1) * (y % 1) for y in at])


def read_row(job):
    """What one row of the service's tiles tells, already averaged."""
    cache, y = job
    # By way of RGBA: tiles of one flat colour come as PNG pictures with a palette.
    tiles = [Image.open(cache / f"{LEVEL}_{x}_{y}.jpg").convert("RGBA").convert("RGB") for x in range(COLUMNS_OF_TILES)]
    seen = np.concatenate([np.asarray(tile) for tile in tiles], axis=1).astype(np.float32)
    base = base_rows(latitudes(y, 1))
    r, g, b = np.moveaxis(seen, -1, 0)
    base_r, base_g, base_b = np.moveaxis(base, -1, 0)

    # Over-exposed ground: red and green are at the maximum or near it, it is no shadow or water, and the
    # bundled map has the colour of sand there. Clouds, snow and the pale shores of dry lakes are as bright.
    burnt = (
        smoothstep(0.84 * 255, 0.95 * 255, r)
        * smoothstep(0.66 * 255, 0.84 * 255, g)
        * smoothstep(0.30 * 255, 0.45 * 255, b)
        * smoothstep(0, 12, base_r - base_g)
        * smoothstep(8, 20, base_g - base_b)
    )
    land = 1 - smoothstep(5.1, 25.5, b - r) * (1 - smoothstep(0.35 * 255, 0.6 * 255, r))
    colour = (base / 255) ** (GAMMA / BASE_GAMMA)  # as drawn, in amounts of light

    # Water in either map. Deep oceans are nearly black in the bundled one, but plain blue in the other.
    bright = 0.2126 * r + 0.7152 * g + 0.0722 * b
    blue_lead = b - np.maximum(r, g)
    sea = ((base_b > base_r + 28) & (base_b > base_g - 12) & (base_g > base_r + 4)) | ((blue_lead > 7) & (bright < 70))
    # Whatever is neither the open sea's plain blue nor dark blue water (`evenSea` in the game makes
    # those one colour), nor ground, clear shallows or cloud: the tests of `clearHaze` in regionTone.ts.
    haze = (
        (1 - smoothstep(70, 45, bright) * smoothstep(8, 18, blue_lead))
        * (1 - smoothstep(-6, -2, r - g))
        * (1 - smoothstep(26, 48, g - r))
        * (1 - smoothstep(9, 18, g - b))
        * (1 - smoothstep(110, 150, bright))
    )
    return (
        pool(colour * burnt[..., None], 4),
        pool(b / 255 * burnt, 4),
        pool(burnt, 4),
        pool(land, 4),
        pool((~sea).astype(np.float32), 2, np.max),
        pool(sea * haze, CELL),
    )


def blur(values, km, lats):
    """A blur over a distance on the ground: wider in degrees towards the poles."""
    cell = 4 * PIXEL * KM_PER_DEGREE
    out = gaussian_filter1d(values, km / cell, axis=0, mode="nearest")
    for row, lat in enumerate(lats):
        out[row] = gaussian_filter1d(out[row], min(km / cell / np.cos(np.radians(lat)), 200), axis=0, mode="wrap")
    return out


def deserts(colour, blue, burnt, land):
    """Colour and blue of the over-exposed ground around every place, and how much of the land it is."""
    lats = latitudes(FIRST_ROW, LAST_ROW - FIRST_ROW).reshape(-1, 4).mean(axis=1)
    numbers = np.concatenate([colour, blue[..., None]], axis=-1)
    out = np.zeros_like(numbers)
    left = np.ones_like(burnt)
    # Places with little such ground of their own take the numbers from further around.
    for wider in (1, 3, 9):
        amount = blur(burnt, SAND_KM * wider, lats)
        share = np.clip(amount / 0.05, 0, 1) * left
        out += blur(numbers, SAND_KM * wider, lats) / (amount[..., None] + 1e-6) * share[..., None]
        left -= share
    out += left[..., None] * numbers.sum(axis=(0, 1)) / burnt.sum()
    share = blur(burnt, SAND_KM, lats) / (blur(land, SAND_KM, lats) + 0.02)
    weight = blur(smoothstep(0.15, 0.55, share).astype(np.float32), SAND_KM, lats)
    return out[..., :3], out[..., 3], weight


def offshore_km(land):
    """Distance to the nearest land, for squares of 2 pixels, strip by strip: degrees of longitude shrink."""
    lats = latitudes(FIRST_ROW, LAST_ROW - FIRST_ROW).reshape(-1, 2).mean(axis=1)
    size = 2 * PIXEL * KM_PER_DEGREE
    strip, margin, side = 64, 32, 200
    out = np.empty_like(land)
    around = np.concatenate([land[:, -side:], land, land[:, :side]], axis=1)
    for top in range(0, land.shape[0], strip):
        first = max(top - margin, 0)
        squeeze = np.cos(np.radians(lats[top : top + strip].mean()))
        km = distance_transform_edt(around[first : top + strip + margin] < 0.5, sampling=(size, size * squeeze))
        out[top : top + strip] = km[top - first : top - first + strip, side:-side]
    return out


def hazy_sea(land, haze):
    """Open sea with haze nearby. The haze next to the coast stays: it hides no hard edge."""
    far_out = smoothstep(4, 20, pool(offshore_km(land), CELL // 2))
    return far_out * smoothstep(0.004, 0.03, gaussian_filter(haze * far_out, 3))


def download(cache):
    spec = importlib.util.spec_from_file_location("tilefetch", HERE / "tilefetch.py")
    tilefetch = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(tilefetch)
    names = [(x, y) for y in range(FIRST_ROW, LAST_ROW) for x in range(COLUMNS_OF_TILES)]
    missing = [(x, y) for x, y in names if not (cache / f"{LEVEL}_{x}_{y}.jpg").exists()]
    if not missing:
        return
    progress = tilefetch.Progress("level 5", len(missing))
    with tilefetch.Session(HOST) as session:

        def fetch(name):
            x, y = name
            reply = session.request("GET", PATH.format(z=LEVEL, x=x, y=y))
            if reply is None or not reply.headers.get("Content-Type", "").startswith("image/"):
                raise tilefetch.FetchError(f"no picture for tile {LEVEL}/{y}/{x}")
            tilefetch.atomic_write(cache / f"{LEVEL}_{x}_{y}.jpg", reply.body)
            return len(reply.body)

        tilefetch.run_parallel(fetch, missing, 6, lambda _, size: progress.step(size))


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache", type=Path, default=HERE / ".cache" / "s2cloudless", help="folder for the service's tiles")
    parser.add_argument("--out", type=Path, default=BASEMAP / "tone.png")
    parser.add_argument("--jobs", type=int, default=4)
    options = parser.parse_args()
    options.cache.mkdir(parents=True, exist_ok=True)
    download(options.cache)

    with Pool(options.jobs) as workers:
        rows = workers.map(read_row, [(options.cache, y) for y in range(FIRST_ROW, LAST_ROW)], chunksize=1)
    colour, blue, burnt, land, no_sea, haze = [np.concatenate(part).astype(np.float32) for part in zip(*rows)]

    ground, ground_blue, weight = [pool(part, CELL // 4) for part in deserts(colour, blue, burnt, land)]
    hazy = hazy_sea(no_sea, haze)

    lats = latitudes(FIRST_ROW, LAST_ROW - FIRST_ROW).reshape(-1, CELL).mean(axis=1)
    keep = slice(SKIPPED_ROWS, SKIPPED_ROWS + ROWS)
    lats, ground, ground_blue, weight, hazy = [part[keep] for part in (lats, ground, ground_blue, weight, hazy)]
    shown = np.clip(ground, 0, 1) ** (1 / GAMMA)
    # Snow and ice are over-exposed too, but white is their colour; and there are no deserts beyond 50 degrees.
    weight = weight * (1 - smoothstep(0.72, 0.86, shown[..., 2])) * (1 - smoothstep(48, 54, np.abs(lats)))[:, None]
    lons = (np.arange(weight.shape[1]) + 0.5) * CELL * PIXEL - 180
    for west, east, south, north in LEFT_ALONE:
        weight[np.ix_((lats > south) & (lats < north), (lons > west) & (lons < east))] = 0
    # No edge where the map ends.
    hazy = hazy * (1 - smoothstep(71, 74.5, lats))[:, None] * smoothstep(-59.5, -57, lats)[:, None]
    weight[weight < 0.012] = 0
    # Only where it is needed: the cells beside a repaired one count when a pixel lies between them.
    used = maximum_filter(weight, size=(5, 9), mode=("nearest", "wrap")) > 0

    upper = shown * used[..., None]
    lower = np.stack([np.clip(ground_blue, 0, 1) * used, weight, hazy], axis=-1)
    cells = np.round(np.clip(np.concatenate([upper, lower]), 0, 1) * 255).astype(np.uint8)
    options.out.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(cells).save(options.out, optimize=True)
    north = lats[0] + CELL * PIXEL / 2
    print(f"{options.out}: {cells.shape[1]} columns, {cells.shape[0] // 2} rows from {north} N, cell {CELL * PIXEL} degrees")
    print(f"{options.out.stat().st_size // 1024} kB; repaired: {np.mean(weight > 0):.1%}, haze cleared: {np.mean(hazy > 0):.1%}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
