"""Postal code normalization, Haversine distance, and spatial grounding helpers."""
from __future__ import annotations

import math
import re
from typing import Any

FSA_PATTERN = re.compile(r"\b([A-Za-z]\d[A-Za-z])\b")
STREET_PATTERN = re.compile(
    r"\b(\d{1,5}\s+[A-Za-z][A-Za-z0-9\s\.\-]{2,30}?"
    r"(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Court|Ct|Crescent|Cres|Square|Sq|Place|Pl|Parkway|Pkwy|Trail|Tr|Quay))\b",
    re.IGNORECASE,
)

# Common Toronto street suffixes stripped for fuzzy street-name matching
STREET_STOPWORDS = {
    "street", "st", "avenue", "ave", "road", "rd", "boulevard", "blvd",
    "drive", "dr", "lane", "ln", "way", "court", "ct", "crescent", "cres",
    "square", "sq", "place", "pl", "parkway", "pkwy", "trail", "tr", "quay",
    "east", "west", "north", "south", "e", "w", "n", "s", "toronto", "city",
    "of", "the", "and", "at", "in", "on", "to", "for", "from", "near",
}


def normalize_postal_code(raw: str) -> tuple[str, str]:
    """Return (formatted_postal_or_fsa, fsa_3char).

    Supports inputs like 'M5A', 'm5a 1e1', 'M5A1E1', '  m5v  '.
    """
    cleaned = re.sub(r"[^A-Za-z0-9]", "", (raw or "").strip()).upper()
    if len(cleaned) >= 6:
        fsa = cleaned[:3]
        formatted = f"{cleaned[:3]} {cleaned[3:6]}"
        return formatted, fsa
    if len(cleaned) >= 3:
        fsa = cleaned[:3]
        return fsa, fsa
    return cleaned, cleaned


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Compute great-circle distance in kilometers between two WGS84 points."""
    r = 6371.0088
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lng2 - lng1)
    a = (
        math.sin(dphi / 2.0) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2.0) ** 2
    )
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))
    return r * c


def extract_street_names(address: str) -> list[str]:
    """Extract distinctive street names from a Toronto street address."""
    if not address:
        return []
    # Remove leading street number and trailing unit/postal details
    cleaned = re.sub(r"^\s*\d+[A-Za-z]?(?:-\d+[A-Za-z]?)?\s+", "", address.strip())
    cleaned = cleaned.split(",")[0].strip()
    parts = [p.lower().strip(".") for p in re.split(r"[\s\-/]+", cleaned)]
    tokens = [p for p in parts if len(p) >= 4 and p not in STREET_STOPWORDS and not p.isdigit()]
    if not tokens:
        return []
    result = []
    # Full phrase first (e.g., "queen", "king", "dundas", "front", "spadina", "jarvis")
    if len(tokens) >= 2:
        result.append(" ".join(tokens[:2]))
    result.append(tokens[0])
    return list(dict.fromkeys(result))


def extract_address_phrases(text: str) -> list[str]:
    """Find explicit street addresses in motion/agenda/lobbyist text."""
    if not text:
        return []
    matches = STREET_PATTERN.findall(text)
    return [m.strip() for m in matches[:10]]


def filter_dev_apps_in_radius(
    apps: list[dict[str, Any]],
    center_lat: float,
    center_lng: float,
    radius_km: float = 1.0,
) -> list[dict[str, Any]]:
    """Filter development applications strictly within radius_km of center."""
    matched: list[dict[str, Any]] = []
    for app in apps:
        lat = app.get("lat")
        lng = app.get("lng")
        if lat is None or lng is None:
            continue
        try:
            d = haversine_km(center_lat, center_lng, float(lat), float(lng))
        except (TypeError, ValueError):
            continue
        if d <= radius_km + 1e-9:
            item = dict(app)
            item["distance_km"] = round(d, 2)
            matched.append(item)
    matched.sort(key=lambda x: (x["distance_km"], str(x.get("submitted_date") or "")))
    return matched


def extract_address_key(address: str) -> tuple[str, str] | None:
    """Return (street_number, street_root) for exact proposal matching, e.g. ('134', 'parliament')."""
    if not address:
        return None
    m = re.match(r"^\s*(\d+)[A-Za-z]?(?:-\d+[A-Za-z]?)?\s+(.+)$", address.strip())
    if not m:
        return None
    num = m.group(1)
    rest = m.group(2).split(",")[0].strip()
    parts = [p.lower().strip(".") for p in re.split(r"[\s\-/]+", rest)]
    tokens = [p for p in parts if len(p) >= 3 and p not in STREET_STOPWORDS and not p.isdigit()]
    if not tokens:
        return None
    return num, tokens[0]


def build_area_street_index(dev_apps: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Map lowercase street tokens found in nearby dev apps to the closest app."""
    index: dict[str, dict[str, Any]] = {}
    for app in dev_apps:
        addr = str(app.get("address") or "")
        for street in extract_street_names(addr):
            existing = index.get(street)
            if existing is None or app.get("distance_km", 999) < existing.get("distance_km", 999):
                index[street] = app
    return index


_STREET_SUFFIX_RE = r"(?:street|st|avenue|ave|road|rd|boulevard|blvd|drive|dr|parkway|pkwy|lane|ln|quay|way|place|pl|court|ct|crescent|cres|square|sq)\.?"
_DIR_MAP = {"e": "e", "east": "e", "w": "w", "west": "w", "n": "n", "north": "n", "s": "s", "south": "s"}
_OPP_DIR = {"e": "w", "w": "e", "n": "s", "s": "n"}


def _extract_dir_and_num(addr: str) -> tuple[int | None, str | None]:
    m_num = re.match(r"^\s*(\d+)", addr or "")
    num = int(m_num.group(1)) if m_num else None
    m_dir = re.search(rf"\b{_STREET_SUFFIX_RE}\s+(east|west|north|south|e|w|n|s)\b", (addr or "").lower())
    direction = _DIR_MAP.get(m_dir.group(1)) if m_dir else None
    return num, direction


def _street_match_compatible(text_lower: str, street: str, app_addr: str) -> bool:
    """Return True only if text has a genuine street-suffixed mention compatible with app_addr."""
    pat = re.compile(
        rf"(?:(\d{{1,5}})\s+(?:and|to|\-|&|\s)*\s*)?"
        rf"\b{re.escape(street)}\s+{_STREET_SUFFIX_RE}"
        rf"(?:\s+(east|west|north|south|e|w|n|s)\b)?",
        re.IGNORECASE,
    )
    app_num, app_dir = _extract_dir_and_num(app_addr)
    for m in pat.finditer(text_lower):
        m_num = int(m.group(1)) if m.group(1) else None
        m_dir = _DIR_MAP.get(m.group(2).lower()) if m.group(2) else None
        # Reject opposite directional (e.g., Queen St W vs Queen St E)
        if app_dir and m_dir and _OPP_DIR.get(app_dir) == m_dir:
            continue
        # Reject far-away street numbers on the same street (e.g., 1497 Queen vs 477 Queen)
        if app_num is not None and m_num is not None and abs(app_num - m_num) > 250:
            continue
        return True
    return False


def evaluate_spatial_relevance(
    text: str,
    motion_ward: int | None,
    target_ward: int | None,
    neighborhood: str,
    fsa: str,
    street_index: dict[str, dict[str, Any]],
) -> tuple[float | None, str, float]:
    """Determine how a motion/agenda item relates spatially to the queried FSA.

    Returns (distance_km_or_None, spatial_reason, spatial_boost).
    """
    text_lower = (text or "").lower()
    nbhd_tokens = [
        t for t in re.split(r"[\s,/&\-]+", (neighborhood or "").lower())
        if len(t) >= 4 and t not in {"toronto", "east", "west", "north", "south", "old", "area", "district"}
    ]

    # 1. Exact FSA mention
    if fsa and re.search(rf"\b{re.escape(fsa.lower())}\b", text_lower):
        return 0.0, f"Mentions postal area {fsa}", 4.0

    # 2. Street match cross-linked to a nearby development application in radius
    #    (requires real street suffix + compatible directional & street-number range)
    for street, app in street_index.items():
        addr = str(app.get("address") or street.title())
        if _street_match_compatible(text_lower, street, addr):
            dist = app.get("distance_km")
            if dist is None:
                dist_label = ""
            elif float(dist) < 0.015:
                dist_label = "steps away"
            elif float(dist) < 1.0:
                dist_label = f"{int(round(float(dist) * 1000.0 / 10.0) * 10)} m"
            else:
                dist_label = f"{float(dist):.1f} km"
            suffix = f", {dist_label}" if dist_label else ""
            return (
                dist,
                f"References {street.title()} (near {addr}{suffix})",
                3.0,
            )

    # 3. Neighborhood name mention
    for tok in nbhd_tokens:
        if re.search(rf"\b{re.escape(tok)}\b", text_lower):
            return None, f"Mentions {neighborhood}", 2.2

    # 4. Ward match by motion metadata or text mention
    if target_ward is not None:
        if motion_ward is not None and int(motion_ward) == int(target_ward):
            return None, f"Ward {target_ward} item", 1.8
        if re.search(rf"\bward\s*{int(target_ward)}\b", text_lower):
            return None, f"Mentions Ward {target_ward}", 1.8

    # 5. City-wide policy affecting the ward
    return None, f"City-wide vote by Ward {target_ward} Councillor" if target_ward is not None else "City-wide Council vote", 0.5
