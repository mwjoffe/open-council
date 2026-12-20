"""Topic expansion, BM25-inspired keyword scoring, and plain-language excerpts."""
from __future__ import annotations

import math
import re
from collections import Counter
from typing import Any

TOPICS_AVAILABLE: list[str] = [
    "cycling",
    "childcare",
    "rent",
    "small business",
    "transit",
    "housing",
    "parks",
    "public safety",
    "budget",
    "roads",
    "climate",
    "homelessness",
    "arts & heritage",
    "water & waste",
    "seniors & accessibility",
]

TOPIC_EXPANSIONS: dict[str, list[str]] = {
    "cycling": [
        "cycling", "bike", "bicycle", "bikeway", "bike lane", "cycle track",
        "cycling network", "active transportation", "bike share", "bikeshare",
        "vision zero", "contra-flow", "micromobility", "e-bike", "bloor bike",
        "university avenue bike", "yonge street bike", "complete streets",
    ],
    "childcare": [
        "childcare", "child care", "daycare", "day care", "early years",
        "early learning", "earlyon", "elcc", "cwelcc", "children's services",
        "before and after school", "preschool", "infant", "toddler", "subsidy",
        "licensed child",
    ],
    "rent": [
        "rent", "rental", "renter", "tenant", "eviction", "renoviction",
        "above-guideline", "rent bank", "rental replacement", "landlord",
        "rentsafe", "rentsafeto", "affordable rental", "tenant protection",
        "short-term rental", "rooming house", "multi-tenant",
    ],
    "small business": [
        "small business", "bia", "business improvement area", "cafe to",
        "cafeto", "patio", "main street", "storefront", "retail", "commercial",
        "vacant commercial", "small business tax", "property tax", "licensing",
        "street vending", "food truck", "economic development", "restaurant",
        "entrepreneur", "local business",
    ],
    "transit": [
        "transit", "ttc", "subway", "streetcar", "bus", "lrt", "rapidto",
        "rapid to", "eglinton", "finch", "ontario line", "metrolinx", "fare",
        "transitway", "priority bus", "wheel-trans", "union station",
        "mobility", "commute",
    ],
    "housing": [
        "housing", "affordable housing", "housingnow", "housing now",
        "modular housing", "supportive housing", "shelter", "homeless",
        "inclusionary zoning", "missing middle", "laneway suite", "garden suite",
        "multiplex", "fourplex", "sixplex", "zoning", "residential", "development",
        "official plan", "tchc", "toronto community housing", "densification",
    ],
    "parks": [
        "park", "parks", "parkland", "green space", "greenspace", "ravine",
        "trail", "tree", "canopy", "urban forestry", "playground", "recreation",
        "community centre", "community center", "pool", "arena", "rink",
        "waterfront", "beach", "garden", "dog park", "splash pad",
    ],
    "public safety": [
        "police", "policing", "tps", "toronto police", "police services board",
        "public safety", "community safety", "community crisis", "tccs",
        "fire services", "toronto fire", "paramedic", "ems", "ambulance",
        "911", "emergency response", "bylaw enforcement", "municipal licensing",
        "speed camera", "automated speed enforcement", "gun violence", "hate crime",
        "crisis response", "safe to", "safeto", "community well-being",
    ],
    "budget": [
        "budget", "operating budget", "capital budget", "property tax",
        "tax levy", "land transfer tax", "mltt", "user fee", "development charge",
        "reserve fund", "city building fund", "revenue tool", "deficit",
        "fiscal", "financial", "audit", "procurement", "rate-supported",
        "vacant home tax", "municipal accommodation tax",
    ],
    "roads": [
        "road", "roads", "traffic", "congestion", "gardiner", "dvp",
        "don valley parkway", "parking", "green p", "curb lane", "detour",
        "construction", "pothole", "snow clearing", "winter maintenance",
        "intersection", "speed limit", "red light camera", "automated speed",
        "street safety", "pedestrian", "crosswalk", "sidewalk", "expressway",
    ],
    "climate": [
        "climate", "transformto", "transform to", "net zero", "emissions",
        "ghg", "greenhouse gas", "ev", "electric vehicle", "charging",
        "heat pump", "green roof", "stormwater", "resilience", "solar",
        "renewable", "decarboniz", "building emissions", "green standard",
        "energy retrofit", "environment", "air quality",
    ],
    "homelessness": [
        "homeless", "homelessness", "shelter", "shelters", "encampment",
        "unhoused", "warming centre", "warming center", "respite",
        "supportive housing", "transitional housing", "outreach",
        "shelter and support", "tsss", "drop-in", "street outreach",
        "refugee claimant", "emergency shelter", "overdose", "harm reduction",
    ],
    "arts & heritage": [
        "heritage", "ontario heritage act", "designated heritage", "cultural",
        "culture", "arts", "library", "toronto public library", "tpl",
        "museum", "theatre", "theater", "music", "film", "festival",
        "live music", "creative", "toronto arts council", "historic",
        "heritage easement", "heritage register", "public art",
    ],
    "water & waste": [
        "water", "toronto water", "wastewater", "sewer", "stormwater",
        "flood", "flooding", "basement flooding", "lead pipe", "watermain",
        "solid waste", "waste", "garbage", "recycling", "blue bin",
        "green bin", "organics", "compost", "landfill", "diversion",
        "trash", "litter", "collection", "water rate",
    ],
    "seniors & accessibility": [
        "senior", "seniors", "older adult", "long-term care", "ltc",
        "aging", "age-friendly", "accessibility", "aoda", "accessible",
        "disability", "disabilities", "curb cut", "paratransit",
        "wheel-trans", "wheelchair", "barrier-free", "home care",
        "dementia", "seniors housing",
    ],
}

STOPWORDS = {
    "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
    "have", "has", "had", "not", "but", "into", "about", "over", "under",
    "city", "toronto", "council", "committee", "report", "motion", "item",
    "adopt", "adopted", "amend", "amended", "that", "there", "their", "will",
    "been", "being", "which", "would", "could", "should", "also", "more",
}


def tokenize(text: str) -> list[str]:
    return [
        tok for tok in re.findall(r"[a-z0-9]{2,}", (text or "").lower())
        if tok not in STOPWORDS
    ]


def expand_topic_terms(topic: str) -> tuple[str, list[str], list[str]]:
    """Return (canonical_topic, phrase_terms, single_tokens)."""
    raw = (topic or "").strip().lower()
    if not raw:
        return "", [], []

    # Match exact or close canonical topic
    canonical = raw
    phrases: list[str] = []
    if raw in TOPIC_EXPANSIONS:
        phrases = list(TOPIC_EXPANSIONS[raw])
    else:
        for key, syns in TOPIC_EXPANSIONS.items():
            if key in raw or raw in key:
                canonical = key
                phrases = list(syns)
                break
        if not phrases:
            phrases = [raw]
            # Add individual words from free-text query
            phrases.extend(tokenize(raw))

    single_tokens: list[str] = []
    for p in phrases:
        for tok in tokenize(p):
            single_tokens.append(tok)
    return canonical, list(dict.fromkeys(phrases)), list(dict.fromkeys(single_tokens))


def parse_topics(raw: str) -> list[str]:
    """Parse a comma-separated topic query into deduplicated non-empty topic strings."""
    if not raw:
        return []
    seen: set[str] = set()
    out: list[str] = []
    for part in raw.split(","):
        cleaned = part.strip().lower()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        out.append(cleaned)
    return out


def format_topics_prose(topics: list[str]) -> str:
    """Format a list of topics naturally: 'cycling', 'cycling and transit', 'cycling, rent, and transit'."""
    if not topics:
        return "local policy"
    if len(topics) == 1:
        return topics[0]
    if len(topics) == 2:
        return f"{topics[0]} and {topics[1]}"
    return ", ".join(topics[:-1]) + f", and {topics[-1]}"


def expand_multi_topic_terms(topics: list[str]) -> tuple[list[dict[str, Any]], list[str], list[str]]:
    """Expand one or more topics into per-topic specs plus merged phrases & tokens."""
    specs: list[dict[str, Any]] = []
    all_phrases: list[str] = []
    all_tokens: list[str] = []
    for t in topics:
        canonical, phrases, tokens = expand_topic_terms(t)
        specs.append(
            {
                "label": t,
                "canonical": canonical or t.lower(),
                "phrases": phrases,
                "tokens": tokens,
            }
        )
        all_phrases.extend(phrases)
        all_tokens.extend(tokens)
    return (
        specs,
        list(dict.fromkeys(all_phrases)),
        list(dict.fromkeys(all_tokens)),
    )


def build_idf(docs: list[str], query_tokens: list[str]) -> dict[str, float]:
    n = max(len(docs), 1)
    idf: dict[str, float] = {}
    doc_lowers = [d.lower() for d in docs]
    for tok in set(query_tokens):
        df = sum(1 for d in doc_lowers if tok in d)
        idf[tok] = math.log(1.0 + (n - df + 0.5) / (df + 0.5))
    return idf


def score_document(
    title: str,
    body: str,
    phrases: list[str],
    tokens: list[str],
    idf: dict[str, float] | None = None,
    avgdl: float = 40.0,
) -> float:
    """BM25-inspired keyword + phrase score giving extra weight to title matches."""
    if not phrases and not tokens:
        return 0.0

    title_l = (title or "").lower()
    body_l = (body or "").lower()
    full_l = f"{title_l} {body_l}"

    score = 0.0
    # Phrase matches are strong precision signals
    for phrase in phrases:
        p = phrase.lower().strip()
        if not p or len(p) < 3:
            continue
        if " " in p:
            if p in title_l:
                score += 6.5
            elif p in body_l:
                score += 3.5
        else:
            if re.search(rf"\b{re.escape(p)}\b", title_l):
                score += 4.5
            elif re.search(rf"\b{re.escape(p)}\b", body_l):
                score += 2.2

    # BM25 term saturation on single tokens
    doc_tokens = tokenize(full_l)
    dl = max(len(doc_tokens), 1)
    counts = Counter(doc_tokens)
    k1 = 1.2
    b = 0.75
    for tok in tokens:
        tf = counts.get(tok, 0)
        if tf == 0:
            continue
        w = (idf or {}).get(tok, 1.0)
        norm = tf * (k1 + 1.0) / (tf + k1 * (1.0 - b + b * dl / max(avgdl, 1.0)))
        score += w * norm * 0.8

    return round(score, 3)


def make_plain_excerpt(
    title: str,
    motion_text: str = "",
    summary: str = "",
    max_len: int = 200,
) -> str:
    """Produce a short, readable plain-language excerpt for UI cards."""
    candidate = (summary or motion_text or title or "").strip()
    candidate = re.sub(r"\s+", " ", candidate)
    # Strip boilerplate leading phrases common in TMMIS records
    candidate = re.sub(
        r"^(City Council\s+adopted\s+the\s+following\s+motion\s*[:\-]?\s*)",
        "",
        candidate,
        flags=re.IGNORECASE,
    )
    if not candidate:
        return (title or "").strip()[:max_len]
    if len(candidate) <= max_len:
        return candidate
    cut = candidate[: max_len - 1].rsplit(" ", 1)[0]
    return f"{cut}…"
