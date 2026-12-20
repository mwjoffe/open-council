"""Export a compact, 100% real-data static JSON bundle for GitHub Pages.

Calls the running local FastAPI server (http://127.0.0.1:8787) so every metric,
MDS coordinate, heatmap cell, choropleth polygon, margin bin, and pre-vote lobbying
event matches the live backend bit-for-bit.
"""
from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "data" / "open_council.db"
OUT_DIR = ROOT / "web" / "public" / "static-data"
API = "http://127.0.0.1:8787"

DEFAULT_TOPIC = "cycling"
DEFAULT_YEARS = 2


def fetch_json(path: str) -> dict:
    with urllib.request.urlopen(f"{API}{path}", timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def write_json(path: Path, data: object) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    path.write_bytes(raw)
    return len(raw)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    total_bytes = 0

    health = fetch_json("/api/health")
    total_bytes += write_json(OUT_DIR / "health.json", health)

    postal_data = fetch_json("/api/postal-codes")
    postal_codes = postal_data.get("postal_codes", [])
    total_bytes += write_json(OUT_DIR / "postal-codes.json", postal_data)

    datasets = fetch_json("/api/datasets")
    total_bytes += write_json(OUT_DIR / "datasets.json", datasets)

    # Pick one canonical FSA per ward (1..25)
    ward_to_fsa: dict[int, str] = {}
    for p in postal_codes:
        wn = int(p.get("ward_number") or 0)
        if 1 <= wn <= 25 and wn not in ward_to_fsa:
            ward_to_fsa[wn] = str(p["fsa"]).upper()
    # Ensure Ward 13 uses M5A as canonical example
    ward_to_fsa[13] = "M5A"
    ward_to_fsa[14] = "M4M"
    ward_to_fsa[10] = "M5V"
    ward_to_fsa[19] = "M4E"

    print(f"Exporting {len(ward_to_fsa)} wards...")

    # Shared GeoJSON file from Ward 13 visuals response
    sample_visuals = fetch_json(
        f"/api/visuals?postal_code=M5A&topic={DEFAULT_TOPIC}&years={DEFAULT_YEARS}"
    )
    wards_geojson = {
        str(w["ward_number"]): w.get("geojson")
        for w in sample_visuals.get("choropleth", {}).get("wards", [])
    }
    total_bytes += write_json(OUT_DIR / "wards-geojson.json", wards_geojson)

    # Export per-ward patterns, visuals (without duplicated geojson), and default lookup
    topics_available: list[str] = []
    for wn in sorted(ward_to_fsa):
        fsa = ward_to_fsa[wn]
        q_fsa = urllib.parse.quote(fsa)

        patterns = fetch_json(
            f"/api/patterns?postal_code={q_fsa}&topic={DEFAULT_TOPIC}&years={DEFAULT_YEARS}"
        )
        total_bytes += write_json(OUT_DIR / "patterns" / f"w{wn}.json", patterns)

        visuals = fetch_json(
            f"/api/visuals?postal_code={q_fsa}&topic={DEFAULT_TOPIC}&years={DEFAULT_YEARS}"
        )
        for w in visuals.get("choropleth", {}).get("wards", []):
            w.pop("geojson", None)
        total_bytes += write_json(OUT_DIR / "visuals" / f"w{wn}.json", visuals)

        lookup = fetch_json(
            f"/api/lookup?postal_code={q_fsa}&topic={DEFAULT_TOPIC}&radius_km=1&years={DEFAULT_YEARS}"
        )
        if not topics_available:
            topics_available = list(lookup.get("topics_available", []))
        lookup.get("query", {}).pop("ward_geojson", None)
        total_bytes += write_json(OUT_DIR / "lookup" / f"w{wn}-cycling.json", lookup)

    # Export all 15 topics for canonical Ward 13 (M5A) so topic switching is instant on default view
    for topic in topics_available:
        slug = topic.lower().replace(" ", "-").replace("&", "and")
        if slug == "cycling":
            continue
        q_topic = urllib.parse.quote(topic)
        lookup = fetch_json(
            f"/api/lookup?postal_code=M5A&topic={q_topic}&radius_km=1&years={DEFAULT_YEARS}"
        )
        lookup.get("query", {}).pop("ward_geojson", None)
        total_bytes += write_json(OUT_DIR / "lookup" / f"w13-{slug}.json", lookup)

    # Export all roll-call sub-motions from SQLite once (compact map by agenda_item)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        items = [
            r["agenda_item"]
            for r in conn.execute("SELECT DISTINCT agenda_item FROM votes ORDER BY agenda_item").fetchall()
        ]
    finally:
        conn.close()

    roll_calls: dict[str, dict] = {}
    for code in items:
        try:
            rc = fetch_json(f"/api/votes/{urllib.parse.quote(code)}/roll-call")
            roll_calls[code] = rc
        except Exception:
            continue
    total_bytes += write_json(OUT_DIR / "roll-calls.json", roll_calls)

    # Manifest for client-side static lookup resolution
    manifest = {
        "default_topic": DEFAULT_TOPIC,
        "default_years": DEFAULT_YEARS,
        "ward_to_fsa": {str(k): v for k, v in ward_to_fsa.items()},
        "topics_available": topics_available,
        "precomputed_lookup_wards": sorted(ward_to_fsa.keys()),
        "w13_topics": [t.lower().replace(" ", "-").replace("&", "and") for t in topics_available],
        "roll_call_count": len(roll_calls),
    }
    total_bytes += write_json(OUT_DIR / "manifest.json", manifest)

    print(f"Done! Exported {len(roll_calls)} roll calls & {len(ward_to_fsa)} wards.")
    print(f"Total static bundle size: {total_bytes / (1024 * 1024):.2f} MB in {OUT_DIR}")


if __name__ == "__main__":
    main()
