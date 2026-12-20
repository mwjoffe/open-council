import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type {
  CouncillorInfo,
  LookupStats,
  MotionRecord,
  PatternsBaseline,
  WorkspaceView,
} from '../types';
import {
  formatMonthYear,
  formatNumber,
  formatYearOnly,
  safeHttpUrl,
} from '../utils/format';
import { VoteDot } from './VoteDot';

interface SeatHeaderProps {
  councillor: {
    name: string;
    ward_number: number;
    ward_name: string;
    email: string | null;
    phone: string | null;
    website: string | null;
    source_url?: string | null;
  } & Partial<CouncillorInfo>;
  fsa: string;
  neighborhood: string;
  activeView: WorkspaceView;
  onViewChange: (view: WorkspaceView) => void;
  stats?: LookupStats | null;
  motions?: MotionRecord[];
  patternsBaseline?: PatternsBaseline | null;
}

interface VoterSpan {
  name: string;
  count: number;
  first: string | null;
  last: string | null;
}

function computeVoterSpans(motions: MotionRecord[]): VoterSpan[] {
  const map = new Map<string, VoterSpan>();
  for (const m of motions) {
    const name = (m.councillor_name || '').trim();
    if (!name) continue;
    const span = map.get(name) || { name, count: 0, first: null, last: null };
    span.count += 1;
    if (m.date) {
      if (!span.first || m.date < span.first) span.first = m.date;
      if (!span.last || m.date > span.last) span.last = m.date;
    }
    map.set(name, span);
  }
  return Array.from(map.values()).sort((a, b) => (a.last || '').localeCompare(b.last || ''));
}

export function SeatHeader({
  councillor,
  fsa,
  neighborhood,
  activeView,
  onViewChange,
  stats,
  motions = [],
  patternsBaseline,
}: SeatHeaderProps) {
  const [showSplit, setShowSplit] = useState(false);

  const totalRecorded = stats ? stats.yes_votes + stats.no_votes + stats.absent_votes : 0;
  const attendancePct =
    stats && totalRecorded > 0
      ? Math.round(((stats.yes_votes + stats.no_votes) / totalRecorded) * 100)
      : null;
  const pct = (n: number) => (totalRecorded > 0 ? (n / totalRecorded) * 100 : 0);

  const officialLink = safeHttpUrl(councillor.website) || safeHttpUrl(councillor.source_url);

  const spans: VoterSpan[] =
    patternsBaseline && Array.isArray(patternsBaseline.term_councillors) && patternsBaseline.term_councillors.length > 0
      ? patternsBaseline.term_councillors.map((tc) => ({
          name: tc.name,
          count: tc.votes,
          first: tc.first_date,
          last: tc.last_date,
        }))
      : computeVoterSpans(motions);

  const currentKey = councillor.name.trim().toLowerCase();
  const predecessors = spans.filter((s) => s.name.toLowerCase() !== currentKey);
  const currentSpan = spans.find((s) => s.name.toLowerCase() === currentKey);

  const predecessorYearRange = (() => {
    if (predecessors.length === 0) return '';
    const years = predecessors
      .flatMap((p) => [formatYearOnly(p.first), formatYearOnly(p.last)])
      .filter(Boolean)
      .sort();
    if (years.length === 0) return '';
    const minY = years[0];
    const maxY = years[years.length - 1];
    return minY === maxY ? minY : `${minY}–${maxY}`;
  })();

  const predecessorNames = predecessors.map((p) => p.name).join(', ');
  const usingFullWindowSpans = Boolean(
    patternsBaseline && patternsBaseline.term_councillors?.length
  );

  return (
    <section aria-label="Ward councillor and workspace mode">
      {/* Quiet Eyebrow */}
      <p className="text-[12.5px] leading-relaxed text-[var(--oc-ink-tertiary)]">
        <span className="tabular-nums">Ward {councillor.ward_number}</span>
        <span> · </span>
        <span>{councillor.ward_name}</span>
        <span> · </span>
        <span className="font-mono text-[var(--oc-ink-secondary)]">{fsa}</span>
        {neighborhood && <span> ({neighborhood})</span>}
      </p>

      {/* Councillor Name + Subtle Inline Metadata Links */}
      <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5">
        <h1 className="text-[24px] font-semibold leading-tight text-[var(--oc-ink)] text-balance">
          {councillor.name}
        </h1>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[var(--oc-ink-secondary)]">
          {councillor.email && (
            <a
              href={`mailto:${councillor.email}`}
              title={councillor.email}
              className="focus-ring rounded transition-colors hover:text-[var(--oc-ink)] hover:underline"
            >
              Email
            </a>
          )}
          {councillor.email && councillor.phone && (
            <span className="text-[var(--oc-border-strong)]" aria-hidden="true">
              ·
            </span>
          )}
          {councillor.phone && (
            <a
              href={`tel:${councillor.phone}`}
              className="focus-ring rounded font-mono text-[12.5px] tabular-nums transition-colors hover:text-[var(--oc-ink)] hover:underline"
            >
              {councillor.phone}
            </a>
          )}
          {(councillor.email || councillor.phone) && officialLink && (
            <span className="text-[var(--oc-border-strong)]" aria-hidden="true">
              ·
            </span>
          )}
          {officialLink && (
            <a
              href={officialLink}
              target="_blank"
              rel="noopener noreferrer"
              className="focus-ring inline-flex items-center gap-0.5 rounded transition-colors hover:text-[var(--oc-ink)] hover:underline"
            >
              <span>Profile</span>
              <ArrowUpRight className="size-3.5 text-[var(--oc-ink-tertiary)]" />
            </a>
          )}
        </div>
      </div>

      {/* Calm Single-Line Predecessor Note (No Warning Pill) */}
      {predecessors.length > 0 && (
        <div className="mt-1.5 text-[12.5px] text-[var(--oc-ink-tertiary)]">
          <span>
            Includes {predecessorYearRange ? `${predecessorYearRange} ` : ''}votes cast by former{' '}
            {predecessors.length === 1 ? 'councillor' : 'councillors'} {predecessorNames}
          </span>{' '}
          <button
            type="button"
            onClick={() => setShowSplit((v) => !v)}
            aria-expanded={showSplit}
            className="focus-ring ml-1 rounded text-[var(--oc-ink-secondary)] underline decoration-[var(--oc-border-strong)] underline-offset-2 transition-colors hover:text-[var(--oc-ink)]"
          >
            {showSplit ? 'Hide split' : 'Split'}
          </button>
          {showSplit && (
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--oc-ink-tertiary)] tabular-nums">
              {usingFullWindowSpans
                ? 'Seat roll-call breakdown in window: '
                : `Across the ${formatNumber(motions.length)} top-ranked roll-calls below: `}
              {predecessors.map((p, i) => {
                const a = formatMonthYear(p.first);
                const b = formatMonthYear(p.last);
                const range = a && b && a !== b ? `${a} – ${b}` : a || b;
                return (
                  <span key={p.name}>
                    {i > 0 && ', '}
                    <span className="font-mono text-[var(--oc-ink-secondary)]">
                      {formatNumber(p.count)}
                    </span>{' '}
                    by {p.name}
                    {range ? ` (${range})` : ''}
                  </span>
                );
              })}
              {currentSpan ? (
                <>
                  , and{' '}
                  <span className="font-mono text-[var(--oc-ink-secondary)]">
                    {formatNumber(currentSpan.count)}
                  </span>{' '}
                  by {councillor.name}
                </>
              ) : (
                <>; 0 yet by {councillor.name}</>
              )}
              .
            </p>
          )}
        </div>
      )}

      {/* Top-Level Patterns | Visuals | Library Mode Switch Bar */}
      <div className="mt-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-[var(--oc-border)]">
        <div role="tablist" aria-label="Workspace view" className="flex items-center gap-6">
          <button
            id="mode-tab-patterns"
            type="button"
            role="tab"
            aria-selected={activeView === 'patterns'}
            onClick={() => onViewChange('patterns')}
            className={`focus-ring -mb-px border-b-2 pb-2.5 text-[14px] transition-colors ${
              activeView === 'patterns'
                ? 'border-[var(--oc-ink)] font-semibold text-[var(--oc-ink)]'
                : 'border-transparent text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)]'
            }`}
          >
            Patterns
          </button>

          <button
            id="mode-tab-visuals"
            type="button"
            role="tab"
            aria-selected={activeView === 'visuals'}
            onClick={() => onViewChange('visuals')}
            className={`focus-ring -mb-px border-b-2 pb-2.5 text-[14px] transition-colors ${
              activeView === 'visuals'
                ? 'border-[var(--oc-ink)] font-semibold text-[var(--oc-ink)]'
                : 'border-transparent text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)]'
            }`}
          >
            Visuals
          </button>

          <button
            id="mode-tab-library"
            type="button"
            role="tab"
            aria-selected={activeView === 'library'}
            onClick={() => onViewChange('library')}
            className={`focus-ring -mb-px border-b-2 pb-2.5 text-[14px] transition-colors ${
              activeView === 'library'
                ? 'border-[var(--oc-ink)] font-semibold text-[var(--oc-ink)]'
                : 'border-transparent text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)]'
            }`}
          >
            <span>Library</span>
            {stats && (
              <span className="ml-1.5 font-mono text-[12px] font-normal text-[var(--oc-ink-tertiary)] tabular-nums">
                {formatNumber(stats.total_motions_matched)}
              </span>
            )}
          </button>
        </div>

        <p className="hidden pb-2 text-[12px] text-[var(--oc-ink-tertiary)] sm:block">
          {activeView === 'patterns'
            ? 'Contested voting patterns, alignment & pre-vote lobbying'
            : activeView === 'visuals'
              ? 'Geographic choropleth, 2D MDS landscape & 26×26 coalition matrix'
              : 'Issue brief, lobbyist links & full roll-call ledger'}
        </p>
      </div>

      {/* Library Topic Tally Strip + Minimal 2px Segmented Bar */}
      {activeView === 'library' && stats && (
        <div className="border-b border-[var(--oc-border)] py-4">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[13px] tabular-nums">
            <span className="whitespace-nowrap">
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {formatNumber(stats.total_motions_matched)}
              </span>{' '}
              <span className="text-[var(--oc-ink-secondary)]">
                {stats.total_motions_matched === 1 ? 'vote' : 'votes'}
              </span>
            </span>

            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <VoteDot vote="yes" />
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {formatNumber(stats.yes_votes)}
              </span>
              <span className="text-[var(--oc-ink-secondary)]">Yes</span>
            </span>

            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <VoteDot vote="no" />
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {formatNumber(stats.no_votes)}
              </span>
              <span className="text-[var(--oc-ink-secondary)]">No</span>
            </span>

            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <VoteDot vote="absent" />
              <span className="font-mono font-medium text-[var(--oc-ink)]">
                {formatNumber(stats.absent_votes)}
              </span>
              <span className="text-[var(--oc-ink-secondary)]">Absent</span>
            </span>

            {attendancePct !== null && (
              <span className="whitespace-nowrap text-[var(--oc-ink-secondary)]">
                <span className="font-mono font-medium text-[var(--oc-ink)]">
                  {attendancePct}%
                </span>{' '}
                attendance
              </span>
            )}
          </div>

          {totalRecorded > 0 && (
            <div
              className="mt-2.5 flex h-[2px] w-full gap-[2px] overflow-hidden bg-[var(--oc-bg-muted)]"
              role="img"
              aria-label={`${stats.yes_votes} yes, ${stats.no_votes} no, ${stats.absent_votes} absent`}
            >
              {stats.yes_votes > 0 && (
                <div
                  className="h-full bg-[var(--oc-dot-yes)]"
                  style={{ width: `${pct(stats.yes_votes)}%` }}
                />
              )}
              {stats.no_votes > 0 && (
                <div
                  className="h-full bg-[var(--oc-dot-no)]"
                  style={{ width: `${pct(stats.no_votes)}%` }}
                />
              )}
              {stats.absent_votes > 0 && (
                <div
                  className="h-full bg-[var(--oc-dot-absent)]"
                  style={{ width: `${pct(stats.absent_votes)}%` }}
                />
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
