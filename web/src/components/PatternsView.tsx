import { Fragment, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import type {
  AlignmentPeer,
  ContestedVoteItem,
  PatternInsight,
  PatternsResponse,
  QuarterlyTrendPoint,
} from '../types';
import {
  classifyVote,
  cleanText,
  formatDate,
  formatNumber,
  formatTally,
  formatTopicDisplay,
  humanizePersonName,
  parseTopics,
  safeHttpUrl,
  splitMotionTitle,
} from '../utils/format';
import { SubMotionBreakdown } from './LedgerSection';
import { VoteStatus } from './VoteDot';

interface PatternsViewProps {
  data: PatternsResponse;
  selectedTopicRaw: string;
  onOpenLibrary: () => void;
  onOpenLobbyingInLibrary: () => void;
  onOpenVoteInLibrary: (agendaItem: string, preferredTopic?: string | null) => void;
  onSelectTopicInLibrary: (topic: string) => void;
}

type ContestedFilter = 'all' | 'topics' | 'mayor' | 'minority' | 'close';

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

function formatQuarterAxisLabel(quarter: string, idx: number, compact: boolean): string {
  if (!compact) return quarter;
  const m = quarter.match(/^20(\d{2})\s+(Q\d)$/i);
  if (!m) return quarter;
  const [, yy, q] = m;
  if (idx === 0 || q.toUpperCase() === 'Q1') {
    return `’${yy} ${q.toUpperCase()}`;
  }
  return q.toUpperCase();
}

/**
 * Deterministic 1D vertical beeswarm layout so clustered peers along 0-100%
 * never overlap each other on the horizontal SVG dot-plot.
 */
function layoutSpectrumPeers(
  peers: AlignmentPeer[],
  padLeft: number,
  plotWidth: number,
  trackY: number,
  minDist: number,
  compact: boolean
): Array<{ peer: AlignmentPeer; x: number; y: number; key: string }> {
  const candidateOffsets = compact
    ? [0, -10, 10, -20, 20, -30, 30, -40]
    : [0, -11, 11, -22, 22, -32, 32];

  // Place Mayor first so Mayor always sits cleanly on the primary axis
  const sorted = [...peers].sort((a, b) => {
    if (a.is_mayor !== b.is_mayor) return a.is_mayor ? -1 : 1;
    return a.agreement_pct - b.agreement_pct;
  });

  const placed: Array<{ peer: AlignmentPeer; x: number; y: number; key: string }> = [];

  for (const peer of sorted) {
    const x = padLeft + (clamp(peer.agreement_pct, 0, 100) / 100) * plotWidth;
    let chosenY = trackY;
    for (const dy of candidateOffsets) {
      const y = trackY + dy;
      const collides = placed.some((p) => Math.hypot(p.x - x, p.y - y) < minDist);
      if (!collides) {
        chosenY = y;
        break;
      }
    }
    placed.push({
      peer,
      x,
      y: chosenY,
      key: peer.is_mayor ? `mayor-${peer.name}` : `w${peer.ward_number}-${peer.name}`,
    });
  }

  return placed;
}

function PeerAlignmentList({
  title,
  peers,
  barTone,
  onHoverPeer,
}: {
  title: string;
  peers: AlignmentPeer[];
  barTone: 'strong' | 'muted';
  onHoverPeer: (peer: AlignmentPeer | null) => void;
}) {
  return (
    <div>
      <h3 className="border-b border-[var(--oc-border)] pb-2 text-[12px] font-medium text-[var(--oc-ink-tertiary)]">
        {title}
      </h3>
      {peers.length === 0 ? (
        <p className="py-4 text-[12.5px] text-[var(--oc-ink-tertiary)]">
          Insufficient shared contested votes in this window.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--oc-border)]">
          {peers.slice(0, 5).map((p) => (
            <li
              key={`${p.ward_number}-${p.name}`}
              onMouseEnter={() => onHoverPeer(p)}
              onMouseLeave={() => onHoverPeer(null)}
              className="py-2.5"
            >
              <div className="flex items-baseline justify-between gap-3 text-[13px]">
                <div className="min-w-0 truncate">
                  <span className="font-medium text-[var(--oc-ink)]">{p.name}</span>
                  <span className="ml-1.5 text-[12px] text-[var(--oc-ink-tertiary)]">
                    {p.is_mayor ? 'Mayor' : `Ward ${p.ward_number}`}
                  </span>
                </div>
                <div className="shrink-0 font-mono tabular-nums">
                  <span className="text-[12.5px] font-medium text-[var(--oc-ink)]">
                    {Math.round(p.agreement_pct)}%
                  </span>
                  <span className="ml-1.5 text-[11px] text-[var(--oc-ink-tertiary)]">
                    ({p.agree}/{p.shared})
                  </span>
                </div>
              </div>
              <div className="mt-1.5 h-[2px] w-full overflow-hidden bg-[var(--oc-bg-muted)]">
                <div
                  className={
                    barTone === 'strong'
                      ? 'h-full bg-[var(--oc-ink)]'
                      : 'h-full bg-[var(--oc-ink-tertiary)]'
                  }
                  style={{ width: `${clamp(p.agreement_pct, 0, 100)}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ContestedVoteRow({
  vote: v,
  seatCouncillorName,
  forceExpanded,
  onToggle,
  onOpenInLibrary,
}: {
  vote: ContestedVoteItem;
  seatCouncillorName: string;
  forceExpanded: boolean;
  onToggle: () => void;
  onOpenInLibrary: () => void;
}) {
  const url = safeHttpUrl(v.url);
  const { headline, attribution } = useMemo(() => splitMotionTitle(v.title), [v.title]);
  const voterName = (v.councillor_name || seatCouncillorName).trim();
  const tallyDisplay = `${v.yes_count}–${v.no_count}`;
  const detailsId = `contested-row-${v.agenda_item.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

  return (
    <li id={`contested-item-${v.agenda_item}`} className="scroll-mt-24">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={forceExpanded}
        aria-controls={detailsId}
        className="focus-ring -mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-xs px-2 py-3.5 text-left transition-colors hover:bg-[var(--oc-bg-subtle)]"
      >
        <div className="w-20 shrink-0 pt-0.5 sm:w-24">
          <VoteStatus vote={v.councillor_vote} className="text-[13px]" />
          <div className="mt-0.5 pl-3 font-mono text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
            {tallyDisplay}
          </div>
        </div>

        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium leading-snug text-[var(--oc-ink)] text-pretty sm:text-[14px]">
            {headline}
          </p>

          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-[var(--oc-ink-tertiary)]">
            <span className="font-mono text-[var(--oc-ink-secondary)]">{v.agenda_item}</span>
            {v.meeting_date && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{formatDate(v.meeting_date)}</span>
              </>
            )}
            {voterName && (
              <>
                <span aria-hidden="true">·</span>
                <span>{voterName}</span>
              </>
            )}
            {v.mayor_vote && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  Mayor: <span className="text-[var(--oc-ink-secondary)]">{v.mayor_vote}</span>
                </span>
              </>
            )}
            {Array.isArray(v.tags) &&
              v.tags.map((tag) => (
                <span key={tag} className="inline-flex items-center gap-1.5">
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-[var(--oc-ink-secondary)]">{tag}</span>
                </span>
              ))}
          </div>
        </div>

        <div className="shrink-0 pt-1 text-[var(--oc-ink-tertiary)]">
          <ChevronDown
            className={`size-3.5 transition-transform duration-150 ${
              forceExpanded ? 'rotate-180 text-[var(--oc-ink)]' : ''
            }`}
          />
        </div>
      </button>

      {forceExpanded && (
        <div
          id={detailsId}
          className="mb-3.5 ml-0 border-l-2 border-[var(--oc-border-strong)] bg-[var(--oc-bg-subtle)] px-4 py-3 text-[12.5px] sm:ml-24"
        >
          {attribution && (
            <p className="mb-1 text-[12px] text-[var(--oc-ink-secondary)]">{attribution}</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--oc-ink-tertiary)]">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 tabular-nums">
              {v.committee && <span>{v.committee}</span>}
              {v.committee && v.motion_action && <span aria-hidden="true">·</span>}
              {v.motion_action && <span>{v.motion_action}</span>}
              {(v.committee || v.motion_action) && v.result && <span aria-hidden="true">·</span>}
              {v.result && <span>{formatTally(v.result)}</span>}
            </div>

            <div className="flex flex-wrap items-center gap-3.5">
              <button
                type="button"
                onClick={onOpenInLibrary}
                className="focus-ring inline-flex items-center gap-0.5 rounded font-medium text-[var(--oc-accent)] hover:underline"
              >
                <span>Open in Library →</span>
              </button>
              {url && (
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="focus-ring inline-flex items-center gap-0.5 rounded font-medium text-[var(--oc-accent)] hover:underline"
                >
                  <span>Full staff report on TMMIS</span>
                  <ArrowUpRight className="size-3.5" />
                </a>
              )}
            </div>
          </div>

          <SubMotionBreakdown agendaItem={v.agenda_item} voterName={voterName} />
        </div>
      )}
    </li>
  );
}

export function PatternsView({
  data,
  selectedTopicRaw,
  onOpenLibrary,
  onOpenLobbyingInLibrary,
  onOpenVoteInLibrary,
  onSelectTopicInLibrary,
}: PatternsViewProps) {
  const { baseline, insights, alignment, contested_votes, pre_vote_lobbying, topic_profile, quarterly_trend } =
    data;

  const [hoveredPeer, setHoveredPeer] = useState<AlignmentPeer | null>(null);
  const [contestedFilter, setContestedFilter] = useState<ContestedFilter>('all');
  const [expandedAgendaItems, setExpandedAgendaItems] = useState<Set<string>>(new Set());
  const [showAllContested, setShowAllContested] = useState(false);
  const [showAllLobbyEvents, setShowAllLobbyEvents] = useState(false);
  const [hoveredQuarterIdx, setHoveredQuarterIdx] = useState<number | null>(null);

  useEffect(() => {
    setContestedFilter('all');
    setExpandedAgendaItems(new Set());
    setShowAllContested(false);
    setShowAllLobbyEvents(false);
    setHoveredPeer(null);
    setHoveredQuarterIdx(null);
  }, [data.query.fsa, data.query.topic, data.query.years]);

  const selectedTopicsSet = useMemo(
    () => new Set(parseTopics(selectedTopicRaw)),
    [selectedTopicRaw]
  );

  // Filter predicates for Section C
  const matchesContestedFilter = (v: ContestedVoteItem, f: ContestedFilter): boolean => {
    if (f === 'all') return true;
    const tagsLower = (v.tags || []).map((t) => t.toLowerCase());
    if (f === 'topics') {
      const hasTopicOverlap = (v.topics || []).some((t) =>
        selectedTopicsSet.has(t.trim().toLowerCase())
      );
      return hasTopicOverlap || tagsLower.some((t) => t.includes('topic'));
    }
    if (f === 'mayor') {
      if (tagsLower.some((t) => t.includes('mayor'))) return true;
      const cCat = classifyVote(v.councillor_vote);
      const mCat = classifyVote(v.mayor_vote);
      return (cCat === 'yes' || cCat === 'no') && (mCat === 'yes' || mCat === 'no') && cCat !== mCat;
    }
    if (f === 'minority') {
      return tagsLower.some((t) => t.includes('lone') || t.includes('minority') || t.includes('dissent'));
    }
    if (f === 'close') {
      return tagsLower.some((t) => t.includes('close') || t.includes('margin')) || v.margin <= 5;
    }
    return true;
  };

  const contestedCounts = useMemo(
    () => ({
      all: contested_votes.length,
      topics: contested_votes.filter((v) => matchesContestedFilter(v, 'topics')).length,
      mayor: contested_votes.filter((v) => matchesContestedFilter(v, 'mayor')).length,
      minority: contested_votes.filter((v) => matchesContestedFilter(v, 'minority')).length,
      close: contested_votes.filter((v) => matchesContestedFilter(v, 'close')).length,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [contested_votes, selectedTopicsSet]
  );

  const filteredContestedVotes = useMemo(
    () => contested_votes.filter((v) => matchesContestedFilter(v, contestedFilter)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [contested_votes, contestedFilter, selectedTopicsSet]
  );

  const visibleContestedVotes = showAllContested
    ? filteredContestedVotes
    : filteredContestedVotes.slice(0, 10);

  const toggleContestedExpand = (agendaItem: string) => {
    setExpandedAgendaItems((prev) => {
      const next = new Set(prev);
      if (next.has(agendaItem)) next.delete(agendaItem);
      else next.add(agendaItem);
      return next;
    });
  };

  const inspectContestedAgendaItem = (agendaItem: string, fallbackTopic?: string | null) => {
    const idx = contested_votes.findIndex(
      (v) => v.agenda_item.toLowerCase() === agendaItem.toLowerCase()
    );
    if (idx >= 0) {
      setContestedFilter('all');
      if (idx >= 10) setShowAllContested(true);
      const exactKey = contested_votes[idx].agenda_item;
      setExpandedAgendaItems((prev) => new Set(prev).add(exactKey));
      window.requestAnimationFrame(() => {
        const rowEl =
          document.getElementById(`contested-item-${exactKey}`) ||
          document.getElementById('contested-votes-ledger');
        rowEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
      return;
    }
    onOpenVoteInLibrary(agendaItem, fallbackTopic);
  };

  const handleInsightAction = (insight: PatternInsight) => {
    const label = (insight.action_label || '').toLowerCase();
    if ((insight.kind === 'deviation' || label.startsWith('explore ')) && insight.evidence_topic) {
      onSelectTopicInLibrary(insight.evidence_topic);
      return;
    }
    if (label.includes('library')) {
      if (insight.evidence_agenda_item) {
        onOpenVoteInLibrary(insight.evidence_agenda_item, insight.evidence_topic);
      } else if (insight.evidence_topic) {
        onSelectTopicInLibrary(insight.evidence_topic);
      } else if (insight.kind === 'lobbying') {
        onOpenLobbyingInLibrary();
      } else {
        onOpenLibrary();
      }
      return;
    }
    if (insight.evidence_agenda_item) {
      inspectContestedAgendaItem(insight.evidence_agenda_item, insight.evidence_topic);
      return;
    }
    if (insight.kind === 'lobbying') {
      document.getElementById('pre-vote-lobbying')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    if (insight.kind === 'alignment' || insight.kind === 'bloc') {
      document.getElementById('alignment-spectrum')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    if (insight.kind === 'attendance') {
      document.getElementById('quarterly-trend')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    onOpenLibrary();
  };

  // 1:1 CSS-pixel responsive Alignment SVG geometry (1 SVG unit = 1 CSS px on mobile & desktop)
  const [specWrapRef, specWidth] = useMeasuredWidth(880);
  const isCompactSpec = specWidth < 500;
  const specHeight = isCompactSpec ? 154 : 132;
  const specTrackY = isCompactSpec ? 80 : 74;
  const specPadL = isCompactSpec ? 18 : 32;
  const specPadR = isCompactSpec ? 22 : 32;
  const specPlotW = Math.max(180, specWidth - specPadL - specPadR);
  const specNodes = useMemo(
    () =>
      layoutSpectrumPeers(
        alignment.spectrum || [],
        specPadL,
        specPlotW,
        specTrackY,
        isCompactSpec ? 10.5 : 12.5,
        isCompactSpec
      ),
    [alignment.spectrum, specPadL, specPlotW, specTrackY, isCompactSpec]
  );
  const mayorNode = useMemo(() => specNodes.find((n) => n.peer.is_mayor) || null, [specNodes]);
  const avgMayorX =
    specPadL + (clamp(baseline.council_avg_mayor_alignment_pct || 0, 0, 100) / 100) * specPlotW;

  // Topic profile sorted with reliable n>=5 sample sizes first, then |deviation_pts| desc (matching Insight 3)
  const sortedTopics = useMemo(() => {
    const tier = (n: number) => (n >= 5 ? 0 : n > 0 ? 1 : 2);
    return [...(topic_profile || [])]
      .filter((t) => t.council_contested_count > 0 || t.seat_contested_count > 0)
      .sort((a, b) => {
        const ta = tier(a.seat_contested_count);
        const tb = tier(b.seat_contested_count);
        if (ta !== tb) return ta - tb;
        const diff = Math.abs(b.deviation_pts) - Math.abs(a.deviation_pts);
        if (Math.abs(diff) > 1e-6) return diff;
        return b.seat_contested_count - a.seat_contested_count;
      });
  }, [topic_profile]);

  const firstLowSampleTopicIdx = useMemo(() => {
    const hasReliable = sortedTopics.some((t) => t.seat_contested_count >= 5);
    if (!hasReliable) return -1;
    return sortedTopics.findIndex((t) => t.seat_contested_count < 5);
  }, [sortedTopics]);

  // 1:1 CSS-pixel responsive Quarterly Trend SVG geometry
  const [qWrapRef, qWidth] = useMeasuredWidth(880);
  const isCompactQ = qWidth < 560;
  const qPoints = useMemo(
    () => (quarterly_trend || []).filter((pt) => pt.contested_votes > 0),
    [quarterly_trend]
  );
  const qPadL = isCompactQ ? 36 : 42;
  const qPadR = isCompactQ ? 22 : 26;
  const qPadT = 28;
  const qPadB = 34;
  const qPlotW = Math.max(180, qWidth - qPadL - qPadR);
  const qPlotH = 206 - qPadT - qPadB;

  const qX = (idx: number) =>
    qPoints.length <= 1 ? qPadL + qPlotW / 2 : qPadL + (idx / (qPoints.length - 1)) * qPlotW;
  const qY = (pctVal: number) => qPadT + ((100 - clamp(pctVal, 0, 100)) / 100) * qPlotH;

  const transitionMarkers = useMemo(() => {
    const markers: Array<{ x: number; label: string }> = [];
    for (let i = 0; i < qPoints.length; i += 1) {
      const names = qPoints[i].councillor_names || [];
      if (names.length >= 2) {
        markers.push({
          x: qX(i),
          label: `${lastName(names[0])} → ${lastName(names[names.length - 1])}`,
        });
      } else if (i > 0) {
        const prevNames = qPoints[i - 1].councillor_names || [];
        if (
          prevNames.length > 0 &&
          names.length > 0 &&
          prevNames[prevNames.length - 1] !== names[0]
        ) {
          markers.push({
            x: (qX(i - 1) + qX(i)) / 2,
            label: `${lastName(prevNames[prevNames.length - 1])} → ${lastName(names[0])}`,
          });
        }
      }
    }
    return markers;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qPoints, qPlotW, qPadL]);

  const activeQuarter: QuarterlyTrendPoint | null =
    hoveredQuarterIdx !== null && qPoints[hoveredQuarterIdx]
      ? qPoints[hoveredQuarterIdx]
      : qPoints.length > 0
        ? qPoints[qPoints.length - 1]
        : null;

  const visibleLobbyEvents = showAllLobbyEvents
    ? pre_vote_lobbying.events
    : (pre_vote_lobbying.events || []).slice(0, 8);

  return (
    <div aria-label="Voting patterns and statistical insights">
      {/* === A. DENOMINATOR CONTEXT STRIP & TOP 4 LEAD INSIGHT HOOKS === */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-[var(--oc-border)] py-3.5 text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
        <p>
          <span className="font-mono font-medium text-[var(--oc-ink)]">
            {formatNumber(baseline.contested_motions_city)}
          </span>{' '}
          contested votes out of{' '}
          <span className="font-mono font-medium text-[var(--oc-ink)]">
            {formatNumber(baseline.total_motions_city)}
          </span>{' '}
          total ({data.query.years === 1 ? '1-year' : `${data.query.years}-year`} window) ·{' '}
          <span className="font-mono text-[var(--oc-ink)]">
            {Math.round(baseline.unanimous_rate_pct)}%
          </span>{' '}
          of Council votes were unanimous (excluded from alignment math)
        </p>

        <p className="text-[12px] text-[var(--oc-ink-tertiary)]">
          Seat cast{' '}
          <span className="font-mono text-[var(--oc-ink-secondary)]">
            {formatNumber(baseline.seat_contested_votes)}
          </span>{' '}
          contested votes ·{' '}
          <span className="font-mono text-[var(--oc-ink-secondary)]">
            {Math.round(baseline.attendance_pct)}%
          </span>{' '}
          attendance
        </p>
      </div>

      {insights.length > 0 && (
        <section
          aria-label="Key voting insights"
          className="grid grid-cols-1 divide-y divide-[var(--oc-border)] border-b border-[var(--oc-border)] md:grid-cols-2 md:divide-y-0"
        >
          {insights.slice(0, 4).map((ins, idx) => {
            const isRightCol = idx % 2 === 1;
            const isTopRow = idx < 2 && insights.slice(0, 4).length > 2;
            return (
              <article
                key={ins.id || idx}
                className={`flex flex-col justify-between py-6 ${
                  isTopRow ? 'md:border-b md:border-[var(--oc-border)]' : ''
                } ${
                  isRightCol
                    ? 'md:border-l md:border-[var(--oc-border)] md:pl-8'
                    : 'md:pr-8'
                }`}
              >
                <div>
                  <div className="font-mono text-[30px] font-semibold leading-none text-[var(--oc-ink)] tabular-nums sm:text-[34px]">
                    {ins.metric}
                  </div>
                  <h2 className="mt-2.5 text-[14.5px] font-semibold leading-snug text-[var(--oc-ink)] text-balance">
                    {ins.headline}
                  </h2>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
                    {ins.detail}
                  </p>
                </div>

                <div className="mt-3.5">
                  <button
                    type="button"
                    onClick={() => handleInsightAction(ins)}
                    className="focus-ring inline-flex items-center gap-1 rounded text-[12.5px] font-medium text-[var(--oc-accent)] hover:underline"
                  >
                    <span>{ins.action_label || 'Inspect evidence'}</span>
                    <span aria-hidden="true">→</span>
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* === B. CONTESTED-VOTE ALIGNMENT SPECTRUM (PURE SVG DOT-PLOT + ALLIES/OPPONENTS) === */}
      <section
        id="alignment-spectrum"
        aria-labelledby="alignment-heading"
        className="scroll-mt-24 border-b border-[var(--oc-border)] py-8 lg:scroll-mt-14"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2
              id="alignment-heading"
              className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
            >
              Contested-Vote Alignment Spectrum
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--oc-ink-secondary)]">
              Agreement rate with Ward {data.councillor.ward_number} across non-unanimous votes
              where both members voted Yes or No
            </p>
          </div>

          {/* Live Hover / Mayor Readout */}
          <div className="text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
            {hoveredPeer ? (
              <span>
                <strong className="font-semibold text-[var(--oc-ink)]">
                  {hoveredPeer.is_mayor
                    ? `Mayor ${hoveredPeer.name}`
                    : `${hoveredPeer.name} (Ward ${hoveredPeer.ward_number})`}
                </strong>
                {' · '}
                <span className="font-mono font-semibold text-[var(--oc-ink)]">
                  {Math.round(hoveredPeer.agreement_pct)}%
                </span>{' '}
                agreement (
                <span className="font-mono">
                  {hoveredPeer.agree}/{hoveredPeer.shared}
                </span>{' '}
                shared votes)
              </span>
            ) : (
              <span>
                Mayor {baseline.mayor_name}:{' '}
                <span className="font-mono font-semibold text-[var(--oc-ink)]">
                  {Math.round(baseline.mayor_alignment_pct)}%
                </span>{' '}
                (<span className="font-mono">{baseline.mayor_alignment_shared}</span> shared) ·
                Council avg{' '}
                <span className="font-mono">
                  {Math.round(baseline.council_avg_mayor_alignment_pct)}%
                </span>{' '}
                · Rank{' '}
                <span className="font-mono">
                  {baseline.mayor_alignment_rank}/{baseline.mayor_alignment_total_wards}
                </span>
              </span>
            )}
          </div>
        </div>

        {/* Pure SVG Horizontal Alignment Dot-Plot (1:1 CSS pixel viewBox) */}
        {specNodes.length > 0 && (
          <div ref={specWrapRef} className="mt-4 w-full">
            <svg
              viewBox={`0 0 ${specWidth} ${specHeight}`}
              role="img"
              aria-label={`Horizontal dot-plot of contested vote agreement with Ward ${data.councillor.ward_number}`}
              className="h-auto w-full select-none overflow-visible"
            >
              {/* Axis Track */}
              <line
                x1={specPadL}
                y1={specTrackY}
                x2={specWidth - specPadR}
                y2={specTrackY}
                stroke="var(--oc-border-strong)"
                strokeWidth="1"
              />

              {/* 0% - 100% Grid Ticks */}
              {[0, 25, 50, 75, 100].map((tick) => {
                const tx = specPadL + (tick / 100) * specPlotW;
                return (
                  <g key={tick}>
                    <line
                      x1={tx}
                      y1={specTrackY - 10}
                      x2={tx}
                      y2={specTrackY + 10}
                      stroke="var(--oc-border)"
                      strokeWidth="1"
                    />
                    <text
                      x={tx}
                      y={specHeight - 12}
                      textAnchor={
                        isCompactSpec && tick === 0
                          ? 'start'
                          : isCompactSpec && tick === 100
                            ? 'end'
                            : 'middle'
                      }
                      fill="var(--oc-ink-tertiary)"
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '11px',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {tick}%
                    </text>
                  </g>
                );
              })}

              {/* Council Avg Mayor-Alignment Reference */}
              {baseline.council_avg_mayor_alignment_pct > 0 && (
                <g>
                  <line
                    x1={avgMayorX}
                    y1={specTrackY - 32}
                    x2={avgMayorX}
                    y2={specTrackY + 26}
                    stroke="var(--oc-ink-tertiary)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                </g>
              )}

              {/* Mayor Callout Leader Line + Clamped Label */}
              {mayorNode && (
                <g>
                  <line
                    x1={mayorNode.x}
                    y1={24}
                    x2={mayorNode.x}
                    y2={mayorNode.y - 8}
                    stroke="var(--oc-accent)"
                    strokeWidth="1"
                    strokeOpacity="0.65"
                  />
                  <text
                    x={clamp(mayorNode.x, specPadL + 52, specWidth - specPadR - 52)}
                    y={18}
                    textAnchor="middle"
                    fill="var(--oc-accent)"
                    style={{
                      fontFamily: 'var(--font-sans)',
                      fontSize: '11.5px',
                      fontWeight: 600,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    Mayor {lastName(mayorNode.peer.name)} ·{' '}
                    {Math.round(mayorNode.peer.agreement_pct)}%
                  </text>
                </g>
              )}

              {/* Ward Peers (Non-Mayor first, Mayor & Hovered on top) */}
              {specNodes
                .filter((n) => !n.peer.is_mayor)
                .map((node) => {
                  const isHovered =
                    hoveredPeer?.name === node.peer.name &&
                    hoveredPeer?.ward_number === node.peer.ward_number;
                  return (
                    <circle
                      key={node.key}
                      cx={node.x}
                      cy={node.y}
                      r={isHovered ? 7 : 5}
                      fill={isHovered ? 'var(--oc-ink)' : 'var(--oc-ink-tertiary)'}
                      fillOpacity={isHovered ? 1 : 0.68}
                      stroke="var(--oc-bg)"
                      strokeWidth={isHovered ? 2 : 1.5}
                      className="cursor-pointer transition-opacity"
                      onMouseEnter={() => setHoveredPeer(node.peer)}
                      onMouseLeave={() => setHoveredPeer(null)}
                      onClick={() => setHoveredPeer(node.peer)}
                    >
                      <title>
                        {`Ward ${node.peer.ward_number} · ${node.peer.name}: ${Math.round(node.peer.agreement_pct)}% (${node.peer.agree}/${node.peer.shared})`}
                      </title>
                    </circle>
                  );
                })}

              {mayorNode && (
                <circle
                  cx={mayorNode.x}
                  cy={mayorNode.y}
                  r={hoveredPeer?.is_mayor ? 8 : 6.5}
                  fill="var(--oc-accent)"
                  stroke="var(--oc-bg)"
                  strokeWidth="2"
                  className="cursor-pointer"
                  onMouseEnter={() => setHoveredPeer(mayorNode.peer)}
                  onMouseLeave={() => setHoveredPeer(null)}
                  onClick={() => setHoveredPeer(mayorNode.peer)}
                >
                  <title>
                    {`Mayor ${mayorNode.peer.name}: ${Math.round(mayorNode.peer.agreement_pct)}% (${mayorNode.peer.agree}/${mayorNode.peer.shared})`}
                  </title>
                </circle>
              )}
            </svg>
          </div>
        )}

        {/* 2-Column Most Aligned & Least Aligned Hairline Lists */}
        <div className="mt-5 grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-10">
          <PeerAlignmentList
            title="Most aligned on contested votes"
            peers={alignment.allies || []}
            barTone="strong"
            onHoverPeer={setHoveredPeer}
          />
          <div className="md:border-l md:border-[var(--oc-border)] md:pl-8">
            <PeerAlignmentList
              title="Least aligned on contested votes"
              peers={alignment.opponents || []}
              barTone="muted"
              onHoverPeer={setHoveredPeer}
            />
          </div>
        </div>
      </section>

      {/* === C. WHERE YOUR SEAT BROKE RANKS & CLOSE VOTES === */}
      <section
        id="contested-votes-ledger"
        aria-labelledby="contested-heading"
        className="scroll-mt-24 border-b border-[var(--oc-border)] py-8 lg:scroll-mt-14"
      >
        <div>
          <h2
            id="contested-heading"
            className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
          >
            Where Ward {data.councillor.ward_number} Broke Ranks &amp; Close Votes
          </h2>
          <p className="mt-0.5 text-[12.5px] text-[var(--oc-ink-secondary)]">
            Non-unanimous roll calls prioritized by minority dissents, splits with the Mayor, and
            narrow margins. Click any item to inspect the full councillor roll call.
          </p>
        </div>

        {/* Clean Single-Line Text Filter Chips */}
        <div className="mt-3 flex flex-wrap items-center gap-1 border-y border-[var(--oc-border)] py-2.5 text-[12.5px] tabular-nums">
          {(
            [
              { id: 'all', label: 'All contested', count: contestedCounts.all },
              { id: 'topics', label: 'Selected topics', count: contestedCounts.topics },
              { id: 'mayor', label: 'Broke from Mayor', count: contestedCounts.mayor },
              { id: 'minority', label: 'Lone / minority', count: contestedCounts.minority },
              { id: 'close', label: 'Close margin', count: contestedCounts.close },
            ] as const
          ).map((chip) => {
            const active = contestedFilter === chip.id;
            return (
              <button
                key={chip.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setContestedFilter(chip.id);
                  setShowAllContested(false);
                }}
                className={`focus-ring rounded px-2 py-1 transition-colors ${
                  active
                    ? 'bg-[var(--oc-bg-muted)] font-medium text-[var(--oc-ink)]'
                    : 'text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]'
                }`}
              >
                <span>{chip.label}</span>
                <span className="ml-1 font-mono text-[11.5px] text-[var(--oc-ink-tertiary)]">
                  ({formatNumber(chip.count)})
                </span>
              </button>
            );
          })}
        </div>

        {visibleContestedVotes.length === 0 ? (
          <div className="py-8 text-[13px] text-[var(--oc-ink-tertiary)]">
            No contested votes matched this filter.{' '}
            {contestedFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setContestedFilter('all')}
                className="font-medium text-[var(--oc-accent)] hover:underline"
              >
                Show all contested votes
              </button>
            )}
          </div>
        ) : (
          <>
            <ul className="divide-y divide-[var(--oc-border)]">
              {visibleContestedVotes.map((v, idx) => (
                <ContestedVoteRow
                  key={`${v.agenda_item}-${v.meeting_date}-${idx}`}
                  vote={v}
                  seatCouncillorName={data.councillor.name}
                  forceExpanded={expandedAgendaItems.has(v.agenda_item)}
                  onToggle={() => toggleContestedExpand(v.agenda_item)}
                  onOpenInLibrary={() =>
                    onOpenVoteInLibrary(v.agenda_item, v.topics?.[0] || null)
                  }
                />
              ))}
            </ul>

            {filteredContestedVotes.length > 10 && (
              <div className="pt-3">
                <button
                  type="button"
                  onClick={() => setShowAllContested((v) => !v)}
                  className="focus-ring rounded text-[12.5px] font-medium text-[var(--oc-ink-secondary)] tabular-nums hover:text-[var(--oc-ink)] hover:underline"
                >
                  {showAllContested
                    ? 'Show top 10 contested votes'
                    : `Show all ${formatNumber(filteredContestedVotes.length)} matching contested votes`}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* === D. 30-DAY PRE-VOTE LOBBYING WINDOW === */}
      <section
        id="pre-vote-lobbying"
        aria-labelledby="pre-vote-lobbying-heading"
        className="scroll-mt-24 border-b border-[var(--oc-border)] py-8 lg:scroll-mt-14"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2
              id="pre-vote-lobbying-heading"
              className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
            >
              {pre_vote_lobbying.window_days || 30}-Day Pre-Vote Lobbying Window
            </h2>
            <p className="mt-0.5 text-[12px] text-[var(--oc-ink-tertiary)]">
              {pre_vote_lobbying.note ||
                'Timing correlation from public Lobbyist Registry filings, not proof of influence.'}
            </p>
          </div>

          <p className="text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
            <span className="font-mono font-medium text-[var(--oc-ink)]">
              {formatNumber(pre_vote_lobbying.total_filings_in_window)}
            </span>{' '}
            {pre_vote_lobbying.total_filings_in_window === 1 ? 'filing' : 'filings'} across{' '}
            <span className="font-mono font-medium text-[var(--oc-ink)]">
              {formatNumber(pre_vote_lobbying.unique_clients)}
            </span>{' '}
            {pre_vote_lobbying.unique_clients === 1 ? 'client' : 'clients'}
          </p>
        </div>

        {!pre_vote_lobbying.events || pre_vote_lobbying.events.length === 0 ? (
          <p className="pt-5 text-[13px] text-[var(--oc-ink-tertiary)]">
            No Lobbyist Registry communications were recorded within{' '}
            {pre_vote_lobbying.window_days || 30} days preceding contested votes in this window.
          </p>
        ) : (
          <div className="mt-5 grid grid-cols-1 gap-8 lg:grid-cols-[330px_minmax(0,1fr)] lg:gap-10">
            {/* Repeat Clients Before Votes */}
            <div>
              <h3 className="border-b border-[var(--oc-border)] pb-2 text-[12px] font-medium text-[var(--oc-ink-tertiary)]">
                Repeat clients before contested votes
              </h3>
              <ul className="divide-y divide-[var(--oc-border)]">
                {(pre_vote_lobbying.repeat_clients || []).slice(0, 6).map((rc, idx) => {
                  const url = safeHttpUrl(rc.url);
                  const cleanLobbyist = humanizePersonName(rc.lobbyist_name);
                  return (
                    <li key={`${rc.client}-${idx}`} className="py-2.5 text-[12.5px]">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 flex-1 truncate font-medium text-[var(--oc-ink)]">
                          {cleanText(rc.client) || 'Client unlisted'}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-[var(--oc-ink-tertiary)] tabular-nums">
                          {rc.sample_registration && <span>{rc.sample_registration}</span>}
                          {url && (
                            <a
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Lobbyist Registry ${rc.sample_registration}`}
                              className="focus-ring inline-flex items-center text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]"
                            >
                              <ArrowUpRight className="size-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                      {cleanLobbyist && (
                        <p className="mt-0.5 truncate text-[11.5px] text-[var(--oc-ink-secondary)]">
                          {cleanLobbyist}
                        </p>
                      )}
                      <p className="mt-0.5 text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
                        <span className="font-mono text-[var(--oc-ink-secondary)]">
                          {formatNumber(rc.filings_count)}
                        </span>{' '}
                        {rc.filings_count === 1 ? 'filing' : 'filings'} before{' '}
                        <span className="font-mono text-[var(--oc-ink-secondary)]">
                          {formatNumber(rc.contested_votes_touched)}
                        </span>{' '}
                        {rc.contested_votes_touched === 1 ? 'vote' : 'votes'}
                        {rc.sample_agenda_item && (
                          <>
                            {' · '}
                            <span>
                              sample{' '}
                              <span className="font-mono">
                                {rc.sample_days_before === 0
                                  ? '0d'
                                  : `-${rc.sample_days_before}d`}
                              </span>{' '}
                              ({rc.sample_agenda_item})
                            </span>
                          </>
                        )}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </div>

            {/* Chronological Pre-Vote Event Rows */}
            <div className="min-w-0 lg:border-l lg:border-[var(--oc-border)] lg:pl-8">
              <h3 className="border-b border-[var(--oc-border)] pb-2 text-[12px] font-medium text-[var(--oc-ink-tertiary)]">
                Pre-vote communication log
              </h3>
              <ul className="divide-y divide-[var(--oc-border)]">
                {visibleLobbyEvents.map((ev, idx) => {
                  const url = safeHttpUrl(ev.url);
                  const cleanLobbyist = humanizePersonName(ev.lobbyist_name);
                  const motionHeadline = splitMotionTitle(ev.motion_title).headline;
                  return (
                    <li
                      key={`${ev.registration_number}-${ev.agenda_item}-${idx}`}
                      className="flex items-start gap-3 py-2.5 text-[12.5px]"
                    >
                      <div className="w-12 shrink-0 pt-0.5 font-mono text-[12px] font-medium text-[var(--oc-ink)] tabular-nums">
                        {ev.days_before === 0 ? '0d' : `-${ev.days_before}d`}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                          <span className="font-medium text-[var(--oc-ink)]">
                            {cleanText(ev.client) || 'Client unlisted'}
                          </span>
                          {cleanLobbyist && (
                            <span className="text-[12px] text-[var(--oc-ink-secondary)]">
                              ({cleanLobbyist})
                            </span>
                          )}
                          <span className="text-[var(--oc-ink-tertiary)]" aria-hidden="true">
                            →
                          </span>
                          <button
                            type="button"
                            onClick={() => inspectContestedAgendaItem(ev.agenda_item)}
                            className="focus-ring rounded font-mono text-[12px] font-medium text-[var(--oc-accent)] hover:underline"
                          >
                            {ev.agenda_item}
                          </button>
                        </div>

                        <p className="mt-0.5 line-clamp-1 text-[12px] text-[var(--oc-ink-secondary)]">
                          {motionHeadline || cleanText(ev.subject_matter)}
                        </p>

                        <p className="mt-0.5 text-[11px] text-[var(--oc-ink-tertiary)] tabular-nums">
                          <span className="font-mono">{ev.registration_number}</span>
                          {ev.communication_date && ` · Filed ${formatDate(ev.communication_date)}`}
                          {ev.vote_date && ` · Vote ${formatDate(ev.vote_date)}`}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2 pt-0.5 text-[12px]">
                        <VoteStatus vote={ev.councillor_vote} />
                        {url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Lobbyist Registry ${ev.registration_number}`}
                            className="focus-ring inline-flex items-center text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]"
                          >
                            <ArrowUpRight className="size-3.5" />
                          </a>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>

              {pre_vote_lobbying.events.length > 8 && (
                <div className="pt-3">
                  <button
                    type="button"
                    onClick={() => setShowAllLobbyEvents((v) => !v)}
                    className="focus-ring rounded text-[12px] font-medium text-[var(--oc-ink-secondary)] tabular-nums hover:text-[var(--oc-ink)] hover:underline"
                  >
                    {showAllLobbyEvents
                      ? 'Show top 8 pre-vote communications'
                      : `Show all ${formatNumber(pre_vote_lobbying.events.length)} pre-vote communications`}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* === E. 15-TOPIC VOTING DEVIATION (PURE SVG DIVERGING DUMBBELL CHART) === */}
      {sortedTopics.length > 0 && (
        <section
          id="topic-deviation"
          aria-labelledby="topic-deviation-heading"
          className="scroll-mt-24 border-b border-[var(--oc-border)] py-8 lg:scroll-mt-14"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2
                id="topic-deviation-heading"
                className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
              >
                Issue Voting Deviation vs. Council Average
              </h2>
              <p className="mt-0.5 text-[12.5px] text-[var(--oc-ink-secondary)]">
                Seat “Yes” rate compared with the 25-ward average on contested votes, ordered by
                largest divergence. Select any issue to open its Library brief.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-[var(--oc-ink-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-[var(--oc-accent)]" />
                <span>Ward {data.councillor.ward_number} Yes %</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-3 w-[2px] bg-[var(--oc-ink-tertiary)]" />
                <span>Council average</span>
              </span>
            </div>
          </div>

          <div className="mt-4 divide-y divide-[var(--oc-border)] border-t border-[var(--oc-border)]">
            {sortedTopics.map((row, idx) => {
              const isSelectedTopic = selectedTopicsSet.has(row.topic.toLowerCase());
              const seatPct = clamp(row.seat_yes_pct, 0, 100);
              const avgPct = clamp(row.council_yes_pct, 0, 100);
              const minPct = Math.min(seatPct, avgPct);
              const spanPct = Math.abs(seatPct - avgPct);
              const roundedDelta = Math.round(row.deviation_pts);
              const signedDelta =
                roundedDelta > 0 ? `+${roundedDelta} pts` : `${roundedDelta} pts`;

              return (
                <Fragment key={row.topic}>
                  {idx === firstLowSampleTopicIdx && (
                    <div
                      role="presentation"
                      className="-mx-2 flex items-baseline justify-between bg-[var(--oc-bg-subtle)] px-2 py-1.5 text-[11px] font-medium text-[var(--oc-ink-tertiary)]"
                    >
                      <span>Low sample (&lt;5 contested votes)</span>
                      <span className="font-mono text-[10.5px]">Small-n variance</span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => onSelectTopicInLibrary(row.topic)}
                    className="focus-ring -mx-2 grid w-[calc(100%+1rem)] grid-cols-[152px_minmax(0,1fr)_62px] items-center gap-2.5 px-2 py-2.5 text-left transition-colors hover:bg-[var(--oc-bg-subtle)] sm:grid-cols-[200px_minmax(0,1fr)_168px] sm:gap-5"
                  >
                    {/* Col 1: Topic Name + Sample Size (always visible on mobile & desktop) */}
                    <div className="flex min-w-0 items-baseline gap-1.5">
                      {isSelectedTopic && (
                        <span
                          aria-hidden="true"
                          className="size-1.5 shrink-0 rounded-full bg-[var(--oc-accent)]"
                        />
                      )}
                      <span className="truncate text-[13px] font-medium text-[var(--oc-ink)]">
                        {formatTopicDisplay(row.topic)}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--oc-ink-tertiary)] tabular-nums">
                        ({row.seat_contested_count})
                      </span>
                    </div>

                    {/* Col 2: True CSS-Pixel Dumbbell Track (0% -> 100%, never shrinks dots on mobile) */}
                    <div aria-hidden="true" className="relative h-5 w-full">
                      <span className="absolute inset-x-1 top-1/2 h-px -translate-y-1/2 bg-[var(--oc-border)]" />
                      <span className="absolute left-1/2 top-1/2 h-2 w-px -translate-x-1/2 -translate-y-1/2 bg-[var(--oc-border-strong)]" />
                      {row.seat_contested_count > 0 && (
                        <div className="absolute inset-x-1 inset-y-0">
                          <span
                            className="absolute top-1/2 h-[2px] -translate-y-1/2 bg-[var(--oc-accent)] opacity-55"
                            style={{ left: `${minPct}%`, width: `${spanPct}%` }}
                          />
                          <span
                            className="absolute top-1/2 h-3 w-[2px] -translate-x-1/2 -translate-y-1/2 bg-[var(--oc-ink-tertiary)]"
                            style={{ left: `${avgPct}%` }}
                          />
                          <span
                            className="absolute top-1/2 size-[9px] -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-[var(--oc-bg)] bg-[var(--oc-accent)]"
                            style={{ left: `${seatPct}%` }}
                          />
                        </div>
                      )}
                    </div>

                    {/* Col 3: Signed Deviation + Seat vs Council % */}
                    <div className="text-right font-mono text-[12px] tabular-nums">
                      {row.seat_contested_count > 0 ? (
                        <>
                          <span className="font-semibold text-[var(--oc-ink)]">{signedDelta}</span>
                          <span className="ml-2 hidden text-[11px] text-[var(--oc-ink-tertiary)] sm:inline">
                            {Math.round(row.seat_yes_pct)}% vs {Math.round(row.council_yes_pct)}%
                          </span>
                        </>
                      ) : (
                        <span className="text-[11px] text-[var(--oc-ink-tertiary)]">0 votes</span>
                      )}
                    </div>
                  </button>
                </Fragment>
              );
            })}
          </div>
        </section>
      )}

      {/* === F. QUARTERLY ALIGNMENT & ATTENDANCE TREND (PURE SVG DUAL-LINE CHART) === */}
      {qPoints.length > 0 && (
        <section
          id="quarterly-trend"
          aria-labelledby="quarterly-trend-heading"
          className="scroll-mt-24 pt-8 lg:scroll-mt-14"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2
                id="quarterly-trend-heading"
                className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
              >
                Quarterly Mayor Alignment &amp; Attendance
              </h2>
              {activeQuarter && (
                <p className="mt-0.5 text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {activeQuarter.quarter}
                  </span>
                  {activeQuarter.councillor_names?.length > 0 && (
                    <span> · {activeQuarter.councillor_names.join(', ')}</span>
                  )}
                  {' · '}
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {Math.round(activeQuarter.mayor_alignment_pct)}%
                  </span>{' '}
                  Mayor alignment ·{' '}
                  <span className="font-mono font-medium text-[var(--oc-ink)]">
                    {Math.round(activeQuarter.attendance_pct)}%
                  </span>{' '}
                  attendance (
                  <span className="font-mono">{activeQuarter.contested_votes}</span> contested)
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[11.5px] text-[var(--oc-ink-secondary)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-[2px] w-3.5 bg-[var(--oc-accent)]" />
                <span>Mayor alignment %</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0 w-3.5 border-t-2 border-dashed border-[var(--oc-ink-tertiary)]" />
                <span>Attendance %</span>
              </span>
            </div>
          </div>

          <div ref={qWrapRef} className="mt-4 w-full">
            <svg
              viewBox={`0 0 ${qWidth} 206`}
              role="img"
              aria-label="Quarterly trend of Mayor alignment and roll-call attendance"
              className="h-auto w-full select-none overflow-visible"
            >
              {/* Horizontal Gridlines & Y-Axis Labels */}
              {[0, 50, 100].map((yTick) => {
                const py = qY(yTick);
                return (
                  <g key={yTick}>
                    <line
                      x1={qPadL}
                      y1={py}
                      x2={qWidth - qPadR}
                      y2={py}
                      stroke="var(--oc-border)"
                      strokeWidth="1"
                    />
                    <text
                      x={qPadL - 6}
                      y={py + 3.5}
                      textAnchor="end"
                      fill="var(--oc-ink-tertiary)"
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '10.5px',
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {yTick}%
                    </text>
                  </g>
                );
              })}

              {/* Seat Transition Vertical Markers (e.g., Moise -> Stikuts) */}
              {transitionMarkers.map((tm, idx) => (
                <g key={`${tm.label}-${idx}`}>
                  <line
                    x1={tm.x}
                    y1={qPadT - 6}
                    x2={tm.x}
                    y2={qPadT + qPlotH}
                    stroke="var(--oc-border-strong)"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={clamp(tm.x, qPadL + 48, qWidth - qPadR - 48)}
                    y={15}
                    textAnchor="middle"
                    fill="var(--oc-ink-secondary)"
                    style={{ fontFamily: 'var(--font-sans)', fontSize: '11px', fontWeight: 500 }}
                  >
                    {tm.label}
                  </text>
                </g>
              ))}

              {/* Attendance % Dashed Polyline */}
              {qPoints.length > 1 && (
                <polyline
                  fill="none"
                  stroke="var(--oc-ink-tertiary)"
                  strokeWidth="1.5"
                  strokeDasharray="4 3"
                  points={qPoints
                    .map((pt, i) => `${qX(i)},${qY(pt.attendance_pct)}`)
                    .join(' ')}
                />
              )}

              {/* Mayor Alignment % Solid Accent Segments (connect consecutive quarters with contested_votes > 0) */}
              {qPoints.map((pt, i) => {
                if (i === 0) return null;
                const prev = qPoints[i - 1];
                if (prev.contested_votes === 0 || pt.contested_votes === 0) return null;
                return (
                  <line
                    key={`seg-${pt.quarter}`}
                    x1={qX(i - 1)}
                    y1={qY(prev.mayor_alignment_pct)}
                    x2={qX(i)}
                    y2={qY(pt.mayor_alignment_pct)}
                    stroke="var(--oc-accent)"
                    strokeWidth="2"
                  />
                );
              })}

              {/* Data Points + Quarter X-Axis Labels + Hover Hit Targets */}
              {qPoints.map((pt, i) => {
                const cx = qX(i);
                const isActive = hoveredQuarterIdx === i;
                const colWidth = qPoints.length > 1 ? qPlotW / (qPoints.length - 1) : qPlotW;
                return (
                  <g key={pt.quarter}>
                    {isActive && (
                      <line
                        x1={cx}
                        y1={qPadT}
                        x2={cx}
                        y2={qPadT + qPlotH}
                        stroke="var(--oc-border-strong)"
                        strokeWidth="1"
                      />
                    )}
                    <circle
                      cx={cx}
                      cy={qY(pt.attendance_pct)}
                      r={isActive ? 4 : 3}
                      fill="var(--oc-bg)"
                      stroke="var(--oc-ink-tertiary)"
                      strokeWidth="1.5"
                    />
                    {pt.contested_votes > 0 && (
                      <circle
                        cx={cx}
                        cy={qY(pt.mayor_alignment_pct)}
                        r={isActive ? 5.5 : 4}
                        fill="var(--oc-accent)"
                        stroke="var(--oc-bg)"
                        strokeWidth="1.5"
                      />
                    )}
                    <text
                      x={cx}
                      y={206 - 10}
                      textAnchor="middle"
                      fill={isActive ? 'var(--oc-ink)' : 'var(--oc-ink-tertiary)'}
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: '10.5px',
                        fontWeight: isActive ? 600 : 400,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {formatQuarterAxisLabel(pt.quarter, i, isCompactQ)}
                    </text>
                    <rect
                      x={cx - colWidth / 2}
                      y={qPadT - 10}
                      width={colWidth}
                      height={qPlotH + 32}
                      fill="transparent"
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredQuarterIdx(i)}
                      onMouseLeave={() => setHoveredQuarterIdx(null)}
                      onClick={() => setHoveredQuarterIdx(i)}
                    />
                  </g>
                );
              })}
            </svg>
          </div>
        </section>
      )}
    </div>
  );
}
