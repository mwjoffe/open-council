"""Link motions, agenda items, and development apps to Toronto Lobbyist Registry entries."""
from __future__ import annotations

import re
from typing import Any

from .retrieval import tokenize
from .spatial import extract_street_names

AGENDA_CODE_RE = re.compile(r"\b([A-Z]{2,4}\d{1,3}\.\d{1,4})\b")

GENERIC_TOPIC_WORDS = {
    "toronto", "city", "ward", "council", "motion", "item", "report",
    "policy", "program", "project", "service", "services", "plan",
    "development", "application", "street", "avenue", "road", "matter",
    "general", "review", "update", "strategy", "request", "support",
}


def link_lobbyists(
    motions: list[dict[str, Any]],
    dev_apps: list[dict[str, Any]],
    lobbyist_rows: list[dict[str, Any]],
    topic_phrases: list[str],
    topic_tokens: list[str],
    ward_number: int | None,
    councillor_name: str = "",
    max_total: int = 25,
) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    """Return (top_lobbyist_entries, motion_key_to_links_map).

    Each entry includes `linked_item`, `match_reason`, and `match_confidence`.
    """
    if not lobbyist_rows:
        return [], {}

    # Pre-index motions by agenda code and title tokens
    motion_codes: dict[str, dict[str, Any]] = {}
    motion_streets: dict[str, dict[str, Any]] = {}
    motion_tokens: list[tuple[str, dict[str, Any], set[str]]] = []
    for m in motions[:30]:
        code = str(m.get("agenda_item") or "").strip().upper()
        if code:
            motion_codes[code] = m
        for st in extract_street_names(str(m.get("title") or "")):
            motion_streets.setdefault(st, m)
        toks = {t for t in tokenize(f"{m.get('title', '')} {m.get('plain_excerpt', '')}") if len(t) >= 5 and t not in GENERIC_TOPIC_WORDS}
        if toks:
            motion_tokens.append((code or str(m.get("id")), m, toks))

    # Pre-index dev apps by street name and applicant-like words
    app_streets: dict[str, dict[str, Any]] = {}
    for app in dev_apps[:40]:
        for st in extract_street_names(str(app.get("address") or "")):
            app_streets.setdefault(st, app)

    topic_set = {t for t in topic_tokens if len(t) >= 4 and t not in GENERIC_TOPIC_WORDS}
    councillor_last = councillor_name.strip().split()[-1].lower() if councillor_name.strip() else ""

    scored_entries: list[dict[str, Any]] = []
    motion_links_map: dict[str, list[dict[str, Any]]] = {}

    for row in lobbyist_rows:
        subject = str(row.get("subject_matter") or "")
        category = str(row.get("subject_category") or "")
        client = str(row.get("client_name") or "")
        target_office = str(row.get("target_office") or "")
        linked_ward = row.get("linked_ward")
        combined = f"{subject} {category} {client}".lower()

        reasons: list[str] = []
        confidence = 0.0
        linked_item = ""
        matched_motion_code: str | None = None

        # 1. Exact agenda item code mention
        codes_in_entry = [c.upper() for c in AGENDA_CODE_RE.findall(subject)]
        for c in codes_in_entry:
            if c in motion_codes:
                matched_motion_code = c
                linked_item = c
                reasons.append(f"References agenda item {c}")
                confidence = max(confidence, 0.95)
                break

        # 2. Street / address token match against motions or nearby dev apps
        if confidence < 0.9:
            for st, m in motion_streets.items():
                if len(st) >= 5 and re.search(rf"\b{re.escape(st)}\b", combined):
                    matched_motion_code = str(m.get("agenda_item") or m.get("id"))
                    linked_item = matched_motion_code
                    reasons.append(f"Shared street ({st.title()}) with {linked_item}")
                    confidence = max(confidence, 0.82)
                    break

        if not linked_item:
            for st, app in app_streets.items():
                if len(st) >= 5 and re.search(rf"\b{re.escape(st)}\b", combined):
                    linked_item = str(app.get("address") or st.title())
                    reasons.append(f"Shared street with nearby dev app at {linked_item}")
                    confidence = max(confidence, 0.80)
                    break

        # 3. Topic phrase / keyword overlap
        matched_phrases = [
            p for p in topic_phrases
            if len(p) >= 4 and re.search(rf"\b{re.escape(p.lower())}\b", combined)
        ]
        if matched_phrases:
            label = ", ".join(matched_phrases[:2])
            reasons.append(f"Subject matter matches '{label}'")
            confidence = max(confidence, 0.68 if len(matched_phrases) == 1 else 0.76)

        # 4. Shared significant keywords with a top matched motion
        entry_tokens = {
            t for t in tokenize(f"{subject} {category}")
            if len(t) >= 5 and t not in GENERIC_TOPIC_WORDS
        }
        if not matched_motion_code and entry_tokens:
            best_overlap = 0
            best_code = ""
            best_words: list[str] = []
            for code, _m, mtoks in motion_tokens:
                overlap = entry_tokens & mtoks
                if len(overlap) > best_overlap:
                    best_overlap = len(overlap)
                    best_code = code
                    best_words = sorted(overlap)[:2]
            if best_overlap >= 2:
                matched_motion_code = best_code
                linked_item = linked_item or best_code
                reasons.append(f"Keyword overlap ({', '.join(best_words)}) with {best_code}")
                confidence = max(confidence, 0.66)
            elif best_overlap == 1 and (entry_tokens & topic_set):
                matched_motion_code = best_code
                linked_item = linked_item or best_code
                reasons.append(f"Topic overlap ({best_words[0]}) with {best_code}")
                confidence = max(confidence, 0.60)

        # 5. Ward / Councillor target office match
        ward_hit = False
        if ward_number is not None and linked_ward is not None:
            try:
                if int(linked_ward) == int(ward_number):
                    ward_hit = True
            except (TypeError, ValueError):
                pass
        if not ward_hit and ward_number is not None and re.search(rf"\bward\s*{int(ward_number)}\b", target_office.lower()):
            ward_hit = True
        if not ward_hit and councillor_last and len(councillor_last) >= 4 and councillor_last in target_office.lower():
            ward_hit = True

        if ward_hit:
            reasons.append(f"Targets Ward {ward_number} councillor office" if ward_number is not None else "Targets councillor office")
            confidence = min(0.98, max(confidence, 0.56) + (0.08 if confidence >= 0.6 else 0.0))

        # Keep only entries with at least a topic or direct link match
        if confidence < 0.56:
            continue

        entry_obj = {
            "id": row.get("id"),
            "lobbyist_name": row.get("lobbyist_name") or "Unknown Lobbyist",
            "client": client or "Unspecified Client",
            "subject_matter": subject or category or "General Municipal Matter",
            "date": row.get("communication_date") or "",
            "registration_number": row.get("registration_number") or "",
            "linked_item": linked_item or (f"Ward {ward_number} / {topic_phrases[0]}" if ward_number and topic_phrases else "City-wide"),
            "match_reason": "; ".join(dict.fromkeys(reasons)),
            "match_confidence": round(min(0.99, confidence), 2),
            "url": row.get("url") or "https://open.toronto.ca/dataset/lobbyist-registry/",
        }
        scored_entries.append(entry_obj)

        if matched_motion_code:
            motion_links_map.setdefault(matched_motion_code, []).append(entry_obj)

    scored_entries.sort(
        key=lambda e: (-e["match_confidence"], -(len(e.get("date") or "")), str(e.get("date") or "")),
    )
    # Deduplicate by (registration_number, lobbyist_name, client, subject_matter[:60])
    seen: set[tuple[str, str, str, str]] = set()
    deduped: list[dict[str, Any]] = []
    for e in scored_entries:
        key = (
            str(e["registration_number"]),
            str(e["lobbyist_name"]).lower(),
            str(e["client"]).lower(),
            str(e["subject_matter"])[:60].lower(),
        )
        if key in seen:
            continue
        seen.add(key)
        deduped.append(e)
        if len(deduped) >= max_total:
            break

    return deduped, motion_links_map
