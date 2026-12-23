#!/usr/bin/env python3
"""Build the compact global terrain set in public/terrain/{z}/{x}/{y}.png.

Output: 64x64 "terrarium" PNG tiles, web-mercator XYZ, zoom 0..M (default 5):

    height_m = R * 256 + G - 32768        (B is always 0, so heights are whole metres)

Heights are surface heights: land, the top of the ice on Greenland and
Antarctica, lake levels, and the sea floor (negative) under open water.  A
sample is the mean of its cell; tiles do not share edge samples.

Source: the Mapzen/Tilezen Terrain Tiles (256-px terrarium PNG) in the public
S3 bucket elevation-tiles-prod.  See docs/LICENSING.md for the credit
they require.

Run it isolated from the current directory (it needs numpy and Pillow):

    python3 -I tools/basemap/build_terrain.py                       # zoom 0..5, 12 MB budget
    python3 -I tools/basemap/build_terrain.py --max-zoom 6 --dry-run   # would zoom 6 fit?  writes nothing

Why two source zooms are blended
--------------------------------
Downsampling every source zoom into the output zoom of the same number does
not work, because the source zooms are cut from different datasets (each
source tile names its datasets in an x-amz-meta-x-imagery-sources header):

* zoom 0 and zoom 5 are ETOPO1 *bedrock* only.  It is smooth, free of spikes
  and has detailed bathymetry, but under the ice sheets it gives the rock, not
  the ice (the Greenland summit comes out near 250 m instead of 3,200 m, Vostok
  station near -100 m instead of 3,490 m), it has Lake Victoria at 398 m instead
  of 1,134 m and the floors of the Great Lakes instead of their surfaces.
* zoom 1..4 are GMTED2010 (30 arc-second mean) on land over an ETOPO1 ocean.
  They have the ice surface and the lake levels, but they sample the land
  sparsely, carry a few wild spikes (11,500 m on Baffin Island, -4,600 m in the
  Falkland Islands) and a blurred ocean floor.

Used zoom for zoom, the ice sheets would jump by up to 3 km between levels of
detail.  So one height field is built and every output zoom is a block average
of it:

1. Source zoom 4 is despiked: a sample is replaced by the median of its 5x5
   neighbourhood when it differs from that median by more than 500 m and its
   difference from ETOPO1 is just as unusual for the neighbourhood.
2. The field starts as ETOPO1 (source zoom 5, block-averaged) everywhere.
3. Where the despiked zoom 4 disagrees with it coherently - the median of the
   difference over 5x5 output-zoom-5 cells exceeds 50 m (fully from 150 m) - the
   zoom-4 value is used instead.  That selects the ice sheets and ice shelves,
   the lakes named above and a few Arctic islands where ETOPO1 is off by a
   kilometre.  Cells that are below sea level in both sources keep ETOPO1.

Known leftovers, all in Antarctica: source zoom 4 has no GMTED data in a box
of about 100 x 200 km at the base of the Antarctic Peninsula and in two spots
of about 40 km beside Berkner Island, so the rock or sea floor shows there.

Exit status: 0 on success, 1 on a failure, 2 when the result exceeds the budget
(nothing is written then).
"""

from __future__ import annotations

import argparse
import collections
import importlib.util
import io
import json
import os
import re
import sys
import time
from pathlib import Path

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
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
KEY = "/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
SOURCE_TILE = 256
TILE = 64  # output tile size
LAND_ZOOM = 4  # source zoom with GMTED2010 on land: ice surface and lake levels
BASE_ZOOM = 5  # source zoom that is ETOPO1 bedrock everywhere
FIELD = SOURCE_TILE << LAND_ZOOM  # 4096: width of the blended height field in cells
MAX_ZOOM_LIMIT = 6  # output zoom 6 is the blended field at full size
SPIKE_M = 500.0
BLEND_FROM_M = 50.0
BLEND_FULL_M = 150.0
MEDIAN_WINDOW = 5

_TILE_RE = re.compile(r"^(\d+)/(\d+)/(\d+)\.png$")


def decode_terrarium(data):
    """Heights in metres (float32, 256x256) of one source tile; raises ValueError if it is not one."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            if image.format != "PNG" or image.size != (SOURCE_TILE, SOURCE_TILE):
                raise ValueError(f"not a {SOURCE_TILE}x{SOURCE_TILE} PNG")
            rgb = np.asarray(image.convert("RGB"), dtype=np.float32)
    except ValueError:
        raise
    except Exception as exc:  # Pillow reports broken files with many exception types
        raise ValueError(f"does not decode ({type(exc).__name__}: {exc})") from None
    return rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768.0


def encode_terrarium(heights):
    """PNG bytes for whole-metre heights (int array): R, G = high and low byte of height + 32768, B = 0."""
    value = (heights + 32768).astype(np.uint16)
    rgb = np.zeros(heights.shape + (3,), dtype=np.uint8)
    rgb[..., 0] = value >> 8
    rgb[..., 1] = value & 0xFF
    buffer = io.BytesIO()
    Image.fromarray(rgb).save(buffer, "PNG", optimize=True)
    return buffer.getvalue()


def decode_output(data):
    """Whole-metre heights (int32) of one output tile."""
    with Image.open(io.BytesIO(data)) as image:
        rgb = np.asarray(image.convert("RGB"), dtype=np.int32)
    return rgb[..., 0] * 256 + rgb[..., 1] - 32768


def load_level(session, cache, z, jobs):
    """One source zoom as a single float32 height mosaic.

    Tiles come from `cache` when they are there and intact, and are downloaded
    (and stored there) otherwise.  Returns (heights, tiles downloaded, tiles taken
    from the cache, Counter of dataset name -> tiles that use it).
    """
    n = 1 << z
    heights = np.empty((n * SOURCE_TILE, n * SOURCE_TILE), dtype=np.float32)
    datasets = collections.Counter()
    counts = {"downloaded": 0, "cached": 0}
    missing = []
    todo = []

    def place(tile, tile_heights, sources):
        _, x, y = tile
        heights[y * SOURCE_TILE : (y + 1) * SOURCE_TILE, x * SOURCE_TILE : (x + 1) * SOURCE_TILE] = tile_heights
        for name in sorted({item.strip().split("/")[0] for item in sources.split(",") if item.strip()}):
            datasets[name] += 1

    for tile in [(z, x, y) for y in range(n) for x in range(n)]:
        path = cache / str(z) / str(tile[1]) / f"{tile[2]}.png"
        try:
            tile_heights = decode_terrarium(path.read_bytes())
        except (FileNotFoundError, ValueError):
            todo.append(tile)
            continue
        sidecar = Path(f"{path}.sources")
        place(tile, tile_heights, sidecar.read_text() if sidecar.is_file() else "")
        counts["cached"] += 1

    def fetch(tile):
        problem = "no attempt made"
        for _ in range(3):
            reply = session.request("GET", KEY.format(z=tile[0], x=tile[1], y=tile[2]))
            if reply is None:
                return None
            try:
                tile_heights = decode_terrarium(reply.body)
            except ValueError as exc:
                problem = str(exc)
                continue
            sources = reply.headers.get("x-amz-meta-x-imagery-sources", "")
            path = cache / str(tile[0]) / str(tile[1]) / f"{tile[2]}.png"
            tilefetch.atomic_write(f"{path}.sources", sources.encode("utf-8"))
            tilefetch.atomic_write(path, reply.body)
            return tile_heights, sources, len(reply.body)
        raise tilefetch.FetchError(f"source tile {tile[0]}/{tile[1]}/{tile[2]} {problem}")

    progress = tilefetch.Progress(f"downloading source zoom {z}", len(todo))

    def on_result(tile, result):
        if result is None:
            missing.append(tile)
            progress.step()
            return
        tile_heights, sources, size = result
        place(tile, tile_heights, sources)
        counts["downloaded"] += 1
        progress.step(size)

    tilefetch.run_parallel(fetch, todo, jobs, on_result)
    if missing:
        names = " ".join("{}/{}/{}".format(*tile) for tile in sorted(missing))
        raise tilefetch.FetchError(f"source tiles missing from the bucket: {names}")
    return heights, counts["downloaded"], counts["cached"], datasets


def block_mean(field, factor):
    """Mean over factor x factor blocks."""
    if factor == 1:
        return field
    rows, cols = field.shape
    blocks = field.reshape(rows // factor, factor, cols // factor, factor)
    return blocks.mean(axis=(1, 3), dtype=np.float64).astype(np.float32)


def median_filter(field, size):
    """Running median over size x size cells.  The map wraps in longitude and is clamped at the poles."""
    reach = size // 2
    padded = np.pad(np.pad(field, ((0, 0), (reach, reach)), mode="wrap"), ((reach, reach), (0, 0)), mode="edge")
    result = np.empty_like(field)
    step = 256  # rows per pass, to bound memory
    for top in range(0, field.shape[0], step):
        windows = sliding_window_view(padded[top : top + step + 2 * reach], (size, size))
        result[top : top + step] = np.median(windows.reshape(windows.shape[0], windows.shape[1], size * size), axis=2)
    return result


def blend(land, base):
    """The surface height field (FIELD x FIELD cells) from the two source zooms.

    `land` is source zoom LAND_ZOOM (GMTED2010 on land), `base` is source zoom
    BASE_ZOOM (ETOPO1 bedrock).  Returns (field, facts for the report).
    """
    base = block_mean(base, base.shape[0] // FIELD)
    highest_before = float(land.max())

    # 1. Despike the land source.
    difference = land - base
    land_median = median_filter(land, MEDIAN_WINDOW)
    spikes = (np.abs(land - land_median) > SPIKE_M) & (
        np.abs(difference - median_filter(difference, MEDIAN_WINDOW)) > SPIKE_M
    )
    land = np.where(spikes, land_median, land)

    # 2. How strongly the two sources disagree over a neighbourhood, judged at half
    #    the field size (the cells of output zoom 5) and spread back onto the field.
    coherent = median_filter(block_mean(land, 2) - block_mean(base, 2), MEDIAN_WINDOW)
    weight = np.clip((np.abs(coherent) - BLEND_FROM_M) / (BLEND_FULL_M - BLEND_FROM_M), 0.0, 1.0)
    weight = weight * weight * (3.0 - 2.0 * weight)
    weight = np.repeat(np.repeat(weight, 2, axis=0), 2, axis=1)
    weight[(land < 0) & (base < 0)] = 0.0  # open water: keep the sharper ETOPO1 sea floor

    # 3. ETOPO1 everywhere, the land source where they disagree coherently.
    field = base + weight * (land - base)
    facts = {
        "despiked": int(spikes.sum()),
        "highest_before": highest_before,
        "land_share": float((weight > 0.5).mean()),
    }
    return field.astype(np.float32), facts


def build_tiles(field, max_zoom):
    """{(z, x, y): (PNG bytes, whole-metre heights)} for zoom 0..max_zoom."""
    tiles = {}
    for z in range(max_zoom, -1, -1):
        level = np.rint(block_mean(field, field.shape[0] // (TILE << z))).astype(np.int32)
        level = np.clip(level, -32768, 32767)
        for y in range(1 << z):
            for x in range(1 << z):
                heights = level[y * TILE : (y + 1) * TILE, x * TILE : (x + 1) * TILE]
                tiles[(z, x, y)] = (encode_terrarium(heights), heights)
    return tiles


def stray_files(out, max_zoom):
    """Relative paths of files in `out` that are not part of a zoom 0..max_zoom tile set."""
    strays = []
    for folder, _, names in os.walk(out):
        for name in names:
            relative = (Path(folder) / name).relative_to(out).as_posix()
            match = _TILE_RE.match(relative)
            if match:
                z, x, y = (int(group) for group in match.groups())
                if z <= max_zoom and x < (1 << z) and y < (1 << z):
                    continue
            elif relative == "meta.json":
                continue
            strays.append(relative)
    return sorted(strays)


def megabytes(size):
    return f"{size / 1e6:.2f} MB ({size / 2**20:.2f} MiB)"


def main(argv=None):
    parser = argparse.ArgumentParser(description="Build the 64-px terrarium terrain tiles in public/terrain.")
    parser.add_argument("--out", type=Path, default=ROOT / "public" / "terrain", help="output directory")
    parser.add_argument("--max-zoom", type=int, default=5, help=f"top output zoom, 0..{MAX_ZOOM_LIMIT} (default 5)")
    parser.add_argument("--budget-mb", type=float, default=12.0, help="size budget in MB of 10^6 bytes")
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=HERE / ".cache" / "terrarium",
        help="where downloaded source tiles are kept, so they are never downloaded twice",
    )
    parser.add_argument("--jobs", type=int, default=tilefetch.MAX_CONNECTIONS, help="concurrent connections (at most 16)")
    parser.add_argument("--dry-run", action="store_true", help="build and measure, but write nothing to --out")
    parser.add_argument("--prune", action="store_true", help="delete tiles above the top zoom and leftover .part files")
    args = parser.parse_args(argv)
    if not 0 <= args.max_zoom <= MAX_ZOOM_LIMIT:
        parser.error(f"--max-zoom must be 0..{MAX_ZOOM_LIMIT}")

    out = args.out.resolve()
    cache = args.cache_dir.resolve()
    started = time.monotonic()
    try:
        with tilefetch.Session(HOST) as session:
            sources = {}
            for z in (LAND_ZOOM, BASE_ZOOM):
                heights, downloaded, cached, datasets = load_level(session, cache, z, args.jobs)
                sources[z] = heights
                names = ", ".join(f"{name} in {count}" for name, count in sorted(datasets.items())) or "not recorded"
                print(
                    f"source zoom {z}: {4**z:,} tiles ({downloaded:,} downloaded, {cached:,} from the cache); "
                    f"datasets: {names}"
                )
            print(f"{session.requests:,} requests, {session.retried} retries, {session.received:,} bytes received")
    except tilefetch.FetchError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    field, facts = blend(sources[LAND_ZOOM], sources[BASE_ZOOM])
    del sources
    print(
        f"blend: {facts['despiked']:,} of {FIELD * FIELD:,} zoom-{LAND_ZOOM} samples despiked "
        f"(highest sample before: {facts['highest_before']:,.0f} m); zoom-{LAND_ZOOM} land data used for "
        f"{facts['land_share'] * 100:.1f}% of the cells; field range {field.min():,.0f} .. {field.max():,.0f} m"
    )

    tiles = build_tiles(field, args.max_zoom)
    total = 0
    print("zoom   tiles        bytes   cumulative bytes   lowest m   highest m")
    for z in range(args.max_zoom + 1):
        level = [value for key, value in tiles.items() if key[0] == z]
        size = sum(len(data) for data, _ in level)
        total += size
        low = min(int(heights.min()) for _, heights in level)
        high = max(int(heights.max()) for _, heights in level)
        print(f"{z:4d} {len(level):7,d} {size:12,d} {total:18,d} {low:10,d} {high:11,d}")
    budget = int(args.budget_mb * 1e6)
    verdict = "within" if total <= budget else "OVER"
    print(f"total: {len(tiles):,} tiles, {total:,} bytes = {megabytes(total)} - {verdict} the {budget:,}-byte budget")
    if total > budget:
        print("over budget: nothing written; lower --max-zoom", file=sys.stderr)
        return 2
    if args.dry_run:
        print("dry run: nothing written")
        return 0

    written = unchanged = 0
    for (z, x, y), (data, _) in tiles.items():
        path = out / str(z) / str(x) / f"{y}.png"
        if path.is_file() and path.read_bytes() == data:
            unchanged += 1
            continue
        tilefetch.atomic_write(path, data)
        written += 1

    # Read everything back: what is on disk must decode to exactly the intended heights.
    wrong = []
    for (z, x, y), (_, heights) in tiles.items():
        on_disk = decode_output((out / str(z) / str(x) / f"{y}.png").read_bytes())
        if on_disk.shape != heights.shape or not np.array_equal(on_disk, heights):
            wrong.append(f"{z}/{x}/{y}")
    strays = stray_files(out, args.max_zoom)
    if args.prune and strays:
        for relative in strays:
            if _TILE_RE.match(relative) or relative.endswith(".part"):
                (out / relative).unlink()
        for folder, _, _ in os.walk(out, topdown=False):
            if folder != str(out) and not os.listdir(folder):
                os.rmdir(folder)
        strays = stray_files(out, args.max_zoom)
    for name in wrong:
        print(f"WRONG   {name}: does not read back as written")
    for relative in strays:
        print(f"STRAY   {relative}")
    if wrong:
        return 1

    meta = {
        "encoding": "terrarium",
        "tileSize": TILE,
        "minZoom": 0,
        "maxZoom": args.max_zoom,
        "urlTemplate": "terrain/{z}/{x}/{y}.png",
        "heightsIncludeBathymetry": True,
    }
    tilefetch.atomic_write(out / "meta.json", (json.dumps(meta, indent=2) + "\n").encode("utf-8"))
    print(
        f"wrote {written:,} tiles ({unchanged:,} already identical) and meta.json to {out}; "
        f"all {len(tiles):,} tiles read back correctly; {time.monotonic() - started:.1f} s"
    )
    return 1 if strays else 0


if __name__ == "__main__":
    sys.exit(main())
