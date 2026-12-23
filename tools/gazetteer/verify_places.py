#!/usr/bin/env python3
"""Independent checks of public/data/places.json and places.meta.json.

This script reads only the two written files.  It does not import
build_places.py and does not need the Natural Earth source or the network, so
it tests what the app will actually load.

    python3 -I tools/gazetteer/verify_places.py [--dir DIR] [--quiet]

Exit status 0 when every check passes, 1 otherwise.

What is checked
    * the file is UTF-8 without a BOM, strict JSON, minified, at most 600 KB
    * every row is [str, str, str, number, number, int, int]
    * no empty names, no stray whitespace, no invisible characters
    * asciiName is printable ASCII and equals name when name is ASCII already
    * coordinates are finite, in range, rounded to 4 decimals
    * rows are sorted by population, largest first
    * the meta file agrees with the data (count, field order, size, hash) and
      carries the source URL, the Natural Earth version and commit, the credit
    * the ASCII folding rule published in the meta file reproduces the search
      key of every row
    * no row carries anything beyond the seven agreed fields
    * well-known cities sit where they should: the reference coordinates below
      were written down independently of Natural Earth
    * diacritics survive next to their ASCII search keys
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
import unicodedata
from pathlib import Path

EXPECTED_FIELDS = ["name", "asciiName", "regionName", "lat", "lon", "population", "rank"]
EXPECTED_CREDIT = "Made with Natural Earth"
MAX_BYTES = 600_000
MIN_COUNT = 7000

# (name, regionName, latitude, longitude) of city centres, from general
# reference knowledge, NOT taken from Natural Earth.  They cover all four
# hemispheres, both sides of the antimeridian, the equator, the prime
# meridian and both polar regions, so a swapped or sign-flipped coordinate
# cannot pass.
REFERENCE_CITIES = [
    ("Tokyo", "Japan", 35.6895, 139.6917),
    ("Nairobi", "Kenya", -1.2864, 36.8172),
    ("Reykjavík", "Iceland", 64.1466, -21.9426),
    ("Wellington", "New Zealand", -41.2866, 174.7756),
    ("São Paulo", "Brazil", -23.5505, -46.6333),
    ("Zürich", "Switzerland", 47.3769, 8.5417),
    ("London", "United Kingdom", 51.5074, -0.1278),
    ("Paris", "France", 48.8566, 2.3522),
    ("Berlin", "Germany", 52.5200, 13.4050),
    ("Madrid", "Spain", 40.4168, -3.7038),
    ("Rome", "Italy", 41.9028, 12.4964),
    ("Moscow", "Russia", 55.7558, 37.6173),
    ("Istanbul", "Turkey", 41.0082, 28.9784),
    ("Cairo", "Egypt", 30.0444, 31.2357),
    ("Lagos", "Nigeria", 6.4541, 3.3947),
    ("Accra", "Ghana", 5.6037, -0.1870),
    ("Dakar", "Senegal", 14.6928, -17.4467),
    ("Kampala", "Uganda", 0.3476, 32.5825),
    ("Addis Ababa", "Ethiopia", 9.0300, 38.7400),
    ("Johannesburg", "South Africa", -26.2041, 28.0473),
    ("Cape Town", "South Africa", -33.9249, 18.4241),
    ("Tehran", "Iran", 35.6892, 51.3890),
    ("Riyadh", "Saudi Arabia", 24.7136, 46.6753),
    ("Dubai", "United Arab Emirates", 25.2048, 55.2708),
    ("Mumbai", "India", 19.0760, 72.8777),
    ("Delhi", "India", 28.6600, 77.2300),
    ("Dhaka", "Bangladesh", 23.8103, 90.4125),
    ("Bangkok", "Thailand", 13.7563, 100.5018),
    ("Singapore", "Singapore", 1.2900, 103.8500),
    ("Jakarta", "Indonesia", -6.2088, 106.8456),
    ("Beijing", "China", 39.9042, 116.4074),
    ("Shanghai", "China", 31.2304, 121.4737),
    ("Hong Kong", "Hong Kong S.A.R.", 22.3193, 114.1694),
    ("Seoul", "South Korea", 37.5665, 126.9780),
    ("Sydney", "Australia", -33.8688, 151.2093),
    ("Melbourne", "Australia", -37.8136, 144.9631),
    ("Perth", "Australia", -31.9523, 115.8613),
    ("Canberra", "Australia", -35.2809, 149.1300),
    ("Auckland", "New Zealand", -36.8485, 174.7633),
    ("Suva", "Fiji", -18.1416, 178.4419),
    ("Apia", "Samoa", -13.8333, -171.7667),
    ("Nuku'alofa", "Tonga", -21.1393, -175.2049),
    ("Honolulu", "United States of America", 21.3069, -157.8583),
    ("Anchorage", "United States of America", 61.2181, -149.9003),
    ("Vancouver", "Canada", 49.2827, -123.1207),
    ("Los Angeles", "United States of America", 34.0522, -118.2437),
    ("Mexico City", "Mexico", 19.4326, -99.1332),
    ("New York", "United States of America", 40.7128, -74.0060),
    ("Washington, D.C.", "United States of America", 38.9072, -77.0369),
    ("Toronto", "Canada", 43.6532, -79.3832),
    ("Havana", "Cuba", 23.1136, -82.3666),
    ("Bogota", "Colombia", 4.7110, -74.0721),
    ("Quito", "Ecuador", -0.1807, -78.4678),
    ("Lima", "Peru", -12.0464, -77.0428),
    ("Santiago", "Chile", -33.4489, -70.6693),
    ("Buenos Aires", "Argentina", -34.6037, -58.3816),
    ("Ushuaia", "Argentina", -54.8019, -68.3030),
    ("Nuuk", "Greenland", 64.1814, -51.6941),
    ("Longyearbyen", "Svalbard and Jan Mayen Islands", 78.2232, 15.6267),
    ("Alert", "Canada", 82.5018, -62.3481),
    ("McMurdo Station", "Antarctica", -77.8460, 166.6680),
    # Records whose upstream name is corrected by the build, and the places
    # they used to be confused with:
    ("Astana", "Kazakhstan", 51.1694, 71.4491),
    ("Maradi", "Niger", 13.5000, 7.1017),
    ("Niamey", "Niger", 13.5116, 2.1254),
    ("Mazatlán", "Mexico", 23.2494, -106.4111),
    ("Mazatán", "Mexico", 29.0170, -110.1330),
    ("Shenyang", "China", 41.8057, 123.4315),
    ("Tianmen", "China", 30.6634, 113.1660),
    ("Jingmen", "China", 31.0354, 112.1994),
    ("Mudanjiang", "China", 44.5514, 129.6329),
    ("Zhaotong", "China", 27.3382, 103.7170),
]
REFERENCE_TOLERANCE_KM = 15.0

# (name, asciiName) pairs that must be present: diacritics kept in the display
# name, plain ASCII in the search key.  The list exercises every kind of fold:
# combining accents, letters with no Unicode decomposition (ß ø æ ð đ ł ı),
# and typographic punctuation.
DIACRITIC_EXAMPLES = [
    ("São Paulo", "Sao Paulo"),
    ("Zürich", "Zurich"),
    ("Reykjavík", "Reykjavik"),
    ("Montréal", "Montreal"),
    ("Kraków", "Krakow"),
    ("Łódź", "Lodz"),
    ("Chișinău", "Chisinau"),
    ("İzmir", "Izmir"),
    ("Diyarbakır", "Diyarbakir"),
    ("København", "Kobenhavn"),
    ("Gießen", "Giessen"),
    ("Bærum", "Baerum"),
    ("Egilsstaðir", "Egilsstadir"),
    ("Đồng Hới", "Dong Hoi"),
    ("Tromsø", "Tromso"),
    ("Utqiaġvik", "Utqiagvik"),
    ("Amundsen–Scott South Pole Station", "Amundsen-Scott South Pole Station"),
]

FORBIDDEN_CATEGORIES = {"Cc", "Cf", "Cs", "Co", "Cn", "Zl", "Zp"}


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radius = 6371.0088
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    a = (
        math.sin((phi2 - phi1) / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * radius * math.asin(min(1.0, math.sqrt(a)))


class Report:
    def __init__(self, quiet: bool) -> None:
        self.quiet = quiet
        self.failures: list[str] = []
        self.passed = 0

    def check(self, ok: bool, label: str, detail: str = "") -> bool:
        if ok:
            self.passed += 1
            if not self.quiet:
                print(f"  ok    {label}" + (f"  [{detail}]" if detail else ""))
        else:
            self.failures.append(label + (f": {detail}" if detail else ""))
            print(f"  FAIL  {label}" + (f": {detail}" if detail else ""))
        return ok


def _reject_constant(token: str):
    raise ValueError(f"non-finite JSON constant {token}")


def is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def is_real(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def text_problem(text: object) -> str | None:
    if not isinstance(text, str):
        return "not a string"
    if not text:
        return "empty"
    if text != text.strip() or "  " in text:
        return "stray whitespace"
    if any(unicodedata.category(ch) in FORBIDDEN_CATEGORIES for ch in text):
        return "invisible or control character"
    if unicodedata.normalize("NFC", text) != text:
        return "not NFC"
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Verify the place-search gazetteer files.")
    parser.add_argument(
        "--dir",
        default=str(Path(__file__).resolve().parents[2] / "public" / "data"),
        help="directory holding places.json and places.meta.json (default: %(default)s)",
    )
    parser.add_argument("--quiet", action="store_true", help="print failures and the summary only")
    args = parser.parse_args(argv)

    data_path = Path(args.dir) / "places.json"
    meta_path = Path(args.dir) / "places.meta.json"
    report = Report(args.quiet)

    # ---- file level -----------------------------------------------------
    print(f"{data_path}")
    raw = data_path.read_bytes()
    report.check(len(raw) <= MAX_BYTES, "size is at most 600 KB", f"{len(raw)} bytes")
    report.check(not raw.startswith(b"\xef\xbb\xbf"), "no UTF-8 byte order mark")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as error:
        report.check(False, "file is valid UTF-8", str(error))
        return 1
    report.check(True, "file is valid UTF-8")
    try:
        rows = json.loads(text, parse_constant=_reject_constant)
    except ValueError as error:
        report.check(False, "file is strict JSON", str(error))
        return 1
    if not report.check(isinstance(rows, list), "top level is an array"):
        return 1
    try:
        canonical = json.dumps(rows, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except ValueError as error:
        # A literal such as 1e999 is valid JSON text but parses to infinity.
        canonical = None
        report.check(False, "every number is finite", str(error))
    report.check(
        canonical is not None and text in (canonical, canonical + "\n"),
        "file is minified (no whitespace outside strings, no \\u escapes)",
    )
    report.check("NaN" not in text and "Infinity" not in text, "no NaN or Infinity tokens")
    report.check(
        re.search(r"[0-9][eE][-+]?[0-9]", re.sub(r'"(?:[^"\\]|\\.)*"', '""', text)) is None,
        "no number is written in exponent notation",
    )

    # ---- row level ------------------------------------------------------
    shape_errors: list[str] = []
    text_errors: list[str] = []
    ascii_errors: list[str] = []
    coord_errors: list[str] = []
    number_errors: list[str] = []
    for index, row in enumerate(rows):
        if not isinstance(row, list) or len(row) != len(EXPECTED_FIELDS):
            shape_errors.append(f"row {index}: {row!r}")
            continue
        name, ascii_name, region, lat, lon, population, rank = row
        for label, value in (("name", name), ("asciiName", ascii_name), ("regionName", region)):
            problem = text_problem(value)
            if problem:
                text_errors.append(f"row {index} {label} {value!r}: {problem}")
        if isinstance(name, str) and isinstance(ascii_name, str):
            if not all(" " <= ch <= "~" for ch in ascii_name):
                ascii_errors.append(f"row {index}: {ascii_name!r} is not printable ASCII")
            elif name.isascii() and ascii_name != name:
                ascii_errors.append(f"row {index}: {name!r} has key {ascii_name!r}")
            elif not name.isascii() and ascii_name == name:
                ascii_errors.append(f"row {index}: {name!r} was not folded")
        if not (is_real(lat) and is_real(lon)):
            coord_errors.append(f"row {index}: non-finite or non-numeric {lat!r}, {lon!r}")
        else:
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                coord_errors.append(f"row {index}: out of range {lat}, {lon}")
            if round(lat, 4) != lat or round(lon, 4) != lon:
                coord_errors.append(f"row {index}: more than 4 decimals {lat}, {lon}")
            if (lat == 0 and math.copysign(1, lat) < 0) or (lon == 0 and math.copysign(1, lon) < 0):
                coord_errors.append(f"row {index}: negative zero")
        if not is_int(population) or population < 0:
            number_errors.append(f"row {index}: population {population!r}")
        if not is_int(rank) or not 0 <= rank <= 10:
            number_errors.append(f"row {index}: rank {rank!r}")

    report.check(not shape_errors, "every row is an array of exactly 7 items", "; ".join(shape_errors[:3]))
    if shape_errors:
        print(f"\n{len(report.failures)} check(s) FAILED")
        return 1
    report.check(len(rows) >= MIN_COUNT, f"at least {MIN_COUNT} places", f"{len(rows)} rows")
    for errors, label in (
        (text_errors, "no empty names, stray whitespace or invisible characters"),
        (ascii_errors, "asciiName is printable ASCII and consistent with name"),
        (coord_errors, "coordinates are finite, in range, 4 decimals (no NaN)"),
        (number_errors, "population is an integer >= 0 and rank is an integer 0..10"),
    ):
        report.check(not errors, label, "; ".join(errors[:3]))
    populations = [row[5] for row in rows]
    report.check(
        all(a >= b for a, b in zip(populations, populations[1:])),
        "rows are sorted by population, largest first",
        f"{populations[0]} ... {populations[-1]}",
    )
    identities = {(row[0], row[2], row[3], row[4]) for row in rows}
    report.check(len(identities) == len(rows), "no duplicated row (name, regionName, lat, lon)")
    non_ascii = sum(1 for row in rows if not row[0].isascii())
    report.check(
        non_ascii > 500,
        "diacritics are present in display names",
        f"{non_ascii} names with non-ASCII letters",
    )
    lats = [row[3] for row in rows]
    lons = [row[4] for row in rows]
    report.check(
        min(lats) < -60 and max(lats) > 70 and min(lons) < -170 and max(lons) > 170,
        "coverage spans the globe",
        f"lat {min(lats)}..{max(lats)}, lon {min(lons)}..{max(lons)}",
    )

    # ---- known cities ---------------------------------------------------
    print("known cities (reference coordinates are independent of Natural Earth)")
    by_name: dict[tuple[str, str], list[list]] = {}
    for row in rows:
        by_name.setdefault((row[0], row[2]), []).append(row)
    for name, region, ref_lat, ref_lon in REFERENCE_CITIES:
        candidates = by_name.get((name, region), [])
        if not candidates:
            report.check(False, f"{name}, {region}", "not found")
            continue
        best = min(candidates, key=lambda r: haversine_km(ref_lat, ref_lon, r[3], r[4]))
        distance = haversine_km(ref_lat, ref_lon, best[3], best[4])
        report.check(
            distance <= REFERENCE_TOLERANCE_KM,
            f"{name}, {region}",
            f"file {best[3]}, {best[4]}  reference {ref_lat}, {ref_lon}  off by {distance:.1f} km",
        )

    # ---- diacritics -----------------------------------------------------
    print("diacritics and ASCII search keys")
    pairs = {(row[0], row[1]) for row in rows}
    for name, ascii_name in DIACRITIC_EXAMPLES:
        report.check((name, ascii_name) in pairs, f"{name} -> {ascii_name}")

    # ---- meta -----------------------------------------------------------
    print(f"{meta_path}")
    try:
        meta = json.loads(meta_path.read_bytes().decode("utf-8"), parse_constant=_reject_constant)
    except (OSError, ValueError) as error:
        report.check(False, "meta file is readable strict JSON", str(error))
        meta = {}
    if not isinstance(meta, dict):
        report.check(False, "meta file holds a JSON object", type(meta).__name__)
        meta = {}
    report.check(
        meta.get("fields") == EXPECTED_FIELDS,
        "meta.fields is the agreed field order",
        str(meta.get("fields")),
    )
    report.check(meta.get("count") == len(rows), "meta.count equals the number of rows", str(meta.get("count")))
    report.check(meta.get("credit") == EXPECTED_CREDIT, "meta.credit", repr(meta.get("credit")))
    source_url = meta.get("sourceUrl")
    report.check(
        isinstance(source_url, str)
        and source_url.startswith("https://raw.githubusercontent.com/nvkelso/natural-earth-vector/")
        and source_url.endswith("/geojson/ne_10m_populated_places_simple.geojson"),
        "meta.sourceUrl names the Natural Earth file",
        str(source_url),
    )
    commit = meta.get("naturalEarthCommit")
    report.check(
        isinstance(commit, str) and re.fullmatch(r"[0-9a-f]{40}", commit) is not None,
        "meta.naturalEarthCommit is a full commit id",
        str(commit),
    )
    pinned_url = meta.get("sourcePinnedUrl")
    report.check(
        isinstance(pinned_url, str) and isinstance(commit, str) and f"/{commit}/" in pinned_url,
        "meta.sourcePinnedUrl points at that commit",
    )
    version = meta.get("naturalEarthVersion")
    report.check(isinstance(version, str) and bool(version), "meta.naturalEarthVersion is set", str(version))
    report.check(meta.get("bytes") == len(raw), "meta.bytes equals the size of places.json", str(meta.get("bytes")))
    report.check(
        meta.get("sha256") == hashlib.sha256(raw).hexdigest(),
        "meta.sha256 equals the hash of places.json",
        hashlib.sha256(raw).hexdigest(),
    )
    # The folding rule published in the meta file must reproduce every search
    # key, because the app folds the player's query with that same rule.
    fold = meta.get("asciiFold")
    fold_map = fold.get("map") if isinstance(fold, dict) else None
    map_ok = isinstance(fold_map, dict) and all(
        isinstance(key, str) and len(key) == 1 and isinstance(value, str) and value.isascii()
        for key, value in fold_map.items()
    )
    if report.check(
        map_ok,
        "meta.asciiFold.map is a table of single characters to ASCII text",
        f"{len(fold_map) if isinstance(fold_map, dict) else 0} entries",
    ):
        def fold_by_rule(name: str) -> str:
            out = []
            for ch in name:
                if ch in fold_map:
                    out.append(fold_map[ch])
                else:
                    out.extend(
                        fold_map.get(piece, piece)
                        for piece in unicodedata.normalize("NFKD", ch)
                        if not unicodedata.combining(piece)
                    )
            return "".join(out)

        mismatches = [
            f"{row[0]!r} -> {fold_by_rule(row[0])!r}, file has {row[1]!r}"
            for row in rows
            if fold_by_rule(row[0]) != row[1]
        ]
        report.check(
            not mismatches,
            "the published folding rule reproduces asciiName for every row",
            "; ".join(mismatches[:3]) if mismatches else f"{len(rows)} rows",
        )
    corrections = meta.get("corrections")
    report.check(
        isinstance(corrections, list),
        "meta.corrections lists the hand corrections",
        f"{len(corrections) if isinstance(corrections, list) else 0} entries",
    )

    # ---- nothing political beyond the region label ----------------------
    # The seven-item row shape already leaves no room for extra columns; these
    # two checks catch a wrong column being exported under an agreed name.
    codes = sorted({row[2] for row in rows if re.fullmatch(r"[A-Z]{2,3}|-99", row[2])})
    report.check(not codes, "regionName is a name, never a country code", ", ".join(codes[:5]))
    status_words = re.compile(
        r"\b(capital|admin-[01]|populated place|sovereign|indeterminate|disputed)\b",
        re.IGNORECASE,
    )
    leaked = sorted({row[2] for row in rows if status_words.search(row[2])})
    report.check(
        not leaked,
        "regionName never holds status or feature-class wording",
        ", ".join(leaked[:5]),
    )

    print()
    if report.failures:
        print(f"{len(report.failures)} check(s) FAILED, {report.passed} passed")
        for failure in report.failures:
            print(f"  - {failure}")
        return 1
    print(f"all {report.passed} checks passed: {len(rows)} places, {len(raw)} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
