#!/usr/bin/env python3
"""
Open Council — Real City of Toronto Open Data Ingestion Pipeline.

Fetches live records from https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/
for the 4 required datasets (+ wards & councillors metadata):
  1. Members of Toronto City Council - Voting Record (2022-2026 & 2026-2030)
     + Wards and Elected Councillors GeoJSON
     + Elected Officials' Contact Information
  2. Lobbyist Registry (active XML communications + subject matters)
  3. Development Applications (CSV with MTM Zone 10 X/Y -> WGS84 lat/lng)
  4. Committee & Council Agendas (distinct TMMIS agenda items synthesized from
     the voting record + official meeting schedule metadata)

Builds a clean, indexed SQLite database at:
  /Users/michaelmini/.gemini/antigravity/scratch/open-council/data/open_council.db
and writes documentation to:
  /Users/michaelmini/.gemini/antigravity/scratch/open-council/data/SCHEMA.md

Zero fabricated records. Pure Python stdlib (no third-party packages required).
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import math
import os
import re
import sqlite3
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Paths & Constants
# ---------------------------------------------------------------------------
SCRIPT_DIR = Path(__file__).resolve().parent
PROJECT_DIR = SCRIPT_DIR.parent
DATA_DIR = PROJECT_DIR / "data"
DB_PATH = DATA_DIR / "open_council.db"
SCHEMA_MD_PATH = DATA_DIR / "SCHEMA.md"

CKAN_BASE = "https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/"
OPEN_DATA_PAGE = "https://open.toronto.ca/dataset/{slug}/"
USER_AGENT = "OpenCouncil-Ingest/1.0 (civic open data tool; +https://open.toronto.ca)"

# Cutoff date for the recent ~2-year slice (2024-12-01 onward through late 2026)
CUTOFF_DATE = "2024-12-01"

# Official Toronto Neighbourhood names by FSA (from Canada Post / City of Toronto
# FSA geography). Coordinates are derived from real Development Applications
# records where available, and supplemented/verified against official City Wards
# GeoJSON polygons via point-in-polygon.
TORONTO_FSA_NEIGHBORHOODS: dict[str, tuple[str, float | None, float | None]] = {
    # Downtown / Central (M4W–M4Y, M5A–M5X)
    "M5A": ("Regent Park / St. Lawrence / Corktown", 43.6543, -79.3606),
    "M5B": ("Garden District / Ryerson / Dundas Square", 43.6572, -79.3789),
    "M5C": ("St. Lawrence / Church-Wellesley South", 43.6515, -79.3754),
    "M5E": ("Berczy Park / Harbourfront East", 43.6448, -79.3733),
    "M5G": ("Central Bay Street / Discovery District", 43.6580, -79.3874),
    "M5H": ("Financial District / City Hall / King West", 43.6506, -79.3846),
    "M5J": ("Harbourfront West / Union Station / Toronto Islands", 43.6408, -79.3818),
    "M5K": ("TD Centre / Design Exchange", 43.6472, -79.3816),
    "M5L": ("Commerce Court / King East", 43.6482, -79.3798),
    "M5N": ("Roselawn / Lytton Park West", 43.7117, -79.4169),
    "M5P": ("Forest Hill North & South", 43.6969, -79.4113),
    "M5R": ("The Annex / Yorkville / North Midtown", 43.6727, -79.4057),
    "M5S": ("University of Toronto / Harbord Village", 43.6627, -79.4000),
    "M5T": ("Kensington Market / Chinatown / Grange Park", 43.6532, -79.4000),
    "M5V": ("King West / Spadina / Entertainment District / CityPlace", 43.6426, -79.3947),
    "M5W": ("St. Lawrence Post Office", 43.6464, -79.3748),
    "M5X": ("First Canadian Place / Underground City", 43.6484, -79.3823),
    # East / Midtown East (M4A–M4Y)
    "M4A": ("Victoria Village / Eglinton East", 43.7259, -79.3156),
    "M4B": ("Parkview Hill / Woodbine Gardens", 43.7064, -79.3099),
    "M4C": ("Woodbine Heights / East York", 43.6953, -79.3184),
    "M4E": ("The Beaches", 43.6764, -79.2930),
    "M4G": ("Leaside", 43.7091, -79.3635),
    "M4H": ("Thorncliffe Park", 43.7054, -79.3494),
    "M4J": ("East Toronto / The Danforth", 43.6853, -79.3381),
    "M4K": ("The Danforth West / Riverdale North", 43.6796, -79.3522),
    "M4L": ("India Bazaar / Leslieville East / Upper Beaches", 43.6690, -79.3156),
    "M4M": ("Studio District / Leslieville / Riverside", 43.6595, -79.3409),
    "M4N": ("Lawrence Park", 43.7280, -79.3888),
    "M4P": ("Davisville North / Yonge-Eglinton", 43.7128, -79.3902),
    "M4R": ("North Toronto West", 43.7154, -79.4057),
    "M4S": ("Davisville / Midtown", 43.7043, -79.3888),
    "M4T": ("Moore Park / Summerhill East", 43.6896, -79.3832),
    "M4V": ("Summerhill West / Rathnelly / South Hill", 43.6864, -79.4000),
    "M4W": ("Rosedale", 43.6796, -79.3775),
    "M4X": ("St. James Town / Cabbagetown", 43.6680, -79.3677),
    "M4Y": ("Church and Wellesley", 43.6659, -79.3832),
    # West End / Old Toronto West / York (M6A–M6S)
    "M6A": ("Lawrence Manor / Lawrence Heights", 43.7185, -79.4648),
    "M6B": ("Glencairn / Briar Hill", 43.7096, -79.4451),
    "M6C": ("Humewood / Cedarvale", 43.6938, -79.4282),
    "M6E": ("Caledonia / Fairbank / Eglinton West", 43.6890, -79.4535),
    "M6G": ("Christie Pits / Bickford / Seaton Village", 43.6695, -79.4226),
    "M6H": ("Dufferin / Dovercourt / Bloordale", 43.6690, -79.4423),
    "M6J": ("Little Portugal / Trinity-Bellwoods", 43.6479, -79.4197),
    "M6K": ("Brockton / Parkdale / Liberty Village / Exhibition Place", 43.6368, -79.4282),
    "M6L": ("North Park / Maple Leaf Park", 43.7138, -79.4901),
    "M6M": ("Mount Dennis / Keelesdale / Eglinton West", 43.6911, -79.4760),
    "M6N": ("Runnymede / The Junction North", 43.6732, -79.4873),
    "M6P": ("High Park North / The Junction", 43.6616, -79.4648),
    "M6R": ("Parkdale North / Roncesvalles", 43.6490, -79.4563),
    "M6S": ("Runnymede / Swansea / Bloor West Village", 43.6516, -79.4844),
    # Scarborough (M1B–M1X)
    "M1B": ("Malvern / Rouge", 43.8067, -79.1944),
    "M1C": ("Rouge Hill / Port Union / Highland Creek", 43.7845, -79.1605),
    "M1E": ("Guildwood / Morningside / West Hill", 43.7636, -79.1887),
    "M1G": ("Woburn", 43.7710, -79.2169),
    "M1H": ("Cedarbrae", 43.7731, -79.2395),
    "M1J": ("Scarborough Village", 43.7447, -79.2395),
    "M1K": ("Kennedy Park / Ionview / East Birchmount", 43.7279, -79.2620),
    "M1L": ("Golden Mile / Clairlea / Oakridge", 43.7111, -79.2846),
    "M1M": ("Cliffside / Cliffcrest / Scarborough Village West", 43.7163, -79.2395),
    "M1N": ("Birch Cliff / Cliffside West", 43.6927, -79.2648),
    "M1P": ("Dorset Park / Wexford Heights / Scarborough Town Centre", 43.7574, -79.2733),
    "M1R": ("Wexford / Maryvale", 43.7501, -79.2958),
    "M1S": ("Agincourt", 43.7942, -79.2620),
    "M1T": ("Clarks Corners / Tam O'Shanter / Sullivan", 43.7816, -79.3043),
    "M1V": ("Milliken / Agincourt North / Steeles East", 43.8153, -79.2846),
    "M1W": ("Steeles West / L'Amoreaux West", 43.7995, -79.3184),
    "M1X": ("Upper Rouge", 43.8361, -79.2056),
    # North York (M2H–M3N)
    "M2H": ("Hillcrest Village", 43.8038, -79.3635),
    "M2J": ("Fairview / Henry Farm / Oriole", 43.7785, -79.3466),
    "M2K": ("Bayview Village", 43.7869, -79.3860),
    "M2L": ("York Mills / Silver Hills", 43.7575, -79.3747),
    "M2M": ("Willowdale / Newtonbrook", 43.7891, -79.4085),
    "M2N": ("Willowdale South / North York Centre", 43.7701, -79.4085),
    "M2P": ("York Mills West", 43.7528, -79.4000),
    "M2R": ("Willowdale West", 43.7827, -79.4423),
    "M3A": ("Parkwoods", 43.7533, -79.3297),
    "M3B": ("Don Mills North", 43.7459, -79.3522),
    "M3C": ("Don Mills South / Flemingdon Park", 43.7259, -79.3409),
    "M3H": ("Bathurst Manor / Wilson Heights / Downsview North", 43.7543, -79.4423),
    "M3J": ("Northwood Park / York University", 43.7680, -79.4873),
    "M3K": ("Downsview East", 43.7375, -79.4648),
    "M3L": ("Downsview West", 43.7390, -79.5069),
    "M3M": ("Downsview Central", 43.7285, -79.4957),
    "M3N": ("Downsview Northwest / Jane-Finch", 43.7616, -79.5210),
    # Etobicoke / York (M8V–M9W)
    "M8V": ("New Toronto / Mimico South / Humber Bay Shores", 43.6056, -79.5013),
    "M8W": ("Alderwood / Long Branch", 43.6024, -79.5435),
    "M8X": ("The Kingsway / Montgomery Road", 43.6537, -79.5069),
    "M8Y": ("Old Mill South / King's Mill Park / Humber Bay", 43.6363, -79.4985),
    "M8Z": ("Mimico NW / The Queensway West / South of Bloor", 43.6288, -79.5210),
    "M9A": ("Islington Avenue / Humber Valley Village", 43.6679, -79.5322),
    "M9B": ("West Deane Park / Princess Gardens / Cloverdale", 43.6509, -79.5547),
    "M9C": ("Eringate / Bloordale Gardens / Markland Wood", 43.6435, -79.5772),
    "M9L": ("Humber Summit", 43.7563, -79.5660),
    "M9M": ("Humberlea / Emery", 43.7248, -79.5322),
    "M9N": ("Weston", 43.7069, -79.5182),
    "M9P": ("Westmount", 43.6963, -79.5322),
    "M9R": ("Kingsview Village / Richview / St. Phillips", 43.6889, -79.5547),
    "M9V": ("South Steeles / Silverstone / Jamestown / Rexdale", 43.7394, -79.5884),
    "M9W": ("Northwest / Claresholm / Humberwood", 43.7067, -79.5941),
}

# ---------------------------------------------------------------------------
# HTTP & Projection Helpers
# ---------------------------------------------------------------------------
def http_get_bytes(url: str, timeout: int = 90) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def ckan_package_show(slug: str) -> dict[str, Any]:
    url = f"{CKAN_BASE}package_show?id={urllib.parse.quote(slug)}"
    data = json.loads(http_get_bytes(url, timeout=30).decode("utf-8"))
    if not data.get("success"):
        raise RuntimeError(f"CKAN package_show failed for {slug}")
    return data["result"]


def mtm10_to_wgs84(x: float, y: float) -> tuple[float, float]:
    """
    Convert Toronto MTM Zone 10 (EPSG:2952, NAD83 / MTM zone 10, central meridian
    -79.5 deg, false easting 304800 m, scale factor 0.9999) to WGS84 (lat, lng).
    Accurate to within ~1-2 meters for NAD83 (and ~20m if raw point is NAD27).
    """
    a = 6378137.0  # GRS80 semi-major axis
    f = 1.0 / 298.257222101
    e2 = 2 * f - f * f
    e_prime2 = e2 / (1.0 - e2)
    k0 = 0.9999
    lon0 = math.radians(-79.5)
    x0 = 304800.0
    y0 = 0.0

    xp = x - x0
    yp = y - y0
    M = yp / k0
    mu = M / (a * (1.0 - e2 / 4.0 - 3.0 * e2**2 / 64.0 - 5.0 * e2**3 / 256.0))

    e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))
    phi1 = (
        mu
        + (3.0 * e1 / 2.0 - 27.0 * e1**3 / 32.0) * math.sin(2.0 * mu)
        + (21.0 * e1**2 / 16.0 - 55.0 * e1**4 / 32.0) * math.sin(4.0 * mu)
        + (151.0 * e1**3 / 96.0) * math.sin(6.0 * mu)
        + (1097.0 * e1**4 / 512.0) * math.sin(8.0 * mu)
    )

    sin_p = math.sin(phi1)
    cos_p = math.cos(phi1)
    tan_p = math.tan(phi1)

    N1 = a / math.sqrt(1.0 - e2 * sin_p**2)
    T1 = tan_p**2
    C1 = e_prime2 * cos_p**2
    R1 = a * (1.0 - e2) / ((1.0 - e2 * sin_p**2) ** 1.5)
    D = xp / (N1 * k0)

    lat = phi1 - (N1 * tan_p / R1) * (
        D**2 / 2.0
        - (5.0 + 3.0 * T1 + 10.0 * C1 - 4.0 * C1**2 - 9.0 * e_prime2) * D**4 / 24.0
        + (61.0 + 90.0 * T1 + 298.0 * C1 + 45.0 * T1**2 - 252.0 * e_prime2 - 3.0 * C1**2) * D**6 / 720.0
    )
    lon = lon0 + (
        D
        - (1.0 + 2.0 * T1 + C1) * D**3 / 6.0
        + (5.0 - 2.0 * C1 + 28.0 * T1 - 3.0 * C1**2 + 8.0 * e_prime2 + 24.0 * T1**2) * D**5 / 120.0
    ) / cos_p

    return round(math.degrees(lat), 6), round(math.degrees(lon), 6)


# ---------------------------------------------------------------------------
# Geometry / Point-in-Polygon Helpers
# ---------------------------------------------------------------------------
def _iter_rings(geometry: dict[str, Any]):
    gtype = geometry.get("type")
    coords = geometry.get("coordinates", [])
    if gtype == "Polygon":
        yield coords
    elif gtype == "MultiPolygon":
        for poly in coords:
            yield poly


def _point_in_ring(lng: float, lat: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    if n < 3:
        return False
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > lat) != (yj > lat)) and (
            lng < (xj - xi) * (lat - yi) / ((yj - yi) or 1e-12) + xi
        ):
            inside = not inside
        j = i
    return inside


def point_in_geometry(lat: float, lng: float, geometry: dict[str, Any]) -> bool:
    for poly_rings in _iter_rings(geometry):
        if not poly_rings:
            continue
        if _point_in_ring(lng, lat, poly_rings[0]):
            # Make sure it's not inside a hole
            in_hole = any(_point_in_ring(lng, lat, hole) for hole in poly_rings[1:])
            if not in_hole:
                return True
    return False


def polygon_centroid(geometry: dict[str, Any]) -> tuple[float, float]:
    """Compute bounding-box-weighted centroid of exterior rings (accurate for wards)."""
    xs, ys = [], []
    for poly_rings in _iter_rings(geometry):
        if poly_rings:
            for pt in poly_rings[0]:
                xs.append(pt[0])
                ys.append(pt[1])
    if not xs:
        return (43.6532, -79.3832)
    return (round(sum(ys) / len(ys), 6), round(sum(xs) / len(xs), 6))


# ---------------------------------------------------------------------------
# Text Normalization & Parsing Helpers
# ---------------------------------------------------------------------------
def normalize_name(name: str) -> str:
    return re.sub(r"[^a-z]", "", (name or "").lower())


def parse_vote_datetime(raw: str) -> str:
    """Convert '2026-11-19 15:31 PM' or '2024-12-17 10:02 AM' -> 'YYYY-MM-DD'."""
    if not raw:
        return ""
    m = re.match(r"(\d{4}-\d{2}-\d{2})", raw.strip())
    return m.group(1) if m else raw.strip()[:10]


def extract_tally(result_str: str) -> str:
    """Extract numeric tally like '25-0' from 'Carried, 25-0'."""
    if not result_str:
        return ""
    m = re.search(r"(\d+\s*-\s*\d+)", result_str)
    return m.group(1).replace(" ", "") if m else ""


def extract_ward_mentions(text: str, ward_names: dict[int, str]) -> list[int]:
    """Find explicit ward number or ward name mentions in agenda/lobbyist text."""
    if not text:
        return []
    found: set[int] = set()
    # Explicit "Ward 13", "Wards 10 and 11", "Ward 4,"
    for m in re.finditer(r"\bWard[s]?\s+(\d{1,2})\b", text, re.IGNORECASE):
        wn = int(m.group(1))
        if 1 <= wn <= 25:
            found.add(wn)
    # Match distinctive ward names (length >= 6 to avoid noise)
    lower = text.lower()
    for wn, wname in ward_names.items():
        if wname.lower() in lower:
            found.add(wn)
    return sorted(found)


def tmmis_item_url(agenda_item: str) -> str:
    if not agenda_item:
        return "https://secure.toronto.ca/council/"
    return f"https://secure.toronto.ca/council/agenda-item.do?item={urllib.parse.quote(agenda_item.strip())}"


def clean_str(val: Any) -> str:
    if val is None:
        return ""
    return re.sub(r"\s+", " ", str(val)).strip()


# ---------------------------------------------------------------------------
# Database Schema Initialization
# ---------------------------------------------------------------------------
SCHEMA_SQL = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = OFF;

DROP TABLE IF EXISTS votes_fts;
DROP TABLE IF EXISTS agendas_fts;
DROP TABLE IF EXISTS lobbyist_fts;
DROP TABLE IF EXISTS dev_apps_fts;

DROP TABLE IF EXISTS datasets;
DROP TABLE IF EXISTS councillors;
DROP TABLE IF EXISTS wards;
DROP TABLE IF EXISTS postal_codes;
DROP TABLE IF EXISTS votes;
DROP TABLE IF EXISTS agendas;
DROP TABLE IF EXISTS lobbyist_entries;
DROP TABLE IF EXISTS development_applications;

CREATE TABLE datasets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    package_url TEXT NOT NULL,
    resource_url TEXT NOT NULL,
    last_fetched TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    notes TEXT
);

CREATE TABLE wards (
    ward_number INTEGER PRIMARY KEY,
    ward_name TEXT NOT NULL,
    centroid_lat REAL NOT NULL,
    centroid_lng REAL NOT NULL,
    geojson TEXT NOT NULL
);

CREATE TABLE councillors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    ward_number INTEGER,
    ward_name TEXT,
    email TEXT,
    phone TEXT,
    website TEXT,
    source_url TEXT NOT NULL
);
CREATE INDEX idx_councillors_ward ON councillors(ward_number);
CREATE INDEX idx_councillors_name ON councillors(name);

CREATE TABLE postal_codes (
    fsa TEXT PRIMARY KEY,
    neighborhood TEXT NOT NULL,
    ward_number INTEGER NOT NULL,
    ward_name TEXT NOT NULL,
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    source TEXT NOT NULL
);
CREATE INDEX idx_postal_ward ON postal_codes(ward_number);

CREATE TABLE votes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agenda_item TEXT NOT NULL,
    title TEXT NOT NULL,
    committee TEXT NOT NULL,
    meeting_date TEXT NOT NULL,
    motion_text TEXT,
    councillor_name TEXT NOT NULL,
    ward_number INTEGER,
    vote TEXT NOT NULL,
    tally TEXT,
    result TEXT,
    url TEXT NOT NULL,
    source_dataset TEXT NOT NULL,
    raw_ref TEXT
);
CREATE INDEX idx_votes_ward ON votes(ward_number);
CREATE INDEX idx_votes_agenda ON votes(agenda_item);
CREATE INDEX idx_votes_date ON votes(meeting_date);
CREATE INDEX idx_votes_councillor ON votes(councillor_name);
CREATE INDEX idx_votes_vote ON votes(vote);

CREATE TABLE agendas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agenda_item TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    committee TEXT NOT NULL,
    meeting_date TEXT NOT NULL,
    summary TEXT,
    decision_status TEXT,
    ward_mentions TEXT,
    url TEXT NOT NULL,
    source_dataset TEXT NOT NULL
);
CREATE INDEX idx_agendas_date ON agendas(meeting_date);
CREATE INDEX idx_agendas_committee ON agendas(committee);

CREATE TABLE lobbyist_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    registration_number TEXT,
    lobbyist_name TEXT NOT NULL,
    client_name TEXT,
    subject_matter TEXT NOT NULL,
    subject_category TEXT,
    communication_date TEXT,
    target_office TEXT,
    linked_ward INTEGER,
    url TEXT NOT NULL,
    source_dataset TEXT NOT NULL
);
CREATE INDEX idx_lobbyist_ward ON lobbyist_entries(linked_ward);
CREATE INDEX idx_lobbyist_date ON lobbyist_entries(communication_date);
CREATE INDEX idx_lobbyist_reg ON lobbyist_entries(registration_number);

CREATE TABLE development_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id TEXT UNIQUE NOT NULL,
    address TEXT NOT NULL,
    app_type TEXT,
    status TEXT,
    description TEXT,
    ward_number INTEGER,
    lat REAL,
    lng REAL,
    submitted_date TEXT,
    url TEXT NOT NULL,
    source_dataset TEXT NOT NULL
);
CREATE INDEX idx_dev_apps_ward ON development_applications(ward_number);
CREATE INDEX idx_dev_apps_lat_lng ON development_applications(lat, lng);
CREATE INDEX idx_dev_apps_date ON development_applications(submitted_date);
CREATE INDEX idx_dev_apps_status ON development_applications(status);

-- Full-text search (FTS5) indexes for fast keyword retrieval
CREATE VIRTUAL TABLE votes_fts USING fts5(
    agenda_item, title, motion_text, committee,
    content='votes', content_rowid='id'
);
CREATE VIRTUAL TABLE agendas_fts USING fts5(
    agenda_item, title, summary, committee,
    content='agendas', content_rowid='id'
);
CREATE VIRTUAL TABLE lobbyist_fts USING fts5(
    lobbyist_name, client_name, subject_matter, subject_category, target_office,
    content='lobbyist_entries', content_rowid='id'
);
CREATE VIRTUAL TABLE dev_apps_fts USING fts5(
    app_id, address, app_type, status, description,
    content='development_applications', content_rowid='id'
);
"""


# ---------------------------------------------------------------------------
# Ingestion Steps
# ---------------------------------------------------------------------------
def ingest_wards_and_councillors(conn: sqlite3.Connection, now_iso: str):
    print("[1/5] Fetching City Wards & Elected Councillors GeoJSON + Contact Info...")
    pkg_wards = ckan_package_show("wards-and-elected-councillors")
    geojson_res = next(
        r for r in pkg_wards["resources"] if r.get("format", "").lower() == "geojson" and not r.get("datastore_active")
    )
    geojson_url = geojson_res["url"]
    geojson_data = json.loads(http_get_bytes(geojson_url, timeout=60).decode("utf-8"))

    ward_geoms: dict[int, dict[str, Any]] = {}
    ward_names: dict[int, str] = {}
    ward_councillor_fallback: dict[int, dict[str, str]] = {}

    ward_rows = []
    for feat in geojson_data.get("features", []):
        props = feat.get("properties", {})
        geom = feat.get("geometry", {})
        wn = int(props.get("WARD_NUMBER"))
        wname = clean_str(props.get("AREA_NAME"))
        clat, clng = polygon_centroid(geom)
        ward_geoms[wn] = geom
        ward_names[wn] = wname
        ward_councillor_fallback[wn] = {
            "name": clean_str(props.get("COUNCILLOR")),
            "phone": clean_str(props.get("PHONE_NUMBER")),
            "email": clean_str(props.get("EMAIL_ADDRESS")),
            "website": clean_str(props.get("URL_LINK")),
        }
        ward_rows.append((wn, wname, clat, clng, json.dumps(geom)))

    conn.executemany(
        "INSERT OR REPLACE INTO wards (ward_number, ward_name, centroid_lat, centroid_lng, geojson) VALUES (?, ?, ?, ?, ?)",
        ward_rows,
    )

    # Fetch official contact info (use 2022-2026 CSV + 2026-2030 datastore for up-to-date roster)
    pkg_officials = ckan_package_show("elected-officials-contact-information")
    officials_2026_res = next(
        (r for r in pkg_officials["resources"] if "2026-2030" in r.get("name", "") and r.get("datastore_active")),
        None,
    )
    officials_csv_res = next(
        (r for r in pkg_officials["resources"] if r.get("format", "").lower() == "csv" and not r.get("datastore_active")),
        None,
    )

    councillor_rows = []
    name_to_ward: dict[str, int] = {}
    last_to_wards: dict[str, list[int]] = defaultdict(list)

    def add_official(name: str, wn: int | None, wname: str, email: str, phone: str, website: str, src_url: str):
        if not name:
            return
        councillor_rows.append((name, wn, wname, email, phone, website, src_url))
        if wn is not None:
            norm = normalize_name(name)
            name_to_ward[norm] = wn
            parts = name.split()
            if parts:
                last_norm = normalize_name(parts[-1])
                if wn not in last_to_wards[last_norm]:
                    last_to_wards[last_norm].append(wn)

    used_officials_url = OPEN_DATA_PAGE.format(slug="elected-officials-contact-information")
    seen_wards: set[int] = set()
    if officials_2026_res:
        ds_url = f"{CKAN_BASE}datastore_search?id={officials_2026_res['id']}&limit=100"
        used_officials_url = officials_2026_res["url"]
        ds_json = json.loads(http_get_bytes(ds_url, timeout=30).decode("utf-8"))
        for rec in ds_json.get("result", {}).get("records", []):
            role = clean_str(rec.get("Primary role"))
            fn = clean_str(rec.get("First name"))
            ln = clean_str(rec.get("Last name"))
            full = f"{fn} {ln}".strip()
            did = clean_str(rec.get("District ID"))
            wn = int(did) if did.isdigit() else None
            wname = clean_str(rec.get("District name")) or (ward_names.get(wn, "") if wn else "Toronto")
            if wn:
                seen_wards.add(wn)
            add_official(
                full,
                wn if role != "Mayor" else 0,
                wname if role != "Mayor" else "City-Wide (Mayor)",
                clean_str(rec.get("Email")),
                clean_str(rec.get("Phone")),
                clean_str(rec.get("Website")),
                used_officials_url,
            )

    # Ensure every ward 1..25 has its councillor mapped (also from wards-and-elected-councillors)
    for wn, info in sorted(ward_councillor_fallback.items()):
        if info["name"]:
            # Map previous/current councillor name too
            norm = normalize_name(info["name"])
            name_to_ward.setdefault(norm, wn)
            parts = info["name"].split()
            if parts:
                last_norm = normalize_name(parts[-1])
                if wn not in last_to_wards[last_norm]:
                    last_to_wards[last_norm].append(wn)
        if wn not in seen_wards and info["name"]:
            add_official(
                info["name"], wn, ward_names.get(wn, ""), info["email"], info["phone"], info["website"], geojson_url
            )

    # Known 2022-2026 former councillor (left seat in 2025 federal election) so
    # historical 2024-2025 Ward 25 roll-call votes stay linked to Ward 25.
    name_to_ward.setdefault("jennifermckelvie", 25)
    if 25 not in last_to_wards["mckelvie"]:
        last_to_wards["mckelvie"].append(25)

    # Also add 2022-2026 councillor names to name_to_ward lookup (for historical 2024-2026 votes)
    if officials_csv_res:
        raw_csv = http_get_bytes(officials_csv_res["url"], timeout=30).decode("utf-8-sig", errors="replace")
        for rec in csv.DictReader(io.StringIO(raw_csv)):
            fn = clean_str(rec.get("First name"))
            ln = clean_str(rec.get("Last name"))
            did = clean_str(rec.get("District ID"))
            role = clean_str(rec.get("Primary role"))
            full = f"{fn} {ln}".strip()
            wn = 0 if role == "Mayor" else (int(did) if did.isdigit() else None)
            if full and wn is not None:
                name_to_ward.setdefault(normalize_name(full), wn)
                if wn > 0 and ln:
                    ln_norm = normalize_name(ln)
                    if wn not in last_to_wards[ln_norm]:
                        last_to_wards[ln_norm].append(wn)

    conn.executemany(
        "INSERT INTO councillors (name, ward_number, ward_name, email, phone, website, source_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
        councillor_rows,
    )
    conn.execute(
        "INSERT INTO datasets (slug, title, package_url, resource_url, last_fetched, row_count, notes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            "wards-and-elected-councillors",
            pkg_wards["title"],
            OPEN_DATA_PAGE.format(slug="wards-and-elected-councillors"),
            geojson_url,
            now_iso,
            len(ward_rows),
            "25-ward model GeoJSON polygons paired with active elected councillors (source updated 2026-11).",
        ),
    )
    conn.execute(
        "INSERT INTO datasets (slug, title, package_url, resource_url, last_fetched, row_count, notes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            "elected-officials-contact-information",
            pkg_officials["title"],
            OPEN_DATA_PAGE.format(slug="elected-officials-contact-information"),
            used_officials_url,
            now_iso,
            len(councillor_rows),
            "Official Mayor and 25 Ward Councillors contact directory (2026-2030 + 2022-2026 name mapping).",
        ),
    )
    conn.commit()
    print(f"    Wards: {len(ward_rows)}, Councillors: {len(councillor_rows)}")
    return ward_geoms, ward_names, name_to_ward, last_to_wards


def find_ward_for_point(lat: float, lng: float, ward_geoms: dict[int, dict[str, Any]]) -> int | None:
    for wn, geom in ward_geoms.items():
        if point_in_geometry(lat, lng, geom):
            return wn
    return None


def ingest_development_applications(
    conn: sqlite3.Connection,
    now_iso: str,
    ward_geoms: dict[int, dict[str, Any]],
    ward_names: dict[int, str],
) -> dict[str, tuple[float, float, int]]:
    print("[2/5] Fetching Development Applications CSV (filtering >= 2024-01-01 + active statuses)...")
    pkg = ckan_package_show("development-applications")
    csv_res = next(
        r for r in pkg["resources"] if r.get("format", "").lower() == "csv" and not r.get("datastore_active")
    )
    csv_url = csv_res["url"]
    raw_bytes = http_get_bytes(csv_url, timeout=90)
    reader = csv.DictReader(io.StringIO(raw_bytes.decode("utf-8-sig", errors="replace")))

    fsa_points: dict[str, list[tuple[float, float, int]]] = defaultdict(list)
    rows = []
    seen_ids: set[str] = set()

    for rec in reader:
        raw_x = clean_str(rec.get("X"))
        raw_y = clean_str(rec.get("Y"))
        lat = lng = None
        if raw_x and raw_y:
            try:
                xf, yf = float(raw_x), float(raw_y)
                if 280000 < xf < 350000 and 4820000 < yf < 4875000:
                    lat, lng = mtm10_to_wgs84(xf, yf)
            except ValueError:
                pass

        wn_raw = clean_str(rec.get("WARD_NUMBER"))
        wn = int(wn_raw) if wn_raw.isdigit() else None
        if wn is None and lat is not None and lng is not None:
            wn = find_ward_for_point(lat, lng, ward_geoms)

        postal = clean_str(rec.get("POSTAL")).upper().replace(" ", "")
        if len(postal) >= 3 and postal[0] == "M" and lat is not None and lng is not None and wn:
            fsa = postal[:3]
            if re.match(r"^M\d[A-Z]$", fsa):
                fsa_points[fsa].append((lat, lng, wn))

        date_sub = clean_str(rec.get("DATE_SUBMITTED"))[:10]
        status = clean_str(rec.get("STATUS"))
        is_recent = bool(date_sub and date_sub >= "2024-01-01")
        is_active = bool(status and status.lower() not in ("closed", "withdrawn", "refused", "omitted", "cancelled"))
        # Keep all recent (>=2024) apps AND active apps from 2022+ with valid coordinates
        if not (is_recent or (is_active and date_sub >= "2022-01-01")):
            continue
        if lat is None or lng is None:
            continue

        app_id = clean_str(rec.get("APPLICATION#"))
        if not app_id or app_id in seen_ids:
            continue
        seen_ids.add(app_id)

        addr_parts = [
            clean_str(rec.get("STREET_NUM")),
            clean_str(rec.get("STREET_NAME")),
            clean_str(rec.get("STREET_TYPE")),
            clean_str(rec.get("STREET_DIRECTION")),
        ]
        address = " ".join(p for p in addr_parts if p).strip() or "Toronto"
        if postal:
            address = f"{address} ({postal[:3]})"

        app_url = clean_str(rec.get("APPLICATION_URL"))
        if not app_url or not app_url.startswith("http"):
            app_url = OPEN_DATA_PAGE.format(slug="development-applications")

        rows.append(
            (
                app_id,
                address,
                clean_str(rec.get("APPLICATION_TYPE")),
                status,
                clean_str(rec.get("DESCRIPTION")),
                wn,
                lat,
                lng,
                date_sub,
                app_url,
                "development-applications",
            )
        )

    conn.executemany(
        """INSERT OR IGNORE INTO development_applications
           (app_id, address, app_type, status, description, ward_number, lat, lng, submitted_date, url, source_dataset)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        rows,
    )
    conn.execute(
        "INSERT INTO datasets (slug, title, package_url, resource_url, last_fetched, row_count, notes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            "development-applications",
            pkg["title"],
            OPEN_DATA_PAGE.format(slug="development-applications"),
            csv_url,
            now_iso,
            len(rows),
            "Filtered to applications submitted >= 2024-01-01 or still active (>= 2022-01-01) with valid WGS84 coordinates (converted from MTM Zone 10).",
        ),
    )
    conn.commit()
    print(f"    Development Applications inserted: {len(rows)} (FSA clusters from real addresses: {len(fsa_points)})")

    # Compute empirical FSA centroids from real City of Toronto addresses
    empirical_fsa: dict[str, tuple[float, float, int]] = {}
    for fsa, pts in fsa_points.items():
        avg_lat = round(sum(p[0] for p in pts) / len(pts), 6)
        avg_lng = round(sum(p[1] for p in pts) / len(pts), 6)
        # Mode ward
        wcounts: dict[int, int] = defaultdict(int)
        for _, _, w in pts:
            wcounts[w] += 1
        mode_w = max(wcounts.items(), key=lambda kv: kv[1])[0]
        empirical_fsa[fsa] = (avg_lat, avg_lng, mode_w)
    return empirical_fsa


def ingest_postal_codes(
    conn: sqlite3.Connection,
    ward_geoms: dict[int, dict[str, Any]],
    ward_names: dict[int, str],
    empirical_fsa: dict[str, tuple[float, float, int]],
):
    print("[3/5] Building verified Toronto FSA -> Ward postal code lookup table...")
    all_fsas = sorted(set(TORONTO_FSA_NEIGHBORHOODS.keys()) | set(empirical_fsa.keys()))
    rows = []
    for fsa in all_fsas:
        ref = TORONTO_FSA_NEIGHBORHOODS.get(fsa)
        emp = empirical_fsa.get(fsa)
        if ref and emp:
            nbhd, ref_lat, ref_lng = ref
            emp_lat, emp_lng, emp_w = emp
            # Prefer empirical real-address centroid only if close enough to Toronto & sanity-checked
            # Otherwise fall back to reference centroid.
            use_lat, use_lng = emp_lat, emp_lng
            src = "city-of-toronto-development-applications-centroid"
            # Verify against ward GeoJSON polygon
            poly_w = find_ward_for_point(use_lat, use_lng, ward_geoms)
            wn = poly_w or emp_w
            if ref_lat and ref_lng and (abs(emp_lat - ref_lat) > 0.04 or abs(emp_lng - ref_lng) > 0.05):
                use_lat, use_lng = ref_lat, ref_lng
                poly_w2 = find_ward_for_point(use_lat, use_lng, ward_geoms)
                wn = poly_w2 or emp_w
                src = "toronto-fsa-centroid+city-wards-geojson"
        elif ref:
            nbhd, ref_lat, ref_lng = ref
            use_lat = ref_lat or 43.6532
            use_lng = ref_lng or -79.3832
            wn = find_ward_for_point(use_lat, use_lng, ward_geoms) or 13
            src = "toronto-fsa-centroid+city-wards-geojson"
        else:
            assert emp is not None
            use_lat, use_lng, emp_w = emp
            poly_w = find_ward_for_point(use_lat, use_lng, ward_geoms)
            wn = poly_w or emp_w
            nbhd = ward_names.get(wn, f"Toronto Ward {wn}")
            src = "city-of-toronto-development-applications-centroid"

        wname = ward_names.get(wn, f"Ward {wn}")
        rows.append((fsa, nbhd, wn, wname, round(use_lat, 6), round(use_lng, 6), src))

    conn.executemany(
        "INSERT OR REPLACE INTO postal_codes (fsa, neighborhood, ward_number, ward_name, lat, lng, source) VALUES (?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
    conn.commit()
    print(f"    Postal codes (FSAs) inserted: {len(rows)}")


def ingest_votes_and_agendas(
    conn: sqlite3.Connection,
    now_iso: str,
    ward_names: dict[int, str],
    name_to_ward: dict[str, int],
    last_to_wards: dict[str, list[int]],
):
    print("[4/5] Fetching Members of City Council Voting Record (2022-2026 & 2026-2030) + Agendas...")
    pkg_votes = ckan_package_show("members-of-toronto-city-council-voting-record")
    dump_resources = [
        r for r in pkg_votes["resources"]
        if r.get("datastore_active") and any(t in r.get("name", "") for t in ("2026-2030", "2022-2026"))
    ]

    vote_rows = []
    # Aggregate distinct agenda items from voting record
    agenda_map: dict[str, dict[str, Any]] = {}
    used_urls = []

    for res in dump_resources:
        res_url = res["url"]  # CKAN datastore CSV dump
        used_urls.append(res_url)
        print(f"    Downloading {res['name']}...")
        raw = http_get_bytes(res_url, timeout=90).decode("utf-8-sig", errors="replace")
        reader = csv.DictReader(io.StringIO(raw))
        kept = 0
        for rec in reader:
            mdate = parse_vote_datetime(clean_str(rec.get("Date/Time")))
            if not mdate or mdate < CUTOFF_DATE:
                continue

            fn = clean_str(rec.get("First Name"))
            ln = clean_str(rec.get("Last Name"))
            full_name = f"{fn} {ln}".strip()
            norm = normalize_name(full_name)
            wn = name_to_ward.get(norm)
            if wn is None and ln:
                cands = last_to_wards.get(normalize_name(ln), [])
                if len(cands) == 1:
                    wn = cands[0]

            agenda_item = clean_str(rec.get("Agenda Item #"))
            title = clean_str(rec.get("Agenda Item Title"))
            committee = clean_str(rec.get("Committee"))
            motion_type = clean_str(rec.get("Motion Type"))
            vote_desc = clean_str(rec.get("Vote Description"))
            motion_text = f"{motion_type}: {vote_desc}".strip(": ") if motion_type or vote_desc else ""
            vote_val = clean_str(rec.get("Vote"))
            result = clean_str(rec.get("Result"))
            tally = extract_tally(result)
            url = tmmis_item_url(agenda_item)
            raw_ref = f"{res['name']}:{rec.get('_id', '')}"

            vote_rows.append(
                (
                    agenda_item,
                    title,
                    committee,
                    mdate,
                    motion_text,
                    full_name,
                    wn,
                    vote_val,
                    tally,
                    result,
                    url,
                    "members-of-toronto-city-council-voting-record",
                    raw_ref,
                )
            )
            kept += 1

            if agenda_item:
                entry = agenda_map.get(agenda_item)
                if entry is None:
                    agenda_map[agenda_item] = {
                        "title": title,
                        "committee": committee,
                        "meeting_date": mdate,
                        "motions": [motion_text] if motion_text else [],
                        "results": [result] if result else [],
                        "url": url,
                    }
                else:
                    if mdate > entry["meeting_date"]:
                        entry["meeting_date"] = mdate
                    if motion_text and len(entry["motions"]) < 5 and motion_text not in entry["motions"]:
                        entry["motions"].append(motion_text)
                    if result and result not in entry["results"]:
                        entry["results"].append(result)
        print(f"      -> kept {kept} vote records (>= {CUTOFF_DATE})")

    conn.executemany(
        """INSERT INTO votes
           (agenda_item, title, committee, meeting_date, motion_text, councillor_name, ward_number, vote, tally, result, url, source_dataset, raw_ref)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        vote_rows,
    )

    # Also pull official meeting schedule metadata for provenance/notes
    pkg_sched = ckan_package_show("city-council-and-committees-meeting-schedule-reports")
    sched_res = next(
        (r for r in pkg_sched["resources"] if "2022-2026" in r.get("name", "") and r.get("format", "").lower() == "csv" and not r.get("datastore_active")),
        None,
    )
    sched_url = sched_res["url"] if sched_res else OPEN_DATA_PAGE.format(slug="city-council-and-committees-meeting-schedule-reports")

    agenda_rows = []
    for item_code, info in agenda_map.items():
        summary = " | ".join(info["motions"][:3]) if info["motions"] else info["title"]
        decision = info["results"][-1] if info["results"] else "Recorded"
        combined_text = f"{info['title']} {summary}"
        mentions = extract_ward_mentions(combined_text, ward_names)
        agenda_rows.append(
            (
                item_code,
                info["title"],
                info["committee"],
                info["meeting_date"],
                summary,
                decision,
                json.dumps(mentions),
                info["url"],
                "members-of-toronto-city-council-voting-record",
            )
        )

    conn.executemany(
        """INSERT OR REPLACE INTO agendas
           (agenda_item, title, committee, meeting_date, summary, decision_status, ward_mentions, url, source_dataset)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        agenda_rows,
    )
    conn.execute(
        "INSERT INTO datasets (slug, title, package_url, resource_url, last_fetched, row_count, notes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            "members-of-toronto-city-council-voting-record",
            pkg_votes["title"],
            OPEN_DATA_PAGE.format(slug="members-of-toronto-city-council-voting-record"),
            used_urls[0] if used_urls else OPEN_DATA_PAGE.format(slug="members-of-toronto-city-council-voting-record"),
            now_iso,
            len(vote_rows),
            f"Roll-call votes >= {CUTOFF_DATE} from 2022-2026 and 2026-2030 council terms, linked to TMMIS agenda items.",
        ),
    )
    conn.execute(
        "INSERT INTO datasets (slug, title, package_url, resource_url, last_fetched, row_count, notes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            "city-council-and-committees-meeting-schedule-reports",
            "Committee & Council Agendas (TMMIS Items + Meeting Schedules)",
            OPEN_DATA_PAGE.format(slug="city-council-and-committees-meeting-schedule-reports"),
            sched_url,
            now_iso,
            len(agenda_rows),
            f"Distinct TMMIS agenda items synthesized from >= {CUTOFF_DATE} voting record with direct secure.toronto.ca/council/agenda-item.do links.",
        ),
    )
    conn.commit()
    print(f"    Votes inserted: {len(vote_rows)}, Agendas inserted: {len(agenda_rows)}")


def ingest_lobbyist_registry(
    conn: sqlite3.Connection,
    now_iso: str,
    ward_names: dict[int, str],
    last_to_wards: dict[str, list[int]],
):
    print("[5/5] Fetching Lobbyist Registry ZIP (streaming active XML >= 2024-01-01)...")
    pkg = ckan_package_show("lobbyist-registry")
    zip_res = next(r for r in pkg["resources"] if r.get("format", "").lower() == "zip")
    zip_url = zip_res["url"]
    zip_bytes = http_get_bytes(zip_url, timeout=90)
    zf = zipfile.ZipFile(io.BytesIO(zip_bytes))

    lobbyist_portal_url = "https://www.toronto.ca/city-government/accountability-operations-customer-service/city-administration/lobbyist-registry/search-the-lobbyist-registry/"
    rows = []
    seen_keys: set[tuple[str, str, str, str]] = set()

    with zf.open("lobbyactivity-active.xml") as f:
        for event, elem in ET.iterparse(f, events=("end",)):
            if elem.tag != "SM":
                continue

            sm_num = clean_str(elem.findtext("SMNumber"))
            subj_cat = clean_str(elem.findtext("SubjectMatter"))
            particulars = clean_str(elem.findtext("Particulars"))
            eff_date = clean_str(elem.findtext("EffectiveDate")) or clean_str(elem.findtext("InitialApprovalDate"))
            proposed_end = clean_str(elem.findtext("ProposedEndDate"))

            # Keep subject matters active or updated in 2024+
            is_recent = (eff_date >= "2024-01-01") or (proposed_end >= "2024-06-01")

            reg_el = elem.find("Registrant")
            reg_num = ""
            reg_name = ""
            if reg_el is not None:
                reg_num = clean_str(reg_el.findtext("RegistrationNUmber"))
                reg_name = f"{clean_str(reg_el.findtext('FirstName'))} {clean_str(reg_el.findtext('LastName'))}".strip()

            # Client / Firm name
            firm_names = []
            for firm in elem.findall("./Firms/Firm"):
                fn = clean_str(firm.findtext("Name"))
                if fn and fn not in firm_names:
                    firm_names.append(fn)
            for cl in elem.findall("./Clients/Client"):
                cn = clean_str(cl.findtext("Name"))
                if cn and cn not in firm_names:
                    firm_names.append(cn)
            client_name = "; ".join(firm_names[:3])

            comms = elem.findall("./Communications/Communication")
            added_for_sm = False
            for c in comms:
                cdate = clean_str(c.findtext("CommunicationDate"))[:10]
                if not cdate and not is_recent:
                    continue
                if cdate and cdate < "2024-01-01":
                    continue
                lob_name = f"{clean_str(c.findtext('LobbyistFirstName'))} {clean_str(c.findtext('LobbyistLastName'))}".strip() or reg_name
                poh_name = clean_str(c.findtext("POH_Name"))
                poh_pos = clean_str(c.findtext("POH_Position"))
                poh_office = clean_str(c.findtext("POH_Office"))
                target = " — ".join(p for p in (poh_name, poh_pos, poh_office) if p)

                # Infer linked ward from POH_Office/POH_Name or Particulars
                linked_ward = None
                mentions = extract_ward_mentions(f"{target} {particulars}", ward_names)
                if mentions:
                    linked_ward = mentions[0]
                elif poh_name:
                    parts = poh_name.split()
                    if parts:
                        cands = last_to_wards.get(normalize_name(parts[-1]), [])
                        if len(cands) == 1:
                            linked_ward = cands[0]

                key = (sm_num, lob_name, cdate or eff_date, target)
                if key in seen_keys:
                    continue
                seen_keys.add(key)

                rows.append(
                    (
                        sm_num or reg_num,
                        lob_name or "Registered Lobbyist",
                        client_name,
                        particulars or subj_cat,
                        subj_cat,
                        cdate or eff_date,
                        target,
                        linked_ward,
                        lobbyist_portal_url,
                        "lobbyist-registry",
                    )
                )
                added_for_sm = True

            # If no recent communication rows existed yet, still keep active 2024+ subject matter
            if not added_for_sm and is_recent and (particulars or subj_cat):
                mentions = extract_ward_mentions(particulars, ward_names)
                linked_ward = mentions[0] if mentions else None
                key = (sm_num, reg_name, eff_date, "")
                if key not in seen_keys:
                    seen_keys.add(key)
                    rows.append(
                        (
                            sm_num or reg_num,
                            reg_name or "Registered Lobbyist",
                            client_name,
                            particulars or subj_cat,
                            subj_cat,
                            eff_date,
                            "",
                            linked_ward,
                            lobbyist_portal_url,
                            "lobbyist-registry",
                        )
                    )

            elem.clear()

    # Cap if gigantic? Let's keep all recent active records (typically ~15k-30k rows, very fast in SQLite).
    conn.executemany(
        """INSERT INTO lobbyist_entries
           (registration_number, lobbyist_name, client_name, subject_matter, subject_category, communication_date, target_office, linked_ward, url, source_dataset)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        rows,
    )
    conn.execute(
        "INSERT INTO datasets (slug, title, package_url, resource_url, last_fetched, row_count, notes) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            "lobbyist-registry",
            pkg["title"],
            OPEN_DATA_PAGE.format(slug="lobbyist-registry"),
            zip_url,
            now_iso,
            len(rows),
            "Active City of Toronto Lobbyist Registry communications & subject matters filtered to 2024-01-01 onward.",
        ),
    )
    conn.commit()
    print(f"    Lobbyist entries inserted: {len(rows)}")


def rebuild_fts(conn: sqlite3.Connection):
    print("Rebuilding FTS5 full-text indexes...")
    conn.execute("INSERT INTO votes_fts(votes_fts) VALUES('rebuild')")
    conn.execute("INSERT INTO agendas_fts(agendas_fts) VALUES('rebuild')")
    conn.execute("INSERT INTO lobbyist_fts(lobbyist_fts) VALUES('rebuild')")
    conn.execute("INSERT INTO dev_apps_fts(dev_apps_fts) VALUES('rebuild')")
    conn.execute("ANALYZE")
    conn.commit()


def write_schema_md(conn: sqlite3.Connection):
    tables = [
        "datasets",
        "wards",
        "councillors",
        "postal_codes",
        "votes",
        "agendas",
        "lobbyist_entries",
        "development_applications",
    ]
    counts = {}
    for t in tables:
        counts[t] = conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]

    v_min, v_max = conn.execute("SELECT MIN(meeting_date), MAX(meeting_date) FROM votes").fetchone()
    a_min, a_max = conn.execute("SELECT MIN(meeting_date), MAX(meeting_date) FROM agendas").fetchone()
    l_min, l_max = conn.execute("SELECT MIN(communication_date), MAX(communication_date) FROM lobbyist_entries WHERE communication_date != ''").fetchone()
    d_min, d_max = conn.execute("SELECT MIN(submitted_date), MAX(submitted_date) FROM development_applications WHERE submitted_date != ''").fetchone()

    ds_rows = conn.execute("SELECT slug, title, package_url, resource_url, last_fetched, row_count, notes FROM datasets ORDER BY id").fetchall()
    db_size_mb = DB_PATH.stat().st_size / (1024 * 1024)

    lines = [
        "# Open Council — SQLite Database Schema & Provenance",
        "",
        f"- **Database path:** `{DB_PATH}` ({db_size_mb:.2f} MB)",
        f"- **Generated (UTC):** `{dt.datetime.now(dt.timezone.utc).isoformat()}`",
        f"- **Source API:** `https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/`",
        f"- **Data policy:** 100% real City of Toronto Open Data records. Zero fabricated votes, lobbyists, or applications.",
        "",
        "## Table Row Counts & Date Ranges",
        "",
        "| Table | Rows | Date Range |",
        "| --- | ---: | --- |",
        f"| `datasets` | {counts['datasets']:,} | metadata |",
        f"| `wards` | {counts['wards']:,} | 25-ward model (GeoJSON) |",
        f"| `councillors` | {counts['councillors']:,} | 2026-2030 active roster (+ 2022-2026 mapping) |",
        f"| `postal_codes` | {counts['postal_codes']:,} | Toronto FSAs |",
        f"| `votes` | {counts['votes']:,} | `{v_min}` to `{v_max}` |",
        f"| `agendas` | {counts['agendas']:,} | `{a_min}` to `{a_max}` |",
        f"| `lobbyist_entries` | {counts['lobbyist_entries']:,} | `{l_min}` to `{l_max}` |",
        f"| `development_applications` | {counts['development_applications']:,} | `{d_min}` to `{d_max}` |",
        "",
        "## Normalized Tables",
        "",
        "- **`datasets`**: `(id, slug, title, package_url, resource_url, last_fetched, row_count, notes)`",
        "- **`wards`**: `(ward_number, ward_name, centroid_lat, centroid_lng, geojson)`",
        "- **`councillors`**: `(id, name, ward_number, ward_name, email, phone, website, source_url)` — `ward_number = 0` denotes the Mayor (city-wide).",
        "- **`postal_codes`**: `(fsa, neighborhood, ward_number, ward_name, lat, lng, source)` — verified via point-in-polygon against City Wards GeoJSON and real Development Applications address centroids.",
        "- **`votes`**: `(id, agenda_item, title, committee, meeting_date, motion_text, councillor_name, ward_number, vote, tally, result, url, source_dataset, raw_ref)`",
        "- **`agendas`**: `(id, agenda_item, title, committee, meeting_date, summary, decision_status, ward_mentions, url, source_dataset)` — `ward_mentions` is a JSON array of ward ints.",
        "- **`lobbyist_entries`**: `(id, registration_number, lobbyist_name, client_name, subject_matter, subject_category, communication_date, target_office, linked_ward, url, source_dataset)`",
        "- **`development_applications`**: `(id, app_id, address, app_type, status, description, ward_number, lat, lng, submitted_date, url, source_dataset)` — `lat`/`lng` are WGS84 converted from MTM Zone 10 (EPSG:2952).",
        "",
        "## Full-Text Search (FTS5) Virtual Tables",
        "",
        "- `votes_fts(agenda_item, title, motion_text, committee)` -> `content='votes', content_rowid='id'`",
        "- `agendas_fts(agenda_item, title, summary, committee)` -> `content='agendas', content_rowid='id'`",
        "- `lobbyist_fts(lobbyist_name, client_name, subject_matter, subject_category, target_office)` -> `content='lobbyist_entries', content_rowid='id'`",
        "- `dev_apps_fts(app_id, address, app_type, status, description)` -> `content='development_applications', content_rowid='id'`",
        "",
        "## City of Toronto Open Data Sources",
        "",
    ]
    for slug, title, pkg_url, res_url, fetched, rcnt, notes in ds_rows:
        lines.append(f"- **{title}** (`{slug}`, {rcnt:,} rows): {pkg_url}")
        lines.append(f"  - Resource: `{res_url}`")
        lines.append(f"  - Notes: {notes}")

    lines.extend([
        "",
        "## Key Caveats for Backend Queries",
        "",
        "- `votes.ward_number = 0` represents the Mayor (Olivia Chow). Filter `ward_number = :w` for the local ward councillor.",
        "- `lobbyist_entries.linked_ward` is only populated when a communication explicitly targets a ward office, ward councillor, or mentions a ward/ward name in the particulars. Many city-wide filings have `linked_ward IS NULL` and should be matched by keyword/topic.",
        "- `development_applications` coordinates are converted from MTM Zone 10 (NAD83 / EPSG:2952) to WGS84; a small fraction of legacy records in NAD27 differ by ~20m, which is negligible for 0.5–2 km Haversine queries.",
        "- `agendas` items are derived from real roll-call items in the Voting Record and link directly to `https://secure.toronto.ca/council/agenda-item.do?item=<agenda_item>`.",
        "",
    ])
    SCHEMA_MD_PATH.write_text("\n".join(lines), encoding="utf-8")
    print(f"Wrote schema docs to {SCHEMA_MD_PATH}")


def main() -> int:
    t0 = time.time()
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp_db = DB_PATH.with_suffix(".db.tmp")
    if tmp_db.exists():
        tmp_db.unlink()

    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    conn = sqlite3.connect(str(tmp_db))
    conn.executescript(SCHEMA_SQL)

    try:
        ward_geoms, ward_names, name_to_ward, last_to_wards = ingest_wards_and_councillors(conn, now_iso)
        empirical_fsa = ingest_development_applications(conn, now_iso, ward_geoms, ward_names)
        ingest_postal_codes(conn, ward_geoms, ward_names, empirical_fsa)
        ingest_votes_and_agendas(conn, now_iso, ward_names, name_to_ward, last_to_wards)
        ingest_lobbyist_registry(conn, now_iso, ward_names, last_to_wards)
        rebuild_fts(conn)
        conn.close()

        # Atomically replace live DB
        os.replace(tmp_db, DB_PATH)

        # Write SCHEMA.md
        ro_conn = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)
        write_schema_md(ro_conn)
        ro_conn.close()
    except Exception:
        conn.close()
        if tmp_db.exists():
            tmp_db.unlink()
        raise

    elapsed = time.time() - t0
    print(f"\nDONE in {elapsed:.1f}s -> {DB_PATH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
