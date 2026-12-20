"""Deep Data Visualization Engine for Open Council.

Pure Python stdlib computations over City of Toronto contested roll-call votes,
25-ward GeoJSON boundaries, and 30-day pre-vote Lobbyist Registry filings:
  1. 2D Classical MDS voting landscape (Jacobi symmetric eigensolver)
  2. Seriated 26x26 coalition agreement heatmap
  3. Simplified 25-ward Toronto choropleth GeoJSON
  4. Contested margin & minority-dissent distribution
  5. Monthly pre-vote lobbying & contested-votes timeline
"""
from __future__ import annotations

from collections import Counter, defaultdict
import json
import math
import os
from typing import Any

from .db import get_connection, get_db_path
from .patterns import _get_city_snapshot, _match_pre_vote_lobbying_events
from .retrieval import parse_topics

_MONTH_ABBR = [
    "", "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]

# Module-level caches keyed by (db_path, mtime[, years])
_WARD_GEO_CACHE: dict[tuple[str, float], list[dict[str, Any]]] = {}
_MDS_CACHE: dict[tuple[str, float, int], dict[str, Any]] = {}


# ---------------------------------------------------------------------------
# Pure-Python Douglas-Peucker GeoJSON simplification
# ---------------------------------------------------------------------------

def _perp_dist_sq(pt: list[float], a: list[float], b: list[float]) -> float:
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    if dx == 0.0 and dy == 0.0:
        return (pt[0] - a[0]) ** 2 + (pt[1] - a[1]) ** 2
    t = ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy)
    t = max(0.0, min(1.0, t))
    px = a[0] + t * dx
    py = a[1] + t * dy
    return (pt[0] - px) ** 2 + (pt[1] - py) ** 2


def _dp_simplify(pts: list[list[float]], tol_sq: float) -> list[list[float]]:
    if len(pts) <= 2:
        return pts
    stack: list[tuple[int, int]] = [(0, len(pts) - 1)]
    keep = [False] * len(pts)
    keep[0] = True
    keep[-1] = True
    while stack:
        lo, hi = stack.pop()
        max_d = -1.0
        idx = -1
        a, b = pts[lo], pts[hi]
        for i in range(lo + 1, hi):
            d = _perp_dist_sq(pts[i], a, b)
            if d > max_d:
                max_d = d
                idx = i
        if max_d > tol_sq and idx != -1:
            keep[idx] = True
            stack.append((lo, idx))
            stack.append((idx, hi))
    return [pts[i] for i, flag in enumerate(keep) if flag]


def _simplify_ring(ring: list[list[float]], tol: float = 0.00055) -> list[list[float]]:
    if len(ring) <= 5:
        return [[round(p[0], 5), round(p[1], 5)] for p in ring]
    is_closed = ring[0][0] == ring[-1][0] and ring[0][1] == ring[-1][1]
    open_pts = ring[:-1] if is_closed else ring
    # Split ring at farthest point from start so closed ring simplifies evenly
    start = open_pts[0]
    far_idx = max(range(1, len(open_pts)), key=lambda i: (open_pts[i][0] - start[0]) ** 2 + (open_pts[i][1] - start[1]) ** 2)
    tol_sq = tol * tol
    part1 = _dp_simplify(open_pts[: far_idx + 1], tol_sq)
    part2 = _dp_simplify(open_pts[far_idx:] + [start], tol_sq)
    merged = part1[:-1] + part2
    rounded = [[round(p[0], 5), round(p[1], 5)] for p in merged]
    if len(rounded) < 4:
        return [[round(p[0], 5), round(p[1], 5)] for p in ring]
    if rounded[0] != rounded[-1]:
        rounded.append(list(rounded[0]))
    return rounded


def _simplify_geojson(gj: dict[str, Any], tol: float = 0.00055) -> dict[str, Any]:
    gtype = gj.get("type")
    if gtype == "Polygon":
        coords = [_simplify_ring(ring, tol) for ring in gj.get("coordinates", [])]
        return {"type": "Polygon", "coordinates": [r for r in coords if len(r) >= 4]}
    if gtype == "MultiPolygon":
        polys = []
        for poly in gj.get("coordinates", []):
            rings = [_simplify_ring(ring, tol) for ring in poly]
            rings = [r for r in rings if len(r) >= 4]
            if rings:
                polys.append(rings)
        return {"type": "MultiPolygon", "coordinates": polys}
    return gj


def _load_simplified_wards() -> list[dict[str, Any]]:
    db_path = get_db_path()
    try:
        mtime = os.path.getmtime(db_path)
    except OSError:
        mtime = 0.0
    key = (str(db_path), mtime)
    cached = _WARD_GEO_CACHE.get(key)
    if cached is not None:
        return cached

    conn = get_connection()
    try:
        rows = conn.execute(
            "SELECT ward_number, ward_name, centroid_lat, centroid_lng, geojson "
            "FROM wards ORDER BY ward_number ASC"
        ).fetchall()
    finally:
        conn.close()

    wards: list[dict[str, Any]] = []
    for r in rows:
        gj = json.loads(r["geojson"]) if r["geojson"] else {}
        wards.append(
            {
                "ward_number": int(r["ward_number"]),
                "ward_name": str(r["ward_name"] or f"Ward {r['ward_number']}"),
                "centroid_lat": round(float(r["centroid_lat"] or 43.6532), 5),
                "centroid_lng": round(float(r["centroid_lng"] or -79.3832), 5),
                "geojson": _simplify_geojson(gj),
            }
        )
    if len(_WARD_GEO_CACHE) > 3:
        _WARD_GEO_CACHE.clear()
    _WARD_GEO_CACHE[key] = wards
    return wards


# ---------------------------------------------------------------------------
# Pure-Python Jacobi Symmetric Eigensolver for 26x26 Classical MDS
# ---------------------------------------------------------------------------

def _jacobi_eigen(matrix: list[list[float]], max_sweeps: int = 80, tol: float = 1e-11) -> tuple[list[float], list[list[float]]]:
    """Return (eigenvalues, eigenvectors_as_columns) sorted by eigenvalue descending."""
    n = len(matrix)
    a = [row[:] for row in matrix]
    v = [[1.0 if i == j else 0.0 for j in range(n)] for i in range(n)]

    for _ in range(max_sweeps):
        # Find largest off-diagonal element
        max_val = 0.0
        p = 0
        q = 1
        for i in range(n):
            row_i = a[i]
            for j in range(i + 1, n):
                val = abs(row_i[j])
                if val > max_val:
                    max_val = val
                    p = i
                    q = j
        if max_val < tol:
            break

        app = a[p][p]
        aqq = a[q][q]
        apq = a[p][q]
        tau = (aqq - app) / (2.0 * apq)
        if tau >= 0.0:
            t = 1.0 / (tau + math.sqrt(1.0 + tau * tau))
        else:
            t = -1.0 / (-tau + math.sqrt(1.0 + tau * tau))
        c = 1.0 / math.sqrt(1.0 + t * t)
        s = t * c

        a[p][p] = app - t * apq
        a[q][q] = aqq + t * apq
        a[p][q] = 0.0
        a[q][p] = 0.0

        for k in range(n):
            if k != p and k != q:
                akp = a[k][p]
                akq = a[k][q]
                a[k][p] = c * akp - s * akq
                a[p][k] = a[k][p]
                a[k][q] = s * akp + c * akq
                a[q][k] = a[k][q]

        for k in range(n):
            vkp = v[k][p]
            vkq = v[k][q]
            v[k][p] = c * vkp - s * vkq
            v[k][q] = s * vkp + c * vkq

    eigvals = [a[i][i] for i in range(n)]
    order = sorted(range(n), key=lambda idx: eigvals[idx], reverse=True)
    sorted_vals = [eigvals[idx] for idx in order]
    # Columns sorted
    sorted_vecs = [[v[row][idx] for idx in order] for row in range(n)]
    return sorted_vals, sorted_vecs


def _compute_city_mds_and_matrix(years: int) -> dict[str, Any]:
    """Compute & cache 2D Classical MDS coordinates and seriated 26x26 heatmap order."""
    db_path = get_db_path()
    try:
        mtime = os.path.getmtime(db_path)
    except OSError:
        mtime = 0.0
    cache_key = (str(db_path), mtime, years)
    cached = _MDS_CACHE.get(cache_key)
    if cached is not None:
        return cached

    snap = _get_city_snapshot(years)
    councillors_by_ward = snap["councillors_by_ward"]
    pair_agree = snap["pair_agree"]
    pair_shared = snap["pair_shared"]

    seats = sorted(councillors_by_ward.keys())  # [0, 1, ..., 25]
    n = len(seats)

    # Contested Yes/No votes cast per seat
    seat_contested_yn: dict[int, int] = {w: 0 for w in seats}
    for m in snap["contested_motions"]:
        for w, (nv, _lbl, _cn) in m["votes_by_ward"].items():
            if w in seat_contested_yn and nv in ("yes", "no"):
                seat_contested_yn[w] += 1

    # City mean pairwise agreement fallback for rare missing pairs
    off_agreements: list[float] = []
    for i in range(n):
        wi = seats[i]
        for j in range(i + 1, n):
            wj = seats[j]
            sh = pair_shared[wi][wj]
            if sh > 0:
                off_agreements.append(pair_agree[wi][wj] / sh)
    mean_agree = sum(off_agreements) / len(off_agreements) if off_agreements else 0.75

    # Build symmetric squared dissimilarity matrix D^(2)
    d2 = [[0.0] * n for _ in range(n)]
    for i in range(n):
        wi = seats[i]
        for j in range(i + 1, n):
            wj = seats[j]
            sh = pair_shared[wi][wj]
            ag_rate = (pair_agree[wi][wj] / sh) if sh > 0 else mean_agree
            dissim = max(0.0, 1.0 - ag_rate)
            val = dissim * dissim
            d2[i][j] = val
            d2[j][i] = val

    # Double-centering: B = -0.5 * J * D^(2) * J
    row_means = [sum(d2[i]) / n for i in range(n)]
    grand_mean = sum(row_means) / n
    b_mat = [
        [-0.5 * (d2[i][j] - row_means[i] - row_means[j] + grand_mean) for j in range(n)]
        for i in range(n)
    ]

    eigvals, eigvecs = _jacobi_eigen(b_mat)
    l1 = max(0.0, eigvals[0]) if n >= 1 else 0.0
    l2 = max(0.0, eigvals[1]) if n >= 2 else 0.0
    pos_sum = sum(max(0.0, ev) for ev in eigvals)
    variance_explained_pct = round(100.0 * (l1 + l2) / pos_sum, 1) if pos_sum > 1e-12 else 0.0

    raw_x = [eigvecs[i][0] * math.sqrt(l1) for i in range(n)]
    raw_y = [eigvecs[i][1] * math.sqrt(l2) for i in range(n)] if n >= 2 else [0.0] * n

    # Deterministic signs: force Mayor (seat 0) x >= 0; force Mayor (or ward 1) y >= 0
    mayor_idx = seats.index(0) if 0 in seats else 0
    if raw_x[mayor_idx] < 0.0:
        raw_x = [-v for v in raw_x]
    ref_y_idx = mayor_idx if abs(raw_y[mayor_idx]) > 1e-6 else (1 if n > 1 else 0)
    if raw_y[ref_y_idx] < 0.0:
        raw_y = [-v for v in raw_y]

    max_abs_x = max((abs(v) for v in raw_x), default=1.0) or 1.0
    max_abs_y = max((abs(v) for v in raw_y), default=1.0) or 1.0
    coords: dict[int, tuple[float, float]] = {
        seats[i]: (
            round(max(-1.0, min(1.0, raw_x[i] / max_abs_x)), 4),
            round(max(-1.0, min(1.0, raw_y[i] / max_abs_y)), 4),
        )
        for i in range(n)
    }

    # Top 3 allies per seat (shared >= 10, fallback >= 1)
    top_allies_map: dict[int, list[int]] = {}
    for w in seats:
        cands = [
            (other, pair_agree[w][other] / pair_shared[w][other], pair_shared[w][other])
            for other in seats
            if other != w and pair_shared[w][other] >= 10
        ]
        if len(cands) < 3:
            cands = [
                (other, pair_agree[w][other] / pair_shared[w][other], pair_shared[w][other])
                for other in seats
                if other != w and pair_shared[w][other] >= 1
            ]
        cands.sort(key=lambda t: (-t[1], -t[2], t[0]))
        top_allies_map[w] = [t[0] for t in cands[:3]]

    # Seriated order for 26x26 heatmap: sort by 1D principal coordinate x descending
    seriated_seats = sorted(seats, key=lambda w: (-coords[w][0], -coords[w][1], w))

    # Build symmetric cells matrix once
    cells: list[list[dict[str, Any]]] = []
    off_pcts: list[float] = []
    for wi in seriated_seats:
        row_cells: list[dict[str, Any]] = []
        for wj in seriated_seats:
            if wi == wj:
                cnt = seat_contested_yn[wi]
                row_cells.append({"pct": 100.0, "agree": cnt, "shared": cnt})
            else:
                sh = pair_shared[wi][wj]
                ag = pair_agree[wi][wj]
                pct = round(100.0 * ag / sh, 1) if sh > 0 else 0.0
                if sh > 0:
                    off_pcts.append(pct)
                row_cells.append({"pct": pct, "agree": ag, "shared": sh})
        cells.append(row_cells)

    result = {
        "seats": seats,
        "coords": coords,
        "variance_explained_pct": variance_explained_pct,
        "seat_contested_yn": seat_contested_yn,
        "top_allies_map": top_allies_map,
        "seriated_seats": seriated_seats,
        "cells": cells,
        "min_pct": min(off_pcts) if off_pcts else 0.0,
        "max_pct": 100.0,
    }
    if len(_MDS_CACHE) > 6:
        _MDS_CACHE.clear()
    _MDS_CACHE[cache_key] = result
    return result


def _fmt_month_label(ym: str) -> str:
    if len(ym) != 7 or ym[4] != "-":
        return ym
    yr = ym[2:4]
    mo = int(ym[5:7])
    abbr = _MONTH_ABBR[mo] if 1 <= mo <= 12 else ym[5:7]
    return f"{abbr} '{yr}"


def _build_margin_distribution(
    all_motions: list[dict[str, Any]],
    ward_number: int,
) -> dict[str, Any]:
    bin_specs = [
        ("1-2", "1–2 votes"),
        ("3-5", "3–5 votes"),
        ("6-10", "6–10 votes"),
        ("11-18", "11–18 votes"),
        ("19+", "19+ votes"),
        ("unanimous", "Unanimous"),
    ]
    buckets: dict[str, dict[str, Any]] = {
        bid: {
            "id": bid,
            "label": label,
            "total_city": 0,
            "seat_voted": 0,
            "seat_majority": 0,
            "seat_minority": 0,
            "_samples": [],
        }
        for bid, label in bin_specs
    }

    for m in all_motions:
        if not m["is_contested"]:
            bid = "unanimous"
        else:
            mg = m["margin"]
            if mg <= 2:
                bid = "1-2"
            elif mg <= 5:
                bid = "3-5"
            elif mg <= 10:
                bid = "6-10"
            elif mg <= 18:
                bid = "11-18"
            else:
                bid = "19+"

        b = buckets[bid]
        b["total_city"] += 1

        seat_v = m["votes_by_ward"].get(ward_number)
        if seat_v is None:
            continue
        nv, clean_vote, _cname = seat_v
        if nv not in ("yes", "no"):
            continue

        b["seat_voted"] += 1
        if m["is_contested"]:
            is_minority = (
                (nv == "yes" and m["yes_count"] < m["no_count"])
                or (nv == "no" and m["no_count"] < m["yes_count"])
            )
        else:
            is_minority = False

        if is_minority:
            b["seat_minority"] += 1
        else:
            b["seat_majority"] += 1

        b["_samples"].append(
            {
                "agenda_item": m["agenda_item"],
                "title": m["title"],
                "result": m["result"],
                "councillor_vote": clean_vote,
                "is_minority": is_minority,
                "meeting_date": m["meeting_date"][:10],
            }
        )

    out_bins: list[dict[str, Any]] = []
    for bid, _label in bin_specs:
        b = buckets[bid]
        # Prioritize minority votes for selected seat, then most recent date
        samples = sorted(
            b["_samples"],
            key=lambda s: (0 if s["is_minority"] else 1, s["meeting_date"]),
        )
        # Keep minority first, date descending within each group
        minority_s = sorted([s for s in samples if s["is_minority"]], key=lambda s: s["meeting_date"], reverse=True)
        majority_s = sorted([s for s in samples if not s["is_minority"]], key=lambda s: s["meeting_date"], reverse=True)
        chosen = (minority_s + majority_s)[:8]
        out_bins.append(
            {
                "id": b["id"],
                "label": b["label"],
                "total_city": b["total_city"],
                "seat_voted": b["seat_voted"],
                "seat_majority": b["seat_majority"],
                "seat_minority": b["seat_minority"],
                "sample_items": chosen,
            }
        )
    return {"bins": out_bins}


def _build_monthly_lobbying(
    snap: dict[str, Any],
    seat_contested: list[dict[str, Any]],
    ward_number: int,
    topics_list: list[str],
) -> dict[str, Any]:
    all_events = _match_pre_vote_lobbying_events(
        snap,
        seat_contested,
        ward_number=ward_number,
        selected_topics=topics_list,
        window_days=30,
    )

    contested_by_month: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for m in seat_contested:
        ym = m["meeting_date"][:7]
        if len(ym) == 7:
            contested_by_month[ym].append(m)

    events_by_month: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for ev in all_events:
        ym = ev["vote_date"][:7]
        if len(ym) == 7:
            events_by_month[ym].append(ev)

    months_sorted = sorted(contested_by_month.keys())
    # Skip tiny sliver start month (e.g. 1-vote boundary month) if < 3 contested votes
    while months_sorted and len(contested_by_month[months_sorted[0]]) < 3:
        months_sorted.pop(0)

    raw_rows: list[dict[str, Any]] = []
    for ym in months_sorted:
        m_list = contested_by_month[ym]
        e_list = events_by_month.get(ym, [])
        client_counts = Counter(e["client"] for e in e_list)
        top_client = client_counts.most_common(1)[0][0] if client_counts else ""
        if e_list:
            sample_item = e_list[0]["agenda_item"]
            sample_title = e_list[0]["motion_title"]
        else:
            # Fallback to closest-margin contested motion in that month
            m_best = sorted(m_list, key=lambda x: (x["margin"], x["meeting_date"]))[0]
            sample_item = m_best["agenda_item"]
            sample_title = m_best["title"]
        raw_rows.append(
            {
                "month": ym,
                "label": _fmt_month_label(ym),
                "contested_votes": len(m_list),
                "pre_vote_filings": len(e_list),
                "top_client": top_client,
                "sample_agenda_item": sample_item,
                "sample_title": sample_title,
                "is_spike": False,
            }
        )

    if raw_rows:
        counts = [r["pre_vote_filings"] for r in raw_rows]
        mean = sum(counts) / len(counts)
        var = sum((x - mean) ** 2 for x in counts) / len(counts)
        std = math.sqrt(var)
        threshold = mean + 1.0 * std
        for r in raw_rows:
            if r["pre_vote_filings"] > 0 and std > 0 and r["pre_vote_filings"] >= threshold:
                r["is_spike"] = True

    return {"months": raw_rows}


def compute_visuals(
    *,
    formatted_postal: str,
    fsa: str,
    neighborhood: str,
    ward_number: int,
    councillor: dict[str, Any],
    topic_raw: str,
    years: int = 2,
) -> dict[str, Any]:
    """Compute all 5 deep data visualization datasets for a Toronto ward/FSA."""
    topics_list = parse_topics(topic_raw) or ["cycling"]
    canonical_topic = ",".join(topics_list)

    snap = _get_city_snapshot(years)
    mds = _compute_city_mds_and_matrix(years)
    wards_geo = _load_simplified_wards()

    councillors_by_ward = snap["councillors_by_ward"]
    pair_agree = snap["pair_agree"]
    pair_shared = snap["pair_shared"]
    ward_att = snap["ward_attendance_pct"]
    ward_mayor = snap["ward_mayor_align"]
    seat_contested_yn = mds["seat_contested_yn"]

    # Helper for seat agreement with selected ward_number
    def seat_agreement(w: int) -> tuple[float, int, int]:
        if w == ward_number:
            cnt = seat_contested_yn.get(w, 0)
            return 100.0, cnt, cnt
        sh = pair_shared[ward_number][w]
        ag = pair_agree[ward_number][w]
        pct = round(100.0 * ag / sh, 1) if sh > 0 else 0.0
        return pct, ag, sh

    # 1. Landscape (26 points in [-1, 1] x [-1, 1])
    mayor_present = snap["ward_present"][0]
    mayor_total = snap["ward_total"][0]
    mayor_att_pct = round(100.0 * mayor_present / mayor_total, 1) if mayor_total > 0 else 0.0

    landscape_points: list[dict[str, Any]] = []
    for w in mds["seats"]:
        info = councillors_by_ward[w]
        x, y = mds["coords"][w]
        ag_pct, ag, sh = seat_agreement(w)
        is_mayor = w == 0
        m_align = 100.0 if is_mayor else ward_mayor.get(w, 0.0)
        att_pct = mayor_att_pct if is_mayor else ward_att.get(w, 0.0)
        landscape_points.append(
            {
                "ward_number": w,
                "ward_name": "Mayor" if is_mayor else info["ward_name"],
                "name": info["name"],
                "is_mayor": is_mayor,
                "is_selected": w == ward_number,
                "x": x,
                "y": y,
                "agreement_with_seat_pct": ag_pct,
                "agree": ag,
                "shared": sh,
                "mayor_alignment_pct": m_align,
                "attendance_pct": att_pct,
                "contested_votes": seat_contested_yn.get(w, 0),
                "top_allies": mds["top_allies_map"].get(w, []),
            }
        )

    # 2. Seriated 26x26 Heatmap
    heatmap_order: list[dict[str, Any]] = []
    for w in mds["seriated_seats"]:
        info = councillors_by_ward[w]
        is_mayor = w == 0
        ag_pct, _ag, _sh = seat_agreement(w)
        heatmap_order.append(
            {
                "ward_number": w,
                "short_label": "Mayor" if is_mayor else f"W{w}",
                "name": info["name"],
                "ward_name": "Mayor" if is_mayor else info["ward_name"],
                "is_mayor": is_mayor,
                "agreement_with_seat_pct": ag_pct,
            }
        )

    # 3. 25-Ward Choropleth
    choropleth_wards: list[dict[str, Any]] = []
    for wg in wards_geo:
        w = wg["ward_number"]
        info = councillors_by_ward.get(w, {"name": f"Ward {w} Councillor", "ward_name": wg["ward_name"]})
        ag_pct, ag, sh = seat_agreement(w)
        choropleth_wards.append(
            {
                "ward_number": w,
                "ward_name": wg["ward_name"],
                "councillor_name": info["name"],
                "agreement_pct": ag_pct,
                "agree": ag,
                "shared": sh,
                "mayor_alignment_pct": ward_mayor.get(w, 0.0),
                "is_selected": w == ward_number,
                "centroid_lat": wg["centroid_lat"],
                "centroid_lng": wg["centroid_lng"],
                "geojson": wg["geojson"],
            }
        )

    # 4. Margin distribution
    margin_distribution = _build_margin_distribution(snap["all_motions"], ward_number)

    # 5. Monthly lobbying timeline
    seat_contested = [m for m in snap["contested_motions"] if ward_number in m["votes_by_ward"]]
    monthly_lobbying = _build_monthly_lobbying(snap, seat_contested, ward_number, topics_list)

    return {
        "query": {
            "postal_code": formatted_postal,
            "fsa": fsa,
            "topic": canonical_topic,
            "topics": topics_list,
            "years": years,
            "ward_number": ward_number,
            "neighborhood": neighborhood,
        },
        "councillor": {
            "name": councillor.get("name") or "",
            "ward_number": councillor.get("ward_number"),
            "ward_name": councillor.get("ward_name") or "",
        },
        "landscape": {
            "method": "2D Classical MDS (from contested-vote agreement matrix)",
            "variance_explained_pct": mds["variance_explained_pct"],
            "points": landscape_points,
        },
        "heatmap": {
            "order": heatmap_order,
            "cells": mds["cells"],
            "min_pct": mds["min_pct"],
            "max_pct": mds["max_pct"],
        },
        "choropleth": {
            "wards": choropleth_wards,
        },
        "margin_distribution": margin_distribution,
        "monthly_lobbying": monthly_lobbying,
    }
