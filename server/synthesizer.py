"""Citation-locked 3-sentence plain-language RAG synthesizer."""
from __future__ import annotations

from datetime import datetime
import json
import os
import re
from typing import Any

from .retrieval import format_topics_prose, parse_topics

import httpx

CITATION_REF_RE = re.compile(r"\[(\d+)\]")


_ORDINAL_RE = re.compile(r"^(\d+)(ST|ND|RD|TH)$", re.IGNORECASE)
_TRAILING_FSA_RE = re.compile(r"\s*\([A-Za-z]\d[A-Za-z](?:\s*[0-9][A-Za-z][0-9])?\)\s*$")
_SPONSOR_TAIL_RE = re.compile(
    r"\s*[\-\u2013\u2014]\s+by\s+(?:Councillor|Mayor|Deputy\s+Mayor)\b.*$",
    re.IGNORECASE,
)
_SMALL_WORDS = {"of", "the", "and", "at", "in", "on"}
_DIRECTIONALS = {"N", "S", "E", "W", "NE", "NW", "SE", "SW"}


_PLANNING_TYPE_LABELS = {
    "SA": "Site Plan Approval",
    "OZ": "Rezoning & Official Plan",
    "CD": "Condominium Approval",
    "SB": "Plan of Subdivision",
    "PL": "Part Lot Control",
}


def humanize_app_type(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return "Planning Filing"
    return _PLANNING_TYPE_LABELS.get(s.upper(), s)


def humanize_address(raw: str) -> str:
    """Convert raw ALL-CAPS Toronto addresses like '134 PARLIAMENT ST (M5A)' -> '134 Parliament St'."""
    s = re.sub(r"\s+", " ", (raw or "").strip())
    s = _TRAILING_FSA_RE.sub("", s).strip()
    if not s:
        return ""
    tokens = s.split(" ")
    out: list[str] = []
    for i, tok in enumerate(tokens):
        upper = tok.upper()
        if upper in _DIRECTIONALS:
            out.append(upper)
            continue
        m_ord = _ORDINAL_RE.match(tok)
        if m_ord:
            out.append(f"{m_ord.group(1)}{m_ord.group(2).lower()}")
            continue
        if i > 0 and tok.lower() in _SMALL_WORDS:
            out.append(tok.lower())
            continue
        if any(ch.isdigit() for ch in tok):
            # Preserve street numbers like 134, 12A, 100-104
            out.append(tok.upper())
            continue
        # Handle Mc* names like MCCOWAN -> McCowan, MCCAUL -> McCaul
        parts = []
        for part in tok.split("-"):
            if len(part) >= 4 and part.upper().startswith("MC"):
                parts.append("Mc" + part[2:].capitalize())
            else:
                parts.append(part.capitalize())
        out.append("-".join(parts))
    return " ".join(out)


def format_distance(km: float | int | None) -> str:
    """Format km as natural human distance: '30 m away', '440 m away', '1.2 km away'."""
    if km is None:
        return ""
    try:
        val = float(km)
    except (TypeError, ValueError):
        return ""
    if val < 0.015:
        return "steps away"
    if val < 1.0:
        meters = int(round(val * 1000.0 / 10.0) * 10)
        if meters < 10:
            return "steps away"
        return f"{meters} m away"
    return f"{val:.1f} km away"


def _short_title(title: str, max_len: int = 80) -> str:
    t = re.sub(r"\s+", " ", (title or "").strip())
    t = _SPONSOR_TAIL_RE.sub("", t).strip()
    t = t.rstrip(".,;:-\u2013\u2014 ")
    if len(t) <= max_len:
        return t
    cut = t[: max_len - 1].rsplit(" ", 1)[0]
    cut = cut.rstrip(".,;:-\u2013\u2014 ")
    return f"{cut}…"


def _fmt_date(raw: str) -> str:
    s = (raw or "").strip()[:10]
    if not s:
        return "recent session"
    try:
        dt = datetime.strptime(s, "%Y-%m-%d")
        return f"{dt.strftime('%B')} {dt.day}, {dt.year}"
    except ValueError:
        return s


def _plural(count: int, singular: str, plural: str | None = None) -> str:
    word = singular if count == 1 else (plural or f"{singular}s")
    return f"{count} {word}"


def _vote_verb(vote: str) -> str:
    v = (vote or "").strip().lower()
    if v in {"yes", "in favour", "for"}:
        return "voted Yes"
    if v in {"no", "against"}:
        return "voted No"
    if "interest declared" in v:
        return "was Absent (interest declared)"
    if v.startswith("absent") or v == "not present":
        return "was Absent"
    return f"recorded '{vote}'" if vote else "recorded a vote"


def verify_citations(sentences: list[str], citations: list[dict[str, Any]]) -> bool:
    """Programmatically verify citation lock:

    1. Exactly 3 non-empty sentences.
    2. Every inline `[n]` exists in `citations`.
    3. Every citation in `citations` is referenced at least once (no orphan citations).
    """
    if not isinstance(sentences, list) or len(sentences) != 3:
        return False
    if any(not isinstance(s, str) or not s.strip() for s in sentences):
        return False

    valid_ids = {int(c["id"]) for c in citations if "id" in c}
    referenced: set[int] = set()
    for s in sentences:
        for match in CITATION_REF_RE.findall(s):
            cid = int(match)
            if cid not in valid_ids:
                return False
            referenced.add(cid)

    # No orphan citations
    if valid_ids != referenced:
        return False
    return True


def _build_citation_pool(
    motions: list[dict[str, Any]],
    lobbyist_entries: list[dict[str, Any]],
    dev_apps: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Select the exact records to cite, assigning stable sequential ids [1], [2], ..."""
    m_cits = motions[:2]
    l_cits = lobbyist_entries[:1]
    d_cits = dev_apps[:1]
    return m_cits, l_cits, d_cits


def _deterministic_synthesize(
    *,
    fsa: str,
    neighborhood: str,
    topic: str,
    radius_km: float,
    years: int,
    councillor: dict[str, Any],
    motions: list[dict[str, Any]],
    lobbyist_entries: list[dict[str, Any]],
    dev_apps: list[dict[str, Any]],
    stats: dict[str, Any],
) -> tuple[list[str], list[dict[str, Any]]]:
    c_name = councillor.get("name") or "your Ward Councillor"
    ward_num = councillor.get("ward_number")
    ward_label = f"Ward {ward_num}" if ward_num is not None else f"postal area {fsa}"
    parsed_topics = parse_topics(topic)
    topic_label = format_topics_prose(parsed_topics) if parsed_topics else (topic or "local policy")
    area_label = f"{fsa} ({neighborhood})" if neighborhood else fsa

    citations: list[dict[str, Any]] = []
    next_id = 1

    def add_citation(
        *,
        label: str,
        title: str,
        vote: str,
        date: str,
        tally: str,
        kind: str,
        url: str,
        snippet: str,
    ) -> int:
        nonlocal next_id
        cid = next_id
        next_id += 1
        citations.append(
            {
                "id": cid,
                "label": label,
                "title": title,
                "vote": vote,
                "date": date,
                "tally": tally,
                "kind": kind,
                "url": url,
                "snippet": snippet,
            }
        )
        return cid

    # Sentence 1: Primary roll-call voting record on the topic
    if motions:
        m1 = motions[0]
        m1_voter = m1.get("councillor_name") or c_name
        c1 = add_citation(
            label=m1.get("agenda_item") or "Council Vote",
            title=m1.get("title") or "Council Motion",
            vote=m1.get("councillor_vote") or "",
            date=_fmt_date(m1.get("date") or ""),
            tally=m1.get("tally") or "",
            kind="vote",
            url=m1.get("url") or "https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/",
            snippet=m1.get("plain_excerpt") or m1.get("title") or "",
        )
        tally_part = f" ({m1['tally']})" if m1.get("tally") else ""
        s1 = (
            f"On {_fmt_date(m1.get('date') or '')}, {m1_voter} ({ward_label}) "
            f"{_vote_verb(m1.get('councillor_vote') or '')} on "
            f"\"{_short_title(m1.get('title') or '')}\"{tally_part} [{c1}]."
        )
    else:
        total_m = stats.get("total_motions_matched", 0)
        c1 = add_citation(
            label="Voting Record",
            title=f"City of Toronto Council Voting Record ({ward_label})",
            vote="",
            date=f"last {years} yrs",
            tally=f"{total_m} matches",
            kind="dataset",
            url="https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/",
            snippet=f"No direct roll-call vote matched '{topic_label}' in the selected lookback window.",
        )
        s1 = (
            f"In the past {_plural(years, 'year')}, no direct roll-call vote for {c_name} ({ward_label}) "
            f"matched \"{topic_label}\" in the indexed City of Toronto voting record [{c1}]."
        )

    # Sentence 2: Second vote or overall voting pattern
    if len(motions) >= 2:
        m2 = motions[1]
        m2_voter = m2.get("councillor_name") or c_name
        c2 = add_citation(
            label=m2.get("agenda_item") or "Council Vote",
            title=m2.get("title") or "Council Motion",
            vote=m2.get("councillor_vote") or "",
            date=_fmt_date(m2.get("date") or ""),
            tally=m2.get("tally") or "",
            kind="vote",
            url=m2.get("url") or "https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/",
            snippet=m2.get("plain_excerpt") or m2.get("title") or "",
        )
        tally_part = f" ({m2['tally']})" if m2.get("tally") else ""
        same_voter = m2_voter == (motions[0].get("councillor_name") or c_name)
        m2_verb = _vote_verb(m2.get("councillor_vote") or "")
        if same_voter and m2_verb.startswith("was "):
            s2_clause = f"{m2_voter} was also {m2_verb[4:]}"
        elif same_voter:
            s2_clause = f"{m2_voter} also {m2_verb}"
        else:
            s2_clause = f"{m2_voter} {m2_verb}"
        s2 = (
            f"Across {stats.get('total_motions_matched', len(motions))} matched {ward_label} {topic_label} votes "
            f"({stats.get('yes_votes', 0)} Yes, {stats.get('no_votes', 0)} No, {stats.get('absent_votes', 0)} Absent), "
            f"{s2_clause} on "
            f"\"{_short_title(m2.get('title') or '')}\"{tally_part} [{c2}]."
        )
    elif len(motions) == 1:
        m1_voter = motions[0].get("councillor_name") or c_name
        s2 = (
            f"Across the {years}-year window, that is the primary matched {topic_label} vote for "
            f"{m1_voter} ({stats.get('yes_votes', 0)} Yes, {stats.get('no_votes', 0)} No, {stats.get('absent_votes', 0)} Absent) [1]."
        )
    else:
        c2 = add_citation(
            label="Agendas",
            title="City of Toronto Committee & Council Agendas",
            vote="",
            date=f"last {years} yrs",
            tally="",
            kind="agenda",
            url="https://secure.toronto.ca/council/",
            snippet="Try a broader topic or longer lookback window to inspect related committee items.",
        )
        s2 = (
            f"Try broadening the topic, expanding the radius beyond {radius_km:g} km, or checking related "
            f"committee agendas directly in Toronto's TMMIS portal [{c2}]."
        )

    # Sentence 3: Lobbyist Registry accountability (+ ONLY connected / planning-topic proposals)
    is_planning_topic = any(
        kw in t.lower()
        for t in (parsed_topics or [topic_label])
        for kw in ("housing", "zoning", "development", "rezoning", "official plan", "multiplex", "site plan", "planning")
    )
    linked_dev_apps = [d for d in dev_apps if d.get("is_vote_linked")]

    def _add_lobbyist_cit(l_entry: dict[str, Any]) -> int:
        return add_citation(
            label=l_entry.get("registration_number") or "Lobbyist Filing",
            title=f"{l_entry.get('lobbyist_name')} for {l_entry.get('client')}",
            vote="",
            date=_fmt_date(l_entry.get("date") or ""),
            tally=f"{int(round((l_entry.get('match_confidence') or 0) * 100))}% match",
            kind="lobbyist",
            url=l_entry.get("url") or "https://open.toronto.ca/dataset/lobbyist-registry/",
            snippet=f"{l_entry.get('subject_matter')} — {l_entry.get('match_reason')}",
        )

    def _add_dev_cit(d_entry: dict[str, Any]) -> tuple[int, str, str, str]:
        d_addr = humanize_address(str(d_entry.get("address") or "Planning Filing"))
        d_type = humanize_app_type(str(d_entry.get("application_type") or ""))
        d_dist = format_distance(d_entry.get("distance_km"))
        d_dist_short = d_dist.replace(" away", "")
        cid = add_citation(
            label=d_addr or "Planning Filing",
            title=f"{d_type} at {d_addr}",
            vote="",
            date=_fmt_date(d_entry.get("submitted_date") or ""),
            tally=d_dist_short,
            kind="development",
            url=d_entry.get("url") or "https://open.toronto.ca/dataset/development-applications/",
            snippet=d_entry.get("description") or f"Status: {d_entry.get('status') or 'Active'}",
        )
        return cid, d_addr, d_type, d_dist

    if linked_dev_apps and lobbyist_entries:
        # Case A: Vote/lobbyist-linked proposal exists — cite lobbyist [3] + linked proposal [4]
        l1 = lobbyist_entries[0]
        cl = _add_lobbyist_cit(l1)
        cd, d1_addr, d1_type, d1_dist = _add_dev_cit(linked_dev_apps[0])
        s3 = (
            f"Lobbyist Registry records link {_plural(len(lobbyist_entries), 'filing')} to {topic_label}—"
            f"including {l1.get('lobbyist_name')} for {l1.get('client')} [{cl}]—"
            f"and matched council or lobbyist records directly reference nearby proposal "
            f"{d1_addr} ({d1_type}, {d1_dist}) [{cd}]."
        )
    elif is_planning_topic and dev_apps and lobbyist_entries:
        # Case B: Planning/housing query where proposals are directly on-topic
        l1 = lobbyist_entries[0]
        cl = _add_lobbyist_cit(l1)
        cd, d1_addr, d1_type, d1_dist = _add_dev_cit(dev_apps[0])
        s3 = (
            f"Lobbyist Registry records link {_plural(len(lobbyist_entries), 'filing')} to {topic_label} "
            f"(including {l1.get('lobbyist_name')} for {l1.get('client')} [{cl}]), "
            f"alongside {_plural(len(dev_apps), 'nearby City rezoning and site-plan filing')} "
            f"within {radius_km:g} km of {fsa}, such as {d1_addr} ({d1_dist}) [{cd}]."
        )
    elif len(lobbyist_entries) >= 2:
        # Case C: Non-planning topic with zero vote-linked proposals — 100% Lobbyist Registry!
        l1 = lobbyist_entries[0]
        l2 = next(
            (
                e for e in lobbyist_entries[1:]
                if (e.get("client") or "").lower() != (l1.get("client") or "").lower()
                or (e.get("registration_number") or "") != (l1.get("registration_number") or "")
            ),
            lobbyist_entries[1],
        )
        c_l1 = _add_lobbyist_cit(l1)
        c_l2 = _add_lobbyist_cit(l2)
        l1_item = str(l1.get("linked_item") or "").strip()
        l1_ref = f" on {l1_item}" if l1_item and re.match(r"^\d{4}\.[A-Z]{2,4}", l1_item) else ""
        s3 = (
            f"Lobbyist Registry records link {_plural(len(lobbyist_entries), 'filing')} to {topic_label}: "
            f"{l1.get('lobbyist_name')} for {l1.get('client')}{l1_ref} [{c_l1}] and "
            f"{l2.get('lobbyist_name')} for {l2.get('client')} [{c_l2}]."
        )
    elif lobbyist_entries:
        l1 = lobbyist_entries[0]
        cl = _add_lobbyist_cit(l1)
        l1_item = str(l1.get("linked_item") or "").strip()
        l1_ref = f" linked to {l1_item}" if l1_item and re.match(r"^\d{4}\.[A-Z]{2,4}", l1_item) else ""
        s3 = (
            f"Lobbyist Registry records link {_plural(len(lobbyist_entries), 'filing')} to {topic_label}, "
            f"led by {l1.get('lobbyist_name')} for {l1.get('client')}{l1_ref} [{cl}]."
        )
    elif (linked_dev_apps or is_planning_topic) and dev_apps:
        target_app = linked_dev_apps[0] if linked_dev_apps else dev_apps[0]
        cd, d1_addr, d1_type, d1_dist = _add_dev_cit(target_app)
        s3 = (
            f"No matching Lobbyist Registry filings were linked to these items, while "
            f"{d1_addr} ({d1_type}, {d1_dist}, {target_app.get('status') or 'active'}) "
            f"is listed within {radius_km:g} km of {fsa} [{cd}]."
        )
    else:
        c3 = add_citation(
            label="Lobbyist Registry",
            title="City of Toronto Lobbyist Registry",
            vote="",
            date="current",
            tally="0 matched",
            kind="dataset",
            url="https://open.toronto.ca/dataset/lobbyist-registry/",
            snippet=f"No Lobbyist Registry filings or linked proposals matched '{topic_label}' in this window.",
        )
        s3 = (
            f"No matching Lobbyist Registry filings were linked to \"{topic_label}\" "
            f"in the current City of Toronto Open Data snapshot [{c3}]."
        )

    return [s1, s2, s3], citations


def _try_gemini_rewrite(
    sentences_fallback: list[str],
    citations: list[dict[str, Any]],
    topic: str,
    fsa: str,
    councillor_name: str,
) -> list[str] | None:
    """Optionally polish the 3 sentences with Gemini while preserving exact citation lock."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return None

    cit_lines = []
    for c in citations:
        cit_lines.append(
            f"[{c['id']}] ({c['kind']}) {c['label']} | {c['date']} | {c['title']} | vote={c['vote']} | tally={c['tally']}"
        )
    prompt = (
        "Rewrite a civic accountability summary into EXACTLY 3 concise plain-language sentences.\n"
        f"Topic: {topic}. Area: {fsa}. Councillor: {councillor_name}.\n"
        "Rules:\n"
        "- Return ONLY a JSON array of exactly 3 strings.\n"
        "- Every factual claim MUST use inline citations matching the IDs below.\n"
        f"- You MUST use EVERY citation ID from 1 to {len(citations)} at least once, and NO other IDs.\n"
        "- Do not invent any facts not present in the sources.\n\n"
        "Sources:\n" + "\n".join(cit_lines)
    )
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={api_key}"
    try:
        resp = httpx.post(
            url,
            json={"contents": [{"parts": [{"text": prompt}]}]},
            timeout=10.0,
        )
        resp.raise_for_status()
        text = resp.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE).strip()
        parsed = json.loads(text)
        if verify_citations(parsed, citations):
            return [s.strip() for s in parsed]
    except Exception:
        return None
    return None


def synthesize_summary(
    *,
    fsa: str,
    neighborhood: str,
    topic: str,
    radius_km: float,
    years: int,
    councillor: dict[str, Any],
    motions: list[dict[str, Any]],
    lobbyist_entries: list[dict[str, Any]],
    dev_apps: list[dict[str, Any]],
    stats: dict[str, Any],
) -> dict[str, Any]:
    """Generate a citation-locked, programmatically verified 3-sentence summary."""
    sentences, citations = _deterministic_synthesize(
        fsa=fsa,
        neighborhood=neighborhood,
        topic=topic,
        radius_km=radius_km,
        years=years,
        councillor=councillor,
        motions=motions,
        lobbyist_entries=lobbyist_entries,
        dev_apps=dev_apps,
        stats=stats,
    )
    mode = "deterministic-citation-locked"
    llm_sentences = _try_gemini_rewrite(
        sentences,
        citations,
        topic=topic,
        fsa=fsa,
        councillor_name=councillor.get("name") or "Councillor",
    )
    if llm_sentences is not None:
        sentences = llm_sentences
        mode = "gemini-citation-locked"

    verified = verify_citations(sentences, citations)
    return {
        "sentences": sentences,
        "text": " ".join(sentences),
        "mode": mode,
        "verified": verified,
        "citations": citations,
    }
