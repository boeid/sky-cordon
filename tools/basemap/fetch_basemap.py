#!/usr/bin/env python3
"""Mirror the NASA Blue Marble base layer into public/basemap/{z}/{x}/{y}.jpg.

Source: 256-px JPEG web-mercator XYZ tiles in the public S3 bucket
com.modestmaps.bluemarble, named {z}-r{y}-c{x}.jpg (r = row = y, counted from
the north; c = column = x), zoom 0..9.

Run it isolated from the current directory (it needs numpy and Pillow):

    python3 -I tools/basemap/fetch_basemap.py                # top zoom chosen by the size budget
    python3 -I tools/basemap/fetch_basemap.py --max-zoom 5   # fixed top zoom
    python3 -I tools/basemap/fetch_basemap.py --measure 7    # exact size of one level, nothing written

What a normal run does:

1. Chooses the top zoom N: the largest N for which zoom 0..N together stay
   within --budget-mb.  Sizes are measured, not estimated: the size of a tile
   already on disk is read from disk, every other tile is asked for with a HEAD
   request (its exact Content-Length).  Measuring a level stops as soon as the
   budget is exceeded.
2. Downloads the tiles of zoom 0..N that are not on disk yet (so an interrupted
   run resumes, and an intact tile is never downloaded twice).  Every body is
   checked against the bucket's MD5 ETag and must decode as a 256x256 JPEG
   before it is stored; a tile that is damaged on disk is fetched again.
   A tile that the bucket does not have is rebuilt from its four children one
   zoom further in (2x2 box average, saved like the source: JPEG quality 75,
   4:2:0).  In December 2026 the bucket lacked exactly two tiles of zoom 0..7,
   6-r5-c8 and 6-r31-c8, both open ocean.
3. Decodes every tile of the mirror again from disk and lists exactly which
   tiles are missing or corrupt, and any file that does not belong there.
4. Writes meta.json and poles.json (fill colours for the two polar caps that
   web mercator leaves open beyond latitude +/-85.05 degrees).

Exit status: 0 when the mirror is complete and clean, 1 otherwise.
"""

from __future__ import annotations

import argparse
import importlib.util
import io
import json
import os
import re
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def _load(name):
    """Import a sibling module by path (the script directory is not importable under -I)."""
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


tilefetch = _load("tilefetch")

HOST = "s3.amazonaws.com"
KEY = "/com.modestmaps.bluemarble/{z}-r{y}-c{x}.jpg"
SOURCE_URL = "https://s3.amazonaws.com/com.modestmaps.bluemarble/"
SOURCE_MAX_ZOOM = 9  # zoom 10 does not exist in the bucket
TILE_SIZE = 256
MERCATOR_MAX_LATITUDE = 85.0511287798066
ATTRIBUTION = "NASA Earth Observatory - Blue Marble: Next Generation"
POLE_SAMPLE_ROWS = 4  # pixel rows next to the mercator limit that the cap colours are taken from
MAX_BAD_DOWNLOADS = 3  # times one tile is fetched again when its body does not decode
REBUILT_JPEG = {"quality": 75, "subsampling": "4:2:0", "optimize": True}  # what the source tiles use

_TILE_RE = re.compile(r"^(\d+)/(\d+)/(\d+)\.jpg$")


def tiles_of(z):
    n = 1 << z
    return [(z, x, y) for y in range(n) for x in range(n)]


def tile_file(out, tile):
    z, x, y = tile
    return out / str(z) / str(x) / f"{y}.jpg"


def tile_name(tile):
    return "{}/{}/{}".format(*tile)


def jpeg_problem(data):
    """None when `data` is a complete 256x256 JPEG, otherwise a description of what is wrong."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            if image.format != "JPEG":
                return f"not a JPEG ({image.format})"
            if image.size != (TILE_SIZE, TILE_SIZE):
                return f"unexpected size {image.size[0]}x{image.size[1]}"
            image.load()
    except Exception as exc:  # Pillow reports broken files with many exception types
        return f"does not decode ({type(exc).__name__}: {exc})"
    return None


def rebuild_from_children(session, tile):
    """JPEG bytes for a tile the bucket lacks, averaged from its four children; None if that fails."""
    z, x, y = tile
    if z >= SOURCE_MAX_ZOOM:
        return None
    canvas = Image.new("RGB", (2 * TILE_SIZE, 2 * TILE_SIZE))
    for dy in (0, 1):
        for dx in (0, 1):
            reply = session.request("GET", KEY.format(z=z + 1, x=2 * x + dx, y=2 * y + dy))
            if reply is None or jpeg_problem(reply.body) is not None:
                return None
            with Image.open(io.BytesIO(reply.body)) as child:
                canvas.paste(child.convert("RGB"), (dx * TILE_SIZE, dy * TILE_SIZE))
    buffer = io.BytesIO()
    canvas.resize((TILE_SIZE, TILE_SIZE), Image.Resampling.BOX).save(buffer, "JPEG", **REBUILT_JPEG)
    return buffer.getvalue()


def measure_level(session, out, z, jobs, stop_above=None):
    """Size in bytes of level z, without downloading anything.

    Tiles already on disk are sized from disk, the others with a HEAD request.
    Returns (bytes, tiles measured, missing tiles).  With `stop_above`, measuring
    stops once the running total exceeds it, and fewer than 4**z tiles are measured.
    """
    state = {"bytes": 0, "count": 0, "missing": []}
    remote = []
    for tile in tiles_of(z):
        try:
            state["bytes"] += tile_file(out, tile).stat().st_size
            state["count"] += 1
        except FileNotFoundError:
            remote.append(tile)
    if stop_above is not None and state["bytes"] > stop_above:
        return state["bytes"], state["count"], state["missing"]

    def head(tile):
        reply = session.request("HEAD", KEY.format(z=tile[0], x=tile[1], y=tile[2]))
        if reply is None:
            return None
        if reply.content_length is None:
            raise tilefetch.FetchError(f"no Content-Length for tile {tile_name(tile)}")
        return reply.content_length

    progress = tilefetch.Progress(f"measuring zoom {z}", len(remote))

    def on_result(tile, size):
        if size is None:
            state["missing"].append(tile)
        else:
            state["bytes"] += size
            state["count"] += 1
        progress.step(size or 0)
        return stop_above is not None and state["bytes"] > stop_above

    tilefetch.run_parallel(head, remote, jobs, on_result)
    return state["bytes"], state["count"], sorted(state["missing"])


def choose_max_zoom(session, out, budget, jobs):
    """The largest N for which zoom 0..N stays within `budget` bytes, or -1 when not even zoom 0 fits."""
    total = 0
    chosen = -1
    for z in range(SOURCE_MAX_ZOOM + 1):
        size, measured, missing = measure_level(session, out, z, jobs, stop_above=budget - total)
        if total + size > budget:
            print(
                f"zoom {z}: does not fit - zoom 0..{z - 1} is {total:,} bytes and {measured:,} of "
                f"{4**z:,} zoom-{z} tiles already add {size:,} bytes (budget {budget:,})"
            )
            break
        total += size
        chosen = z
        note = f", {len(missing)} missing at the source" if missing else ""
        print(f"zoom {z}: {4**z:,} tiles, {size:,} bytes, cumulative {total:,} bytes - fits{note}")
    return chosen


def mirror_level(session, out, z, jobs):
    """Download the tiles of level z that are not on disk yet.

    Returns {"fetched": n, "kept": n, "bytes": downloaded bytes, "rebuilt": [...], "missing": [...],
    "corrupt": [(tile, why)]}; "rebuilt" are tiles the bucket lacks that were made from their children.
    """
    result = {"fetched": 0, "kept": 0, "bytes": 0, "rebuilt": [], "missing": [], "corrupt": []}
    todo = []
    for tile in tiles_of(z):
        try:
            intact = jpeg_problem(tile_file(out, tile).read_bytes()) is None
        except FileNotFoundError:
            intact = False
        if intact:
            result["kept"] += 1
        else:
            todo.append(tile)  # absent, or damaged on disk: fetch it (again)

    def fetch(tile):
        problem = None
        for _ in range(MAX_BAD_DOWNLOADS):
            reply = session.request("GET", KEY.format(z=tile[0], x=tile[1], y=tile[2]))
            if reply is None:
                rebuilt = rebuild_from_children(session, tile)
                if rebuilt is None:
                    return "missing", None
                tilefetch.atomic_write(tile_file(out, tile), rebuilt)
                return "rebuilt", len(rebuilt)
            problem = jpeg_problem(reply.body)
            if problem is None:
                tilefetch.atomic_write(tile_file(out, tile), reply.body)
                return "fetched", len(reply.body)
        return "corrupt", problem

    progress = tilefetch.Progress(f"downloading zoom {z}", len(todo))

    def on_result(tile, outcome):
        kind, detail = outcome
        if kind == "fetched":
            result["fetched"] += 1
            result["bytes"] += detail
        elif kind == "rebuilt":
            result["rebuilt"].append(tile)
        elif kind == "missing":
            result["missing"].append(tile)
        else:
            result["corrupt"].append((tile, detail))
        progress.step(detail if kind in ("fetched", "rebuilt") else 0)

    tilefetch.run_parallel(fetch, todo, jobs, on_result)
    return result


def verify(out, max_zoom):
    """Decode every expected tile from disk.

    Returns (per-zoom [(z, tiles, bytes)], missing tiles, [(tile, why)] corrupt tiles,
    relative paths of files that do not belong in the mirror).
    """
    levels, missing, corrupt = [], [], []
    for z in range(max_zoom + 1):
        count = size = 0
        for tile in tiles_of(z):
            try:
                data = tile_file(out, tile).read_bytes()
            except FileNotFoundError:
                missing.append(tile)
                continue
            problem = jpeg_problem(data)
            if problem is not None:
                corrupt.append((tile, problem))
                continue
            count += 1
            size += len(data)
        levels.append((z, count, size))

    strays = []
    for folder, _, names in os.walk(out):
        for name in names:
            relative = (Path(folder) / name).relative_to(out).as_posix()
            match = _TILE_RE.match(relative)
            if match:
                z, x, y = (int(group) for group in match.groups())
                if z <= max_zoom and x < (1 << z) and y < (1 << z):
                    continue
            elif relative in ("meta.json", "poles.json"):
                continue
            strays.append(relative)
    return levels, missing, corrupt, sorted(strays)


def polar_colours(out, z):
    """Fill colours for the polar caps, from the pixel rows next to the mercator limit at zoom z.

    Returns {"north": stats, "south": stats}; the suggested colour is the per-channel
    median of the sampled rows (robust against a few odd pixels), and the mean and
    spread are kept so a reader can judge how uniform the edge really is.
    """
    n = 1 << z
    samples = {"north": [], "south": []}
    for x in range(n):
        with Image.open(tile_file(out, (z, x, 0))) as image:
            samples["north"].append(np.asarray(image.convert("RGB"))[:POLE_SAMPLE_ROWS])
        with Image.open(tile_file(out, (z, x, n - 1))) as image:
            samples["south"].append(np.asarray(image.convert("RGB"))[-POLE_SAMPLE_ROWS:])
    result = {}
    for cap, rows in samples.items():
        pixels = np.concatenate(rows, axis=1).reshape(-1, 3).astype(np.float64)
        median = [int(round(v)) for v in np.median(pixels, axis=0)]
        result[cap] = {
            "rgb": median,
            "hex": "#{:02x}{:02x}{:02x}".format(*median),
            "meanRgb": [round(float(v), 1) for v in pixels.mean(axis=0)],
            "stdDevRgb": [round(float(v), 1) for v in pixels.std(axis=0)],
        }
    return result


def write_json(path, value):
    tilefetch.atomic_write(path, (json.dumps(value, indent=2) + "\n").encode("utf-8"))


def megabytes(size):
    return f"{size / 1e6:.2f} MB ({size / 2**20:.2f} MiB)"


def main(argv=None):
    parser = argparse.ArgumentParser(description="Mirror the Blue Marble XYZ tiles into public/basemap.")
    parser.add_argument("--out", type=Path, default=ROOT / "public" / "basemap", help="output directory")
    parser.add_argument("--max-zoom", default="auto", help="top zoom to mirror, or 'auto' to choose it by --budget-mb")
    parser.add_argument("--budget-mb", type=float, default=45.0, help="size budget for 'auto', in MB of 10^6 bytes")
    parser.add_argument("--jobs", type=int, default=tilefetch.MAX_CONNECTIONS, help="concurrent connections (at most 16)")
    parser.add_argument("--measure", type=int, metavar="Z", help="only report the exact size of zoom level Z")
    parser.add_argument("--prune", action="store_true", help="delete tiles above the top zoom and leftover .part files")
    args = parser.parse_args(argv)

    out = args.out.resolve()
    started = time.monotonic()
    with tilefetch.Session(HOST) as session:
        if args.measure is not None:
            if not 0 <= args.measure <= SOURCE_MAX_ZOOM:
                parser.error(f"--measure must be 0..{SOURCE_MAX_ZOOM}")
            size, measured, missing = measure_level(session, out, args.measure, args.jobs)
            print(f"zoom {args.measure}: {measured:,} tiles, {size:,} bytes = {megabytes(size)}")
            if missing:
                print(f"  missing at the source: {' '.join(tile_name(t) for t in missing)}")
            print(f"  {session.requests:,} requests, {session.retried} retries")
            return 0

        if args.max_zoom == "auto":
            budget = int(args.budget_mb * 1e6)
            max_zoom = choose_max_zoom(session, out, budget, args.jobs)
            if max_zoom < 0:
                print("not even zoom 0 fits the budget", file=sys.stderr)
                return 1
            print(f"top zoom chosen by the {budget:,}-byte budget: {max_zoom}")
        else:
            try:
                max_zoom = int(args.max_zoom)
            except ValueError:
                parser.error("--max-zoom must be an integer or 'auto'")
            if not 0 <= max_zoom <= SOURCE_MAX_ZOOM:
                parser.error(f"--max-zoom must be 0..{SOURCE_MAX_ZOOM}")

        fetched = kept = downloaded = 0
        rebuilt = []
        for z in range(max_zoom + 1):
            result = mirror_level(session, out, z, args.jobs)
            fetched += result["fetched"]
            kept += result["kept"]
            downloaded += result["bytes"]
            rebuilt += result["rebuilt"]
        for tile in sorted(rebuilt):
            print(f"REBUILT {tile_name(tile)}: not in the bucket, averaged from its four zoom-{tile[0] + 1} children")
        print(
            f"downloaded {fetched:,} tiles ({downloaded:,} bytes), kept {kept:,} already on disk; "
            f"{session.requests:,} requests, {session.retried} retries, {time.monotonic() - started:.1f} s"
        )

    levels, missing, corrupt, strays = verify(out, max_zoom)
    if args.prune and strays:
        for relative in strays:
            if _TILE_RE.match(relative) or relative.endswith(".part"):
                (out / relative).unlink()
        for folder, _, _ in os.walk(out, topdown=False):
            if folder != str(out) and not os.listdir(folder):
                os.rmdir(folder)
        levels, missing, corrupt, strays = verify(out, max_zoom)

    total_tiles = total_bytes = 0
    print("zoom   tiles        bytes   cumulative bytes")
    for z, count, size in levels:
        total_tiles += count
        total_bytes += size
        print(f"{z:4d} {count:7,d} {size:12,d} {total_bytes:18,d}")
    expected = sum(4**z for z in range(max_zoom + 1))
    print(f"total: {total_tiles:,} of {expected:,} tiles, {total_bytes:,} bytes = {megabytes(total_bytes)}")
    for tile in missing:
        print(f"MISSING {tile_name(tile)}")
    for tile, why in corrupt:
        print(f"CORRUPT {tile_name(tile)}: {why}")
    for relative in strays:
        print(f"STRAY   {relative}")

    clean = not missing and not corrupt
    if clean:
        write_json(
            out / "meta.json",
            {
                "scheme": "xyz",
                "projection": "webmercator",
                "tileSize": TILE_SIZE,
                "minZoom": 0,
                "maxZoom": max_zoom,
                "urlTemplate": "basemap/{z}/{x}/{y}.jpg",
                "attribution": ATTRIBUTION,
                "source": SOURCE_URL,
            },
        )
        caps = polar_colours(out, max_zoom)
        write_json(
            out / "poles.json",
            {
                "latitudeLimitDeg": MERCATOR_MAX_LATITUDE,
                "north": caps["north"],
                "south": caps["south"],
                "sampledFrom": (
                    f"the {POLE_SAMPLE_ROWS} pixel rows next to the mercator limit in the top and "
                    f"bottom tile rows of zoom {max_zoom}; rgb is the per-channel median"
                ),
            },
        )
        print(f"wrote {out / 'meta.json'} and {out / 'poles.json'}")
        print(f"polar caps: north {caps['north']['hex']}, south {caps['south']['hex']}")
    else:
        print("the mirror is incomplete: meta.json and poles.json were not written", file=sys.stderr)
    return 0 if clean and not strays else 1


if __name__ == "__main__":
    sys.exit(main())
