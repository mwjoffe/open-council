import { useEffect, useMemo, useState } from 'react';
import type { GeoJsonObject } from 'geojson';
import { ArrowUpRight } from 'lucide-react';
import type {
  ChoroplethWard,
  LandscapePoint,
  MarginBin,
  MonthlyLobbyingPoint,
  VisualsResponse,
} from '../types';
import type { ThemeMode } from './TopNav';
import {
  cleanText,
  formatDate,
  formatNumber,
  formatTally,
  safeHttpUrl,
  splitMotionTitle,
} from '../utils/format';
import { VoteStatus } from './VoteDot';

interface VisualsViewProps {
  data: VisualsResponse;
  theme: ThemeMode;
  onSelectWard: (wardNumber: number) => void;
  onOpenVoteInLibrary: (agendaItem: string) => void;
}

type ChoroplethMode = 'seat' | 'mayor';

const COS_TORONTO = Math.cos((43.65 * Math.PI) / 180);

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function lastName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  return parts[parts.length - 1] || fullName;
}

function useMeasuredWidth(defaultWidth = 880): [(node: HTMLDivElement | null) => void, number] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(defaultWidth);

  useEffect(() => {
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width);
      if (w > 120) setWidth(w);
    };
    measure();
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);

  return [setEl, width];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Monochrome-to-civic-cobalt sequential color ramp (Light & Dark adaptive).
 * Returns both CSS rgb(...) and perceived luminance [0..1] for WCAG label contrast.
 */
function agreementColor(
  pct: number,
  minPct: number,
  maxPct: number,
  theme: ThemeMode
): { fill: string; luminance: number } {
  const span = Math.max(1, maxPct - minPct);
  const rawT = clamp((pct - minPct) / span, 0, 1);
  const t = Math.pow(rawT, 1.15);

  let r: number;
  let g: number;
  let b: number;

  if (theme === 'dark') {
    // Quiet charcoal (#181920) -> slate-indigo (#1E3F7A) -> bright civic cobalt (#3B82F6)
    if (t < 0.55) {
      const u = t / 0.55;
      r = lerp(24, 30, u);
      g = lerp(25, 63, u);
      b = lerp(32, 122, u);
    } else {
      const u = (t - 0.55) / 0.45;
      r = lerp(30, 59, u);
      g = lerp(63, 130, u);
      b = lerp(122, 246, u);
    }
  } else {
    // Cool architectural stone (#F1F3F7) -> muted slate-cobalt (#93B4E8) -> deep civic cobalt (#1D4ED8)
    if (t < 0.55) {
      const u = t / 0.55;
      r = lerp(241, 147, u);
      g = lerp(243, 180, u);
      b = lerp(247, 232, u);
    } else {
      const u = (t - 0.55) / 0.45;
      r = lerp(147, 29, u);
      g = lerp(180, 78, u);
      b = lerp(232, 216, u);
    }
  }

  const ri = Math.round(r);
  const gi = Math.round(g);
  const bi = Math.round(b);
  const luminance = (0.299 * ri + 0.587 * gi + 0.114 * bi) / 255;
  return {
    fill: `rgb(${ri}, ${gi}, ${bi})`,
    luminance,
  };
}

type RingCoords = Array<[number, number]>;

function extractGeoRings(geojson: GeoJsonObject | null | undefined): RingCoords[] {
  if (!geojson || typeof geojson !== 'object') return [];
  const g = geojson as unknown as Record<string, unknown>;
  const type = g.type;

  if (type === 'Feature') {
    return extractGeoRings(g.geometry as GeoJsonObject);
  }
  if (type === 'FeatureCollection' && Array.isArray(g.features)) {
    return (g.features as GeoJsonObject[]).flatMap((f) => extractGeoRings(f));
  }
  if (type === 'Polygon' && Array.isArray(g.coordinates)) {
    return (g.coordinates as unknown[]).filter(Array.isArray) as RingCoords[];
  }
  if (type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
    const polys = g.coordinates as unknown[];
    const rings: RingCoords[] = [];
    for (const poly of polys) {
      if (Array.isArray(poly)) {
        for (const ring of poly) {
          if (Array.isArray(ring)) rings.push(ring as RingCoords);
        }
      }
    }
    return rings;
  }
  return [];
}

function buildOfficialTmmisUrl(agendaItem: string, explicitUrl?: string | null): string | null {
  const safe = safeHttpUrl(explicitUrl);
  if (safe) return safe;
  if (!agendaItem) return null;
  return `https://secure.toronto.ca/council/agenda-item.do?item=${encodeURIComponent(agendaItem)}`;
}

interface PlacedMdsLabel {
  key: string;
  text: string;
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
  cx: number;
  cy: number;
  leaderEndX: number;
  leaderEndY: number;
  showLeader: boolean;
  isEmphasis: boolean;
  isMayor: boolean;
}

/**
 * Deterministic bounding-box collision-free label placer for the 2D MDS scatter plot.
 * Guarantees 0 label-to-label and 0 label-to-dot overlaps across desktop and 390px mobile.
 */
function layoutMdsLabels(
  nodes: Array<{
    pt: LandscapePoint;
    cx: number;
    cy: number;
    r: number;
    priority: number;
  }>,
  svgWidth: number,
  svgHeight: number,
  compact: boolean
): PlacedMdsLabel[] {
  const charW = compact ? 5.9 : 6.3;
  const labelH = compact ? 13 : 14;
  const minX = 8;
  const maxX = svgWidth - 8;
  const minY = 8;
  const maxY = svgHeight - 26;

  interface Box {
    l: number;
    t: number;
    r: number;
    b: number;
  }

  const occupied: Box[] = nodes.map((n) => ({
    l: n.cx - n.r - 2.5,
    t: n.cy - n.r - 2.5,
    r: n.cx + n.r + 2.5,
    b: n.cy + n.r + 2.5,
  }));

  const intersects = (a: Box, b: Box) =>
    !(a.r + 2.5 < b.l || a.l - 2.5 > b.r || a.b + 2 < b.t || a.t - 2 > b.b);

  const ordered = [...nodes].sort((a, b) => a.priority - b.priority);
  const placed: PlacedMdsLabel[] = [];

  for (const node of ordered) {
    const { pt, cx, cy, r, priority } = node;
    const isCritical = priority <= 3; // hovered, selected ward, or Mayor
    const text = pt.is_mayor
      ? `Mayor ${lastName(pt.name)}`
      : compact && !isCritical
        ? `W${pt.ward_number}`
        : `W${pt.ward_number} ${lastName(pt.name)}`;

    const estW = text.length * charW + 4;
    const radii = isCritical
      ? [r + 7, r + 15, r + 24, r + 36, r + 50, r + 66, r + 84]
      : [r + 6, r + 14];

    // 12 candidate directions around the dot (including shallow left leader angles into open MDS space)
    const dirs: Array<{
      dx: number;
      dy: number;
      anchor: 'start' | 'middle' | 'end';
    }> = [
      { dx: 1, dy: 0, anchor: 'start' },
      { dx: -1, dy: 0, anchor: 'end' },
      { dx: 0, dy: -1, anchor: 'middle' },
      { dx: 0, dy: 1, anchor: 'middle' },
      { dx: 0.78, dy: -0.78, anchor: 'start' },
      { dx: -0.78, dy: -0.78, anchor: 'end' },
      { dx: 0.78, dy: 0.78, anchor: 'start' },
      { dx: -0.78, dy: 0.78, anchor: 'end' },
      { dx: -0.92, dy: -0.38, anchor: 'end' },
      { dx: -0.92, dy: 0.38, anchor: 'end' },
      { dx: -0.45, dy: -0.9, anchor: 'end' },
      { dx: -0.45, dy: 0.9, anchor: 'end' },
    ];

    let chosen: PlacedMdsLabel | null = null;

    outer: for (const dist of radii) {
      for (const dir of dirs) {
        const tx = cx + dir.dx * dist;
        const ty = cy + dir.dy * dist;

        const boxL =
          dir.anchor === 'start' ? tx : dir.anchor === 'end' ? tx - estW : tx - estW / 2;
        const boxR = boxL + estW;
        const boxT = ty - labelH / 2;
        const boxB = ty + labelH / 2;

        if (boxL < minX || boxR > maxX || boxT < minY || boxB > maxY) {
          continue;
        }

        const candidateBox: Box = { l: boxL, t: boxT, r: boxR, b: boxB };
        if (occupied.some((ob) => intersects(candidateBox, ob))) {
          continue;
        }

        occupied.push(candidateBox);
        const norm = Math.hypot(dir.dx, dir.dy) || 1;
        chosen = {
          key: pt.is_mayor ? 'mayor' : `w-${pt.ward_number}`,
          text,
          x: tx,
          y: ty + 3.5,
          anchor: dir.anchor,
          cx: cx + (dir.dx / norm) * (r + 2),
          cy: cy + (dir.dy / norm) * (r + 2),
          leaderEndX: cx + dir.dx * (dist - 3),
          leaderEndY: cy + dir.dy * (dist - 3),
          showLeader: dist > r + 10,
          isEmphasis: pt.is_selected || priority === 1,
          isMayor: pt.is_mayor,
        };
        break outer;
      }
    }

    if (chosen) {
      placed.push(chosen);
    }
  }

  return placed;
}

export function VisualsView({
  data,
  theme,
  onSelectWard,
  onOpenVoteInLibrary,
}: VisualsViewProps) {
  const { councillor, choropleth, landscape, heatmap, margin_distribution, monthly_lobbying } =
    data;

  const [choroplethMode, setChoroplethMode] = useState<ChoroplethMode>('seat');
  const [hoveredWardNum, setHoveredWardNum] = useState<number | null>(null);
  const [hoveredMdsKey, setHoveredMdsKey] = useState<string | null>(null);
  const [hoveredHeatCell, setHoveredHeatCell] = useState<{ r: number; c: number } | null>(null);
  const [expandedBinId, setExpandedBinId] = useState<string | null>(null);
  const [selectedMonthIdx, setSelectedMonthIdx] = useState<number | null>(null);

  useEffect(() => {
    setHoveredWardNum(null);
    setHoveredMdsKey(null);
    setHoveredHeatCell(null);
    setExpandedBinId(null);
    setSelectedMonthIdx(null);
  }, [data.query.fsa, data.query.topic, data.query.years]);

  // ============================================================================
  // 1. GEOGRAPHIC COALITION MAP — TORONTO 25-WARD CHOROPLETH
  // ============================================================================
  const [mapWrapRef, mapWidth] = useMeasuredWidth(740);
  const isCompactMap = mapWidth < 520;

  const wardMetric = (w: ChoroplethWard, mode: ChoroplethMode) =>
    mode === 'mayor' ? w.mayor_alignment_pct : w.agreement_pct;

  const choroplethStats = useMemo(() => {
    const wards = choropleth.wards || [];
    const peers = wards.filter((w) => !w.is_selected);
    const values = wards.map((w) => wardMetric(w, choroplethMode));
    const minVal = values.length > 0 ? Math.min(...values) : 25;
    const scaleMin = Math.min(30, Math.floor(minVal / 5) * 5);

    const sortedPeers = [...peers].sort(
      (a, b) => wardMetric(b, choroplethMode) - wardMetric(a, choroplethMode)
    );
    const highCountSeat = peers.filter((w) => w.agreement_pct >= 85).length;
    const highCountMayor = wards.filter((w) => w.mayor_alignment_pct >= 80).length;

    return {
      scaleMin,
      scaleMax: 100,
      topPeers: sortedPeers.slice(0, 3),
      bottomPeers: [...sortedPeers].reverse().slice(0, 3),
      highCountSeat,
      highCountMayor,
      peerCount: peers.length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [choropleth.wards, choroplethMode]);

  const projectedChoropleth = useMemo(() => {
    const wards = choropleth.wards || [];
    const wardRings = wards.map((w) => ({
      ward: w,
      rings: extractGeoRings(w.geojson),
    }));

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const item of wardRings) {
      for (const ring of item.rings) {
        for (const pt of ring) {
          const px = pt[0] * COS_TORONTO;
          const py = -pt[1];
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
      }
    }

    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) {
      return { paths: [], labels: [], height: 320 };
    }

    const dx = maxX - minX;
    const dy = maxY - minY;
    const geoAspect = dy / dx;
    const padX = isCompactMap ? 4 : 10;
    const padY = isCompactMap ? 6 : 10;
    const naturalInnerH = Math.round((mapWidth - padX * 2) * geoAspect);
    const height = Math.min(450, Math.max(200, naturalInnerH + padY * 2));

    const availW = Math.max(120, mapWidth - padX * 2);
    const availH = Math.max(120, height - padY * 2);
    const scale = Math.min(availW / dx, availH / dy);
    const offsetX = padX + (availW - dx * scale) / 2;
    const offsetY = padY + (availH - dy * scale) / 2;

    const projX = (lng: number) => offsetX + (lng * COS_TORONTO - minX) * scale;
    const projY = (lat: number) => offsetY + (-lat - minY) * scale;

    const paths = wardRings.map(({ ward, rings }) => {
      let wMinX = Infinity;
      let wMaxX = -Infinity;
      let wMinY = Infinity;
      let wMaxY = -Infinity;
      const subpaths: string[] = [];

      for (const ring of rings) {
        if (ring.length < 3) continue;
        const coords: string[] = [];
        for (let i = 0; i < ring.length; i += 1) {
          const sx = projX(ring[i][0]);
          const sy = projY(ring[i][1]);
          if (sx < wMinX) wMinX = sx;
          if (sx > wMaxX) wMaxX = sx;
          if (sy < wMinY) wMinY = sy;
          if (sy > wMaxY) wMaxY = sy;
          coords.push(`${sx.toFixed(1)},${sy.toFixed(1)}`);
        }
        subpaths.push(`M${coords.join('L')}Z`);
      }

      const cx = projX(ward.centroid_lng);
      const cy = projY(ward.centroid_lat);
      const bboxArea =
        Number.isFinite(wMinX) && Number.isFinite(wMinY)
          ? (wMaxX - wMinX) * (wMaxY - wMinY)
          : 0;

      return {
        ward,
        d: subpaths.join(' '),
        cx,
        cy,
        bboxArea,
      };
    });

    // Collision-guarded ward number centroids (selected & hovered first, then largest wards)
    const minDist = isCompactMap ? 13.5 : 15;
    const labelCandidates = [...paths].sort((a, b) => {
      if (a.ward.is_selected !== b.ward.is_selected) return a.ward.is_selected ? -1 : 1;
      return b.bboxArea - a.bboxArea;
    });
    const labels: typeof paths = [];
    for (const cand of labelCandidates) {
      if (
        cand.ward.is_selected ||
        !labels.some((p) => Math.hypot(p.cx - cand.cx, p.cy - cand.cy) < minDist)
      ) {
        labels.push(cand);
      }
    }

    return { paths, labels, height };
  }, [choropleth.wards, mapWidth, isCompactMap]);

  const activeChoroplethWard: ChoroplethWard | null = useMemo(() => {
    const wards = choropleth.wards || [];
    if (hoveredWardNum !== null) {
      const hit = wards.find((w) => w.ward_number === hoveredWardNum);
      if (hit) return hit;
    }
    return wards.find((w) => w.is_selected) || wards[0] || null;
  }, [choropleth.wards, hoveredWardNum]);

  const selectedChoroplethWard = useMemo(
    () => (choropleth.wards || []).find((w) => w.is_selected) || null,
    [choropleth.wards]
  );

  // ============================================================================
  // 2. 2D COUNCIL VOTING LANDSCAPE (CLASSICAL MDS SCATTER PLOT)
  // ============================================================================
  const [mdsWrapRef, mdsWidth] = useMeasuredWidth(880);
  const isCompactMds = mdsWidth < 560;
  const mdsHeight = isCompactMds ? 316 : 386;

  const mdsLayout = useMemo(() => {
    const pts = landscape.points || [];
    if (pts.length === 0) {
      return {
        nodes: [],
        labels: [],
        zeroX: null as number | null,
        zeroY: null as number | null,
        padL: 36,
        padR: 24,
        padT: 24,
        padB: 32,
      };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }

    const spanX = Math.max(0.2, maxX - minX);
    const spanY = Math.max(0.2, maxY - minY);
    const domMinX = minX - spanX * 0.09;
    const domMaxX = maxX + spanX * (isCompactMds ? 0.24 : 0.14);
    const domMinY = minY - spanY * 0.1;
    const domMaxY = maxY + spanY * 0.12;

    const padL = isCompactMds ? 30 : 44;
    const padR = isCompactMds ? 20 : 36;
    const padT = 22;
    const padB = 34;
    const plotW = Math.max(180, mdsWidth - padL - padR);
    const plotH = Math.max(180, mdsHeight - padT - padB);

    const mapX = (x: number) => padL + ((x - domMinX) / (domMaxX - domMinX)) * plotW;
    // Invert Y so positive Y sits upward in standard Cartesian orientation
    const mapY = (y: number) => padT + ((domMaxY - y) / (domMaxY - domMinY)) * plotH;

    const selectedPt = pts.find((p) => p.is_selected) || null;
    const selectedAllies = new Set(selectedPt?.top_allies || []);

    // Identify extrema so ideological poles are always labeled cleanly
    const minXPt = pts.reduce((acc, p) => (p.x < acc.x ? p : acc), pts[0]);
    const maxXPt = pts.reduce((acc, p) => (p.x > acc.x ? p : acc), pts[0]);
    const minYPt = pts.reduce((acc, p) => (p.y < acc.y ? p : acc), pts[0]);
    const maxYPt = pts.reduce((acc, p) => (p.y > acc.y ? p : acc), pts[0]);
    const extremaKeys = new Set(
      [minXPt, maxXPt, minYPt, maxYPt].map((p) => (p.is_mayor ? 'mayor' : `w-${p.ward_number}`))
    );

    const nodes = pts.map((pt) => {
      const key = pt.is_mayor ? 'mayor' : `w-${pt.ward_number}`;
      const attNorm = (clamp(pt.attendance_pct || 85, 65, 100) - 65) / 35;
      const r = (isCompactMds ? 4.2 : 4.8) + attNorm * (isCompactMds ? 2.6 : 3.2);

      let priority = 6;
      if (hoveredMdsKey === key) priority = 1;
      else if (pt.is_selected) priority = 2;
      else if (pt.is_mayor) priority = 3;
      else if (selectedAllies.has(pt.ward_number)) priority = 4;
      else if (extremaKeys.has(key)) priority = 5;

      return {
        key,
        pt,
        cx: mapX(pt.x),
        cy: mapY(pt.y),
        r,
        priority,
      };
    });

    const labels = layoutMdsLabels(nodes, mdsWidth, mdsHeight, isCompactMds);
    const zeroX = 0 >= domMinX && 0 <= domMaxX ? mapX(0) : null;
    const zeroY = 0 >= domMinY && 0 <= domMaxY ? mapY(0) : null;

    return { nodes, labels, zeroX, zeroY, padL, padR, padT, padB };
  }, [landscape.points, mdsWidth, mdsHeight, isCompactMds, hoveredMdsKey]);

  const activeMdsNode = useMemo(() => {
    if (hoveredMdsKey) {
      const hit = mdsLayout.nodes.find((n) => n.key === hoveredMdsKey);
      if (hit) return hit;
    }
    return (
      mdsLayout.nodes.find((n) => n.pt.is_selected) || mdsLayout.nodes[0] || null
    );
  }, [mdsLayout.nodes, hoveredMdsKey]);

  const mdsAllyConnectors = useMemo(() => {
    if (!activeMdsNode) return [];
    const byWard = new Map(mdsLayout.nodes.map((n) => [n.pt.ward_number, n]));
    return (activeMdsNode.pt.top_allies || [])
      .map((wardNum) => byWard.get(wardNum))
      .filter((target): target is (typeof mdsLayout.nodes)[number] => Boolean(target));
  }, [activeMdsNode, mdsLayout.nodes]);

  // ============================================================================
  // 3. 26×26 SERIATED COALITION HEATMAP
  // ============================================================================
  const selectedHeatIdx = useMemo(
    () =>
      (heatmap.order || []).findIndex(
        (s) => !s.is_mayor && s.ward_number === councillor.ward_number
      ),
    [heatmap.order, councillor.ward_number]
  );

  const activeHeatReadout = useMemo(() => {
    const order = heatmap.order || [];
    const cells = heatmap.cells || [];
    if (
      hoveredHeatCell &&
      order[hoveredHeatCell.r] &&
      order[hoveredHeatCell.c] &&
      cells[hoveredHeatCell.r]?.[hoveredHeatCell.c]
    ) {
      return {
        row: order[hoveredHeatCell.r],
        col: order[hoveredHeatCell.c],
        cell: cells[hoveredHeatCell.r][hoveredHeatCell.c],
        isPinnedDefault: false,
      };
    }
    const mayorIdx = order.findIndex((s) => s.is_mayor);
    if (
      selectedHeatIdx >= 0 &&
      mayorIdx >= 0 &&
      cells[selectedHeatIdx]?.[mayorIdx]
    ) {
      return {
        row: order[selectedHeatIdx],
        col: order[mayorIdx],
        cell: cells[selectedHeatIdx][mayorIdx],
        isPinnedDefault: true,
      };
    }
    return null;
  }, [heatmap.order, heatmap.cells, hoveredHeatCell, selectedHeatIdx]);

  // ============================================================================
  // 4. HOW CLOSE ARE COUNCIL VOTES? (MARGIN & DISSENT DISTRIBUTION)
  // ============================================================================
  const [marginWrapRef, marginWidth] = useMeasuredWidth(880);
  const isCompactMargin = marginWidth < 560;

  const marginSummary = useMemo(() => {
    const bins = margin_distribution.bins || [];
    const totalMotions = bins.reduce((sum, b) => sum + b.total_city, 0);
    const closeMotions = bins
      .filter((b) => b.id === '1-2' || b.id === '3-5')
      .reduce((sum, b) => sum + b.total_city, 0);
    const contestedMinority = bins
      .filter((b) => b.id !== 'unanimous')
      .reduce((sum, b) => sum + b.seat_minority, 0);
    const contestedVoted = bins
      .filter((b) => b.id !== 'unanimous')
      .reduce((sum, b) => sum + b.seat_voted, 0);
    const maxBinTotal = Math.max(1, ...bins.map((b) => b.total_city));
    return {
      totalMotions,
      closeMotions,
      closePct: totalMotions > 0 ? Math.round((closeMotions / totalMotions) * 100) : 0,
      contestedMinority,
      contestedVoted,
      maxBinTotal,
    };
  }, [margin_distribution.bins]);

  const expandedBin: MarginBin | null = useMemo(
    () => (margin_distribution.bins || []).find((b) => b.id === expandedBinId) || null,
    [margin_distribution.bins, expandedBinId]
  );

  // ============================================================================
  // 5. MONTHLY LOBBYING & CONTESTED VOTES TIMELINE
  // ============================================================================
  const [tlWrapRef, tlWidth] = useMeasuredWidth(880);
  const isCompactTl = tlWidth < 560;

  const timelineStats = useMemo(() => {
    const months = monthly_lobbying.months || [];
    if (months.length === 0) {
      return {
        totalFilings: 0,
        maxFilings: 1,
        maxVotes: 1,
        spikeThreshold: 0,
        peakSpike: null as MonthlyLobbyingPoint | null,
        defaultIdx: 0,
      };
    }
    const filings = months.map((m) => m.pre_vote_filings);
    const totalFilings = filings.reduce((a, b) => a + b, 0);
    const mean = totalFilings / months.length;
    const variance =
      filings.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / months.length;
    const std = Math.sqrt(variance);
    const spikeThreshold = mean + std;
    const maxFilings = Math.max(5, ...filings, Math.ceil(spikeThreshold));
    const maxVotes = Math.max(5, ...months.map((m) => m.contested_votes));

    let bestIdx = months.length - 1;
    let bestVal = -1;
    months.forEach((m, idx) => {
      const score = (m.is_spike ? 10000 : 0) + m.pre_vote_filings;
      if (score > bestVal) {
        bestVal = score;
        bestIdx = idx;
      }
    });

    const spikes = months.filter((m) => m.is_spike);
    const peakSpike =
      spikes.length > 0
        ? spikes.reduce((a, b) => (b.pre_vote_filings > a.pre_vote_filings ? b : a), spikes[0])
        : null;

    return {
      totalFilings,
      maxFilings,
      maxVotes,
      spikeThreshold,
      peakSpike,
      defaultIdx: bestIdx,
    };
  }, [monthly_lobbying.months]);

  const activeMonth: MonthlyLobbyingPoint | null = useMemo(() => {
    const months = monthly_lobbying.months || [];
    if (months.length === 0) return null;
    const idx = selectedMonthIdx !== null && months[selectedMonthIdx] ? selectedMonthIdx : timelineStats.defaultIdx;
    return months[idx] || null;
  }, [monthly_lobbying.months, selectedMonthIdx, timelineStats.defaultIdx]);

  // Precompute 7-step swatch strip for legends
  const legendSwatches = useMemo(
    () =>
      [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1].map(
        (t) => agreementColor(25 + t * 75, 25, 100, theme).fill
      ),
    [theme]
  );

  return (
    <div aria-label="Deep council data visualizations">
      {/* === 1. GEOGRAPHIC COALITION MAP — TORONTO 25-WARD CHOROPLETH === */}
      <section
        id="choropleth-map"
        aria-labelledby="choropleth-heading"
        className="scroll-mt-24 border-b border-[var(--oc-border)] py-8 lg:scroll-mt-14"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-[68ch]">
            <h2
              id="choropleth-heading"
              className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
            >
              Geographic Coalition Map · Toronto 25-Ward Choropleth
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
              {choroplethMode === 'seat' ? (
                <>
                  Ward {councillor.ward_number} shares{' '}
                  <span className="font-mono font-medium text-[var(--oc-ink)]">≥85%</span>{' '}
                  contested-vote agreement with{' '}
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {choroplethStats.highCountSeat}
                  </span>{' '}
                  of {choroplethStats.peerCount} peer wards
                  {choroplethStats.topPeers[0] && choroplethStats.bottomPeers[0] && (
                    <>
                      {' '}
                      — peaking in {choroplethStats.topPeers[0].ward_name} (
                      <span className="font-mono">
                        {Math.round(choroplethStats.topPeers[0].agreement_pct)}%
                      </span>
                      ) and diverging sharpest in {choroplethStats.bottomPeers[0].ward_name} (
                      <span className="font-mono">
                        {Math.round(choroplethStats.bottomPeers[0].agreement_pct)}%
                      </span>
                      ).
                    </>
                  )}
                </>
              ) : (
                <>
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {choroplethStats.highCountMayor}
                  </span>{' '}
                  of 25 wards vote with Mayor Olivia Chow{' '}
                  <span className="font-mono font-medium text-[var(--oc-ink)]">≥80%</span> of the
                  time on contested items ({data.query.years}-year window). Click any ward polygon
                  to switch seat.
                </>
              )}
            </p>
          </div>

          {/* Color-by Segmented Hairline Toggle */}
          <div
            role="group"
            aria-label="Choropleth shading metric"
            className="inline-flex shrink-0 items-center rounded border border-[var(--oc-border)] bg-[var(--oc-bg-subtle)] p-0.5 text-[12px]"
          >
            <button
              type="button"
              aria-pressed={choroplethMode === 'seat'}
              onClick={() => setChoroplethMode('seat')}
              className={`focus-ring rounded-xs px-2.5 py-1 transition-colors tabular-nums ${
                choroplethMode === 'seat'
                  ? 'bg-[var(--oc-bg)] font-medium text-[var(--oc-ink)] shadow-2xs'
                  : 'text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)]'
              }`}
            >
              Agreement with Ward {councillor.ward_number}
            </button>
            <button
              type="button"
              aria-pressed={choroplethMode === 'mayor'}
              onClick={() => setChoroplethMode('mayor')}
              className={`focus-ring rounded-xs px-2.5 py-1 transition-colors ${
                choroplethMode === 'mayor'
                  ? 'bg-[var(--oc-bg)] font-medium text-[var(--oc-ink)] shadow-2xs'
                  : 'text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)]'
              }`}
            >
              Mayor alignment
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_300px] lg:gap-8">
          {/* Pure 1:1 CSS-Pixel SVG Toronto 25-Ward Choropleth */}
          <div>
            <div ref={mapWrapRef} className="w-full">
              {projectedChoropleth.paths.length > 0 && (
                <svg
                  viewBox={`0 0 ${mapWidth} ${projectedChoropleth.height}`}
                  role="img"
                  aria-label="Toronto 25-ward contested-vote agreement choropleth map"
                  className="h-auto w-full select-none"
                >
                  {/* Base Ward Polygons */}
                  {projectedChoropleth.paths.map(({ ward, d }) => {
                    const metric = wardMetric(ward, choroplethMode);
                    const { fill } = agreementColor(
                      metric,
                      choroplethStats.scaleMin,
                      choroplethStats.scaleMax,
                      theme
                    );
                    return (
                      <path
                        key={ward.ward_number}
                        data-ward={ward.ward_number}
                        d={d}
                        fill={fill}
                        stroke={theme === 'dark' ? '#0a0a0c' : '#ffffff'}
                        strokeWidth={isCompactMap ? 0.9 : 1.15}
                        strokeLinejoin="round"
                        tabIndex={0}
                        role="button"
                        aria-label={`Ward ${ward.ward_number} ${ward.ward_name}, ${ward.councillor_name}: ${Math.round(ward.agreement_pct)}% agreement with Ward ${councillor.ward_number}`}
                        className="cursor-pointer transition-opacity outline-none focus-visible:opacity-90"
                        onMouseEnter={() => setHoveredWardNum(ward.ward_number)}
                        onMouseLeave={() => setHoveredWardNum(null)}
                        onFocus={() => setHoveredWardNum(ward.ward_number)}
                        onBlur={() => setHoveredWardNum(null)}
                        onClick={() => {
                          if (!ward.is_selected) onSelectWard(ward.ward_number);
                        }}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && !ward.is_selected) {
                            e.preventDefault();
                            onSelectWard(ward.ward_number);
                          }
                        }}
                      >
                        <title>
                          {`Ward ${ward.ward_number} · ${ward.ward_name} (${ward.councillor_name}): ${Math.round(ward.agreement_pct)}% with Ward ${councillor.ward_number} (${ward.agree}/${ward.shared}) · ${Math.round(ward.mayor_alignment_pct)}% Mayor alignment`}
                        </title>
                      </path>
                    );
                  })}

                  {/* Hovered Ward Crisp Outline */}
                  {hoveredWardNum !== null &&
                    (() => {
                      const hoveredPath = projectedChoropleth.paths.find(
                        (p) => p.ward.ward_number === hoveredWardNum && !p.ward.is_selected
                      );
                      if (!hoveredPath) return null;
                      return (
                        <path
                          d={hoveredPath.d}
                          fill="none"
                          stroke="var(--oc-ink)"
                          strokeWidth="1.8"
                          strokeLinejoin="round"
                          pointerEvents="none"
                        />
                      );
                    })()}

                  {/* Selected Ward Halo + High-Contrast Outline */}
                  {(() => {
                    const selPath = projectedChoropleth.paths.find((p) => p.ward.is_selected);
                    if (!selPath) return null;
                    return (
                      <g pointerEvents="none">
                        <path
                          d={selPath.d}
                          fill="none"
                          stroke="var(--oc-bg)"
                          strokeWidth="3.2"
                          strokeLinejoin="round"
                        />
                        <path
                          d={selPath.d}
                          fill="none"
                          stroke="var(--oc-ink)"
                          strokeWidth="1.9"
                          strokeLinejoin="round"
                        />
                      </g>
                    );
                  })()}

                  {/* Contrast-Aware Ward Number Labels */}
                  {projectedChoropleth.labels.map(({ ward, cx, cy }) => {
                    const metric = wardMetric(ward, choroplethMode);
                    const { luminance } = agreementColor(
                      metric,
                      choroplethStats.scaleMin,
                      choroplethStats.scaleMax,
                      theme
                    );
                    const labelFill =
                      luminance < 0.52 ? 'rgba(255, 255, 255, 0.94)' : 'rgba(9, 9, 11, 0.84)';
                    return (
                      <text
                        key={`lbl-${ward.ward_number}`}
                        x={cx}
                        y={cy + 3.5}
                        textAnchor="middle"
                        fill={labelFill}
                        pointerEvents="none"
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: isCompactMap ? '9.5px' : '10.5px',
                          fontWeight: ward.is_selected ? 700 : 500,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {ward.ward_number}
                      </text>
                    );
                  })}
                </svg>
              )}
            </div>

            {/* Scale Bar & Projection Caption */}
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
              <div className="flex items-center gap-2">
                <span className="font-mono">{choroplethStats.scaleMin}%</span>
                <span className="inline-flex h-2 w-28 overflow-hidden border border-[var(--oc-border)]">
                  {legendSwatches.map((sw, idx) => (
                    <span key={idx} className="h-full flex-1" style={{ backgroundColor: sw }} />
                  ))}
                </span>
                <span className="font-mono">100%</span>
                <span className="ml-1">
                  {choroplethMode === 'seat'
                    ? `agreement with Ward ${councillor.ward_number}`
                    : 'Mayor alignment'}
                </span>
              </div>
              <span>Click any ward to switch seat · Equirectangular cos(43.65°)</span>
            </div>
          </div>

          {/* Right Rail: Hovered/Selected Ward Inspector + Geographic Extremes */}
          <div className="border-t border-[var(--oc-border)] pt-5 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
            {activeChoroplethWard && (
              <div className="border-b border-[var(--oc-border)] pb-4">
                <p className="font-mono text-[11px] text-[var(--oc-ink-tertiary)] tabular-nums">
                  Ward {activeChoroplethWard.ward_number} · {activeChoroplethWard.ward_name}
                  {activeChoroplethWard.is_selected ? ' (Current seat)' : ''}
                </p>
                <p className="mt-0.5 text-[15px] font-semibold text-[var(--oc-ink)]">
                  {activeChoroplethWard.councillor_name}
                </p>

                <div className="mt-2.5 flex items-baseline gap-4 tabular-nums">
                  <div>
                    <div className="font-mono text-[24px] font-semibold leading-none text-[var(--oc-ink)]">
                      {Math.round(activeChoroplethWard.agreement_pct)}%
                    </div>
                    <div className="mt-1 text-[11.5px] text-[var(--oc-ink-tertiary)]">
                      {activeChoroplethWard.is_selected ? (
                        <span>Selected seat baseline</span>
                      ) : (
                        <span>
                          with Ward {councillor.ward_number} (
                          <span className="font-mono">
                            {activeChoroplethWard.agree}/{activeChoroplethWard.shared}
                          </span>
                          )
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="border-l border-[var(--oc-border)] pl-4">
                    <div className="font-mono text-[18px] font-medium leading-none text-[var(--oc-ink-secondary)]">
                      {Math.round(activeChoroplethWard.mayor_alignment_pct)}%
                    </div>
                    <div className="mt-1 text-[11.5px] text-[var(--oc-ink-tertiary)]">
                      Mayor alignment
                    </div>
                  </div>
                </div>

                {!activeChoroplethWard.is_selected && (
                  <button
                    type="button"
                    onClick={() => onSelectWard(activeChoroplethWard.ward_number)}
                    className="focus-ring mt-3 inline-flex items-center gap-1 rounded text-[12px] font-medium text-[var(--oc-accent)] hover:underline"
                  >
                    <span>Switch to Ward {activeChoroplethWard.ward_number}</span>
                    <span aria-hidden="true">→</span>
                  </button>
                )}
              </div>
            )}

            <div className="mt-4">
              <h3 className="text-[11.5px] font-medium text-[var(--oc-ink-tertiary)]">
                Closest &amp; sharpest ward contrasts
              </h3>
              <ul className="mt-1.5 divide-y divide-[var(--oc-border)] text-[12.5px]">
                {[...choroplethStats.topPeers.slice(0, 2), ...choroplethStats.bottomPeers.slice(0, 2)].map(
                  (w) => {
                    const metric = wardMetric(w, choroplethMode);
                    return (
                      <li key={w.ward_number}>
                        <button
                          type="button"
                          onMouseEnter={() => setHoveredWardNum(w.ward_number)}
                          onMouseLeave={() => setHoveredWardNum(null)}
                          onClick={() => onSelectWard(w.ward_number)}
                          className="focus-ring -mx-1.5 flex w-[calc(100%+0.75rem)] items-baseline justify-between gap-2 rounded-xs px-1.5 py-2 text-left transition-colors hover:bg-[var(--oc-bg-subtle)]"
                        >
                          <span className="min-w-0 truncate">
                            <span className="font-mono text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
                              W{w.ward_number}
                            </span>{' '}
                            <span className="font-medium text-[var(--oc-ink)]">
                              {w.councillor_name}
                            </span>
                          </span>
                          <span className="shrink-0 font-mono text-[12px] font-medium text-[var(--oc-ink)] tabular-nums">
                            {Math.round(metric)}%
                          </span>
                        </button>
                      </li>
                    );
                  }
                )}
              </ul>
              {selectedChoroplethWard && (
                <p className="mt-2.5 text-[11px] text-[var(--oc-ink-tertiary)]">
                  Outlined on map: Ward {selectedChoroplethWard.ward_number} (
                  {selectedChoroplethWard.ward_name})
                </p>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* === 2. 2D COUNCIL VOTING LANDSCAPE (CLASSICAL MDS SCATTER PLOT) === */}
      <section
        id="mds-landscape"
        aria-labelledby="mds-heading"
        className="scroll-mt-24 border-b border-[var(--oc-border)] py-8 lg:scroll-mt-14"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="max-w-[68ch]">
            <h2
              id="mds-heading"
              className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
            >
              2D Council Voting Landscape
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
              Seats positioned closer together vote alike on contested motions. Dashed lines connect{' '}
              <span className="font-medium text-[var(--oc-ink)]">
                {activeMdsNode?.pt.is_mayor
                  ? `Mayor ${activeMdsNode.pt.name}`
                  : `${activeMdsNode?.pt.name || councillor.name} (Ward ${activeMdsNode?.pt.ward_number ?? councillor.ward_number})`}
              </span>{' '}
              to their 3 closest voting allies.
            </p>
          </div>

          <p className="font-mono text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
            {landscape.method} · {landscape.variance_explained_pct.toFixed(1)}% variance explained
          </p>
        </div>

        {/* Live Readout Strip */}
        {activeMdsNode && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-y border-[var(--oc-border)] py-2 text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
            <div>
              <strong className="font-semibold text-[var(--oc-ink)]">
                {activeMdsNode.pt.is_mayor
                  ? `Mayor ${activeMdsNode.pt.name}`
                  : `${activeMdsNode.pt.name} · Ward ${activeMdsNode.pt.ward_number} (${activeMdsNode.pt.ward_name})`}
              </strong>
              {!activeMdsNode.pt.is_selected && (
                <>
                  {' · '}
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {Math.round(activeMdsNode.pt.agreement_with_seat_pct)}%
                  </span>{' '}
                  with Ward {councillor.ward_number} (
                  <span className="font-mono">
                    {activeMdsNode.pt.agree}/{activeMdsNode.pt.shared}
                  </span>
                  )
                </>
              )}
              {' · '}
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {Math.round(activeMdsNode.pt.mayor_alignment_pct)}%
              </span>{' '}
              Mayor alignment ·{' '}
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {Math.round(activeMdsNode.pt.attendance_pct)}%
              </span>{' '}
              attendance
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-[var(--oc-ink-tertiary)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block size-3 rounded-full border-2 border-[var(--oc-ink)]" />
                <span>Ward {councillor.ward_number}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-3.5 border-t border-dashed border-[var(--oc-accent)]" />
                <span>Top 3 allies</span>
              </span>
              <span>Dot size = attendance · Shade = Mayor alignment</span>
            </div>
          </div>
        )}

        <div ref={mdsWrapRef} className="mt-4 w-full">
          {mdsLayout.nodes.length > 0 && (
            <svg
              viewBox={`0 0 ${mdsWidth} ${mdsHeight}`}
              role="img"
              aria-label="2D multidimensional scaling scatter plot of all 26 Toronto City Council seats"
              className="h-auto w-full select-none"
            >
              {/* Plot Frame */}
              <rect
                x={mdsLayout.padL}
                y={mdsLayout.padT}
                width={Math.max(10, mdsWidth - mdsLayout.padL - mdsLayout.padR)}
                height={Math.max(10, mdsHeight - mdsLayout.padT - mdsLayout.padB)}
                fill="var(--oc-bg-subtle)"
                stroke="var(--oc-border)"
                strokeWidth="1"
              />

              {/* Principal Origin Crosshairs (x = 0, y = 0) */}
              {mdsLayout.zeroX !== null && (
                <line
                  x1={mdsLayout.zeroX}
                  y1={mdsLayout.padT}
                  x2={mdsLayout.zeroX}
                  y2={mdsHeight - mdsLayout.padB}
                  stroke="var(--oc-border-strong)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
              )}
              {mdsLayout.zeroY !== null && (
                <line
                  x1={mdsLayout.padL}
                  y1={mdsLayout.zeroY}
                  x2={mdsWidth - mdsLayout.padR}
                  y2={mdsLayout.zeroY}
                  stroke="var(--oc-border-strong)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
              )}

              {/* Axis Annotations */}
              <text
                x={(mdsLayout.padL + (mdsWidth - mdsLayout.padR)) / 2}
                y={mdsHeight - 8}
                textAnchor="middle"
                fill="var(--oc-ink-tertiary)"
                style={{ fontFamily: 'var(--font-mono)', fontSize: '10.5px' }}
              >
                {isCompactMds
                  ? '← Dissenting pole · MDS Dim 1 · Governing bloc →'
                  : '← Opposition / dissenting pole · Principal Axis 1 · Mayor & governing coalition →'}
              </text>
              <text
                x={13}
                y={(mdsLayout.padT + (mdsHeight - mdsLayout.padB)) / 2}
                textAnchor="middle"
                transform={`rotate(-90 13 ${(mdsLayout.padT + (mdsHeight - mdsLayout.padB)) / 2})`}
                fill="var(--oc-ink-tertiary)"
                style={{ fontFamily: 'var(--font-mono)', fontSize: '10.5px' }}
              >
                MDS Dim 2
              </text>

              {/* Dashed Connectors to Top 3 Allies */}
              {activeMdsNode &&
                mdsAllyConnectors.map((ally) => (
                  <line
                    key={`ally-${ally.key}`}
                    x1={activeMdsNode.cx}
                    y1={activeMdsNode.cy}
                    x2={ally.cx}
                    y2={ally.cy}
                    stroke="var(--oc-accent)"
                    strokeWidth="1.25"
                    strokeDasharray="3 3"
                    strokeOpacity="0.65"
                    pointerEvents="none"
                  />
                ))}

              {/* Seat Dots */}
              {mdsLayout.nodes.map((node) => {
                const { fill } = agreementColor(node.pt.mayor_alignment_pct, 25, 100, theme);
                const isHovered = hoveredMdsKey === node.key;
                return (
                  <g key={node.key}>
                    {node.pt.is_selected && (
                      <circle
                        cx={node.cx}
                        cy={node.cy}
                        r={node.r + 4.5}
                        fill="none"
                        stroke="var(--oc-ink)"
                        strokeWidth="2"
                        pointerEvents="none"
                      />
                    )}
                    {node.pt.is_mayor && !node.pt.is_selected && (
                      <circle
                        cx={node.cx}
                        cy={node.cy}
                        r={node.r + 3.5}
                        fill="none"
                        stroke="var(--oc-accent)"
                        strokeWidth="1.6"
                        strokeDasharray="2.5 2"
                        pointerEvents="none"
                      />
                    )}
                    <circle
                      cx={node.cx}
                      cy={node.cy}
                      r={isHovered ? node.r + 1.8 : node.r}
                      fill={fill}
                      stroke={isHovered || node.pt.is_selected ? 'var(--oc-ink)' : 'var(--oc-bg)'}
                      strokeWidth={isHovered || node.pt.is_selected ? 1.8 : 1.3}
                      className={node.pt.is_mayor ? 'cursor-default' : 'cursor-pointer'}
                      onMouseEnter={() => setHoveredMdsKey(node.key)}
                      onMouseLeave={() => setHoveredMdsKey(null)}
                      onClick={() => {
                        if (!node.pt.is_mayor && !node.pt.is_selected) {
                          onSelectWard(node.pt.ward_number);
                        } else {
                          setHoveredMdsKey(node.key);
                        }
                      }}
                    >
                      <title>
                        {`${node.pt.is_mayor ? 'Mayor' : `Ward ${node.pt.ward_number}`} · ${node.pt.name}: ${Math.round(node.pt.agreement_with_seat_pct)}% with Ward ${councillor.ward_number} · ${Math.round(node.pt.mayor_alignment_pct)}% Mayor alignment · ${Math.round(node.pt.attendance_pct)}% attendance`}
                      </title>
                    </circle>
                  </g>
                );
              })}

              {/* Collision-Free Direct Labels & Leader Ticks */}
              {mdsLayout.labels.map((lbl) => (
                <g key={`lbl-${lbl.key}`} pointerEvents="none">
                  {lbl.showLeader && (
                    <line
                      x1={lbl.cx}
                      y1={lbl.cy}
                      x2={lbl.leaderEndX}
                      y2={lbl.leaderEndY}
                      stroke={lbl.isMayor ? 'var(--oc-accent)' : 'var(--oc-border-strong)'}
                      strokeWidth="1"
                    />
                  )}
                  <text
                    x={lbl.x}
                    y={lbl.y}
                    textAnchor={lbl.anchor}
                    fill={
                      lbl.isEmphasis
                        ? 'var(--oc-ink)'
                        : lbl.isMayor
                          ? 'var(--oc-accent)'
                          : 'var(--oc-ink-secondary)'
                    }
                    style={{
                      fontFamily: 'var(--font-sans)',
                      fontSize: isCompactMds ? '10.5px' : '11px',
                      fontWeight: lbl.isEmphasis || lbl.isMayor ? 600 : 400,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {lbl.text}
                  </text>
                </g>
              ))}
            </svg>
          )}
        </div>
      </section>

      {/* === 3. 26×26 SERIATED COALITION HEATMAP === */}
      <section
        id="coalition-heatmap"
        aria-labelledby="heatmap-heading"
        className="scroll-mt-24 border-b border-[var(--oc-border)] py-8 lg:scroll-mt-14"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="max-w-[68ch]">
            <h2
              id="heatmap-heading"
              className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
            >
              26×26 Seriated Council Coalition Matrix
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
              All 26 seats ordered along the primary MDS coalition axis so voting blocs cluster
              along the diagonal (pairwise agreement spans{' '}
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {Math.round(heatmap.min_pct)}%
              </span>{' '}
              to{' '}
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {Math.round(heatmap.max_pct)}%
              </span>
              ). Ward {councillor.ward_number} is pinned across its row and column.
            </p>
          </div>

          {/* Compact Color Ramp Legend */}
          <div className="flex items-center gap-2 text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
            <span className="font-mono">{Math.round(heatmap.min_pct)}%</span>
            <span className="inline-flex h-2 w-24 overflow-hidden border border-[var(--oc-border)]">
              {legendSwatches.map((sw, idx) => (
                <span key={idx} className="h-full flex-1" style={{ backgroundColor: sw }} />
              ))}
            </span>
            <span className="font-mono">100%</span>
          </div>
        </div>

        {/* Dynamic Crosshair Pairing Readout */}
        {activeHeatReadout && (
          <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-y border-[var(--oc-border)] py-2 text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
            <div>
              {activeHeatReadout.isPinnedDefault && (
                <span className="mr-1.5 font-mono text-[11px] text-[var(--oc-ink-tertiary)]">
                  Pinned pairing ·
                </span>
              )}
              <strong className="font-semibold text-[var(--oc-ink)]">
                {activeHeatReadout.row.is_mayor
                  ? `Mayor ${activeHeatReadout.row.name}`
                  : `${activeHeatReadout.row.name} (${activeHeatReadout.row.short_label})`}
              </strong>
              <span className="mx-1.5 text-[var(--oc-ink-tertiary)]">×</span>
              <strong className="font-semibold text-[var(--oc-ink)]">
                {activeHeatReadout.col.is_mayor
                  ? `Mayor ${activeHeatReadout.col.name}`
                  : `${activeHeatReadout.col.name} (${activeHeatReadout.col.short_label})`}
              </strong>
              {': '}
              <span className="font-mono font-semibold text-[var(--oc-ink)]">
                {Math.round(activeHeatReadout.cell.pct)}%
              </span>{' '}
              agreement (
              <span className="font-mono">
                {activeHeatReadout.cell.agree}/{activeHeatReadout.cell.shared}
              </span>{' '}
              shared contested votes)
            </div>
            <span className="text-[11.5px] text-[var(--oc-ink-tertiary)]">
              Hover or tap any cell for exact roll-call overlap
            </span>
          </div>
        )}

        {/* Horizontally Scrollable Container on <640px Mobile with Sticky Row Labels (0px page overflow) */}
        <div className="mt-4 max-w-full overflow-x-auto pb-2">
          <table
            aria-label="26 by 26 pairwise contested-vote agreement matrix"
            className="border-separate border-spacing-[1px] select-none text-[11px]"
          >
            <thead>
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 z-20 bg-[var(--oc-bg)] pr-3 pb-1 text-left font-mono text-[10px] font-normal text-[var(--oc-ink-tertiary)] shadow-[6px_0_0_0_var(--oc-bg)]"
                >
                  Seat (bloc order)
                </th>
                {(heatmap.order || []).map((colSeat, cIdx) => {
                  const isPinnedCol = cIdx === selectedHeatIdx;
                  const isHoverCol = hoveredHeatCell?.c === cIdx;
                  return (
                    <th
                      key={`col-${colSeat.short_label}`}
                      scope="col"
                      className="h-11 w-[20px] min-w-[20px] p-0 align-bottom font-normal sm:w-[22px] sm:min-w-[22px]"
                    >
                      <div className="flex justify-center pb-1">
                        <span
                          className={`inline-block -rotate-45 whitespace-nowrap font-mono text-[9.5px] tabular-nums ${
                            isPinnedCol || isHoverCol
                              ? 'font-semibold text-[var(--oc-ink)]'
                              : colSeat.is_mayor
                                ? 'font-medium text-[var(--oc-accent)]'
                                : 'text-[var(--oc-ink-tertiary)]'
                          }`}
                        >
                          {colSeat.is_mayor ? 'Mayor' : colSeat.short_label}
                        </span>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {(heatmap.order || []).map((rowSeat, rIdx) => {
                const isPinnedRow = rIdx === selectedHeatIdx;
                const isHoverRow = hoveredHeatCell?.r === rIdx;
                return (
                  <tr key={`row-${rowSeat.short_label}`}>
                    <th
                      scope="row"
                      onClick={() => {
                        if (!rowSeat.is_mayor && rowSeat.ward_number !== councillor.ward_number) {
                          onSelectWard(rowSeat.ward_number);
                        }
                      }}
                      className={`sticky left-0 z-10 max-w-[112px] truncate bg-[var(--oc-bg)] pr-2.5 text-left font-normal whitespace-nowrap shadow-[6px_0_0_0_var(--oc-bg)] sm:max-w-[164px] ${
                        !rowSeat.is_mayor && rowSeat.ward_number !== councillor.ward_number
                          ? 'cursor-pointer hover:text-[var(--oc-ink)]'
                          : ''
                      } ${
                        isPinnedRow || isHoverRow
                          ? 'font-semibold text-[var(--oc-ink)]'
                          : 'text-[var(--oc-ink-secondary)]'
                      }`}
                    >
                      <span className="inline-block w-8 font-mono text-[10px] text-[var(--oc-ink-tertiary)] tabular-nums">
                        {rowSeat.is_mayor ? 'May' : rowSeat.short_label}
                      </span>
                      <span className={rowSeat.is_mayor ? 'text-[var(--oc-accent)]' : ''}>
                        {lastName(rowSeat.name)}
                      </span>
                    </th>

                    {(heatmap.cells[rIdx] || []).map((cell, cIdx) => {
                      const isDiag = rIdx === cIdx;
                      const isPinned = rIdx === selectedHeatIdx || cIdx === selectedHeatIdx;
                      const isCrosshair =
                        hoveredHeatCell?.r === rIdx || hoveredHeatCell?.c === cIdx;
                      const isExactHover =
                        hoveredHeatCell?.r === rIdx && hoveredHeatCell?.c === cIdx;
                      const { fill } = agreementColor(
                        cell.pct,
                        heatmap.min_pct,
                        heatmap.max_pct,
                        theme
                      );

                      return (
                        <td
                          key={`cell-${rIdx}-${cIdx}`}
                          onMouseEnter={() => setHoveredHeatCell({ r: rIdx, c: cIdx })}
                          onMouseLeave={() => setHoveredHeatCell(null)}
                          onClick={() => setHoveredHeatCell({ r: rIdx, c: cIdx })}
                          style={{ backgroundColor: fill }}
                          title={`${rowSeat.name} × ${heatmap.order[cIdx]?.name}: ${Math.round(cell.pct)}% (${cell.agree}/${cell.shared})`}
                          className={`relative h-[19px] w-[20px] min-w-[20px] cursor-pointer p-0 sm:h-[21px] sm:w-[22px] sm:min-w-[22px] ${
                            isExactHover
                              ? 'z-10 outline-2 -outline-offset-1 outline-[var(--oc-ink)]'
                              : isPinned
                                ? 'outline-1 -outline-offset-1 outline-[var(--oc-ink)]/55'
                                : isCrosshair
                                  ? 'brightness-105'
                                  : ''
                          }`}
                        >
                          {isDiag && (
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 m-auto size-1 rounded-full bg-white/75"
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* === 4. HOW CLOSE ARE COUNCIL VOTES? (MARGIN & DISSENT DISTRIBUTION) === */}
      <section
        id="margin-distribution"
        aria-labelledby="margin-heading"
        className="scroll-mt-24 border-b border-[var(--oc-border)] py-8 lg:scroll-mt-14"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="max-w-[68ch]">
            <h2
              id="margin-heading"
              className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
            >
              How Close Are Council Votes? · Margin &amp; Minority Dissent
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {formatNumber(marginSummary.closeMotions)}
              </span>{' '}
              motions were decided by ≤5 votes (
              <span className="font-mono">{marginSummary.closePct}%</span> of{' '}
              <span className="font-mono">{formatNumber(marginSummary.totalMotions)}</span> roll
              calls). Ward {councillor.ward_number} voted on the losing/minority side{' '}
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {formatNumber(marginSummary.contestedMinority)}
              </span>{' '}
              {marginSummary.contestedMinority === 1 ? 'time' : 'times'}. Click any bar to inspect
              sample motions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-[var(--oc-ink-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 border border-[var(--oc-border-strong)] bg-[var(--oc-bg-muted)]" />
              <span>City total</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 bg-[var(--oc-ink-tertiary)] opacity-45" />
              <span>Ward {councillor.ward_number} majority</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 bg-[var(--oc-accent)]" />
              <span>Ward {councillor.ward_number} minority</span>
            </span>
          </div>
        </div>

        {/* Pure 1:1 CSS-Pixel SVG Margin Column Chart */}
        <div ref={marginWrapRef} className="mt-4 w-full">
          {(margin_distribution.bins || []).length > 0 &&
            (() => {
              const bins = margin_distribution.bins;
              const svgH = 228;
              const padL = isCompactMargin ? 8 : 16;
              const padR = isCompactMargin ? 8 : 16;
              const padT = 36;
              const padB = 38;
              const plotW = Math.max(200, marginWidth - padL - padR);
              const plotH = svgH - padT - padB;
              const slotW = plotW / bins.length;
              const barW = Math.min(isCompactMargin ? 38 : 78, slotW * 0.64);
              const baseY = padT + plotH;

              return (
                <svg
                  viewBox={`0 0 ${marginWidth} ${svgH}`}
                  role="img"
                  aria-label="Bar chart of Toronto City Council vote margins and ward minority dissents"
                  className="h-auto w-full select-none"
                >
                  {/* Baseline */}
                  <line
                    x1={padL}
                    y1={baseY}
                    x2={marginWidth - padR}
                    y2={baseY}
                    stroke="var(--oc-border-strong)"
                    strokeWidth="1"
                  />

                  {bins.map((bin, idx) => {
                    const cx = padL + slotW * (idx + 0.5);
                    const bx = cx - barW / 2;
                    const totalH =
                      bin.total_city > 0
                        ? Math.max(4, (bin.total_city / marginSummary.maxBinTotal) * plotH)
                        : 0;
                    const majH =
                      bin.seat_majority > 0
                        ? Math.max(2, (bin.seat_majority / marginSummary.maxBinTotal) * plotH)
                        : 0;
                    const minH =
                      bin.seat_minority > 0
                        ? Math.max(3.5, (bin.seat_minority / marginSummary.maxBinTotal) * plotH)
                        : 0;
                    const isSelected = expandedBinId === bin.id;
                    const shortLabel =
                      isCompactMargin && bin.label.endsWith(' votes')
                        ? bin.label.replace(' votes', '')
                        : bin.label;

                    return (
                      <g
                        key={bin.id}
                        data-bin={bin.id}
                        tabIndex={0}
                        role="button"
                        aria-expanded={isSelected}
                        aria-label={`${bin.label}: ${bin.total_city} city motions, ${bin.seat_minority} minority votes by Ward ${councillor.ward_number}. Click to inspect sample motions.`}
                        className="cursor-pointer outline-none"
                        onClick={() =>
                          setExpandedBinId((prev) => (prev === bin.id ? null : bin.id))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setExpandedBinId((prev) => (prev === bin.id ? null : bin.id));
                          }
                        }}
                      >
                        {/* Transparent full-column hit target */}
                        <rect
                          x={padL + slotW * idx}
                          y={4}
                          width={slotW}
                          height={svgH - 8}
                          fill="transparent"
                        />

                        {/* City Total Column */}
                        <rect
                          x={bx}
                          y={baseY - totalH}
                          width={barW}
                          height={totalH}
                          fill="var(--oc-bg-muted)"
                          stroke={isSelected ? 'var(--oc-ink)' : 'var(--oc-border-strong)'}
                          strokeWidth={isSelected ? 1.6 : 1}
                        />

                        {/* Seat Majority Slice */}
                        {majH > 0 && (
                          <rect
                            x={bx + 1}
                            y={baseY - Math.min(totalH, majH + minH)}
                            width={Math.max(1, barW - 2)}
                            height={Math.max(0, Math.min(totalH, majH + minH) - minH)}
                            fill="var(--oc-ink-tertiary)"
                            fillOpacity={theme === 'dark' ? 0.34 : 0.24}
                          />
                        )}

                        {/* Seat Minority Dissent Slice (Highlighted at base in Civic Cobalt) */}
                        {minH > 0 && (
                          <rect
                            x={bx + 0.5}
                            y={baseY - Math.min(totalH, minH)}
                            width={Math.max(1, barW - 1)}
                            height={Math.min(totalH, minH)}
                            fill="var(--oc-accent)"
                          />
                        )}

                        {/* Direct Count Callout Above Column */}
                        <text
                          x={cx}
                          y={baseY - totalH - (bin.seat_minority > 0 ? 17 : 7)}
                          textAnchor="middle"
                          fill="var(--oc-ink)"
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: isCompactMargin ? '10.5px' : '11px',
                            fontWeight: 600,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {bin.total_city}
                        </text>

                        {bin.seat_minority > 0 && (
                          <text
                            x={cx}
                            y={baseY - totalH - 5}
                            textAnchor="middle"
                            fill="var(--oc-accent)"
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: isCompactMargin ? '9.5px' : '10px',
                              fontWeight: 600,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {isCompactMargin
                              ? `${bin.seat_minority}m`
                              : `${bin.seat_minority} min`}
                          </text>
                        )}

                        {/* X-Axis Bin Label */}
                        <text
                          x={cx}
                          y={baseY + 18}
                          textAnchor="middle"
                          fill={isSelected ? 'var(--oc-ink)' : 'var(--oc-ink-secondary)'}
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: isCompactMargin ? '10px' : '11px',
                            fontWeight: isSelected ? 600 : 400,
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {shortLabel}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              );
            })()}
        </div>

        {/* Expanded Sample Motions Drawer */}
        {expandedBin && (
          <div
            id="margin-sample-drawer"
            className="mt-3 border-t border-[var(--oc-border)] bg-[var(--oc-bg-subtle)] px-4 py-3.5"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--oc-border)] pb-2 text-[12px]">
              <div>
                <span className="font-semibold text-[var(--oc-ink)]">
                  Margin: {expandedBin.label}
                </span>
                <span className="ml-2 text-[var(--oc-ink-secondary)] tabular-nums">
                  <span className="font-mono">{expandedBin.total_city}</span> city motions · Ward{' '}
                  {councillor.ward_number} voted on{' '}
                  <span className="font-mono">{expandedBin.seat_voted}</span> (
                  <span className="font-mono">{expandedBin.seat_majority}</span> majority,{' '}
                  <span className="font-mono text-[var(--oc-accent)]">
                    {expandedBin.seat_minority}
                  </span>{' '}
                  minority)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setExpandedBinId(null)}
                className="focus-ring rounded text-[11.5px] font-medium text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]"
              >
                Close
              </button>
            </div>

            {expandedBin.sample_items.length === 0 ? (
              <p className="py-3 text-[12.5px] text-[var(--oc-ink-tertiary)]">
                No sample motions recorded for this seat in this margin bin.
              </p>
            ) : (
              <ul className="divide-y divide-[var(--oc-border)]">
                {expandedBin.sample_items
                  .filter(
                    (item, idx, arr) =>
                      arr.findIndex((x) => x.agenda_item === item.agenda_item) === idx
                  )
                  .map((item, idx) => {
                  const { headline } = splitMotionTitle(item.title);
                  const tmmisUrl = buildOfficialTmmisUrl(item.agenda_item, item.url);
                  return (
                    <li
                      key={`${item.agenda_item}-${idx}`}
                      className="flex flex-wrap items-start justify-between gap-3 py-2.5 text-[12.5px]"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <div className="w-28 shrink-0 pt-0.5 sm:w-32">
                          <VoteStatus vote={item.councillor_vote} className="text-[12.5px]" />
                          {item.result && (
                            <div className="mt-0.5 pl-3 font-mono text-[11px] whitespace-nowrap text-[var(--oc-ink-tertiary)] tabular-nums">
                              {formatTally(item.result)}
                            </div>
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-[var(--oc-ink)] text-pretty">
                            {headline}
                          </p>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
                            <span className="font-mono text-[var(--oc-ink-secondary)]">
                              {item.agenda_item}
                            </span>
                            {item.meeting_date && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{formatDate(item.meeting_date)}</span>
                              </>
                            )}
                            {item.is_minority && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-[var(--oc-accent)]">
                                  Minority dissent
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-3 pt-0.5 text-[12px]">
                        <button
                          type="button"
                          onClick={() => onOpenVoteInLibrary(item.agenda_item)}
                          className="focus-ring rounded font-medium text-[var(--oc-accent)] hover:underline"
                        >
                          Open in Library →
                        </button>
                        {tmmisUrl && (
                          <a
                            href={tmmisUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="focus-ring inline-flex items-center gap-0.5 rounded text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)] hover:underline"
                          >
                            <span>TMMIS</span>
                            <ArrowUpRight className="size-3.5" />
                          </a>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </section>

      {/* === 5. MONTHLY LOBBYING & CONTESTED VOTES TIMELINE === */}
      <section
        id="monthly-lobbying"
        aria-labelledby="monthly-lobbying-heading"
        className="scroll-mt-24 pt-8 lg:scroll-mt-14"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div className="max-w-[68ch]">
            <h2
              id="monthly-lobbying-heading"
              className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
            >
              Monthly Pre-Vote Lobbying &amp; Contested Roll-Call Volume
            </h2>
            <p className="mt-1 text-[13px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
              {timelineStats.peakSpike ? (
                <>
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {timelineStats.peakSpike.label}
                  </span>{' '}
                  recorded a spike of{' '}
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {formatNumber(timelineStats.peakSpike.pre_vote_filings)}
                  </span>{' '}
                  lobbyist communications within 30 days ahead of{' '}
                  <span className="font-mono">{timelineStats.peakSpike.contested_votes}</span>{' '}
                  contested votes
                  {timelineStats.peakSpike.top_client && (
                    <>
                      {' '}
                      — led by{' '}
                      {cleanText(timelineStats.peakSpike.top_client)
                        .split(';')[0]
                        .replace(/\.+$/, '')}
                    </>
                  )}
                  .
                </>
              ) : (
                <>
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {formatNumber(timelineStats.totalFilings)}
                  </span>{' '}
                  Lobbyist Registry communications landed within 30 days preceding contested votes
                  across {(monthly_lobbying.months || []).length} active months.
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-[var(--oc-ink-secondary)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 bg-[var(--oc-ink-tertiary)] opacity-45" />
              <span>Pre-vote filings</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block size-2.5 bg-[var(--oc-accent)]" />
              <span>Spike (≥ mean + 1σ)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-[1.5px] w-3.5 bg-[var(--oc-ink)]" />
              <span>Contested votes</span>
            </span>
          </div>
        </div>

        {/* Active Month Inspector Bar */}
        {activeMonth && (
          <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-y border-[var(--oc-border)] py-2 text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
            <div className="min-w-0">
              <span className="font-mono font-semibold text-[var(--oc-ink)]">
                {activeMonth.label}
              </span>
              {activeMonth.is_spike && (
                <span className="ml-1.5 font-mono text-[11px] font-semibold text-[var(--oc-accent)]">
                  · Spike
                </span>
              )}
              {' · '}
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {formatNumber(activeMonth.pre_vote_filings)}
              </span>{' '}
              {activeMonth.pre_vote_filings === 1 ? 'filing' : 'filings'} ·{' '}
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {formatNumber(activeMonth.contested_votes)}
              </span>{' '}
              contested votes
              {activeMonth.top_client && (
                <>
                  {' · Top client: '}
                  <span className="font-medium text-[var(--oc-ink)]">
                    {cleanText(activeMonth.top_client).split(';')[0]}
                  </span>
                </>
              )}
            </div>

            {activeMonth.sample_agenda_item && (
              <div className="flex min-w-0 items-baseline gap-1.5 text-[12px]">
                <span className="text-[var(--oc-ink-tertiary)]">Sample item:</span>
                <button
                  type="button"
                  onClick={() => onOpenVoteInLibrary(activeMonth.sample_agenda_item)}
                  className="focus-ring shrink-0 rounded font-mono font-medium text-[var(--oc-accent)] hover:underline"
                >
                  {activeMonth.sample_agenda_item}
                </button>
                {activeMonth.sample_title && (
                  <span className="hidden max-w-[300px] truncate text-[var(--oc-ink-tertiary)] md:inline">
                    · {splitMotionTitle(activeMonth.sample_title).headline}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Pure 1:1 CSS-Pixel SVG Monthly Paired Bar + Contested Vote Polyline Chart */}
        <div ref={tlWrapRef} className="mt-4 w-full">
          {(monthly_lobbying.months || []).length > 0 &&
            (() => {
              const months = monthly_lobbying.months;
              const svgH = 232;
              const padL = isCompactTl ? 30 : 38;
              const padR = isCompactTl ? 30 : 38;
              const padT = 22;
              const padB = 34;
              const plotW = Math.max(180, tlWidth - padL - padR);
              const plotH = svgH - padT - padB;
              const baseY = padT + plotH;
              const slotW = plotW / months.length;
              const barW = Math.max(4, Math.min(28, slotW * 0.58));

              const yFilings = (v: number) =>
                baseY - (clamp(v, 0, timelineStats.maxFilings) / timelineStats.maxFilings) * plotH;
              const yVotes = (v: number) =>
                baseY - (clamp(v, 0, timelineStats.maxVotes) / timelineStats.maxVotes) * plotH;

              const labelStep = Math.max(1, Math.ceil((months.length * 52) / plotW));
              const activeIdx =
                selectedMonthIdx !== null && months[selectedMonthIdx]
                  ? selectedMonthIdx
                  : timelineStats.defaultIdx;

              const votePolyline = months
                .map((m, idx) => `${(padL + slotW * (idx + 0.5)).toFixed(1)},${yVotes(m.contested_votes).toFixed(1)}`)
                .join(' ');

              return (
                <svg
                  viewBox={`0 0 ${tlWidth} ${svgH}`}
                  role="img"
                  aria-label="Monthly timeline of 30-day pre-vote lobbyist filings and contested council votes"
                  className="h-auto w-full select-none"
                >
                  {/* Baseline & Mid/Top Gridlines (Left = Filings, Right = Contested Votes) */}
                  {[0, 0.5, 1].map((frac) => {
                    const gy = baseY - frac * plotH;
                    const leftVal = Math.round(frac * timelineStats.maxFilings);
                    const rightVal = Math.round(frac * timelineStats.maxVotes);
                    return (
                      <g key={frac}>
                        <line
                          x1={padL}
                          y1={gy}
                          x2={tlWidth - padR}
                          y2={gy}
                          stroke={frac === 0 ? 'var(--oc-border-strong)' : 'var(--oc-border)'}
                          strokeWidth="1"
                        />
                        <text
                          x={padL - 6}
                          y={gy + 3.5}
                          textAnchor="end"
                          fill="var(--oc-ink-tertiary)"
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: '10px',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {leftVal}
                        </text>
                        <text
                          x={tlWidth - padR + 6}
                          y={gy + 3.5}
                          textAnchor="start"
                          fill="var(--oc-ink-tertiary)"
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: '10px',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                        >
                          {rightVal}v
                        </text>
                      </g>
                    );
                  })}

                  {/* Spike Threshold Reference Line (mean + 1σ) */}
                  {timelineStats.spikeThreshold > 0 &&
                    timelineStats.spikeThreshold <= timelineStats.maxFilings && (
                      <line
                        x1={padL}
                        y1={yFilings(timelineStats.spikeThreshold)}
                        x2={tlWidth - padR}
                        y2={yFilings(timelineStats.spikeThreshold)}
                        stroke="var(--oc-accent)"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                        strokeOpacity="0.55"
                      />
                    )}

                  {/* Pre-Vote Lobbyist Filing Columns */}
                  {months.map((m, idx) => {
                    const cx = padL + slotW * (idx + 0.5);
                    const bx = cx - barW / 2;
                    const bh =
                      m.pre_vote_filings > 0
                        ? Math.max(2.5, baseY - yFilings(m.pre_vote_filings))
                        : 0;
                    const isActive = activeIdx === idx;
                    return (
                      <g key={m.month}>
                        {isActive && (
                          <rect
                            x={padL + slotW * idx}
                            y={padT}
                            width={slotW}
                            height={plotH}
                            fill="var(--oc-bg-muted)"
                            fillOpacity={theme === 'dark' ? 0.5 : 0.6}
                          />
                        )}
                        {bh > 0 && (
                          <rect
                            x={bx}
                            y={baseY - bh}
                            width={barW}
                            height={bh}
                            fill={
                              m.is_spike ? 'var(--oc-accent)' : 'var(--oc-ink-tertiary)'
                            }
                            fillOpacity={m.is_spike ? 0.92 : theme === 'dark' ? 0.45 : 0.36}
                            stroke={isActive ? 'var(--oc-ink)' : 'none'}
                            strokeWidth={isActive ? 1.2 : 0}
                          />
                        )}
                        {m.is_spike && (
                          <text
                            x={cx}
                            y={Math.max(12, baseY - bh - 5)}
                            textAnchor="middle"
                            fill="var(--oc-accent)"
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: '10px',
                              fontWeight: 600,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {m.pre_vote_filings}
                          </text>
                        )}
                      </g>
                    );
                  })}

                  {/* Contested Vote Count Polyline + Nodes */}
                  {months.length > 1 && (
                    <polyline
                      fill="none"
                      stroke="var(--oc-ink)"
                      strokeWidth="1.5"
                      strokeOpacity="0.82"
                      points={votePolyline}
                      pointerEvents="none"
                    />
                  )}
                  {months.map((m, idx) => {
                    const cx = padL + slotW * (idx + 0.5);
                    const cy = yVotes(m.contested_votes);
                    const isActive = activeIdx === idx;
                    const showLabel =
                      idx % labelStep === 0 || idx === months.length - 1
                        ? !(
                            idx === months.length - 1 &&
                            months.length > 1 &&
                            (months.length - 1) % labelStep !== 0 &&
                            ((months.length - 1) % labelStep) * slotW < 42
                          )
                        : false;

                    return (
                      <g key={`pt-${m.month}`}>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={isActive ? 3.8 : 2.6}
                          fill="var(--oc-bg)"
                          stroke="var(--oc-ink)"
                          strokeWidth="1.5"
                          pointerEvents="none"
                        />
                        {showLabel && (
                          <text
                            x={cx}
                            y={svgH - 10}
                            textAnchor="middle"
                            fill={isActive ? 'var(--oc-ink)' : 'var(--oc-ink-tertiary)'}
                            style={{
                              fontFamily: 'var(--font-mono)',
                              fontSize: '10px',
                              fontWeight: isActive ? 600 : 400,
                              fontVariantNumeric: 'tabular-nums',
                            }}
                          >
                            {m.label}
                          </text>
                        )}
                        <rect
                          x={padL + slotW * idx}
                          y={padT - 8}
                          width={slotW}
                          height={plotH + 30}
                          fill="transparent"
                          className="cursor-pointer"
                          onMouseEnter={() => setSelectedMonthIdx(idx)}
                          onClick={() => setSelectedMonthIdx(idx)}
                        >
                          <title>
                            {`${m.label}: ${m.pre_vote_filings} pre-vote lobbyist filings, ${m.contested_votes} contested votes${m.top_client ? ` · Top client: ${m.top_client}` : ''}`}
                          </title>
                        </rect>
                      </g>
                    );
                  })}
                </svg>
              );
            })()}
        </div>
      </section>
    </div>
  );
}
