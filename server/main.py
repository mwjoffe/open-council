"""FastAPI backend for Open Council — Hyper-Local Civic Accountability."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
import re
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse

from .db import db_exists, get_connection, get_db_path, get_table_columns, get_table_counts, row_to_dict
from .lobbyist_linker import link_lobbyists
from .patterns import compute_patterns
from .visuals import compute_visuals
from .retrieval import (
    TOPICS_AVAILABLE,
    build_idf,
    expand_multi_topic_terms,
    format_topics_prose,
    make_plain_excerpt,
    parse_topics,
    score_document,
)
from .spatial import (
    build_area_street_index,
    evaluate_spatial_relevance,
    extract_address_key,
    filter_dev_apps_in_radius,
    normalize_postal_code,
)
from .synthesizer import humanize_address, humanize_app_type, synthesize_summary

app = FastAPI(
    title="Open Council API",
    description="Hyper-local civic accountability queries against City of Toronto Open Data.",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _cutoff_date_str(years: int) -> str:
    years = max(1, min(int(years), 10))
    cutoff = datetime.now(timezone.utc) - timedelta(days=365 * years)
    return cutoff.strftime("%Y-%m-%d")


def _normalize_vote(raw_vote: str) -> str:
    v = (raw_vote or "").strip().lower()
    if v in {"yes", "y", "in favour", "in favor", "for"}:
        return "yes"
    if v in {"no", "n", "against"}:
        return "no"
    if v.startswith("absent") or v in {"not present", "excused"}:
        return "absent"
    return "other"


def _clean_vote_label(raw_vote: str) -> str:
    v = (raw_vote or "").strip()
    if not v:
        return ""
    if "absent(" in v.lower():
        return v.replace("Absent(", "Absent (").replace("absent(", "Absent (")
    return v


def _require_db() -> None:
    if not db_exists():
        raise HTTPException(
            status_code=503,
            detail=f"Database not ready yet at {get_db_path()}. Run data ingestion first.",
        )


def _pick(row: dict[str, Any], *keys: str, default: Any = "") -> Any:
    for k in keys:
        if k in row and row[k] is not None and row[k] != "":
            return row[k]
    return default


def _lookup_postal_row(conn, fsa: str) -> dict[str, Any] | None:
    cols = get_table_columns(conn, "postal_codes")
    if not cols:
        return None
    row = conn.execute(
        "SELECT * FROM postal_codes WHERE UPPER(fsa) = ? LIMIT 1", (fsa.upper(),)
    ).fetchone()
    if row:
        return row_to_dict(row)
    return None


def _lookup_councillor(conn, ward_number: int | None) -> dict[str, Any]:
    if ward_number is None:
        return {
            "name": "Toronto City Council",
            "ward_number": None,
            "ward_name": "City-wide",
            "email": "",
            "phone": "",
            "website": "https://www.toronto.ca/city-government/council/",
            "source_url": "https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/",
        }
    cols = get_table_columns(conn, "councillors")
    if cols:
        row = conn.execute(
            "SELECT * FROM councillors WHERE ward_number = ? LIMIT 1", (ward_number,)
        ).fetchone()
        if row:
            r = row_to_dict(row)
            return {
                "name": _pick(r, "name", "councillor_name", default=f"Ward {ward_number} Councillor"),
                "ward_number": int(_pick(r, "ward_number", default=ward_number)),
                "ward_name": _pick(r, "ward_name", default=f"Ward {ward_number}"),
                "email": _pick(r, "email", default=""),
                "phone": _pick(r, "phone", default=""),
                "website": _pick(r, "website", default="https://www.toronto.ca/city-government/council/"),
                "source_url": _pick(
                    r,
                    "source_url",
                    default="https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/",
                ),
            }
    return {
        "name": f"Ward {ward_number} Councillor",
        "ward_number": ward_number,
        "ward_name": f"Ward {ward_number}",
        "email": "",
        "phone": "",
        "website": "https://www.toronto.ca/city-government/council/",
        "source_url": "https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/",
    }


def _lookup_ward_geojson(conn, ward_number: int | None) -> dict[str, Any] | None:
    if ward_number is None:
        return None
    cols = get_table_columns(conn, "wards")
    if "geojson" not in cols:
        return None
    row = conn.execute(
        "SELECT geojson FROM wards WHERE ward_number = ? LIMIT 1", (ward_number,)
    ).fetchone()
    if not row or not row["geojson"]:
        return None
    try:
        parsed = json.loads(row["geojson"])
        return parsed if isinstance(parsed, dict) else None
    except (TypeError, ValueError):
        return None


def _run_lookup(
    postal_code: str,
    topic: str,
    radius_km: float,
    years: int,
) -> dict[str, Any]:
    _require_db()
    formatted_pc, fsa = normalize_postal_code(postal_code)
    if len(fsa) != 3:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid postal code or FSA '{postal_code}'. Expected format like 'M5A' or 'M5A 1E1'.",
        )

    radius_km = max(0.2, min(float(radius_km), 10.0))
    years = max(1, min(int(years), 10))
    cutoff_date = _cutoff_date_str(years)
    topics_list = parse_topics(topic)
    if not topics_list:
        topics_list = ["cycling"]
    topic_specs, phrases, tokens = expand_multi_topic_terms(topics_list)
    canonical_topic = ",".join(topics_list)

    conn = get_connection()
    try:
        pc_row = _lookup_postal_row(conn, fsa)
        if not pc_row:
            raise HTTPException(
                status_code=404,
                detail=f"FSA '{fsa}' not found in indexed Toronto postal codes. Try /api/postal-codes for supported areas.",
            )

        center_lat = float(_pick(pc_row, "lat", "latitude", default=43.6532))
        center_lng = float(_pick(pc_row, "lng", "longitude", default=-79.3832))
        ward_number_raw = _pick(pc_row, "ward_number", default=None)
        ward_number = int(ward_number_raw) if ward_number_raw not in (None, "") else None
        neighborhood = str(_pick(pc_row, "neighborhood", "neighbourhood", "ward_name", default=fsa))

        councillor = _lookup_councillor(conn, ward_number)
        if councillor.get("ward_name") == f"Ward {ward_number}" and pc_row.get("ward_name"):
            councillor["ward_name"] = pc_row["ward_name"]
        ward_geojson = _lookup_ward_geojson(conn, ward_number)

        # 1. Development Applications within radius_km (Haversine)
        dev_cols = get_table_columns(conn, "development_applications")
        dev_apps_raw: list[dict[str, Any]] = []
        if dev_cols:
            # Coarse SQL bounding box (~1 deg lat ~ 111 km, lng ~ 80 km in Toronto)
            dlat = radius_km / 110.0 + 0.02
            dlng = radius_km / 75.0 + 0.02
            lat_col = "lat" if "lat" in dev_cols else "latitude"
            lng_col = "lng" if "lng" in dev_cols else "longitude"
            rows = conn.execute(
                f"SELECT * FROM development_applications "
                f"WHERE {lat_col} BETWEEN ? AND ? AND {lng_col} BETWEEN ? AND ?",
                (center_lat - dlat, center_lat + dlat, center_lng - dlng, center_lng + dlng),
            ).fetchall()
            for r in rows:
                rd = row_to_dict(r)
                dev_apps_raw.append(
                    {
                        "id": rd.get("id"),
                        "app_id": str(_pick(rd, "app_id", default="")),
                        "address": humanize_address(str(_pick(rd, "address", default="Unknown address"))),
                        "application_type": humanize_app_type(str(_pick(rd, "app_type", "application_type", default="Planning Filing"))),
                        "status": _pick(rd, "status", default="Active"),
                        "description": _pick(rd, "description", default=""),
                        "lat": float(_pick(rd, "lat", "latitude", default=0.0)),
                        "lng": float(_pick(rd, "lng", "longitude", default=0.0)),
                        "submitted_date": _pick(rd, "submitted_date", default=""),
                        "url": _pick(
                            rd,
                            "url",
                            default="https://open.toronto.ca/dataset/development-applications/",
                        ),
                    }
                )
        dev_apps = filter_dev_apps_in_radius(dev_apps_raw, center_lat, center_lng, radius_km=radius_km)
        street_index = build_area_street_index(dev_apps)

        # 2. Load Agendas map for enrichment
        agenda_map: dict[str, dict[str, Any]] = {}
        agenda_cols = get_table_columns(conn, "agendas")
        if agenda_cols:
            for r in conn.execute("SELECT * FROM agendas").fetchall():
                rd = row_to_dict(r)
                code = str(_pick(rd, "agenda_item", default="")).strip().upper()
                if code:
                    agenda_map[code] = rd

        # 3. Roll-call votes for this ward within lookback window (0 = Mayor)
        vote_cols = get_table_columns(conn, "votes")
        vote_rows: list[dict[str, Any]] = []
        if vote_cols:
            if ward_number is not None:
                rows = conn.execute(
                    "SELECT * FROM votes WHERE ward_number = ? "
                    "AND (meeting_date >= ? OR meeting_date IS NULL OR meeting_date = '') "
                    "ORDER BY meeting_date DESC",
                    (ward_number, cutoff_date),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM votes WHERE meeting_date >= ? ORDER BY meeting_date DESC LIMIT 2000",
                    (cutoff_date,),
                ).fetchall()
            vote_rows = [row_to_dict(r) for r in rows]

        # Build corpus IDF for BM25 scoring
        corpus = [
            f"{_pick(v, 'title')} {_pick(v, 'motion_text')} {_pick(v, 'committee')}"
            for v in vote_rows
        ]
        idf = build_idf(corpus, tokens) if corpus and tokens else {}
        avgdl = sum(len(d.split()) for d in corpus) / max(len(corpus), 1) if corpus else 40.0

        matched_motions: list[dict[str, Any]] = []
        seen_motion_keys: set[tuple[str, str, str]] = set()
        for v in vote_rows:
            agenda_code = str(_pick(v, "agenda_item", default="")).strip()
            ag = agenda_map.get(agenda_code.upper(), {})
            title = str(_pick(v, "title", default=_pick(ag, "title", default="Council Motion")))
            motion_text = str(_pick(v, "motion_text", default=""))
            ag_summary = str(_pick(ag, "summary", default=""))
            committee = str(_pick(v, "committee", default=_pick(ag, "committee", default="City Council")))
            meeting_date = str(_pick(v, "meeting_date", default=_pick(ag, "meeting_date", default="")))
            body = f"{motion_text} {ag_summary} {committee}"

            topic_score = score_document(title, body, phrases, tokens, idf=idf, avgdl=avgdl)
            if topics_list and topic_score <= 0.0:
                continue

            matched_topics: list[str] = []
            for spec in topic_specs:
                sc = score_document(title, body, spec["phrases"], spec["tokens"], idf=idf, avgdl=avgdl)
                if sc > 0.0:
                    matched_topics.append(spec["label"])
            if not matched_topics:
                matched_topics = list(topics_list[:1])

            # Deduplicate identical agenda_item + meeting_date + title
            dedup_key = (agenda_code.upper(), meeting_date[:10], title[:60].lower())
            if dedup_key in seen_motion_keys:
                continue
            seen_motion_keys.add(dedup_key)

            m_ward_raw = _pick(v, "ward_number", default=None)
            m_ward = int(m_ward_raw) if m_ward_raw not in (None, "") else None
            dist_km, spatial_reason, spatial_boost = evaluate_spatial_relevance(
                f"{title} {body} {_pick(ag, 'ward_mentions', default='')}",
                motion_ward=m_ward,
                target_ward=ward_number,
                neighborhood=neighborhood,
                fsa=fsa,
                street_index=street_index,
            )

            vote_val = _clean_vote_label(str(_pick(v, "vote", default="")))
            tally = str(_pick(v, "tally", default=""))
            result = str(_pick(v, "result", default=_pick(ag, "decision_status", default="")))
            url = str(
                _pick(
                    v,
                    "url",
                    default=_pick(
                        ag,
                        "url",
                        default="https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/",
                    ),
                )
            )

            matched_motions.append(
                {
                    "id": v.get("id"),
                    "agenda_item": agenda_code,
                    "title": title,
                    "date": meeting_date,
                    "committee": committee,
                    "councillor_name": str(_pick(v, "councillor_name", default=councillor.get("name") or "")),
                    "councillor_vote": vote_val,
                    "tally": tally,
                    "result": result,
                    "distance_km": dist_km,
                    "match_score": round(topic_score + spatial_boost, 2),
                    "spatial_reason": spatial_reason,
                    "matched_topics": matched_topics,
                    "lobbyist_links": [],
                    "url": url,
                    "plain_excerpt": make_plain_excerpt(title, motion_text, ag_summary),
                }
            )

        # Sort by match_score desc, then date desc
        matched_motions.sort(key=lambda m: (-m["match_score"], str(m.get("date") or "")), reverse=False)
        # Ensure tie-break on date descending
        matched_motions.sort(key=lambda m: str(m.get("date") or ""), reverse=True)
        matched_motions.sort(key=lambda m: m["match_score"], reverse=True)

        # Compute full vote stats across all matched motions
        yes_votes = sum(1 for m in matched_motions if _normalize_vote(m["councillor_vote"]) == "yes")
        no_votes = sum(1 for m in matched_motions if _normalize_vote(m["councillor_vote"]) == "no")
        absent_votes = sum(1 for m in matched_motions if _normalize_vote(m["councillor_vote"]) == "absent")

        top_motions = matched_motions[:40]

        # 4. Lobbyist Registry linking (FTS5 pre-filter when available for full 2-yr recall)
        lob_cols = get_table_columns(conn, "lobbyist_entries")
        lob_rows: list[dict[str, Any]] = []
        if lob_cols:
            has_fts = bool(get_table_columns(conn, "lobbyist_fts"))
            if has_fts and tokens:
                fts_terms = [f'"{t}"' for t in tokens[:10]]
                fts_query = " OR ".join(fts_terms)
                try:
                    rows = conn.execute(
                        "SELECT l.* FROM lobbyist_entries l "
                        "JOIN lobbyist_fts f ON f.rowid = l.id "
                        "WHERE lobbyist_fts MATCH ? "
                        "AND (l.communication_date >= ? OR l.communication_date IS NULL OR l.communication_date = '') "
                        "ORDER BY l.communication_date DESC LIMIT 1500",
                        (fts_query, cutoff_date),
                    ).fetchall()
                    lob_rows = [row_to_dict(r) for r in rows]
                except Exception:
                    lob_rows = []
            if not lob_rows:
                rows = conn.execute(
                    "SELECT * FROM lobbyist_entries "
                    "WHERE (communication_date >= ? OR communication_date IS NULL OR communication_date = '') "
                    "ORDER BY communication_date DESC LIMIT 2500",
                    (cutoff_date,),
                ).fetchall()
                lob_rows = [row_to_dict(r) for r in rows]

        lobbyist_entries, motion_links_map = link_lobbyists(
            motions=top_motions,
            dev_apps=dev_apps,
            lobbyist_rows=lob_rows,
            topic_phrases=phrases,
            topic_tokens=tokens,
            ward_number=ward_number,
            councillor_name=councillor.get("name") or "",
            max_total=25,
        )

        # Attach lobbyist links to individual motions
        for m in top_motions:
            code = str(m.get("agenda_item") or "").strip().upper()
            links = motion_links_map.get(code, [])
            m["lobbyist_links"] = [
                {
                    "id": l["id"],
                    "lobbyist_name": l["lobbyist_name"],
                    "client": l["client"],
                    "subject_matter": l.get("subject_matter", ""),
                    "date": l.get("date", ""),
                    "registration_number": l["registration_number"],
                    "match_reason": l["match_reason"],
                    "match_confidence": l["match_confidence"],
                    "url": l["url"],
                }
                for l in links[:5]
            ]

        # 5. Cross-link development applications <-> motions & lobbyist entries,
        #    and geolocate motions that touch nearby development proposals.
        import re as _re
        planning_topic = any(
            kw in t.lower()
            for t in topics_list
            for kw in ("housing", "zoning", "development", "rezoning", "official plan", "multiplex", "site plan", "planning")
        )
        core_desc_keywords = [
            p.lower() for p in phrases
            if len(p) >= 4 and p.lower() not in {"city", "toronto", "street", "plan", "local", "area", "review"}
        ]
        # Pre-compute text blobs for motions & lobbyist entries
        motion_blobs = [
            (
                m,
                f"{m.get('title', '')} {m.get('plain_excerpt', '')} {m.get('agenda_item', '')}".lower(),
            )
            for m in matched_motions
        ]
        lob_blobs = [
            (
                l,
                f"{l.get('subject_matter', '')} {l.get('client', '')} {l.get('registration_number', '')}".lower(),
            )
            for l in lobbyist_entries
        ]

        vote_linked_dev_apps = 0
        topic_relevant_dev_apps = 0
        motion_geo_by_id: dict[Any, dict[str, Any]] = {}
        for app in dev_apps:
            addr_key = extract_address_key(str(app.get("address") or ""))
            app_id_l = str(app.get("app_id") or "").strip().lower()
            num_pat = None
            if addr_key:
                num, root = addr_key
                num_pat = _re.compile(rf"\b{_re.escape(num)}\s+{_re.escape(root)}\b")

            linked_motions: list[dict[str, Any]] = []
            for m, blob in motion_blobs:
                hit = False
                if num_pat and num_pat.search(blob):
                    hit = True
                elif app_id_l and len(app_id_l) >= 6 and app_id_l in blob:
                    hit = True
                if hit:
                    linked_motions.append(
                        {
                            "agenda_item": m.get("agenda_item") or "",
                            "title": m.get("title") or "",
                            "councillor_vote": m.get("councillor_vote") or "",
                            "date": m.get("date") or "",
                            "url": m.get("url") or "",
                        }
                    )
                    if m.get("id") not in motion_geo_by_id:
                        motion_geo_by_id[m.get("id")] = {
                            "lat": app["lat"],
                            "lng": app["lng"],
                            "matched_address": app["address"],
                        }

            linked_lobbyists: list[dict[str, Any]] = []
            for l, blob in lob_blobs:
                hit = False
                if num_pat and num_pat.search(blob):
                    hit = True
                elif app_id_l and len(app_id_l) >= 6 and app_id_l in blob:
                    hit = True
                if hit:
                    linked_lobbyists.append(
                        {
                            "registration_number": l.get("registration_number") or "",
                            "client": l.get("client") or "",
                            "lobbyist_name": l.get("lobbyist_name") or "",
                            "url": l.get("url") or "",
                        }
                    )

            is_vote_linked = len(linked_motions) > 0 or len(linked_lobbyists) > 0
            desc_l = f"{app.get('description', '')} {app.get('application_type', '')}".lower()
            desc_hit = any(kw in desc_l for kw in core_desc_keywords) if not planning_topic else False
            topic_relevant = is_vote_linked or planning_topic or desc_hit

            app["linked_motions"] = linked_motions[:5]
            app["linked_lobbyists"] = linked_lobbyists[:5]
            app["is_vote_linked"] = is_vote_linked
            app["topic_relevant"] = topic_relevant
            if is_vote_linked:
                vote_linked_dev_apps += 1
            if topic_relevant:
                topic_relevant_dev_apps += 1

        # Sort proposals: vote-linked first, then topic-relevant, then closest
        dev_apps.sort(
            key=lambda a: (
                0 if a.get("is_vote_linked") else 1,
                0 if a.get("topic_relevant") else 1,
                a.get("distance_km", 999.0),
            )
        )

        # Attach geolocated proposal coordinates ONLY on exact site/app_id matches
        for m in top_motions:
            geo = motion_geo_by_id.get(m.get("id"))
            if geo:
                m["lat"] = geo["lat"]
                m["lng"] = geo["lng"]
                m["matched_address"] = geo["matched_address"]

        stats = {
            "total_motions_matched": len(matched_motions),
            "yes_votes": yes_votes,
            "no_votes": no_votes,
            "absent_votes": absent_votes,
            "lobbyist_links_count": len(lobbyist_entries),
            "dev_apps_in_radius": len(dev_apps),
            "vote_linked_dev_apps": vote_linked_dev_apps,
            "topic_relevant_dev_apps": topic_relevant_dev_apps,
        }

        summary = synthesize_summary(
            fsa=fsa,
            neighborhood=neighborhood,
            topic=canonical_topic,
            radius_km=radius_km,
            years=years,
            councillor=councillor,
            motions=top_motions,
            lobbyist_entries=lobbyist_entries,
            dev_apps=dev_apps,
            stats=stats,
        )

        return {
            "query": {
                "postal_code": formatted_pc,
                "fsa": fsa,
                "topic": canonical_topic,
                "topics": topics_list,
                "radius_km": radius_km,
                "years": years,
                "center": {"lat": center_lat, "lng": center_lng},
                "neighborhood": neighborhood,
                "ward_geojson": ward_geojson,
            },
            "councillor": councillor,
            "summary": summary,
            "motions": top_motions,
            "lobbyist_entries": lobbyist_entries,
            "development_applications": dev_apps[:60],
            "topics_available": TOPICS_AVAILABLE,
            "stats": stats,
        }
    finally:
        conn.close()


def _render_markdown(payload: dict[str, Any]) -> str:
    q = payload["query"]
    c = payload["councillor"]
    s = payload["summary"]
    st = payload["stats"]
    lines = [
        f"# Open Council Brief — {q['fsa']} ({q['neighborhood']})",
        f"**Topic:** {q['topic']} · **Radius:** {q['radius_km']} km · **Lookback:** {q['years']} yr(s)",
        f"**Councillor:** {c['name']} (Ward {c['ward_number']} — {c['ward_name']})",
        "",
        "## 3-Sentence Plain-Language Summary",
        s["text"],
        "",
        f"*Mode:* `{s['mode']}` · *Citation-locked:* `{s['verified']}`",
        "",
        "## Citations",
    ]
    for cit in s["citations"]:
        lines.append(
            f"- **[{cit['id']}] {cit['label']}** ({cit['date']}) — {cit['title']}"
            + (f" · Vote: {cit['vote']}" if cit["vote"] else "")
            + (f" · {cit['tally']}" if cit["tally"] else "")
            + f" — [{cit['url']}]({cit['url']})"
        )
    lines.extend(
        [
            "",
            "## Stats",
            f"- Matched votes: **{st['total_motions_matched']}** (Yes: {st['yes_votes']}, No: {st['no_votes']}, Absent: {st['absent_votes']})",
            f"- Lobbyist links: **{st['lobbyist_links_count']}**",
            f"- Development apps within {q['radius_km']} km: **{st['dev_apps_in_radius']}**",
            "",
        ]
    )
    if payload["motions"]:
        lines.append("## Top Roll-Call Votes")
        for m in payload["motions"][:10]:
            lines.append(
                f"- **{m['agenda_item']}** ({m['date'][:10]}) — {m['title']} · "
                f"Vote: **{m['councillor_vote']}** · Tally: {m['tally']} — {m['url']}"
            )
    return "\n".join(lines) + "\n"


@app.get("/api/health")
def health() -> dict[str, Any]:
    exists = db_exists()
    counts: dict[str, int] = {}
    if exists:
        conn = get_connection()
        try:
            counts = get_table_counts(conn)
        finally:
            conn.close()
    return {
        "status": "ok" if exists else "awaiting_database",
        "db_path": str(get_db_path()),
        "db_ready": exists,
        "table_counts": counts,
    }


@app.get("/api/postal-codes")
def list_postal_codes() -> dict[str, Any]:
    _require_db()
    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT * FROM postal_codes ORDER BY fsa ASC"
        ).fetchall()
        items = [row_to_dict(r) for r in rows]
        return {"count": len(items), "postal_codes": items}
    finally:
        conn.close()


@app.get("/api/datasets")
def list_datasets() -> dict[str, Any]:
    _require_db()
    conn = get_connection()
    try:
        cols = get_table_columns(conn, "datasets")
        if not cols:
            return {"count": 0, "datasets": []}
        rows = conn.execute("SELECT * FROM datasets ORDER BY id ASC").fetchall()
        items = [row_to_dict(r) for r in rows]
        return {"count": len(items), "datasets": items}
    finally:
        conn.close()


@app.get("/api/votes/{agenda_item}/roll-call")
def get_vote_roll_call(agenda_item: str) -> dict[str, Any]:
    """Return every sub-motion and full councillor Yes/No/Absent roll call for an agenda item."""
    _require_db()
    code = agenda_item.strip()
    if not code:
        raise HTTPException(status_code=400, detail="Agenda item code is required.")

    conn = get_connection()
    try:
        rows = conn.execute(
            """
            SELECT meeting_date, committee, title, motion_text, result, councillor_name, ward_number, vote, url
            FROM votes
            WHERE agenda_item = ?
            ORDER BY
                CASE WHEN committee = 'City Council' THEN 0 ELSE 1 END,
                meeting_date DESC,
                motion_text ASC,
                councillor_name ASC
            """,
            (code,),
        ).fetchall()
    finally:
        conn.close()

    if not rows:
        raise HTTPException(status_code=404, detail=f"No roll-call votes found for {code}.")

    grouped: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    for r in rows:
        m_date = str(r["meeting_date"] or "")
        committee = str(r["committee"] or "")
        motion_text = str(r["motion_text"] or "")
        result = str(r["result"] or "")
        key = (m_date, committee, motion_text, result)
        if key not in grouped:
            # Parse "Action: Majority required - ITEM - Mover - Description" cleanly
            action = ""
            detail = motion_text
            if ": " in motion_text:
                action, detail = motion_text.split(": ", 1)
            detail_clean = re.sub(
                r"^(?:Majority|Two-thirds|2/3)\s+required\s*-\s*(?:[A-Z]{2,4}\d+\.\d+\s*-\s*)?",
                "",
                detail,
                flags=re.IGNORECASE,
            ).strip()
            grouped[key] = {
                "meeting_date": m_date,
                "committee": committee,
                "action": action.strip() or "Motion",
                "description": detail_clean or detail.strip(),
                "raw_text": motion_text,
                "result": result,
                "yes": [],
                "no": [],
                "absent": [],
            }
        bucket = grouped[key]
        member = str(r["councillor_name"] or "").strip()
        vote_norm = _normalize_vote(r["vote"])
        if member:
            if vote_norm == "yes":
                bucket["yes"].append(member)
            elif vote_norm == "no":
                bucket["no"].append(member)
            else:
                v_label = _clean_vote_label(r["vote"])
                display = member if v_label == "Absent" else f"{member} ({v_label})" if v_label and v_label.lower() != "absent" else member
                bucket["absent"].append(display)

    sub_motions = list(grouped.values())
    first = rows[0]
    return {
        "agenda_item": code,
        "title": str(first["title"] or ""),
        "url": str(first["url"] or f"https://secure.toronto.ca/council/agenda-item.do?item={code}"),
        "sub_motions": sub_motions,
    }


@app.get("/api/patterns")
def get_patterns(
    postal_code: str = Query(..., description="Toronto postal code or FSA, e.g. M5A or M5A 1E1"),
    topic: str = Query("cycling", description="Issue topic or comma-separated topics"),
    years: int = Query(2, ge=1, le=10),
) -> dict[str, Any]:
    """Voting Patterns & Insights Engine over real Toronto roll-call & lobbyist data."""
    _require_db()
    formatted_pc, fsa = normalize_postal_code(postal_code)
    if len(fsa) != 3:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid postal code or FSA '{postal_code}'. Expected format like 'M5A' or 'M5A 1E1'.",
        )
    conn = get_connection()
    try:
        pc_row = _lookup_postal_row(conn, fsa)
        if not pc_row:
            raise HTTPException(
                status_code=404,
                detail=f"FSA '{fsa}' not found in indexed Toronto postal codes.",
            )
        ward_number_raw = _pick(pc_row, "ward_number", default=None)
        if ward_number_raw in (None, ""):
            raise HTTPException(status_code=404, detail=f"No ward mapped for FSA '{fsa}'.")
        ward_number = int(ward_number_raw)
        neighborhood = str(_pick(pc_row, "neighborhood", "neighbourhood", "ward_name", default=fsa))
        councillor = _lookup_councillor(conn, ward_number)
        if councillor.get("ward_name") == f"Ward {ward_number}" and pc_row.get("ward_name"):
            councillor["ward_name"] = pc_row["ward_name"]
    finally:
        conn.close()

    return compute_patterns(
        formatted_postal=formatted_pc,
        fsa=fsa,
        neighborhood=neighborhood,
        ward_number=ward_number,
        councillor=councillor,
        topic_raw=topic,
        years=years,
    )


@app.get("/api/visuals")
def get_visuals(
    postal_code: str = Query(..., description="Toronto postal code or FSA, e.g. M5A or M5A 1E1"),
    topic: str = Query("cycling", description="Issue topic or comma-separated topics"),
    years: int = Query(2, ge=1, le=10),
) -> dict[str, Any]:
    """Deep Data Visualization API (MDS landscape, 26x26 heatmap, 25-ward choropleth, margins, monthly lobbying)."""
    _require_db()
    formatted_pc, fsa = normalize_postal_code(postal_code)
    if len(fsa) != 3:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid postal code or FSA '{postal_code}'. Expected format like 'M5A' or 'M5A 1E1'.",
        )
    conn = get_connection()
    try:
        pc_row = _lookup_postal_row(conn, fsa)
        if not pc_row:
            raise HTTPException(
                status_code=404,
                detail=f"FSA '{fsa}' not found in indexed Toronto postal codes.",
            )
        ward_number_raw = _pick(pc_row, "ward_number", default=None)
        if ward_number_raw in (None, ""):
            raise HTTPException(status_code=404, detail=f"No ward mapped for FSA '{fsa}'.")
        ward_number = int(ward_number_raw)
        neighborhood = str(_pick(pc_row, "neighborhood", "neighbourhood", "ward_name", default=fsa))
        councillor = _lookup_councillor(conn, ward_number)
        if councillor.get("ward_name") == f"Ward {ward_number}" and pc_row.get("ward_name"):
            councillor["ward_name"] = pc_row["ward_name"]
    finally:
        conn.close()

    return compute_visuals(
        formatted_postal=formatted_pc,
        fsa=fsa,
        neighborhood=neighborhood,
        ward_number=ward_number,
        councillor=councillor,
        topic_raw=topic,
        years=years,
    )


@app.get("/api/lookup")
def lookup(
    postal_code: str = Query(..., description="Toronto postal code or FSA, e.g. M5A or M5A 1E1"),
    topic: str = Query("cycling", description="Issue topic or free-text query"),
    radius_km: float = Query(1.0, ge=0.2, le=10.0),
    years: int = Query(2, ge=1, le=10),
) -> dict[str, Any]:
    return _run_lookup(postal_code=postal_code, topic=topic, radius_km=radius_km, years=years)


@app.get("/api/export")
def export_brief(
    postal_code: str = Query(...),
    topic: str = Query("cycling"),
    radius_km: float = Query(1.0, ge=0.2, le=10.0),
    years: int = Query(2, ge=1, le=10),
    format: str = Query("markdown", pattern="^(markdown|json)$"),
):
    payload = _run_lookup(postal_code=postal_code, topic=topic, radius_km=radius_km, years=years)
    if format == "json":
        return JSONResponse(content=payload)
    md = _render_markdown(payload)
    topics_slug = "-".join(t.replace(" ", "-") for t in payload["query"].get("topics", [topic]))
    return PlainTextResponse(
        content=md,
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="open-council-{payload["query"]["fsa"].lower()}-{topics_slug}.md"'
        },
    )
