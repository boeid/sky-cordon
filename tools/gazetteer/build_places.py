#!/usr/bin/env python3
"""Build the offline place-search gazetteer: public/data/places.json.

SOURCE
    Natural Earth 1:10m "populated places (simple)", public domain, taken from
    the natural-earth-vector repository on GitHub at ONE PINNED COMMIT (see the
    constants below).  The downloaded bytes are checked against a recorded
    SHA-256 before anything is written, so the same input always gives
    byte-identical output.  Nothing here depends on the clock, the locale or
    the order of the features in the source.

OUTPUT (default directory: <project>/public/data)
    places.json       UTF-8, minified, one JSON array of rows:
                          [name, asciiName, regionName, lat, lon, population, rank]
                      sorted by population, largest first.
    places.meta.json  field order, count, source URL, Natural Earth version and
                      commit, credit string, the ASCII folding rule, and every
                      hand correction applied.

    Deliberately NOT exported: country codes, sovereignty or capital status,
    feature class, boundary or flag data.  regionName is only a label for
    telling same-named places apart in search results.

FIELDS
    name        Natural Earth "name" (keeps diacritics).  Cleaned: Unicode NFC,
                runs of whitespace collapsed, invisible format characters
                removed (upstream has a stray U+200E in both "Granada" rows).
    asciiName   ASCII search key: `name` with diacritics folded to plain ASCII
                ("São Paulo" -> "Sao Paulo", "Zürich" -> "Zurich").  Letter case
                is kept; lower-case it for matching.  It is derived from `name`
                and is NOT a copy of Natural Earth's "nameascii" column: that
                column disagrees with the display name in about ninety rows
                (older romanisations such as "Lvov" for Lviv, "Kiev" for Kyiv;
                typos such as "Sevastapol"), so a search on it alone would miss
                the name the player sees.  Applied to the upstream names, the
                fold gives exactly the "nameascii" value in 7,249 of the 7,342
                rows, so the two agree wherever upstream is self-consistent.
    regionName  Natural Earth "adm0name" exactly as given (one spelling typo
                fixed, see REGION_CORRECTIONS).
    lat, lon    Decimal degrees (WGS84), from the feature geometry, rounded to
                4 decimals.  The geometry is used, not the "latitude" and
                "longitude" columns: those are stale by more than 1 km in 306
                rows (up to 80 km).
    population  Natural Earth "pop_max"; 0 means unknown or uninhabited
                (upstream uses 0 and -99).
    rank        Natural Earth "scalerank": 0 = most prominent, 10 = least.

USAGE
    python3 -I tools/gazetteer/build_places.py              download and build
    python3 -I tools/gazetteer/build_places.py --input F    build from a local copy
    python3 -I tools/gazetteer/build_places.py --check      rebuild in memory and
                                                            compare with the files
                                                            on disk (exit 1 if
                                                            they differ)
    python3 -I tools/gazetteer/verify_places.py             independent checks
                                                            of the written files

    The download goes through HTTPS_PROXY / SSL_CERT_FILE if they are set.
    Standard library only.  "-I" keeps Python from importing anything from the
    current directory while it reads downloaded data.

CORRECTIONS
    A few upstream errors in prominent places are fixed by hand: see
    NAME_CORRECTIONS, POPULATION_CORRECTIONS and REGION_CORRECTIONS below.
    Each one is recorded in places.meta.json.

KNOWN LIMITS OF THE SOURCE (not fixed here)
    * Alternative names are not exported.  Natural Earth shows a few cities
      under a local or newer official name ("København", "Göteborg",
      "Nürnberg", "Chattogram", "Makkah", "Banghazi"), so "Copenhagen" or
      "Mecca" will not match.  Its "namepar" column (122 rows) holds such
      well-known alternatives and could feed an alias table.
    * 61 groups of places (131 rows) share both name and regionName, mostly in
      the United States ("Springfield" five times).  Only the coordinates tell
      them apart; Natural Earth's province column ("adm1name") would, but it
      is not part of the agreed row format and has encoding damage in places.
    * "pop_max" is the largest estimate Natural Earth has, often for a whole
      metropolitan area, and some small places carry the figure of a larger
      namesake ("Natal" in Amazonas, "Vila Velha" in Amapá).  Sorting by
      population therefore ranks a few minor places too high.
    * Smaller places keep upstream's occasional misspellings ("Pizen" for
      Plzeň, "Poitier" for Poitiers, "Oostanay" for Qostanay).
    * regionName follows Natural Earth's de facto assignment of places to
      countries and territories, including in contested areas.

UPDATING TO A NEWER NATURAL EARTH
    Change NE_COMMIT, NE_COMMIT_DATE, NE_VERSION, SOURCE_SHA256, SOURCE_BYTES,
    SOURCE_GIT_BLOB and RETRIEVED together.  The build refuses any input whose
    hash differs, and refuses to apply a correction whose expected upstream
    value has changed, so stale corrections cannot be applied silently.

    The new values come from (no GitHub API needed):
        git ls-remote https://github.com/nvkelso/natural-earth-vector.git refs/heads/master
        curl -L -o ne.geojson https://raw.githubusercontent.com/nvkelso/natural-earth-vector/<commit>/geojson/ne_10m_populated_places_simple.geojson
        curl -L https://raw.githubusercontent.com/nvkelso/natural-earth-vector/<commit>/VERSION
        sha256sum ne.geojson; wc -c ne.geojson; git hash-object ne.geojson
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
import tempfile
import unicodedata
import urllib.request
from pathlib import Path

# --------------------------------------------------------------------------
# Pinned source
# --------------------------------------------------------------------------
NE_REPOSITORY = "nvkelso/natural-earth-vector"
NE_COMMIT = "ca96624a56bd078437bca8184e78163e5039ad19"  # master on 2026-12-22
NE_COMMIT_DATE = "2022-06-02"
NE_VERSION = "5.2.0-pre"  # content of the VERSION file at NE_COMMIT
NE_PATH = "geojson/ne_10m_populated_places_simple.geojson"
SOURCE_SHA256 = "fd3fa867a320cbd5c5b6bb5bc550afeec2939fb2cef688e508007282a55ac42f"
SOURCE_BYTES = 4932147
SOURCE_GIT_BLOB = "4da9c6b27b5cd41d7c930ea9cd0c1f84548b65fb"  # blob id in the tree of NE_COMMIT
RETRIEVED = "2026-12-22"

SOURCE_URL = f"https://raw.githubusercontent.com/{NE_REPOSITORY}/master/{NE_PATH}"
PINNED_URL = f"https://raw.githubusercontent.com/{NE_REPOSITORY}/{NE_COMMIT}/{NE_PATH}"

CREDIT = "Made with Natural Earth"
# LICENSE.md at NE_COMMIT: "Everything here is public domain. [...] No
# permission is needed to use Natural Earth. Crediting the authors is
# unnecessary. However, if you wish to cite the map data, simply use one of
# the following. Short text: Made with Natural Earth."
LICENSE = "Public domain (Natural Earth: no permission needed, credit optional)"
LICENSE_URL = f"https://github.com/{NE_REPOSITORY}/blob/{NE_COMMIT}/LICENSE.md"
TERMS_URL = "https://www.naturalearthdata.com/about/terms-of-use/"

# --------------------------------------------------------------------------
# Output format
# --------------------------------------------------------------------------
FIELDS = ["name", "asciiName", "regionName", "lat", "lon", "population", "rank"]
DATA_FILE = "places.json"
META_FILE = "places.meta.json"
MAX_BYTES = 600_000  # "at most 600 KB", read strictly (decimal kilobytes)
COORD_DECIMALS = 4
RANK_MIN, RANK_MAX = 0, 10

FIELD_INFO = {
    "name": (
        "Display name with diacritics: Natural Earth 'name', whitespace "
        "collapsed, invisible format characters removed."
    ),
    "asciiName": (
        "ASCII search key: 'name' with diacritics folded to plain ASCII, "
        "letter case kept (lower-case it for matching). Derived from 'name', "
        "not copied from Natural Earth 'nameascii'."
    ),
    "regionName": (
        "Natural Earth 'adm0name' as given: the country or territory name "
        "Natural Earth assigns the place to. Only for telling same-named "
        "places apart in search results; not a statement about sovereignty."
    ),
    "lat": "Latitude in decimal degrees, north positive, WGS84, 4 decimals.",
    "lon": "Longitude in decimal degrees, east positive, WGS84, 4 decimals.",
    "population": (
        "Natural Earth 'pop_max' (integer). 0 = unknown or uninhabited."
    ),
    "rank": (
        "Natural Earth 'scalerank': 0 = most prominent ... 10 = least prominent."
    ),
}

SORT_DESCRIPTION = (
    "population descending; ties by rank ascending, then asciiName "
    "(case-insensitive), regionName, lat, lon"
)

# --------------------------------------------------------------------------
# Hand corrections of upstream errors
# --------------------------------------------------------------------------
# Each entry is keyed by Natural Earth's stable "ne_id" and names the exact
# upstream value it replaces.  The build stops if upstream no longer has that
# value, so a correction can never be applied to changed data.  Every
# correction applied is listed in places.meta.json.
#
# The list is short on purpose.  An entry is made only when the record
# contradicts itself (its other name columns give the right name) and the
# place is prominent enough for players to look it up.  How the entries were
# found, on the pinned commit:
#   * every group of same-named records in the whole file was checked for a
#     member whose other name columns say it is a different place: two hits;
#   * for the 1,909 places of rank <= 4 or population >= 300,000, the name was
#     compared with the record's other name columns and the 164 near-misses
#     were reviewed: four misspellings;
#   * the 614 names of national capitals, places of rank <= 2 and places of a
#     million people or more were read through: one defunct name.
# Smaller places were NOT audited, alternative spellings and local name forms
# were left as Natural Earth has them, and population figures are not curated
# at all (see KNOWN LIMITS OF THE SOURCE in the module docstring).
NAME_CORRECTIONS = {
    # -- records that carry the name of a different, better-known place -----
    1159149391: (
        "Niamey",
        "Maradi",
        "Upstream error: this record is the city of Maradi (13.49N 7.10E); its "
        "own nameascii, namealt, ls_name and adm1name all say 'Maradi'. The "
        "real Niamey is a separate record (ne_id 1159150605).",
    ),
    1159138371: (
        "Mazatlán",
        "Mazatán",
        "Upstream error: this record is the small town of Mazatán in Sonora "
        "(29.02N 110.13W; its ls_name is 'Mazatan'). The real Mazatlán, "
        "Sinaloa is a separate record (ne_id 1159150755).",
    ),
    # -- misspelled names of large cities -----------------------------------
    1159151377: (
        "Shenyeng",
        "Shenyang",
        "Upstream misspelling of Shenyang, Liaoning (41.81N 123.45E); the "
        "record's own namealt and meganame say 'Shenyang'.",
    ),
    1159146993: (
        "Jianmen",
        "Tianmen",
        "Upstream misspelling of Tianmen, Hubei (30.65N 113.16E); the record's "
        "own namealt, meganame and ls_name say 'Tianmen'.",
    ),
    1159147155: (
        "Mudangiang",
        "Mudanjiang",
        "Upstream misspelling of Mudanjiang, Heilongjiang (44.58N 129.59E); "
        "the record's own namealt and meganame say 'Mudanjiang'.",
    ),
    1159147029: (
        "Zhaotang",
        "Zhaotong",
        "Upstream misspelling of Zhaotong, Yunnan (27.32N 103.72E); the "
        "record's own namealt and meganame say 'Zhaotong'.",
    ),
    # -- defunct name of a national capital ---------------------------------
    1159150965: (
        "Nur-Sultan",
        "Astana",
        "Stale upstream name: the city has been called Astana again since "
        "September 2022, after this Natural Earth commit (June 2022). The "
        "record's own nameascii, namepar and ls_name already say 'Astana'.",
    ),
}

POPULATION_CORRECTIONS = {
    1159138371: (
        500000,
        0,
        "Upstream error on the misnamed Mazatán, Sonora record: 500,000 is not "
        "the population of a town of roughly a thousand people. Set to 0 "
        "(unknown) rather than replaced with a figure from another source.",
    ),
}

# Keyed by the upstream adm0name; applies to every record that has it.
REGION_CORRECTIONS = {
    "Necw Zealand": (
        "New Zealand",
        "Upstream spelling typo in adm0name (one record: Wanaka).",
    ),
}

# --------------------------------------------------------------------------
# ASCII folding
# --------------------------------------------------------------------------
# Letters and punctuation that Unicode does not decompose into an ASCII base
# plus combining marks.  Everything else is folded by NFKD decomposition and
# dropping the combining marks.  A character that still cannot be folded stops
# the build, so this table is extended deliberately rather than by guessing.
FOLD_TABLE = {
    "\u00df": "ss",  # ß
    "\u1e9e": "SS",  # ẞ
    "\u00e6": "ae",  # æ
    "\u00c6": "AE",  # Æ
    "\u0153": "oe",  # œ
    "\u0152": "OE",  # Œ
    "\u00f8": "o",  # ø
    "\u00d8": "O",  # Ø
    "\u0111": "d",  # đ
    "\u0110": "D",  # Đ
    "\u00f0": "d",  # ð
    "\u00d0": "D",  # Ð
    "\u00fe": "th",  # þ
    "\u00de": "Th",  # Þ
    "\u0142": "l",  # ł
    "\u0141": "L",  # Ł
    "\u0131": "i",  # ı (dotless i)
    "\u0127": "h",  # ħ
    "\u0126": "H",  # Ħ
    "\u0167": "t",  # ŧ
    "\u0166": "T",  # Ŧ
    "\u2010": "-",  # hyphen
    "\u2011": "-",  # non-breaking hyphen
    "\u2012": "-",  # figure dash
    "\u2013": "-",  # en dash
    "\u2014": "-",  # em dash
    "\u2212": "-",  # minus sign
    "\u2018": "'",  # left single quotation mark
    "\u2019": "'",  # right single quotation mark
    "\u02bb": "'",  # modifier letter turned comma (Hawaiian okina)
    "\u02bc": "'",  # modifier letter apostrophe
    "\u02b9": "'",  # modifier letter prime
    "\u2032": "'",  # prime
    "\u201c": '"',  # left double quotation mark
    "\u201d": '"',  # right double quotation mark
}

# The same rule in words, published in places.meta.json so that the app can
# fold what the player types exactly the way the search keys were folded.
# (JavaScript's String.prototype.normalize does not decompose ø, ł, đ, ß, æ or
# ı either, so a query such as "København" needs this table to match.)
FOLD_RULE = (
    "For each character of the name: if it is a key of 'map', use the mapped "
    "text; otherwise apply Unicode NFKD, drop the combining marks, and pass "
    "what is left through 'map'. Fold a search query the same way, then "
    "compare it with asciiName ignoring letter case."
)

# Invisible characters that are silently removed from display strings:
# controls and format characters (upstream has a stray U+200E, for example).
_STRIPPED_CATEGORIES = frozenset({"Cc", "Cf"})
# Categories that must never reach the output at all.  Surrogates, private-use
# and unassigned code points are not removed quietly: they stop the build.
_FORBIDDEN_CATEGORIES = frozenset({"Cc", "Cf", "Cs", "Co", "Cn"})


class BuildError(Exception):
    """A problem with the input or with an invariant of the output."""


def clean_text(value: str) -> str:
    """Normalise a display string: NFC, single spaces, no invisible characters."""
    text = unicodedata.normalize("NFC", value)
    # str.split() with no argument splits on every Unicode whitespace
    # character (tabs, newlines, no-break space, ...), so this both trims the
    # string and collapses runs of whitespace into one ASCII space.
    text = " ".join(text.split())
    text = "".join(
        ch for ch in text if unicodedata.category(ch) not in _STRIPPED_CATEGORIES
    )
    # Removing an invisible character can leave two spaces side by side.
    return " ".join(text.split())


def ascii_fold(text: str) -> str:
    """Fold a cleaned display string to printable ASCII, keeping letter case."""
    out = []
    for ch in text:
        if ch < "\x80":
            out.append(ch)
            continue
        replacement = FOLD_TABLE.get(ch)
        if replacement is None:
            parts = []
            for piece in unicodedata.normalize("NFKD", ch):
                if unicodedata.combining(piece):
                    continue
                parts.append(FOLD_TABLE.get(piece, piece))
            replacement = "".join(parts)
        if not replacement.isascii():
            raise BuildError(
                f"cannot fold U+{ord(ch):04X} ({unicodedata.name(ch, 'unnamed')}) "
                f"in {text!r} to ASCII; add it to FOLD_TABLE"
            )
        out.append(replacement)
    return " ".join("".join(out).split())


def is_printable_ascii(text: str) -> bool:
    return all(" " <= ch <= "~" for ch in text)


def round_coord(value: float) -> float | int:
    """Round to COORD_DECIMALS; whole numbers become ints, -0.0 becomes 0."""
    rounded = round(float(value), COORD_DECIMALS)
    if rounded == int(rounded):
        return int(rounded)
    return rounded


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number(value: object) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


# --------------------------------------------------------------------------
# Input
# --------------------------------------------------------------------------
def read_source(input_path: str | None) -> bytes:
    try:
        if input_path:
            return Path(input_path).read_bytes()
        with urllib.request.urlopen(PINNED_URL, timeout=180) as response:
            if response.status != 200:
                raise BuildError(f"download failed: HTTP {response.status} for {PINNED_URL}")
            return response.read()
    except OSError as error:  # includes urllib.error.URLError and HTTPError
        origin = input_path or PINNED_URL
        raise BuildError(f"cannot read the source ({origin}): {error}") from error


def check_source(raw: bytes) -> None:
    digest = hashlib.sha256(raw).hexdigest()
    if digest != SOURCE_SHA256 or len(raw) != SOURCE_BYTES:
        raise BuildError(
            "the input is not the pinned Natural Earth file.\n"
            f"  expected sha256 {SOURCE_SHA256} ({SOURCE_BYTES} bytes)\n"
            f"  got      sha256 {digest} ({len(raw)} bytes)\n"
            "To move to a different Natural Earth revision, update NE_COMMIT, "
            "NE_COMMIT_DATE, NE_VERSION, SOURCE_SHA256 and SOURCE_BYTES together."
        )


# --------------------------------------------------------------------------
# Transformation
# --------------------------------------------------------------------------
def build_rows(raw: bytes) -> tuple[list[list], dict]:
    """Turn the GeoJSON bytes into sorted rows plus statistics for the report."""
    collection = json.loads(raw.decode("utf-8-sig"))
    if not isinstance(collection, dict) or collection.get("type") != "FeatureCollection":
        raise BuildError("input is not a GeoJSON FeatureCollection")
    features = collection.get("features")
    if not isinstance(features, list):
        raise BuildError("the FeatureCollection has no list of features")

    applied = []  # corrections applied, for places.meta.json
    used_name, used_population, used_region = set(), set(), {}
    cleaned_names = 0
    unknown_population = 0
    seen_ids = set()
    rows = []

    for index, feature in enumerate(features):
        if not isinstance(feature, dict):
            raise BuildError(f"feature #{index} is not an object")
        props = feature.get("properties") or {}
        geometry = feature.get("geometry") or {}
        where = f"feature #{index} ({props.get('name')!r})"

        ne_id = props.get("ne_id")
        if not _is_int(ne_id) or ne_id in seen_ids:
            raise BuildError(f"{where}: missing or duplicate ne_id {ne_id!r}")
        seen_ids.add(ne_id)

        coords = geometry.get("coordinates")
        if (
            geometry.get("type") != "Point"
            or not isinstance(coords, list)
            or len(coords) < 2
            or not _is_number(coords[0])
            or not _is_number(coords[1])
        ):
            raise BuildError(f"{where}: geometry is not a finite Point")
        lon, lat = coords[0], coords[1]
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise BuildError(f"{where}: coordinates out of range: {lat}, {lon}")

        # ---- name ---------------------------------------------------------
        raw_name = props.get("name")
        if not isinstance(raw_name, str):
            raise BuildError(f"{where}: name is not a string")
        name = clean_text(raw_name)
        if name != raw_name:
            cleaned_names += 1
        if ne_id in NAME_CORRECTIONS:
            expected, replacement, reason = NAME_CORRECTIONS[ne_id]
            if name != expected:
                raise BuildError(
                    f"name correction for ne_id {ne_id} expects {expected!r} but "
                    f"upstream has {name!r}; review NAME_CORRECTIONS"
                )
            applied.append(
                {"neId": ne_id, "field": "name", "from": expected, "to": replacement, "reason": reason}
            )
            used_name.add(ne_id)
            name = replacement
        if not name:
            raise BuildError(f"{where}: empty name")
        ascii_name = ascii_fold(name)
        if not ascii_name or not is_printable_ascii(ascii_name):
            raise BuildError(f"{where}: bad ASCII key {ascii_name!r} for {name!r}")

        # ---- region -------------------------------------------------------
        raw_region = props.get("adm0name")
        if not isinstance(raw_region, str):
            raise BuildError(f"{where}: adm0name is not a string")
        region = clean_text(raw_region)
        if region in REGION_CORRECTIONS:
            replacement, reason = REGION_CORRECTIONS[region]
            if region not in used_region:
                used_region[region] = {
                    "field": "regionName", "from": region, "to": replacement,
                    "reason": reason, "rows": 0,
                }
            used_region[region]["rows"] += 1
            region = replacement
        if not region:
            raise BuildError(f"{where}: empty adm0name")

        # ---- population ---------------------------------------------------
        population = props.get("pop_max")
        if not _is_int(population):
            raise BuildError(f"{where}: pop_max is not an integer: {population!r}")
        if ne_id in POPULATION_CORRECTIONS:
            expected, replacement, reason = POPULATION_CORRECTIONS[ne_id]
            if population != expected:
                raise BuildError(
                    f"population correction for ne_id {ne_id} expects {expected} but "
                    f"upstream has {population}; review POPULATION_CORRECTIONS"
                )
            applied.append(
                {"neId": ne_id, "field": "population", "from": expected, "to": replacement, "reason": reason}
            )
            used_population.add(ne_id)
            population = replacement
        if population <= 0:
            unknown_population += 1
            population = 0

        # ---- rank ---------------------------------------------------------
        rank = props.get("scalerank")
        if not _is_int(rank) or not RANK_MIN <= rank <= RANK_MAX:
            raise BuildError(f"{where}: scalerank out of range: {rank!r}")

        rows.append([name, ascii_name, region, round_coord(lat), round_coord(lon), population, rank])

    missing = (
        [f"name ne_id {i}" for i in sorted(set(NAME_CORRECTIONS) - used_name)]
        + [f"population ne_id {i}" for i in sorted(set(POPULATION_CORRECTIONS) - used_population)]
        + [f"region {r!r}" for r in sorted(set(REGION_CORRECTIONS) - set(used_region))]
    )
    if missing:
        raise BuildError("corrections that matched nothing upstream: " + ", ".join(missing))
    applied.extend(used_region[key] for key in sorted(used_region))
    applied.sort(key=lambda c: (c.get("neId", 0), c["field"], c["from"] if isinstance(c["from"], str) else ""))

    def sort_key(row):
        name, ascii_name, region, lat, lon, population, rank = row
        return (-population, rank, ascii_name.casefold(), region, lat, lon, name)

    rows.sort(key=sort_key)
    keys = [sort_key(row) for row in rows]
    if len(set(keys)) != len(keys):
        raise BuildError("two rows are indistinguishable; the sort would not be deterministic")

    stats = {
        "features": len(features),
        "cleanedNames": cleaned_names,
        "unknownPopulation": unknown_population,
        "nonAsciiNames": sum(1 for row in rows if not row[0].isascii()),
        "corrections": applied,
    }
    return rows, stats


def serialize_rows(rows: list[list]) -> bytes:
    text = json.dumps(rows, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    return (text + "\n").encode("utf-8")


def validate(rows: list[list], payload: bytes, stats: dict) -> None:
    """Invariants of the output; any failure stops the build before writing."""
    if len(rows) != stats["features"]:
        raise BuildError(f"{stats['features']} features in, {len(rows)} rows out")
    previous_population = None
    for row in rows:
        if len(row) != len(FIELDS):
            raise BuildError(f"row has {len(row)} fields: {row!r}")
        name, ascii_name, region, lat, lon, population, rank = row
        for label, text in (("name", name), ("asciiName", ascii_name), ("regionName", region)):
            if not isinstance(text, str) or not text or text != text.strip() or "  " in text:
                raise BuildError(f"bad {label} in {row!r}")
            if any(unicodedata.category(ch) in _FORBIDDEN_CATEGORIES for ch in text):
                raise BuildError(f"invisible or unassigned character in {label} of {row!r}")
            if unicodedata.normalize("NFC", text) != text:
                raise BuildError(f"{label} is not NFC-normalised in {row!r}")
        if not is_printable_ascii(ascii_name):
            raise BuildError(f"asciiName is not printable ASCII in {row!r}")
        if name.isascii() and ascii_name != name:
            raise BuildError(f"asciiName differs from an ASCII name in {row!r}")
        if not _is_number(lat) or not _is_number(lon) or not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise BuildError(f"bad coordinates in {row!r}")
        if round(lat, COORD_DECIMALS) != lat or round(lon, COORD_DECIMALS) != lon:
            raise BuildError(f"coordinates not rounded in {row!r}")
        if not _is_int(population) or population < 0:
            raise BuildError(f"bad population in {row!r}")
        if not _is_int(rank) or not RANK_MIN <= rank <= RANK_MAX:
            raise BuildError(f"bad rank in {row!r}")
        if previous_population is not None and population > previous_population:
            raise BuildError(f"rows are not sorted by population at {row!r}")
        previous_population = population
    if len(payload) > MAX_BYTES:
        raise BuildError(f"{DATA_FILE} is {len(payload)} bytes; the limit is {MAX_BYTES}")
    if json.loads(payload.decode("utf-8")) != rows:
        raise BuildError("serialised output does not parse back to the same rows")


def build_meta(rows: list[list], payload: bytes, stats: dict) -> bytes:
    meta = {
        "file": DATA_FILE,
        "format": (
            "UTF-8 JSON, minified. One array of rows; each row is an array "
            "whose items are in the order given by 'fields'."
        ),
        "fields": FIELDS,
        "fieldInfo": FIELD_INFO,
        "count": len(rows),
        "sort": SORT_DESCRIPTION,
        "asciiFold": {"rule": FOLD_RULE, "map": FOLD_TABLE},
        "bytes": len(payload),
        "sha256": hashlib.sha256(payload).hexdigest(),
        "credit": CREDIT,
        "license": LICENSE,
        "licenseUrl": LICENSE_URL,
        "termsOfUseUrl": TERMS_URL,
        "sourceName": "Natural Earth 1:10m Populated Places (simple)",
        "sourceUrl": SOURCE_URL,
        "sourcePinnedUrl": PINNED_URL,
        "sourceRepository": f"https://github.com/{NE_REPOSITORY}",
        "naturalEarthVersion": NE_VERSION,
        "naturalEarthCommit": NE_COMMIT,
        "naturalEarthCommitDate": NE_COMMIT_DATE,
        "sourceSha256": SOURCE_SHA256,
        "sourceGitBlob": SOURCE_GIT_BLOB,
        "sourceBytes": SOURCE_BYTES,
        "sourceFeatureCount": stats["features"],
        "retrieved": RETRIEVED,
        "generator": "tools/gazetteer/build_places.py",
        "corrections": stats["corrections"],
    }
    return (json.dumps(meta, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


# --------------------------------------------------------------------------
# Output
# --------------------------------------------------------------------------
def write_atomic(path: Path, data: bytes) -> None:
    """Write through a temporary file so readers never see a partial file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temp_name = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(handle, "wb") as temp:
            temp.write(data)
        os.chmod(temp_name, 0o644)
        os.replace(temp_name, path)
    except BaseException:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise


def default_out_dir() -> Path:
    return Path(__file__).resolve().parents[2] / "public" / "data"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Build public/data/places.json from Natural Earth populated places."
    )
    parser.add_argument(
        "--input",
        metavar="FILE",
        help="use this local copy of the pinned GeoJSON instead of downloading it",
    )
    parser.add_argument(
        "--out-dir",
        metavar="DIR",
        default=str(default_out_dir()),
        help="directory for places.json and places.meta.json (default: %(default)s)",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="write nothing; exit 1 unless the files on disk match a fresh build",
    )
    args = parser.parse_args(argv)

    try:
        raw = read_source(args.input)
        check_source(raw)
        rows, stats = build_rows(raw)
        payload = serialize_rows(rows)
        validate(rows, payload, stats)
        meta = build_meta(rows, payload, stats)
    except BuildError as error:
        print(f"build_places: {error}", file=sys.stderr)
        return 2

    out_dir = Path(args.out_dir)
    targets = ((out_dir / DATA_FILE, payload), (out_dir / META_FILE, meta))

    if args.check:
        stale = [
            str(path) for path, data in targets
            if not path.is_file() or path.read_bytes() != data
        ]
        for path in stale:
            print(f"build_places: {path} differs from a fresh build", file=sys.stderr)
        if not stale:
            print(f"build_places: {DATA_FILE} and {META_FILE} match a fresh build")
        return 1 if stale else 0

    for path, data in targets:
        write_atomic(path, data)

    print(f"source   {PINNED_URL}")
    print(f"         Natural Earth {NE_VERSION}, commit {NE_COMMIT[:12]}, sha256 verified")
    print(f"rows     {len(rows)} (from {stats['features']} features)")
    print(f"names    {stats['nonAsciiNames']} with non-ASCII characters, {stats['cleanedNames']} cleaned")
    print(f"unknown  {stats['unknownPopulation']} rows with population 0")
    print(f"fixes    {len(stats['corrections'])} corrections applied")
    for path, data in targets:
        print(f"wrote    {path}  {len(data)} bytes  sha256 {hashlib.sha256(data).hexdigest()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
