import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { CitationItem, SummaryBlock } from '../types';
import {
  cleanText,
  formatDate,
  formatTally,
  formatTopicsLabel,
  humanizeAddress,
  humanizeCitationTitle,
  safeHttpUrl,
  voteLabel,
} from '../utils/format';
import { VoteDot } from './VoteDot';

interface BriefSectionProps {
  summary: SummaryBlock;
  topic: string;
  fsa: string;
  radiusKm: number;
  onCopyBrief: () => Promise<boolean>;
  onDownloadMarkdown: () => Promise<boolean>;
  devAppIdForCitation: (c: CitationItem) => number | null;
  onLocateApp: (appId: number) => void;
}

type ActionStatus = 'idle' | 'done' | 'error';

// Captures preceding word/token, one or more [n] markers, and adjacent closing punctuation
// so footnote triggers never orphan punctuation or detach across line wraps.
const CITATION_TOKEN_RE = /(\S+\s+)?((?:\[\d+\]\s*)*\[\d+\])([.,;:!?…)"”’]+)?/g;

function polishProseTallies(text: string): string {
  return text.replace(/\((\d+)-(\d+)\)/g, '($1–$2)');
}

export function BriefSection({
  summary,
  topic,
  fsa,
  radiusKm,
  onCopyBrief,
  onDownloadMarkdown,
  devAppIdForCitation,
  onLocateApp,
}: BriefSectionProps) {
  const [activeId, setActiveId] = useState<number | null>(null);
  const [hoverId, setHoverId] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [copyStatus, setCopyStatus] = useState<ActionStatus>('idle');
  const [mdStatus, setMdStatus] = useState<ActionStatus>('idle');
  const rowRefs = useRef<Record<number, HTMLLIElement | null>>({});

  useEffect(() => {
    setActiveId(null);
    setExpandedId(null);
  }, [summary.text]);

  const citations = summary.citations || [];

  const citationsById = useMemo(() => {
    const map = new Map<number, CitationItem>();
    for (const c of citations) map.set(c.id, c);
    return map;
  }, [citations]);

  const sentences = useMemo(() => {
    if (Array.isArray(summary.sentences) && summary.sentences.length > 0) {
      return summary.sentences;
    }
    return summary.text ? [summary.text] : [];
  }, [summary.sentences, summary.text]);

  const handleCitationTrigger = (id: number) => {
    setActiveId(id);
    setExpandedId((curr) => (curr === id ? null : id));
    const citation = citationsById.get(id);
    if (citation && citation.kind === 'development') {
      const appId = devAppIdForCitation(citation);
      if (appId !== null) {
        onLocateApp(appId);
      }
    }
    window.requestAnimationFrame(() => {
      rowRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  };

  const runBriefAction = async (
    fn: () => Promise<boolean>,
    setter: (s: ActionStatus) => void
  ) => {
    try {
      const ok = await fn();
      setter(ok ? 'done' : 'error');
    } catch {
      setter('error');
    }
    window.setTimeout(() => setter('idle'), 2000);
  };

  const renderTrigger = (id: number, key: string) => {
    const c = citationsById.get(id);
    if (!c) {
      return (
        <sup key={key} className="font-mono text-[11px] text-[var(--oc-ink-tertiary)] tabular-nums">
          [{id}]
        </sup>
      );
    }
    const isLit = activeId === id || hoverId === id;
    return (
      <button
        key={key}
        type="button"
        onClick={() => handleCitationTrigger(id)}
        onMouseEnter={() => setHoverId(id)}
        onMouseLeave={() => setHoverId(null)}
        onFocus={() => setHoverId(id)}
        onBlur={() => setHoverId(null)}
        aria-label={`Footnote ${id}: ${c.label}`}
        className={`focus-ring relative -top-[0.34em] ml-[1.5px] inline-flex items-center rounded-[3px] px-[2px] py-px font-mono text-[11px] font-semibold leading-none tabular-nums transition-colors ${
          isLit
            ? 'bg-[var(--oc-accent)] text-white'
            : 'text-[var(--oc-accent)] hover:bg-[var(--oc-accent-subtle)]'
        }`}
      >
        [{id}]
      </button>
    );
  };

  const renderSentence = (rawSentence: string, sIdx: number): ReactNode[] => {
    const sentence = polishProseTallies(rawSentence);
    const nodes: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    CITATION_TOKEN_RE.lastIndex = 0;

    while ((m = CITATION_TOKEN_RE.exec(sentence)) !== null) {
      if (m.index > last) {
        nodes.push(sentence.slice(last, m.index));
      }
      const [, word = '', rawMarkers, punct = ''] = m;
      const ids = Array.from(rawMarkers.matchAll(/\[(\d+)\]/g)).map((x) => Number(x[1]));
      const trimmedWord = word.replace(/\s+$/, '');
      nodes.push(
        <span key={`${sIdx}-${m.index}`} className="whitespace-nowrap">
          {trimmedWord}
          {ids.map((id, i) => renderTrigger(id, `${sIdx}-${m!.index}-${i}`))}
          {punct}
        </span>
      );
      last = CITATION_TOKEN_RE.lastIndex;
    }

    if (last < sentence.length) {
      nodes.push(sentence.slice(last));
    }
    return nodes;
  };

  return (
    <section aria-labelledby="brief-heading">
      {/* Clean Editorial Header Row */}
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2
          id="brief-heading"
          className="text-[15.5px] font-semibold text-[var(--oc-ink)] text-balance"
        >
          <span>{formatTopicsLabel(topic)}</span>
          <span> within </span>
          <span className="tabular-nums">{radiusKm} km</span>
          <span> of </span>
          <span className="font-mono">{fsa}</span>
        </h2>

        <div className="flex items-center gap-3.5 text-[12.5px]">
          <button
            type="button"
            onClick={() => runBriefAction(onCopyBrief, setCopyStatus)}
            aria-live="polite"
            className="focus-ring rounded font-medium text-[var(--oc-ink-secondary)] transition-colors hover:text-[var(--oc-ink)]"
          >
            {copyStatus === 'done' ? 'Copied' : 'Copy'}
          </button>
          <span className="text-[var(--oc-border-strong)]" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={() => runBriefAction(onDownloadMarkdown, setMdStatus)}
            aria-live="polite"
            className="focus-ring rounded font-medium text-[var(--oc-ink-secondary)] transition-colors hover:text-[var(--oc-ink)]"
          >
            {mdStatus === 'done' ? 'Saved' : 'Markdown'}
          </button>
        </div>
      </div>

      {/* The 3 Editorial Sentences — Margin-numbered Geist Mono numerals, zero boxes */}
      <ol className="mt-5 space-y-3.5">
        {sentences.map((sentence, idx) => {
          const hasHoveredRef = hoverId !== null && sentence.includes(`[${hoverId}]`);
          return (
            <li
              key={idx}
              className="grid grid-cols-[1.15rem_minmax(0,1fr)] items-baseline gap-x-3"
            >
              <span
                aria-hidden="true"
                className={`font-mono text-[12px] tabular-nums transition-colors ${
                  hasHoveredRef
                    ? 'font-semibold text-[var(--oc-accent)]'
                    : 'text-[var(--oc-ink-tertiary)]'
                }`}
              >
                {idx + 1}
              </span>
              <p className="max-w-[64ch] text-[16px] leading-[1.72] text-[var(--oc-ink)] text-pretty sm:text-[16.5px]">
                {renderSentence(sentence, idx)}
              </p>
            </li>
          );
        })}
      </ol>

      {/* Clean Hairline Footnote List (Zero Rounded Cards, Zero Brag Banners) */}
      {citations.length > 0 && (
        <ol
          aria-label="Cited municipal records"
          className="mt-6 divide-y divide-[var(--oc-border)] border-t border-[var(--oc-border)]"
        >
          {citations.map((c) => {
            const isLit = activeId === c.id || hoverId === c.id;
            const isExpanded = expandedId === c.id;
            const url = safeHttpUrl(c.url);
            const devAppId = c.kind === 'development' ? devAppIdForCitation(c) : null;
            const displayLabel =
              c.kind === 'development' ? humanizeAddress(c.label) : cleanText(c.label);
            const displayTitle = humanizeCitationTitle(c.kind, c.label, c.title);
            const formattedTally = formatTally(c.tally);

            return (
              <li
                key={c.id}
                ref={(el) => {
                  rowRefs.current[c.id] = el;
                }}
                onMouseEnter={() => setHoverId(c.id)}
                onMouseLeave={() => setHoverId(null)}
                className={`transition-colors ${
                  isLit ? 'bg-[var(--oc-accent-subtle)]' : 'hover:bg-[var(--oc-bg-subtle)]'
                }`}
              >
                <div className="flex items-center gap-2.5 py-2.5 px-1.5 text-[13px]">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveId(c.id);
                      setExpandedId((curr) => (curr === c.id ? null : c.id));
                      if (devAppId !== null) onLocateApp(devAppId);
                    }}
                    aria-expanded={isExpanded}
                    className="focus-ring flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className={`w-4 shrink-0 font-mono text-[11.5px] tabular-nums ${
                        isLit
                          ? 'font-semibold text-[var(--oc-accent)]'
                          : 'text-[var(--oc-ink-tertiary)]'
                      }`}
                    >
                      {c.id}
                    </span>

                    <span className="shrink-0 font-mono text-[12px] text-[var(--oc-ink-secondary)] tabular-nums">
                      {displayLabel}
                    </span>

                    <span className="shrink-0 text-[var(--oc-border-strong)]" aria-hidden="true">
                      ·
                    </span>

                    <span className="min-w-0 flex-1 truncate text-[var(--oc-ink)]">
                      {displayTitle}
                    </span>
                  </button>

                  {/* Right-Aligned Outcome / Action */}
                  <div className="ml-2 flex shrink-0 items-center gap-2 text-[12px] tabular-nums">
                    {c.kind === 'vote' && (
                      <>
                        <span className="inline-flex items-center gap-1.5">
                          <VoteDot vote={c.vote} />
                          <span className="font-medium text-[var(--oc-ink)]">
                            {voteLabel(c.vote)}
                          </span>
                          {formattedTally && (
                            <span className="hidden font-mono text-[var(--oc-ink-tertiary)] sm:inline">
                              ({formattedTally})
                            </span>
                          )}
                        </span>
                        {url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Official TMMIS record ${displayLabel}`}
                            title="Open official TMMIS record"
                            className="focus-ring inline-flex items-center rounded text-[var(--oc-ink-tertiary)] transition-colors hover:text-[var(--oc-ink)]"
                          >
                            <ArrowUpRight className="size-3.5" />
                          </a>
                        )}
                      </>
                    )}

                    {c.kind === 'lobbyist' && (
                      <>
                        {url ? (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="focus-ring inline-flex items-center gap-0.5 rounded text-[var(--oc-ink-secondary)] transition-colors hover:text-[var(--oc-ink)]"
                          >
                            <span>Lobbyist filing</span>
                            <ArrowUpRight className="size-3.5 text-[var(--oc-ink-tertiary)]" />
                          </a>
                        ) : (
                          <span className="text-[var(--oc-ink-tertiary)]">Lobbyist filing</span>
                        )}
                      </>
                    )}

                    {c.kind === 'development' && (
                      <>
                        {formattedTally && (
                          <span className="font-mono text-[var(--oc-ink-secondary)]">
                            {formattedTally}
                          </span>
                        )}
                        {devAppId !== null && (
                          <>
                            {formattedTally && (
                              <span
                                className="text-[var(--oc-border-strong)]"
                                aria-hidden="true"
                              >
                                ·
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => onLocateApp(devAppId)}
                              className="focus-ring rounded font-medium text-[var(--oc-accent)] hover:underline"
                            >
                              Locate
                            </button>
                          </>
                        )}
                        {url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Official planning filing for ${displayLabel}`}
                            title="Open official City planning filing"
                            className="focus-ring inline-flex items-center rounded text-[var(--oc-ink-tertiary)] transition-colors hover:text-[var(--oc-ink)]"
                          >
                            <ArrowUpRight className="size-3.5" />
                          </a>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {isExpanded && (
                  <div className="border-t border-[var(--oc-border)] bg-[var(--oc-bg-subtle)] px-7 py-2.5 text-[12px] leading-relaxed text-[var(--oc-ink-secondary)]">
                    <p className="font-medium text-[var(--oc-ink)]">{cleanText(c.title)}</p>
                    {c.snippet && cleanText(c.snippet) !== cleanText(c.title) && (
                      <p className="mt-1 text-[var(--oc-ink-secondary)] text-pretty">
                        {cleanText(c.snippet)}
                      </p>
                    )}
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--oc-ink-tertiary)]">
                      <span className="tabular-nums">
                        {c.date ? formatDate(c.date) : null}
                        {c.date && formattedTally ? ' · ' : null}
                        {formattedTally
                          ? c.kind === 'vote'
                            ? `Tally ${formattedTally}`
                            : formattedTally
                          : null}
                      </span>
                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="focus-ring inline-flex items-center gap-0.5 font-medium text-[var(--oc-accent)] hover:underline"
                        >
                          <span>Official record</span>
                          <ArrowUpRight className="size-3" />
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
