"""Read windows of the ESA WorldCover 10 m 2021 v200 Sentinel-2 RGBNIR composites.

Source facts (read from the COG headers and tags of the product itself):
  * one Cloud-Optimized GeoTIFF per 1 x 1 degree cell, named after its
    south-west corner, in a folder named after the latitude, e.g.
    rgbnir/2021/N28/ESA_WorldCover_10m_2021_v200_N28W017_S2RGBNIR.tif
  * EPSG:4326, 12000 x 12000 pixels (0.3 arc-second), origin at the north-west
    corner of the cell, 1024-px blocks, DEFLATE, internal overviews 2/4/8/16
  * 4 bands, uint16: band 1 = B04 red, band 2 = B03 green, band 3 = B02 blue,
    band 4 = B08 near infrared; surface reflectance = DN * 0.0001; nodata = 0
  * cells that are entirely ocean do not exist, and within existing cells the
    open sea beyond a coastal buffer is nodata
  * licence CC BY 4.0, "(c) ESA WorldCover project 2021 / Contains modified
    Copernicus Sentinel data (2021) processed by ESA WorldCover consortium"

Everything here works on the *global* 0.3 arc-second pixel grid (or one of its
power-of-two decimations, which are exactly the COG overview grids), so windows
that span several cells are mosaicked without resampling.

The data is read with HTTP range requests through GDAL's /vsicurl/ and cached
as .npy blocks, so re-runs do not touch the network.
"""
from __future__ import annotations

import hashlib
import os
import re
import ssl
import sys
import time
import urllib.request

import numpy as np

BUCKET_URL = "https://esa-worldcover-s2.s3.eu-central-1.amazonaws.com"
PREFIX = "rgbnir/2021"
PX_PER_DEG = 12000            # full resolution, 0.3 arc-second
DECIMATIONS = (1, 2, 4, 8, 16)  # full resolution + the four internal overviews
BANDS = ("red", "green", "blue", "nir")
SCALE = 1.0e-4                # DN -> surface reflectance
NODATA = 0


def _ca_file() -> str | None:
    for var in ("CURL_CA_BUNDLE", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE"):
        p = os.environ.get(var)
        if p and os.path.isfile(p):
            return p
    return None


def configure_gdal_env() -> None:
    """Environment for efficient, proxy-friendly range reads. Call before the
    first rasterio.open()."""
    ca = _ca_file()
    if ca:
        os.environ.setdefault("CURL_CA_BUNDLE", ca)
    os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
    os.environ.setdefault("CPL_VSIL_CURL_ALLOWED_EXTENSIONS", ".tif")
    os.environ.setdefault("GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES")
    os.environ.setdefault("GDAL_HTTP_VERSION", "1.1")
    os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "5")
    os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "2")
    os.environ.setdefault("GDAL_HTTP_TIMEOUT", "120")
    os.environ.setdefault("VSI_CACHE", "TRUE")
    os.environ.setdefault("VSI_CACHE_SIZE", str(64 * 1024 * 1024))
    os.environ.setdefault("GDAL_CACHEMAX", "512")


def http_get(url: str, timeout: float = 120.0, retries: int = 4) -> bytes:
    """GET through the environment's HTTPS proxy, with retries."""
    ctx = ssl.create_default_context(cafile=_ca_file())
    last: Exception | None = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "theater-builder/1.0"})
            with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
                return r.read()
        except urllib.error.HTTPError as e:  # 403/404 are final
            if e.code in (403, 404):
                raise
            last = e
        except Exception as e:  # noqa: BLE001 - network errors are retried
            last = e
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET failed after {retries} tries: {url}: {last}")


def cell_name(lat_floor: int, lon_floor: int) -> str:
    ns = "N" if lat_floor >= 0 else "S"
    ew = "E" if lon_floor >= 0 else "W"
    return f"{ns}{abs(lat_floor):02d}{ew}{abs(lon_floor):03d}"


def cell_key(name: str) -> str:
    return f"{PREFIX}/{name[:3]}/ESA_WorldCover_10m_2021_v200_{name}_S2RGBNIR.tif"


def cell_url(name: str) -> str:
    return f"{BUCKET_URL}/{cell_key(name)}"


class Source:
    """Windowed reader with an on-disk cache."""

    def __init__(self, cache_dir: str, verbose: bool = True):
        self.cache_dir = cache_dir
        self.verbose = verbose
        os.makedirs(cache_dir, exist_ok=True)
        self._listing: dict[str, set[str]] = {}
        self._open: dict[tuple[str, int], object] = {}
        configure_gdal_env()

    # -- which cells exist -------------------------------------------------
    def _lat_listing(self, lat_folder: str) -> set[str]:
        if lat_folder in self._listing:
            return self._listing[lat_folder]
        cache = os.path.join(self.cache_dir, f"listing_{lat_folder}.txt")
        if os.path.isfile(cache):
            keys = set(open(cache).read().split())
        else:
            keys = set()
            token = None
            while True:
                url = f"{BUCKET_URL}/?list-type=2&prefix={PREFIX}/{lat_folder}/"
                if token:
                    url += "&continuation-token=" + urllib.request.quote(token, safe="")
                xml = http_get(url).decode("utf-8", "replace")
                keys.update(re.findall(r"<Key>([^<]+)</Key>", xml))
                m = re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", xml)
                if not m:
                    break
                token = m.group(1)
            with open(cache, "w") as f:
                f.write("\n".join(sorted(keys)))
        self._listing[lat_folder] = keys
        return keys

    def cell_exists(self, name: str) -> bool:
        return cell_key(name) in self._lat_listing(name[:3])

    # -- reading -------------------------------------------------------------
    def _dataset(self, name: str, decim: int):
        import rasterio

        key = (name, decim)
        if key not in self._open:
            kw = {}
            if decim > 1:
                kw["overview_level"] = DECIMATIONS.index(decim) - 1
            self._open[key] = rasterio.open("/vsicurl/" + cell_url(name), **kw)
        return self._open[key]

    def close(self) -> None:
        for ds in self._open.values():
            ds.close()
        self._open.clear()

    def read(self, west: float, south: float, east: float, north: float, decim: int = 1):
        """Return (data, x0, y0): uint16 array [4, H, W] covering at least the
        box, on the global grid decimated by `decim`. x0 / y0 are the global
        pixel indices of the array's first column / row, counted from
        longitude -180 (eastwards) and latitude +90 (southwards) in units of
        (decim * 0.3) arc-seconds. Missing cells and nodata are 0."""
        if decim not in DECIMATIONS:
            raise ValueError(f"decimation must be one of {DECIMATIONS}")
        ppd = PX_PER_DEG // decim
        x0 = int(np.floor((west + 180.0) * ppd + 1e-9))
        x1 = int(np.ceil((east + 180.0) * ppd - 1e-9))
        y0 = int(np.floor((90.0 - north) * ppd + 1e-9))
        y1 = int(np.ceil((90.0 - south) * ppd - 1e-9))
        return self.read_px(x0, y0, x1, y1, decim), x0, y0

    def read_px(self, x0: int, y0: int, x1: int, y1: int, decim: int = 1) -> np.ndarray:
        from rasterio.windows import Window

        ppd = PX_PER_DEG // decim
        tag = hashlib.sha1(f"{x0},{y0},{x1},{y1},{decim}".encode()).hexdigest()[:16]
        cache = os.path.join(self.cache_dir, f"win_d{decim}_{x0}_{y0}_{x1}_{y1}_{tag}.npy")
        if os.path.isfile(cache):
            return np.load(cache)
        out = np.zeros((4, y1 - y0, x1 - x0), dtype=np.uint16)
        for cy in range(y0 // ppd, (y1 - 1) // ppd + 1):
            for cx in range(x0 // ppd, (x1 - 1) // ppd + 1):
                lat_floor = 90 - (cy + 1)
                lon_floor = cx - 180
                name = cell_name(lat_floor, lon_floor)
                if not self.cell_exists(name):
                    if self.verbose:
                        print(f"  [source] {name}: no such cell (open sea), left as nodata", file=sys.stderr)
                    continue
                # intersection in global pixels
                gx0, gx1 = max(x0, cx * ppd), min(x1, (cx + 1) * ppd)
                gy0, gy1 = max(y0, cy * ppd), min(y1, (cy + 1) * ppd)
                win = Window(gx0 - cx * ppd, gy0 - cy * ppd, gx1 - gx0, gy1 - gy0)
                t = time.time()
                ds = self._dataset(name, decim)
                if ds.width != ppd or ds.height != ppd:
                    raise RuntimeError(f"{name}: unexpected size {ds.width}x{ds.height} at decimation {decim}")
                block = ds.read(window=win)
                out[:, gy0 - y0:gy1 - y0, gx0 - x0:gx1 - x0] = block
                if self.verbose:
                    print(f"  [source] {name} d{decim} window {int(win.width)}x{int(win.height)} "
                          f"read in {time.time() - t:.1f}s", file=sys.stderr)
        tmp = cache + ".tmp.npy"
        np.save(tmp, out)
        os.replace(tmp, cache)
        return out


def px_to_lonlat(x: np.ndarray | float, y: np.ndarray | float, decim: int = 1):
    """Global pixel *edge* coordinates -> lon, lat."""
    ppd = PX_PER_DEG // decim
    return np.asarray(x) / ppd - 180.0, 90.0 - np.asarray(y) / ppd
