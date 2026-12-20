"""Voting Patterns & Insights Engine for Open Council.

Pure Python stdlib statistical engine over City of Toronto roll-call votes
and Lobbyist Registry communications. Zero fabricated stats; every metric
carries explicit sample sizes and baselines.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
import os
import re
from typing import Any

from .db import get_connection, get_db_path, row_to_dict
from .retrieval import (
    TOPICS_AVAILABLE,
    expand_multi_topic_terms,
    expand_topic_terms,
    parse_topics,
    tokenize,
)
from .synthesizer import humanize_address

_AGENDA_CODE_RE = re.compile(r"\b(?:20\d{2}\.)?([A-Z]{2,4}\d{1,3}\.\d{1,4})\b")

_GENERIC_LOBBY_STOPWORDS = {
    "toronto", "city", "ward", "council", "committee", "motion", "item", "report",
    "policy", "program", "project", "service", "services", "plan", "planning",
    "development", "developments", "application", "applications", "street", "avenue",
    "road", "matter", "matters", "general", "review", "update", "strategy", "request",
    "support", "funding", "public", "community", "municipal", "ontario", "government",
    "amendment", "amendments", "proposal", "proposed", "initiative", "implementation",
    "approval", "approvals", "action", "canada", "canadian", "association", "group",
    "consulting", "affairs", "management", "relations", "strategic", "issues",
    "related", "various", "regarding", "including", "through", "between", "within",
    "under", "about", "staff", "mayor", "councillor", "office", "meetings",
    "discussion", "discussions", "adopt", "adopted", "amend", "amended", "defer",
    "refer", "majority", "required", "official", "zoning", "bylaw", "decision",
    "final", "property", "properties", "building", "buildings", "address", "site",
    "north", "south", "east", "west", "local", "centre", "center", "district",
    "preliminary", "supplementary", "further", "response", "information", "status",
}

_LEADING_ADDR_RE = re.compile(
    r"\b(\d{1,5})\s+(?:to\s+\d{1,5}\s+|-\s*\d{1,5}\s+)?([A-Za-z]{4,})\s+"
    r"(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Crescent|Cres|Lane|Ln|Court|Ct|Place|Pl|Quay|Way)\b",
    re.IGNORECASE,
)


def _extract_site_keys(text: str) -> set[tuple[str, str]]:
    return {(m.group(1), m.group(2).lower()) for m in _LEADING_ADDR_RE.finditer(text or "")}

# Module-level cache keyed by (db_path, mtime, years)
_CITY_CACHE: dict[tuple[str, float, int], dict[str, Any]] = {}

# Precompiled regexes for all 15 canonical topics so tagging 1,000+ motions is instant
_TOPIC_PATTERNS: dict[str, list[re.Pattern[str]]] = {}
for _t in TOPICS_AVAILABLE:
    _, _phrases, _ = expand_topic_terms(_t)
    _pats: list[re.Pattern[str]] = []
    for _p in _phrases:
        _p_clean = _p.strip().lower()
        if len(_p_clean) < 3:
            continue
        if " " in _p_clean:
            _pats.append(re.compile(re.escape(_p_clean), re.IGNORECASE))
        else:
            _pats.append(re.compile(rf"\b{re.escape(_p_clean)}\b", re.IGNORECASE))
    _TOPIC_PATTERNS[_t] = _pats


def _normalize_vote(raw_vote: str) -> str:
    v = (raw_vote or "").strip().lower()
    if v in {"yes", "y", "in favour", "in favor", "for"}:
        return "yes"
    if v in {"no", "n", "against"}:
        return "no"
    if v.startswith("absent") or v in {"not present", "excused"}:
        return "absent"
    return "absent"


def _clean_vote_label(raw_vote: str) -> str:
    v = (raw_vote or "").strip()
    if not v:
        return ""
    if "absent(" in v.lower():
        return v.replace("Absent(", "Absent (").replace("absent(", "Absent (")
    return v


def _parse_iso_date(raw: str) -> date | None:
    s = (raw or "").strip()[:10]
    if len(s) != 10:
        return None
    try:
        return date(int(s[0:4]), int(s[5:7]), int(s[8:10]))
    except ValueError:
        return None


def _date_to_quarter(d: date) -> str:
    q = (d.month - 1) // 3 + 1
    return f"{d.year} Q{q}"


def _extract_motion_action(motion_text: str) -> str:
    mt = (motion_text or "").strip()
    if ": " in mt:
        return mt.split(": ", 1)[0].strip() or "Motion"
    return "Motion"


def _ordinal(n: int) -> str:
    if 11 <= (n % 100) <= 13:
        suf = "th"
    else:
        suf = {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suf}"


def _match_canonical_topics(text: str) -> list[str]:
    matched: list[str] = []
    for topic, pats in _TOPIC_PATTERNS.items():
        for pat in pats:
            if pat.search(text):
                matched.append(topic)
                break
    return matched


def _compile_custom_patterns(topics: list[str]) -> list[re.Pattern[str]]:
    _, phrases, tokens = expand_multi_topic_terms(topics)
    pats: list[re.Pattern[str]] = []
    for p in phrases:
        pc = p.strip().lower()
        if len(pc) < 3:
            continue
        if " " in pc:
            pats.append(re.compile(re.escape(pc), re.IGNORECASE))
        else:
            pats.append(re.compile(rf"\b{re.escape(pc)}\b", re.IGNORECASE))
    if not pats:
        for tok in tokens:
            if len(tok) >= 3:
                pats.append(re.compile(rf"\b{re.escape(tok)}\b", re.IGNORECASE))
    return pats


def _significant_tokens(text: str) -> set[str]:
    return {
        t
        for t in tokenize(text)
        if len(t) >= 5 and t not in _GENERIC_LOBBY_STOPWORDS and not t.isdigit()
    }


def _short_agenda_code(agenda_item: str) -> str:
    s = (agenda_item or "").strip().upper()
    if "." in s and s[:4].isdigit():
        return s.split(".", 1)[1]
    return s


def _get_city_snapshot(years: int) -> dict[str, Any]:
    """Build or retrieve cached city-wide vote & lobbyist matrix for `years`."""
    db_path = get_db_path()
    try:
        mtime = os.path.getmtime(db_path)
    except OSError:
        mtime = 0.0
    cache_key = (str(db_path), mtime, years)
    cached = _CITY_CACHE.get(cache_key)
    if cached is not None:
        return cached

    cutoff = (datetime.now(timezone.utc) - timedelta(days=365 * years)).strftime("%Y-%m-%d")

    conn = get_connection()
    try:
        # 1. Councillors directory
        councillors_by_ward: dict[int, dict[str, Any]] = {}
        for r in conn.execute("SELECT * FROM councillors ORDER BY ward_number ASC").fetchall():
            rd = row_to_dict(r)
            wn = int(rd["ward_number"])
            councillors_by_ward[wn] = {
                "name": rd.get("name") or (f"Ward {wn} Councillor" if wn > 0 else "Olivia Chow"),
                "ward_number": wn,
                "ward_name": rd.get("ward_name") or (f"Ward {wn}" if wn > 0 else "City-Wide (Mayor)"),
                "email": rd.get("email") or "",
                "phone": rd.get("phone") or "",
                "website": rd.get("website") or "https://www.toronto.ca/city-government/council/",
                "source_url": rd.get("source_url") or "https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/",
            }

        # 2. Load all votes in lookback window & group strictly by distinct motion key
        rows = conn.execute(
            """
            SELECT agenda_item, title, committee, meeting_date, motion_text,
                   councillor_name, ward_number, vote, result, url
            FROM votes
            WHERE meeting_date >= ? OR meeting_date IS NULL OR meeting_date = ''
            ORDER BY meeting_date ASC, id ASC
            """,
            (cutoff,),
        ).fetchall()

        motions_map: dict[tuple[str, str, str, str, str], dict[str, Any]] = {}
        min_vote_date: date | None = None
        max_vote_date: date | None = None

        for r in rows:
            agenda_item = str(r["agenda_item"] or "").strip()
            meeting_date = str(r["meeting_date"] or "").strip()
            committee = str(r["committee"] or "").strip()
            motion_text = str(r["motion_text"] or "").strip()
            result = str(r["result"] or "").strip()
            key = (agenda_item, meeting_date, committee, motion_text, result)

            m = motions_map.get(key)
            if m is None:
                d_obj = _parse_iso_date(meeting_date)
                if d_obj is not None:
                    if min_vote_date is None or d_obj < min_vote_date:
                        min_vote_date = d_obj
                    if max_vote_date is None or d_obj > max_vote_date:
                        max_vote_date = d_obj
                title = str(r["title"] or "").strip()
                m = {
                    "agenda_item": agenda_item,
                    "short_code": _short_agenda_code(agenda_item),
                    "title": title,
                    "meeting_date": meeting_date,
                    "date_obj": d_obj,
                    "quarter": _date_to_quarter(d_obj) if d_obj else "",
                    "committee": committee,
                    "motion_text": motion_text,
                    "motion_action": _extract_motion_action(motion_text),
                    "result": result,
                    "url": str(r["url"] or f"https://secure.toronto.ca/council/agenda-item.do?item={agenda_item}"),
                    "votes_by_ward": {},  # ward_number -> (norm_vote, clean_label, councillor_name)
                }
                motions_map[key] = m

            wn = r["ward_number"]
            if wn is None:
                continue
            wn_int = int(wn)
            # Deduplicate identical (motion_key, ward_number) rows cleanly
            if wn_int not in m["votes_by_ward"]:
                raw_v = str(r["vote"] or "")
                m["votes_by_ward"][wn_int] = (
                    _normalize_vote(raw_v),
                    _clean_vote_label(raw_v),
                    str(r["councillor_name"] or "").strip(),
                )

        # 3. Compute contestedness, tallies, topics, attendance, pairwise agreement
        all_motions = list(motions_map.values())
        contested_motions: list[dict[str, Any]] = []

        # Per-ward attendance across ALL motions in window
        ward_present: Counter[int] = Counter()
        ward_total: Counter[int] = Counter()

        # Pairwise agreement on contested votes where both cast yes/no
        pair_agree: dict[int, Counter[int]] = defaultdict(Counter)
        pair_shared: dict[int, Counter[int]] = defaultdict(Counter)

        # Topic council aggregates on contested motions
        topic_council_yes: Counter[str] = Counter()
        topic_council_no: Counter[str] = Counter()
        topic_council_contested_count: Counter[str] = Counter()

        for m in all_motions:
            vbw = m["votes_by_ward"]
            y_cnt = 0
            n_cnt = 0
            a_cnt = 0
            yn_wards: list[tuple[int, str]] = []
            for wn, (nv, _lbl, _cname) in vbw.items():
                ward_total[wn] += 1
                if nv == "yes":
                    y_cnt += 1
                    ward_present[wn] += 1
                    yn_wards.append((wn, "yes"))
                elif nv == "no":
                    n_cnt += 1
                    ward_present[wn] += 1
                    yn_wards.append((wn, "no"))
                else:
                    a_cnt += 1

            m["yes_count"] = y_cnt
            m["no_count"] = n_cnt
            m["absent_count"] = a_cnt
            m["margin"] = abs(y_cnt - n_cnt)
            m["is_contested"] = y_cnt > 0 and n_cnt > 0

            if m["is_contested"]:
                combined_text = f"{m['title']} {m['motion_text']} {m['committee']}"
                m["topics"] = _match_canonical_topics(combined_text)
                m["tokens"] = _significant_tokens(f"{m['title']} {m['motion_text']}")
                m["site_keys"] = _extract_site_keys(m["title"])
                contested_motions.append(m)

                # Pairwise agreement (all seats 0..25 casting yes/no)
                k = len(yn_wards)
                for i in range(k):
                    w1, v1 = yn_wards[i]
                    for j in range(i + 1, k):
                        w2, v2 = yn_wards[j]
                        pair_shared[w1][w2] += 1
                        pair_shared[w2][w1] += 1
                        if v1 == v2:
                            pair_agree[w1][w2] += 1
                            pair_agree[w2][w1] += 1

                # Council-wide topic aggregates (wards 1..25)
                ward_yes_on_m = sum(1 for wn, v in yn_wards if wn > 0 and v == "yes")
                ward_no_on_m = sum(1 for wn, v in yn_wards if wn > 0 and v == "no")
                for t in m["topics"]:
                    topic_council_contested_count[t] += 1
                    topic_council_yes[t] += ward_yes_on_m
                    topic_council_no[t] += ward_no_on_m
            else:
                m["topics"] = []
                m["tokens"] = set()
                m["site_keys"] = set()

        # Council averages & Mayor alignment ranks across wards 1..25
        ward_numbers = sorted(w for w in councillors_by_ward if w > 0)
        ward_attendance_pct: dict[int, float] = {}
        for w in ward_numbers:
            tot = ward_total[w]
            ward_attendance_pct[w] = round(100.0 * ward_present[w] / tot, 1) if tot > 0 else 0.0
        active_att = [ward_attendance_pct[w] for w in ward_numbers if ward_total[w] > 0]
        council_avg_attendance_pct = round(sum(active_att) / len(active_att), 1) if active_att else 0.0

        ward_mayor_align: dict[int, float] = {}
        for w in ward_numbers:
            sh = pair_shared[w][0]
            ward_mayor_align[w] = round(100.0 * pair_agree[w][0] / sh, 1) if sh > 0 else 0.0
        active_mayor = [w for w in ward_numbers if pair_shared[w][0] > 0]
        council_avg_mayor_alignment_pct = (
            round(sum(ward_mayor_align[w] for w in active_mayor) / len(active_mayor), 1)
            if active_mayor
            else 0.0
        )
        ranked_wards = sorted(
            active_mayor,
            key=lambda w: (-ward_mayor_align[w], -pair_shared[w][0], w),
        )
        mayor_rank_map = {w: idx + 1 for idx, w in enumerate(ranked_wards)}

        # 4. Preload Lobbyist Registry communications covering [min_vote_date - 30d, max_vote_date]
        lob_start = (min_vote_date - timedelta(days=30)).isoformat() if min_vote_date else cutoff
        lob_end = max_vote_date.isoformat() if max_vote_date else "2099-12-31"
        lob_rows = conn.execute(
            """
            SELECT registration_number, lobbyist_name, client_name,
                   subject_matter, subject_category, communication_date,
                   target_office, linked_ward, url
            FROM lobbyist_entries
            WHERE communication_date >= ? AND communication_date <= ?
            ORDER BY communication_date DESC
            """,
            (lob_start, lob_end),
        ).fetchall()

        lobbyist_records: list[dict[str, Any]] = []
        # Inverted index: token -> list of lobbyist record indices; agenda_code -> list of indices
        lob_by_code: dict[str, list[int]] = defaultdict(list)
        lob_by_token: dict[str, list[int]] = defaultdict(list)
        lob_by_ward: dict[int, list[int]] = defaultdict(list)

        for r in lob_rows:
            comm_date = str(r["communication_date"] or "").strip()
            d_obj = _parse_iso_date(comm_date)
            if d_obj is None:
                continue
            subj = str(r["subject_matter"] or "").strip()
            cat = str(r["subject_category"] or "").strip()
            client = str(r["client_name"] or "").strip()
            combined = f"{subj} {cat}"
            toks = _significant_tokens(combined)
            codes = {c.upper() for c in _AGENDA_CODE_RE.findall(subj)}
            lw_raw = r["linked_ward"]
            lw = int(lw_raw) if lw_raw not in (None, "") else None

            idx = len(lobbyist_records)
            rec = {
                "registration_number": str(r["registration_number"] or "").strip(),
                "lobbyist_name": str(r["lobbyist_name"] or "").strip() or "Registered Lobbyist",
                "client": client or "Unspecified Client",
                "subject_matter": subj or cat or "Municipal Matter",
                "communication_date": comm_date[:10],
                "date_obj": d_obj,
                "linked_ward": lw,
                "url": str(r["url"] or "https://open.toronto.ca/dataset/lobbyist-registry/"),
                "tokens": toks,
                "codes": codes,
                "site_keys": _extract_site_keys(subj),
                "text_lower": combined.lower(),
            }
            lobbyist_records.append(rec)
            for c in codes:
                lob_by_code[c].append(idx)
            for t in toks:
                lob_by_token[t].append(idx)
            if lw is not None:
                lob_by_ward[lw].append(idx)

        snapshot = {
            "councillors_by_ward": councillors_by_ward,
            "all_motions": all_motions,
            "contested_motions": contested_motions,
            "total_motions_city": len(all_motions),
            "contested_motions_city": len(contested_motions),
            "ward_present": ward_present,
            "ward_total": ward_total,
            "ward_attendance_pct": ward_attendance_pct,
            "council_avg_attendance_pct": council_avg_attendance_pct,
            "pair_agree": pair_agree,
            "pair_shared": pair_shared,
            "ward_mayor_align": ward_mayor_align,
            "council_avg_mayor_alignment_pct": council_avg_mayor_alignment_pct,
            "mayor_rank_map": mayor_rank_map,
            "mayor_alignment_total_wards": len(active_mayor),
            "topic_council_yes": topic_council_yes,
            "topic_council_no": topic_council_no,
            "topic_council_contested_count": topic_council_contested_count,
            "lobbyist_records": lobbyist_records,
            "lob_by_code": lob_by_code,
            "lob_by_token": lob_by_token,
            "lob_by_ward": lob_by_ward,
        }
        # Keep cache bounded to recent entries
        if len(_CITY_CACHE) > 6:
            _CITY_CACHE.clear()
        _CITY_CACHE[cache_key] = snapshot
        return snapshot
    finally:
        conn.close()


def _match_pre_vote_lobbying_events(
    snapshot: dict[str, Any],
    seat_contested: list[dict[str, Any]],
    ward_number: int,
    selected_topics: list[str],
    window_days: int = 30,
) -> list[dict[str, Any]]:
    """Return sorted matched Lobbyist Registry communications in [vote_date - 30d, vote_date]."""
    lob_records = snapshot["lobbyist_records"]
    lob_by_code = snapshot["lob_by_code"]
    lob_by_token = snapshot["lob_by_token"]
    selected_set = set(selected_topics)

    # Deduplicate by (registration_number, agenda_item, communication_date)
    seen_event: set[tuple[str, str, str]] = set()
    all_events: list[dict[str, Any]] = []

    for m in seat_contested:
        v_date: date | None = m["date_obj"]
        if v_date is None:
            continue
        short_code = m["short_code"]
        m_tokens: set[str] = m["tokens"]
        if not m_tokens and not short_code:
            continue

        # Gather candidate lobbyist indices via inverted index (fast!)
        cand_counts: Counter[int] = Counter()
        exact_code_hits: set[int] = set()
        if short_code and short_code in lob_by_code:
            for idx in lob_by_code[short_code]:
                exact_code_hits.add(idx)
                cand_counts[idx] += 5
        for tok in m_tokens:
            idxs = lob_by_token.get(tok)
            if not idxs or len(idxs) > 900:
                # Skip overly broad tokens to preserve precision & speed
                continue
            for idx in idxs:
                cand_counts[idx] += 1

        if not cand_counts:
            continue

        m_topics = set(m["topics"])
        is_topic_match = bool(m_topics & selected_set)
        seat_vote_tuple = m["votes_by_ward"].get(ward_number)
        seat_vote_label = seat_vote_tuple[1] if seat_vote_tuple else ""

        for idx, overlap_score in cand_counts.items():
            is_code_hit = idx in exact_code_hits
            rec = lob_records[idx]
            shared_sites = m["site_keys"] & rec["site_keys"]
            # Reject unrelated site-specific filings (e.g. 48 Isabella St vs 672 Birchmount Rd)
            if not is_code_hit and not shared_sites and m["site_keys"] and rec["site_keys"]:
                continue
            if not is_code_hit and not shared_sites and overlap_score < 2:
                continue
            delta = (v_date - rec["date_obj"]).days
            if delta < 0 or delta > window_days:
                continue

            ev_key = (rec["registration_number"], m["agenda_item"], rec["communication_date"])
            if ev_key in seen_event:
                continue

            shared_words = sorted(m_tokens & rec["tokens"])
            ward_targeted = rec["linked_ward"] == ward_number

            # Build explicit, verifiable match_reason & quality score
            reasons: list[str] = []
            quality = 0.0
            if is_code_hit:
                reasons.append(f"Cites agenda item {m['agenda_item']}")
                quality += 6.0
            if shared_sites:
                num, st = sorted(shared_sites)[0]
                reasons.append(f"Matches address {num} {st.title()}")
                quality += 5.0
            if shared_words:
                reasons.append(f"Shared terms: {', '.join(shared_words[:3])}")
                quality += min(3.5, len(shared_words) * 1.1)
            if ward_targeted:
                reasons.append(f"Targeted Ward {ward_number} office")
                quality += 2.5
            if is_topic_match:
                quality += 2.0
            if m["margin"] <= 4:
                quality += 0.8
            # Closer timing gets slight tie-break boost
            quality += (window_days - delta) / 60.0

            if not reasons:
                continue

            seen_event.add(ev_key)
            all_events.append(
                {
                    "registration_number": rec["registration_number"],
                    "lobbyist_name": rec["lobbyist_name"],
                    "client": rec["client"],
                    "subject_matter": rec["subject_matter"],
                    "communication_date": rec["communication_date"],
                    "vote_date": m["meeting_date"][:10],
                    "days_before": delta,
                    "agenda_item": m["agenda_item"],
                    "motion_title": m["title"],
                    "councillor_vote": seat_vote_label,
                    "result": m["result"],
                    "match_reason": "; ".join(reasons),
                    "url": rec["url"],
                    "_quality": quality,
                    "_is_topic": is_topic_match,
                }
            )

    # Sort by quality desc, closeness asc, vote_date desc
    all_events.sort(
        key=lambda e: (-e["_quality"], e["days_before"], e["vote_date"]),
    )
    return all_events


def _compute_pre_vote_lobbying(
    snapshot: dict[str, Any],
    seat_contested: list[dict[str, Any]],
    ward_number: int,
    selected_topics: list[str],
    window_days: int = 30,
) -> dict[str, Any]:
    """Match Lobbyist Registry communications in [vote_date - 30d, vote_date] to contested votes."""
    all_events = _match_pre_vote_lobbying_events(
        snapshot, seat_contested, ward_number, selected_topics, window_days
    )

    # Aggregate repeat clients across all matched pre-vote events
    client_groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for ev in all_events:
        client_groups[ev["client"]].append(ev)

    repeat_clients: list[dict[str, Any]] = []
    for client_name, evs in client_groups.items():
        distinct_items = {e["agenda_item"] for e in evs}
        sample = evs[0]
        repeat_clients.append(
            {
                "client": client_name,
                "lobbyist_name": sample["lobbyist_name"],
                "filings_count": len(evs),
                "contested_votes_touched": len(distinct_items),
                "sample_registration": sample["registration_number"],
                "sample_agenda_item": sample["agenda_item"],
                "sample_days_before": sample["days_before"],
                "url": sample["url"],
            }
        )
    repeat_clients.sort(
        key=lambda c: (-c["contested_votes_touched"], -c["filings_count"], c["sample_days_before"], c["client"])
    )

    # Deduplicate displayed timeline events to 1 closest entry per (registration_number, agenda_item)
    seen_display: set[tuple[str, str]] = set()
    top_events: list[dict[str, Any]] = []
    for ev in all_events:
        dk = (ev["registration_number"], ev["agenda_item"])
        if dk in seen_display:
            continue
        seen_display.add(dk)
        top_events.append({k: v for k, v in ev.items() if not k.startswith("_")})
        if len(top_events) >= 25:
            break

    return {
        "window_days": window_days,
        "total_filings_in_window": len(all_events),
        "unique_clients": len(client_groups),
        "note": "Timing correlation from public Lobbyist Registry filings, not proof of influence.",
        "repeat_clients": repeat_clients[:10],
        "events": top_events,
    }


def compute_patterns(
    *,
    formatted_postal: str,
    fsa: str,
    neighborhood: str,
    ward_number: int,
    councillor: dict[str, Any],
    topic_raw: str,
    years: int = 2,
) -> dict[str, Any]:
    """Compute the full Voting Patterns & Insights payload for a Toronto ward/FSA."""
    topics_list = parse_topics(topic_raw) or ["cycling"]
    canonical_topic = ",".join(topics_list)
    custom_topics = [t for t in topics_list if t not in _TOPIC_PATTERNS]
    custom_pats = _compile_custom_patterns(custom_topics) if custom_topics else []

    snap = _get_city_snapshot(years)
    councillors_by_ward = snap["councillors_by_ward"]
    all_motions = snap["all_motions"]
    contested_motions = snap["contested_motions"]

    mayor_info = councillors_by_ward.get(0, {"name": "Olivia Chow"})
    mayor_name = mayor_info["name"]

    # 1. Seat participation, term_councillors, and quarterly trends
    term_stats: dict[str, dict[str, Any]] = {}
    quarter_buckets: dict[str, dict[str, Any]] = {}
    seat_contested: list[dict[str, Any]] = []
    seat_votes_in_window = 0

    for m in all_motions:
        seat_v = m["votes_by_ward"].get(ward_number)
        if seat_v is None:
            continue
        seat_votes_in_window += 1
        nv, _lbl, cname = seat_v
        m_date = m["meeting_date"][:10]

        if cname:
            ts = term_stats.get(cname)
            if ts is None:
                term_stats[cname] = {
                    "name": cname,
                    "votes": 1,
                    "first_date": m_date,
                    "last_date": m_date,
                }
            else:
                ts["votes"] += 1
                if m_date and (not ts["first_date"] or m_date < ts["first_date"]):
                    ts["first_date"] = m_date
                if m_date and (not ts["last_date"] or m_date > ts["last_date"]):
                    ts["last_date"] = m_date

        q = m["quarter"]
        if q:
            qb = quarter_buckets.get(q)
            if qb is None:
                qb = {
                    "quarter": q,
                    "total": 0,
                    "present": 0,
                    "contested": 0,
                    "mayor_shared": 0,
                    "mayor_agree": 0,
                    "councillors": [],
                }
                quarter_buckets[q] = qb
            qb["total"] += 1
            if nv in ("yes", "no"):
                qb["present"] += 1
            if cname and cname not in qb["councillors"]:
                qb["councillors"].append(cname)

        if m["is_contested"]:
            seat_contested.append(m)
            if q:
                qb = quarter_buckets[q]
                if nv in ("yes", "no"):
                    qb["contested"] += 1
                    mayor_v = m["votes_by_ward"].get(0)
                    if mayor_v and mayor_v[0] in ("yes", "no"):
                        qb["mayor_shared"] += 1
                        if mayor_v[0] == nv:
                            qb["mayor_agree"] += 1

    term_councillors = sorted(
        term_stats.values(),
        key=lambda x: (x["first_date"] or "9999", -x["votes"]),
    )

    quarterly_trend: list[dict[str, Any]] = []
    for q in sorted(quarter_buckets.keys()):
        qb = quarter_buckets[q]
        # Skip partial boundary-sliver quarters (e.g. 1-vote edge quarter with 0 Mayor shared votes)
        if qb["total"] < 3 or qb["mayor_shared"] == 0:
            continue
        quarterly_trend.append(
            {
                "quarter": q,
                "contested_votes": qb["contested"],
                "mayor_alignment_pct": round(100.0 * qb["mayor_agree"] / qb["mayor_shared"], 1),
                "attendance_pct": (
                    round(100.0 * qb["present"] / qb["total"], 1)
                    if qb["total"] > 0
                    else 0.0
                ),
                "councillor_names": qb["councillors"],
            }
        )

    # 2. Baseline metrics
    total_city = snap["total_motions_city"]
    contested_city = snap["contested_motions_city"]
    unanimous_rate_pct = (
        round(100.0 * (total_city - contested_city) / total_city, 1)
        if total_city > 0
        else 0.0
    )
    mayor_shared = snap["pair_shared"][ward_number][0]
    mayor_agree = snap["pair_agree"][ward_number][0]
    mayor_alignment_pct = (
        round(100.0 * mayor_agree / mayor_shared, 1) if mayor_shared > 0 else 0.0
    )
    seat_att_pct = snap["ward_attendance_pct"].get(ward_number, 0.0)

    baseline = {
        "total_motions_city": total_city,
        "contested_motions_city": contested_city,
        "unanimous_rate_pct": unanimous_rate_pct,
        "seat_votes_in_window": seat_votes_in_window,
        "seat_contested_votes": len(seat_contested),
        "mayor_name": mayor_name,
        "mayor_alignment_pct": mayor_alignment_pct,
        "mayor_alignment_shared": mayor_shared,
        "council_avg_mayor_alignment_pct": snap["council_avg_mayor_alignment_pct"],
        "mayor_alignment_rank": snap["mayor_rank_map"].get(ward_number, 1),
        "mayor_alignment_total_wards": snap["mayor_alignment_total_wards"],
        "attendance_pct": seat_att_pct,
        "council_avg_attendance_pct": snap["council_avg_attendance_pct"],
        "term_councillors": term_councillors,
    }

    # 3. Alignment spectrum, allies & opponents (strictly on contested yes/no votes)
    spectrum_all: list[dict[str, Any]] = []
    for other_w, info in sorted(councillors_by_ward.items()):
        if other_w == ward_number:
            continue
        sh = snap["pair_shared"][ward_number][other_w]
        if sh <= 0:
            continue
        ag = snap["pair_agree"][ward_number][other_w]
        spectrum_all.append(
            {
                "name": info["name"],
                "ward_number": other_w,
                "ward_name": info["ward_name"],
                "agreement_pct": round(100.0 * ag / sh, 1),
                "agree": ag,
                "shared": sh,
                "is_mayor": other_w == 0,
            }
        )

    spectrum = sorted(spectrum_all, key=lambda x: (x["agreement_pct"], x["ward_number"]))
    eligible = [x for x in spectrum_all if x["shared"] >= 10]
    if len(eligible) < 5:
        eligible = [x for x in spectrum_all if x["shared"] >= 1]
    allies = sorted(eligible, key=lambda x: (-x["agreement_pct"], -x["shared"], x["ward_number"]))[:5]
    opponents = sorted(eligible, key=lambda x: (x["agreement_pct"], -x["shared"], x["ward_number"]))[:5]

    alignment = {
        "allies": allies,
        "opponents": opponents,
        "spectrum": spectrum,
    }

    # 4. Contested votes ledger (tagged & prioritized)
    selected_set = set(topics_list)
    contested_items: list[dict[str, Any]] = []
    lone_dissents_count = 0
    minority_votes_count = 0
    broke_from_mayor_count = 0
    close_margin_count = 0

    for m in seat_contested:
        nv, clean_vote, cname = m["votes_by_ward"][ward_number]
        mayor_v = m["votes_by_ward"].get(0)
        mayor_norm = mayor_v[0] if mayor_v else ""
        mayor_label = mayor_v[1] if mayor_v else ""

        m_topics = list(m["topics"])
        # Check custom non-canonical topics if user entered free-text
        if custom_pats:
            combined_text = f"{m['title']} {m['motion_text']} {m['committee']}"
            for ct in custom_topics:
                if any(p.search(combined_text) for p in custom_pats):
                    m_topics.append(ct)

        tags: list[str] = []
        salience = 0.0
        is_lone = (nv == "no" and m["no_count"] == 1) or (nv == "yes" and m["yes_count"] == 1)
        is_minority = (
            not is_lone
            and (
                (nv == "no" and m["no_count"] < m["yes_count"] and m["no_count"] <= 4)
                or (nv == "yes" and m["yes_count"] < m["no_count"] and m["yes_count"] <= 4)
            )
        )
        is_broke_mayor = nv in ("yes", "no") and mayor_norm in ("yes", "no") and nv != mayor_norm
        is_close = m["margin"] <= 4
        is_topic = bool(set(m_topics) & selected_set)

        if is_lone:
            tags.append("Lone dissenter")
            lone_dissents_count += 1
            salience += 5.0
        elif is_minority:
            tags.append("Minority vote")
            minority_votes_count += 1
            salience += 3.2
        if is_broke_mayor:
            tags.append("Broke from Mayor")
            broke_from_mayor_count += 1
            salience += 3.0
        if is_close:
            tags.append("Close margin")
            close_margin_count += 1
            salience += 2.2
        if is_topic:
            tags.append("Topic match")
            salience += 2.5

        contested_items.append(
            {
                "agenda_item": m["agenda_item"],
                "title": m["title"],
                "meeting_date": m["meeting_date"][:10],
                "committee": m["committee"],
                "motion_action": m["motion_action"],
                "councillor_name": cname or councillor["name"],
                "councillor_vote": clean_vote,
                "mayor_vote": mayor_label,
                "result": m["result"],
                "yes_count": m["yes_count"],
                "no_count": m["no_count"],
                "absent_count": m["absent_count"],
                "margin": m["margin"],
                "tags": tags,
                "topics": m_topics,
                "url": m["url"],
                "_salience": salience,
            }
        )

    contested_items.sort(key=lambda x: (-x["_salience"], x["meeting_date"]), reverse=False)
    # Tie-break meeting_date descending within same salience
    contested_items.sort(key=lambda x: x["meeting_date"], reverse=True)
    contested_items.sort(key=lambda x: x["_salience"], reverse=True)

    # 5. Pre-vote 30-day lobbying window (computed before slicing contested_items so
    #    every referenced evidence_agenda_item is guaranteed present in contested_votes_out)
    pre_vote_lobbying = _compute_pre_vote_lobbying(
        snap,
        seat_contested,
        ward_number=ward_number,
        selected_topics=topics_list,
        window_days=30,
    )

    contested_votes_out = [
        {k: v for k, v in item.items() if k != "_salience"}
        for item in contested_items[:150]
    ]
    present_agendas = {item["agenda_item"] for item in contested_votes_out}
    required_agendas = {
        rc["sample_agenda_item"]
        for rc in pre_vote_lobbying.get("repeat_clients", [])[:5]
        if rc.get("sample_agenda_item")
    } | {
        ev["agenda_item"]
        for ev in pre_vote_lobbying.get("events", [])[:5]
        if ev.get("agenda_item")
    }
    missing_agendas = required_agendas - present_agendas
    if missing_agendas:
        for item in contested_items[150:]:
            if item["agenda_item"] in missing_agendas:
                contested_votes_out.append({k: v for k, v in item.items() if k != "_salience"})
                missing_agendas.discard(item["agenda_item"])
                if not missing_agendas:
                    break

    # 6. 15-topic voting deviation profile
    topic_profile: list[dict[str, Any]] = []
    for t in TOPICS_AVAILABLE:
        seat_y = 0
        seat_n = 0
        for m in seat_contested:
            if t not in m["topics"]:
                continue
            nv = m["votes_by_ward"][ward_number][0]
            if nv == "yes":
                seat_y += 1
            elif nv == "no":
                seat_n += 1
        seat_tot = seat_y + seat_n
        c_y = snap["topic_council_yes"][t]
        c_n = snap["topic_council_no"][t]
        c_tot_votes = c_y + c_n
        c_cnt = snap["topic_council_contested_count"][t]
        seat_yes_pct = round(100.0 * seat_y / seat_tot, 1) if seat_tot > 0 else 0.0
        seat_no_pct = round(100.0 * seat_n / seat_tot, 1) if seat_tot > 0 else 0.0
        council_yes_pct = round(100.0 * c_y / c_tot_votes, 1) if c_tot_votes > 0 else 0.0
        deviation_pts = round(seat_yes_pct - council_yes_pct, 1) if seat_tot > 0 else 0.0
        topic_profile.append(
            {
                "topic": t,
                "seat_yes_pct": seat_yes_pct,
                "seat_no_pct": seat_no_pct,
                "seat_contested_count": seat_tot,
                "council_yes_pct": council_yes_pct,
                "council_contested_count": c_cnt,
                "deviation_pts": deviation_pts,
            }
        )
    topic_profile.sort(
        key=lambda x: (
            0 if x["seat_contested_count"] >= 5 else (1 if x["seat_contested_count"] > 0 else 2),
            -abs(x["deviation_pts"]),
            -x["seat_contested_count"],
            x["topic"],
        )
    )

    # 7. Data-Storytelling Lead Insights (Hook -> Contrast -> Evidence -> Action)
    insights: list[dict[str, Any]] = []
    primary_topic = topics_list[0]

    # Insight 1: Mayor alignment vs Council baseline
    rank = baseline["mayor_alignment_rank"]
    total_w = baseline["mayor_alignment_total_wards"]
    diff_mayor = round(mayor_alignment_pct - baseline["council_avg_mayor_alignment_pct"], 1)
    if diff_mayor >= 1.0:
        mayor_pos = f"Above the {baseline['council_avg_mayor_alignment_pct']}% Council average (+{diff_mayor} pts)"
    elif diff_mayor <= -1.0:
        mayor_pos = f"Below the {baseline['council_avg_mayor_alignment_pct']}% Council average ({diff_mayor} pts)"
    else:
        mayor_pos = f"Right in line with the {baseline['council_avg_mayor_alignment_pct']}% Council average"
    first_broke = next((c for c in contested_votes_out if "Broke from Mayor" in c["tags"]), None)
    first_any = contested_votes_out[0] if contested_votes_out else None
    insights.append(
        {
            "id": "mayor_alignment",
            "kind": "alignment",
            "metric": f"{round(mayor_alignment_pct)}%",
            "headline": f"Voted with Mayor {mayor_name} {round(mayor_alignment_pct)}% of the time on contested votes",
            "detail": f"{mayor_pos} — ranked {_ordinal(rank)} of {total_w} wards across {mayor_shared} shared non-unanimous votes.",
            "evidence_agenda_item": (first_broke or first_any)["agenda_item"] if (first_broke or first_any) else "",
            "evidence_topic": primary_topic,
            "action_label": "Inspect vote",
        }
    )

    # Insight 2: Minority dissents / breaking ranks
    total_small_minority = lone_dissents_count + minority_votes_count
    first_lone = next((c for c in contested_votes_out if "Lone dissenter" in c["tags"]), None)
    first_minor = next((c for c in contested_votes_out if "Minority vote" in c["tags"]), None)
    dissent_ev = first_lone or first_minor or first_broke or first_any
    if lone_dissents_count > 0:
        dissent_metric = str(lone_dissents_count)
        dissent_headline = (
            f"Stood as lone dissenter on {lone_dissents_count} contested "
            f"{'vote' if lone_dissents_count == 1 else 'votes'}"
        )
        dissent_detail = (
            f"Plus {minority_votes_count} small-minority votes (≤4 votes) and {broke_from_mayor_count} breaks "
            f"from the Mayor across {len(seat_contested)} contested roll calls."
        )
    else:
        dissent_metric = str(broke_from_mayor_count)
        dissent_headline = (
            f"Broke from the Mayor on {broke_from_mayor_count} contested "
            f"{'vote' if broke_from_mayor_count == 1 else 'votes'}"
        )
        dissent_detail = (
            f"Joined a small minority (≤4 votes) {total_small_minority} times across "
            f"{len(seat_contested)} non-unanimous votes ({close_margin_count} decided by ≤4 votes)."
        )
    insights.append(
        {
            "id": "minority_dissents",
            "kind": "dissent",
            "metric": dissent_metric,
            "headline": dissent_headline,
            "detail": dissent_detail,
            "evidence_agenda_item": dissent_ev["agenda_item"] if dissent_ev else "",
            "evidence_topic": primary_topic,
            "action_label": "Inspect vote",
        }
    )

    # Insight 3: Biggest topic deviation from Council average (prefer sample >= 5)
    reliable_devs = [tp for tp in topic_profile if tp["seat_contested_count"] >= 5]
    top_dev = reliable_devs[0] if reliable_devs else (topic_profile[0] if topic_profile else None)
    if top_dev and top_dev["seat_contested_count"] > 0:
        sign = "+" if top_dev["deviation_pts"] > 0 else ""
        direction = "more likely" if top_dev["deviation_pts"] >= 0 else "less likely"
        dev_ev = next((c for c in contested_votes_out if top_dev["topic"] in c["topics"]), first_any)
        insights.append(
            {
                "id": "topic_deviation",
                "kind": "deviation",
                "metric": f"{sign}{top_dev['deviation_pts']:.1f} pts",
                "headline": f"Biggest gap from Council is on {top_dev['topic']} ({round(top_dev['seat_yes_pct'])}% Yes vs. {round(top_dev['council_yes_pct'])}% avg)",
                "detail": f"Ward {ward_number} was {abs(top_dev['deviation_pts']):.1f} pts {direction} to vote Yes across {top_dev['seat_contested_count']} contested {top_dev['topic']} votes.",
                "evidence_agenda_item": dev_ev["agenda_item"] if dev_ev else "",
                "evidence_topic": top_dev["topic"],
                "action_label": f"Explore {top_dev['topic']}",
            }
        )

    # Insight 4: 30-day pre-vote lobbying window (or closest ally contrast if 0 filings)
    if pre_vote_lobbying["total_filings_in_window"] > 0 and pre_vote_lobbying["repeat_clients"]:
        top_client = pre_vote_lobbying["repeat_clients"][0]
        sample_item = top_client["sample_agenda_item"]
        matched_sample = next((c for c in contested_votes_out if c["agenda_item"] == sample_item), None)
        sample_topic = (
            matched_sample["topics"][0]
            if matched_sample and matched_sample.get("topics")
            else primary_topic
        )
        insights.append(
            {
                "id": "pre_vote_lobbying",
                "kind": "lobbying",
                "metric": str(pre_vote_lobbying["total_filings_in_window"]),
                "headline": f"{pre_vote_lobbying['total_filings_in_window']} lobbyist filings landed within 30 days of contested votes",
                "detail": (
                    f"{pre_vote_lobbying['unique_clients']} clients matched — led by {top_client['client']} "
                    f"({top_client['filings_count']} filings across {top_client['contested_votes_touched']} contested items)."
                ),
                "evidence_agenda_item": sample_item,
                "evidence_topic": sample_topic,
                "action_label": "Inspect vote",
            }
        )
    elif allies and opponents:
        a1, o1 = allies[0], opponents[0]
        insights.append(
            {
                "id": "closest_ally",
                "kind": "bloc",
                "metric": f"{round(a1['agreement_pct'])}%",
                "headline": f"Most aligned with {a1['name']} ({round(a1['agreement_pct'])}%) vs. {o1['name']} ({round(o1['agreement_pct'])}%)",
                "detail": f"Agreed on {a1['agree']}/{a1['shared']} contested votes with {a1['name']} versus {o1['agree']}/{o1['shared']} with {o1['name']}.",
                "evidence_agenda_item": first_any["agenda_item"] if first_any else "",
                "evidence_topic": primary_topic,
                "action_label": "Inspect vote",
            }
        )

    return {
        "query": {
            "postal_code": formatted_postal,
            "fsa": fsa,
            "topic": canonical_topic,
            "topics": topics_list,
            "years": years,
            "neighborhood": neighborhood,
        },
        "councillor": {
            "name": councillor.get("name") or "",
            "ward_number": councillor.get("ward_number"),
            "ward_name": councillor.get("ward_name") or "",
            "email": councillor.get("email") or "",
            "phone": councillor.get("phone") or "",
            "website": councillor.get("website") or "",
        },
        "baseline": baseline,
        "insights": insights[:4],
        "alignment": alignment,
        "contested_votes": contested_votes_out,
        "pre_vote_lobbying": pre_vote_lobbying,
        "topic_profile": topic_profile,
        "quarterly_trend": quarterly_trend,
    }
