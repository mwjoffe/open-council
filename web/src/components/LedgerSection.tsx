import { useEffect, useMemo, useState } from 'react';
import type { GeoJsonObject } from 'geojson';
import { ArrowUpRight, ChevronDown, Search } from 'lucide-react';
import type {
  Coordinates,
  DatasetProvenance,
  DevelopmentApplication,
  LobbyistEntry,
  LobbyistLinkCompact,
  LookupStats,
  MotionRecord,
} from '../types';
import type { ThemeMode } from './TopNav';
import {
  appTypeLabel,
  classifyVote,
  cleanText,
  formatDate,
  formatDistance,
  formatNumber,
  formatTally,
  formatTopicsProse,
  humanizeAddress,
  humanizePersonName,
  safeHttpUrl,
  splitMotionTitle,
} from '../utils/format';
import { SpatialMap, isPlanningTopic } from './SpatialMap';
import { VoteStatus } from './VoteDot';

export type LedgerTab = 'votes' | 'lobbying' | 'proposals' | 'map' | 'sources';

interface LedgerSectionProps {
  activeTab: LedgerTab;
  onTabChange: (tab: LedgerTab) => void;
  motions: MotionRecord[];
  lobbyists: LobbyistEntry[];
  devApps: DevelopmentApplication[];
  datasets: DatasetProvenance[];
  stats: LookupStats;
  topic: string;
  fsa: string;
  neighborhood: string;
  center: Coordinates;
  wardLabel: string;
  wardGeojson?: GeoJsonObject | null;
  radiusKm: number;
  years: number;
  councillorName: string;
  focusedAppId: number | null;
  focusedMotionId: number | null;
  onFocusApp: (id: number | null) => void;
  onFocusMotion: (id: number | null) => void;
  onLocateApp: (id: number) => void;
  onLocateMotion: (id: number) => void;
  theme: ThemeMode;
  focusAgendaItem?: string | null;
  onClearFocusAgendaItem?: () => void;
}

function groupLobbyistLinks(links: LobbyistLinkCompact[]) {
  const groups = new Map<string, { key: string; first: LobbyistLinkCompact; names: string[] }>();
  links.forEach((l, i) => {
    const key = l.registration_number || `link-${l.id ?? i}`;
    const g = groups.get(key) || { key, first: l, names: [] };
    const cleanName = humanizePersonName(l.lobbyist_name);
    if (cleanName && !g.names.includes(cleanName)) {
      g.names.push(cleanName);
    }
    groups.set(key, g);
  });
  return Array.from(groups.values());
}

function FilterInput({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
}) {
  return (
    <div className="relative w-full sm:w-56">
      <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--oc-ink-tertiary)]" />
      <input
        type="search"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Filter…"
        className="focus-ring h-7 w-full rounded border border-[var(--oc-border)] bg-transparent pl-7 pr-2 text-[12.5px] text-[var(--oc-ink)] placeholder:text-[var(--oc-ink-tertiary)] focus:border-[var(--oc-border-strong)]"
      />
    </div>
  );
}

interface RollCallSubMotion {
  meeting_date: string;
  committee: string;
  action: string;
  description: string;
  result: string;
  yes: string[];
  no: string[];
  absent: string[];
}

export function SubMotionBreakdown({
  agendaItem,
  voterName,
}: {
  agendaItem: string;
  voterName: string;
}) {
  const [subMotions, setSubMotions] = useState<RollCallSubMotion[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`/api/votes/${encodeURIComponent(agendaItem)}/roll-call`)
      .then((res) => {
        if (!res.ok) throw new Error('Roll-call breakdown unavailable');
        return res.json();
      })
      .then((data) => {
        if (active) setSubMotions(Array.isArray(data?.sub_motions) ? data.sub_motions : []);
      })
      .catch(() => {
        if (active) setError('Could not load councillor roll call.');
      });
    return () => {
      active = false;
    };
  }, [agendaItem]);

  if (error) {
    return <p className="mt-2 text-[11.5px] text-[var(--oc-ink-tertiary)]">{error}</p>;
  }
  if (subMotions === null) {
    return (
      <p className="mt-2 text-[11.5px] text-[var(--oc-ink-tertiary)]">
        Loading sub-motions &amp; roll call…
      </p>
    );
  }
  if (subMotions.length === 0) return null;

  const voterLower = voterName.toLowerCase();
  const renderNames = (names: string[]) => (
    <span>
      {names.map((name, i) => {
        const isCurrent = voterLower && name.toLowerCase().startsWith(voterLower);
        return (
          <span key={`${name}-${i}`}>
            {i > 0 && ', '}
            <span className={isCurrent ? 'font-semibold text-[var(--oc-ink)]' : ''}>{name}</span>
          </span>
        );
      })}
    </span>
  );

  return (
    <div className="mt-3 divide-y divide-[var(--oc-border)] border-t border-[var(--oc-border)] pt-2">
      <div className="pb-1.5 text-[11px] font-medium text-[var(--oc-ink-tertiary)]">
        Sub-motions &amp; councillor roll call ({subMotions.length}{' '}
        {subMotions.length === 1 ? 'vote' : 'votes'})
      </div>
      {subMotions.map((sm, idx) => (
        <div key={`${sm.committee}-${sm.meeting_date}-${idx}`} className="py-2 text-[12px]">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="min-w-0 font-medium text-[var(--oc-ink)]">
              <span>{sm.action}</span>
              {sm.description && (
                <span className="font-normal text-[var(--oc-ink-secondary)]">
                  {' '}
                  — {sm.description}
                </span>
              )}
            </div>
            <span className="shrink-0 font-mono text-[11px] text-[var(--oc-ink-secondary)] tabular-nums">
              {sm.committee} · {formatDate(sm.meeting_date)}
              {sm.result ? ` · ${formatTally(sm.result)}` : ''}
            </span>
          </div>
          <div className="mt-1 space-y-0.5 text-[11.5px] leading-relaxed text-[var(--oc-ink-tertiary)]">
            {sm.no.length > 0 && (
              <div className="flex items-start gap-1.5">
                <span
                  aria-hidden="true"
                  className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--oc-dot-no)]"
                />
                <span>
                  <span className="font-medium text-[var(--oc-ink-secondary)]">
                    No ({sm.no.length}):
                  </span>{' '}
                  {renderNames(sm.no)}
                </span>
              </div>
            )}
            {sm.yes.length > 0 && (
              <div className="flex items-start gap-1.5">
                <span
                  aria-hidden="true"
                  className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--oc-dot-yes)]"
                />
                <span>
                  <span className="font-medium text-[var(--oc-ink-secondary)]">
                    Yes ({sm.yes.length}):
                  </span>{' '}
                  {renderNames(sm.yes)}
                </span>
              </div>
            )}
            {sm.absent.length > 0 && (
              <div className="flex items-start gap-1.5">
                <span
                  aria-hidden="true"
                  className="mt-1.5 size-1.5 shrink-0 rounded-full border border-[var(--oc-dot-absent)]"
                />
                <span>
                  <span className="font-medium text-[var(--oc-ink-secondary)]">
                    Absent ({sm.absent.length}):
                  </span>{' '}
                  {renderNames(sm.absent)}
                </span>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function VoteLedgerRow({
  motion: m,
  currentCouncillor,
  onLocateMotion,
  defaultExpanded = false,
}: {
  motion: MotionRecord;
  currentCouncillor: string;
  onLocateMotion: (id: number) => void;
  defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  useEffect(() => {
    if (defaultExpanded) setExpanded(true);
  }, [defaultExpanded]);
  const url = safeHttpUrl(m.url);
  const links = Array.isArray(m.lobbyist_links) ? m.lobbyist_links : [];
  const groups = useMemo(() => groupLobbyistLinks(links), [links]);
  const { headline, attribution } = useMemo(() => splitMotionTitle(m.title), [m.title]);
  const formattedTally = formatTally(m.tally);
  const voterName = (m.councillor_name || currentCouncillor).trim();
  const hasCoordinates =
    typeof m.lat === 'number' &&
    Number.isFinite(m.lat) &&
    typeof m.lng === 'number' &&
    Number.isFinite(m.lng);
  const cleanMatchedAddress = m.matched_address ? humanizeAddress(m.matched_address) : null;
  const detailsId = `ledger-motion-${m.id}`;

  return (
    <li className="transition-colors">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-controls={detailsId}
        className="focus-ring -mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-xs px-2 py-3.5 text-left transition-colors hover:bg-[var(--oc-bg-subtle)]"
      >
        {/* Left: 6px Status Dot + Monochrome Outcome + Geist Mono Tally */}
        <div className="w-20 shrink-0 pt-0.5 sm:w-24">
          <VoteStatus vote={m.councillor_vote} className="text-[13px]" />
          {formattedTally && (
            <div className="mt-0.5 pl-3 font-mono text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
              {formattedTally}
            </div>
          )}
        </div>

        {/* Main: Clean Motion Headline + Quiet Single-Line Metadata */}
        <div className="min-w-0 flex-1">
          <p className="text-[13.5px] font-medium leading-snug text-[var(--oc-ink)] text-pretty sm:text-[14px]">
            {headline}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-[var(--oc-ink-tertiary)]">
            <span className="font-mono text-[var(--oc-ink-secondary)]">{m.agenda_item}</span>
            {m.date && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{formatDate(m.date)}</span>
              </>
            )}
            {voterName && (
              <>
                <span aria-hidden="true">·</span>
                <span>{voterName}</span>
              </>
            )}
            {cleanMatchedAddress && (
              <>
                <span aria-hidden="true">·</span>
                <span>Near {cleanMatchedAddress}</span>
              </>
            )}
            {groups.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-medium text-[var(--oc-ink-secondary)] underline decoration-[var(--oc-border-strong)] underline-offset-2 tabular-nums">
                  {groups.length} lobbyist {groups.length === 1 ? 'filing' : 'filings'}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Right: Disclosure Chevron */}
        <div className="shrink-0 pt-1 text-[var(--oc-ink-tertiary)]">
          <ChevronDown
            className={`size-3.5 transition-transform duration-150 ${
              expanded ? 'rotate-180 text-[var(--oc-ink)]' : ''
            }`}
          />
        </div>
      </button>

      {/* Smooth Inset Disclosure: Full Motion Record + Linked Lobbyist Registry Filings */}
      {expanded && (
        <div
          id={detailsId}
          className="mb-3.5 ml-0 border-l-2 border-[var(--oc-border-strong)] bg-[var(--oc-bg-subtle)] px-4 py-3 text-[12.5px] sm:ml-24"
        >
          {attribution && (
            <p className="mb-1.5 text-[12px] text-[var(--oc-ink-secondary)]">{attribution}</p>
          )}
          <SubMotionBreakdown agendaItem={m.agenda_item} voterName={voterName} />

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--oc-border)] pt-2 text-[12px] text-[var(--oc-ink-tertiary)]">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              {m.committee && <span>{m.committee}</span>}
              {m.committee && m.result && <span aria-hidden="true">·</span>}
              {m.result && <span className="tabular-nums">{formatTally(m.result)}</span>}
              {(m.committee || m.result) && m.spatial_reason && <span aria-hidden="true">·</span>}
              {m.spatial_reason && <span>{m.spatial_reason}</span>}
            </div>

            <div className="flex items-center gap-3">
              {hasCoordinates && (
                <button
                  type="button"
                  onClick={() => onLocateMotion(m.id)}
                  className="focus-ring rounded font-medium text-[var(--oc-accent)] hover:underline"
                >
                  Show on map
                </button>
              )}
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

          {groups.length > 0 && (
            <div className="mt-3 border-t border-[var(--oc-border)] pt-2.5">
              <p className="mb-1.5 text-[11.5px] font-medium text-[var(--oc-ink-tertiary)] tabular-nums">
                Linked Lobbyist Registry ({groups.length}{' '}
                {groups.length === 1 ? 'filing' : 'filings'})
              </p>
              <ul className="divide-y divide-[var(--oc-border)]">
                {groups.map((g) => {
                  const l = g.first;
                  const regUrl = safeHttpUrl(l.url);
                  return (
                    <li key={g.key} className="py-2 first:pt-1 last:pb-0">
                      <div className="flex items-baseline justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          {l.registration_number && (
                            <>
                              <span className="font-mono text-[11.5px] text-[var(--oc-ink-secondary)]">
                                {l.registration_number}
                              </span>
                              <span className="mx-1.5 text-[var(--oc-border-strong)]">·</span>
                            </>
                          )}
                          <span className="font-medium text-[var(--oc-ink)]">
                            {l.client || 'Client unlisted'}
                          </span>
                          {g.names.length > 0 && (
                            <span className="text-[var(--oc-ink-secondary)]">
                              {' '}
                              — {g.names.join(', ')}
                            </span>
                          )}
                        </div>
                        {regUrl && (
                          <a
                            href={regUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="focus-ring inline-flex shrink-0 items-center gap-0.5 text-[11.5px] font-medium text-[var(--oc-accent)] hover:underline"
                          >
                            <span>Registry</span>
                            <ArrowUpRight className="size-3" />
                          </a>
                        )}
                      </div>
                      {l.subject_matter && (
                        <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
                          {cleanText(l.subject_matter)}
                        </p>
                      )}
                      {l.match_reason && (
                        <p className="mt-0.5 text-[11px] text-[var(--oc-ink-tertiary)]">
                          {l.match_reason}
                          {l.date ? ` · ${formatDate(l.date)}` : ''}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function LedgerSection({
  activeTab,
  onTabChange,
  motions,
  lobbyists,
  devApps,
  datasets,
  stats,
  topic,
  fsa,
  neighborhood,
  center,
  wardLabel,
  wardGeojson,
  radiusKm,
  years,
  councillorName,
  focusedAppId,
  focusedMotionId,
  onFocusApp,
  onFocusMotion,
  onLocateApp,
  onLocateMotion,
  theme,
  focusAgendaItem,
  onClearFocusAgendaItem,
}: LedgerSectionProps) {
  const [voteFilter, setVoteFilter] = useState<'all' | 'yes' | 'no' | 'absent'>('all');
  const [lobbiedOnly, setLobbiedOnly] = useState(false);
  const [voteQuery, setVoteQuery] = useState('');
  const [lobbyQuery, setLobbyQuery] = useState('');
  const [proposalQuery, setProposalQuery] = useState('');
  const [showAllUnlinkedProposals, setShowAllUnlinkedProposals] = useState(false);
  const [housingLinkedOnly, setHousingLinkedOnly] = useState(false);

  useEffect(() => {
    setVoteFilter('all');
    setLobbiedOnly(false);
    setVoteQuery(focusAgendaItem || '');
    setLobbyQuery('');
    setProposalQuery('');
    setShowAllUnlinkedProposals(false);
    setHousingLinkedOnly(false);
  }, [motions, topic, fsa, focusAgendaItem]);

  const lobbiedMotionsCount = useMemo(
    () =>
      motions.filter((m) => Array.isArray(m.lobbyist_links) && m.lobbyist_links.length > 0).length,
    [motions]
  );

  const voteLinkedApps = useMemo(
    () => devApps.filter((a) => Boolean(a.is_vote_linked)),
    [devApps]
  );

  const topicRelevantApps = useMemo(
    () => devApps.filter((a) => Boolean(a.is_vote_linked || a.topic_relevant)),
    [devApps]
  );

  const planningQuery = isPlanningTopic(topic);
  const topicsProse = formatTopicsProse(topic);

  const baseProposals = useMemo(() => {
    if (showAllUnlinkedProposals) return devApps;
    if (planningQuery) {
      return housingLinkedOnly ? voteLinkedApps : topicRelevantApps;
    }
    return voteLinkedApps;
  }, [
    showAllUnlinkedProposals,
    planningQuery,
    housingLinkedOnly,
    devApps,
    voteLinkedApps,
    topicRelevantApps,
  ]);

  const filteredProposals = useMemo(() => {
    const q = proposalQuery.trim().toLowerCase();
    if (!q) return baseProposals;
    return baseProposals.filter((d) =>
      [
        humanizeAddress(d.address),
        d.address,
        d.application_type,
        appTypeLabel(d.application_type),
        d.status,
        d.description,
      ].some((f) => (f || '').toLowerCase().includes(q))
    );
  }, [baseProposals, proposalQuery]);

  const filteredMotions = useMemo(() => {
    const q = voteQuery.trim().toLowerCase();
    return motions.filter((m) => {
      if (voteFilter !== 'all' && classifyVote(m.councillor_vote) !== voteFilter) return false;
      if (lobbiedOnly && (!Array.isArray(m.lobbyist_links) || m.lobbyist_links.length === 0)) {
        return false;
      }
      if (!q) return true;
      return [
        m.agenda_item,
        m.title,
        m.committee,
        m.plain_excerpt,
        m.spatial_reason,
        m.councillor_name,
        m.matched_address,
      ].some((f) => (f || '').toLowerCase().includes(q));
    });
  }, [motions, voteFilter, lobbiedOnly, voteQuery]);

  const filteredLobbyists = useMemo(() => {
    const q = lobbyQuery.trim().toLowerCase();
    if (!q) return lobbyists;
    return lobbyists.filter((l) =>
      [l.lobbyist_name, l.client, l.subject_matter, l.registration_number, l.linked_item].some(
        (f) => (f || '').toLowerCase().includes(q)
      )
    );
  }, [lobbyists, lobbyQuery]);

  const totalMotions = Math.max(stats.total_motions_matched, motions.length);
  const totalLobby = Math.max(stats.lobbyist_links_count, lobbyists.length);
  const totalDevInRadius = Math.max(stats.dev_apps_in_radius, devApps.length);
  const voteLinkedTotal = stats.vote_linked_dev_apps ?? voteLinkedApps.length;
  const proposalsTabCount = planningQuery
    ? (stats.topic_relevant_dev_apps ?? topicRelevantApps.length)
    : voteLinkedTotal;

  const tabs: Array<{ id: LedgerTab; label: string; count?: number }> = [
    { id: 'votes', label: 'Votes', count: totalMotions },
    { id: 'lobbying', label: 'Lobbying', count: totalLobby },
    { id: 'proposals', label: 'Proposals', count: proposalsTabCount },
    { id: 'map', label: 'Map' },
    { id: 'sources', label: 'Sources', count: datasets.length },
  ];

  const onTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const next = (idx + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    onTabChange(tabs[next].id);
    document.getElementById(`ledger-tab-${tabs[next].id}`)?.focus();
  };

  return (
    <section
      id="civic-ledger"
      aria-label="Civic records ledger"
      className="scroll-mt-24 pt-7 lg:scroll-mt-14"
    >
      {/* Minimalist Bottom-Border Underline Tabs (Zero Icons, Zero Pill Bubbles) */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-[var(--oc-border)]">
        <div
          role="tablist"
          aria-label="Record categories"
          className="flex items-center gap-5 overflow-x-auto sm:gap-6"
        >
          {tabs.map((tab, idx) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`ledger-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="ledger-tabpanel"
                tabIndex={active ? 0 : -1}
                onClick={() => onTabChange(tab.id)}
                onKeyDown={(e) => onTabKeyDown(e, idx)}
                className={`focus-ring -mb-px shrink-0 border-b-2 pb-2.5 text-[13.5px] transition-colors ${
                  active
                    ? 'border-[var(--oc-ink)] font-medium text-[var(--oc-ink)]'
                    : 'border-transparent text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)]'
                }`}
              >
                <span>{tab.label}</span>
                {typeof tab.count === 'number' && (
                  <span className="ml-1.5 font-mono text-[12px] text-[var(--oc-ink-tertiary)] tabular-nums">
                    {formatNumber(tab.count)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Quiet Scope Caption When Capped */}
        {activeTab === 'votes' && motions.length < totalMotions && (
          <p className="pb-2 text-[12px] text-[var(--oc-ink-tertiary)] tabular-nums">
            Top {formatNumber(motions.length)} of {formatNumber(totalMotions)} by local relevance
          </p>
        )}
      </div>

      <div id="ledger-tabpanel" role="tabpanel" aria-labelledby={`ledger-tab-${activeTab}`}>
        {/* === VOTES TAB === */}
        {activeTab === 'votes' && (
          <div>
            <div className="flex flex-col gap-2.5 border-b border-[var(--oc-border)] py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-1 text-[12.5px]">
                {(['all', 'yes', 'no', 'absent'] as const).map((f) => {
                  const active = voteFilter === f && !lobbiedOnly;
                  const label = f.charAt(0).toUpperCase() + f.slice(1);
                  return (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        setVoteFilter(f);
                        setLobbiedOnly(false);
                      }}
                      className={`focus-ring rounded px-2 py-1 transition-colors ${
                        active
                          ? 'bg-[var(--oc-bg-muted)] font-medium text-[var(--oc-ink)]'
                          : 'text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}

                <span className="mx-1 h-3.5 w-px bg-[var(--oc-border)]" aria-hidden="true" />

                <button
                  type="button"
                  aria-pressed={lobbiedOnly}
                  onClick={() => setLobbiedOnly((v) => !v)}
                  className={`focus-ring rounded px-2 py-1 tabular-nums transition-colors ${
                    lobbiedOnly
                      ? 'bg-[var(--oc-bg-muted)] font-medium text-[var(--oc-ink)]'
                      : 'text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]'
                  }`}
                >
                  Lobbied ({formatNumber(lobbiedMotionsCount)})
                </button>
              </div>

              <FilterInput
                value={voteQuery}
                onChange={(val) => {
                  setVoteQuery(val);
                  if (!val && onClearFocusAgendaItem) onClearFocusAgendaItem();
                }}
                label="Filter roll-call votes"
              />
            </div>

            {filteredMotions.length === 0 ? (
              <div className="py-10 text-[13px] text-[var(--oc-ink-tertiary)]">
                {motions.length === 0 ? (
                  <p>
                    No roll-call votes matched “{topicsProse}” over the last {years}{' '}
                    {years === 1 ? 'year' : 'years'}.
                  </p>
                ) : (
                  <p>
                    No roll-call votes match the current filter.{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setVoteFilter('all');
                        setLobbiedOnly(false);
                        setVoteQuery('');
                        if (onClearFocusAgendaItem) onClearFocusAgendaItem();
                      }}
                      className="font-medium text-[var(--oc-accent)] hover:underline"
                    >
                      Reset filters
                    </button>
                  </p>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-[var(--oc-border)]">
                {filteredMotions.map((m) => (
                  <VoteLedgerRow
                    key={`${m.id}-${m.agenda_item}`}
                    motion={m}
                    currentCouncillor={councillorName}
                    onLocateMotion={onLocateMotion}
                    defaultExpanded={
                      Boolean(focusAgendaItem) &&
                      m.agenda_item.toLowerCase() === focusAgendaItem?.toLowerCase()
                    }
                  />
                ))}
              </ul>
            )}
          </div>
        )}

        {/* === LOBBYING TAB === */}
        {activeTab === 'lobbying' && (
          <div>
            <div className="flex flex-col gap-2 border-b border-[var(--oc-border)] py-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[12px] text-[var(--oc-ink-tertiary)] tabular-nums">
                {formatNumber(lobbyists.length)} Lobbyist Registry{' '}
                {lobbyists.length === 1 ? 'filing' : 'filings'} linked to {topicsProse} motions or{' '}
                <span className="font-mono">{fsa}</span>
              </p>
              <FilterInput
                value={lobbyQuery}
                onChange={setLobbyQuery}
                label="Filter lobbyist filings"
              />
            </div>

            {filteredLobbyists.length === 0 ? (
              <div className="py-10 text-[13px] text-[var(--oc-ink-tertiary)]">
                {lobbyists.length === 0 ? (
                  <p>No Lobbyist Registry filings matched this query window.</p>
                ) : (
                  <p>
                    No filings match “{lobbyQuery}”.{' '}
                    <button
                      type="button"
                      onClick={() => setLobbyQuery('')}
                      className="font-medium text-[var(--oc-accent)] hover:underline"
                    >
                      Clear filter
                    </button>
                  </p>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-[var(--oc-border)]">
                {filteredLobbyists.map((entry) => {
                  const url = safeHttpUrl(entry.url);
                  return (
                    <li
                      key={`${entry.id}-${entry.registration_number}`}
                      className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-start sm:gap-3"
                    >
                      <div className="w-24 shrink-0">
                        <div className="font-mono text-[12px] font-medium text-[var(--oc-ink-secondary)]">
                          {entry.registration_number || 'Registry'}
                        </div>
                        {entry.date && (
                          <div className="mt-0.5 font-mono text-[11px] text-[var(--oc-ink-tertiary)] tabular-nums">
                            {formatDate(entry.date)}
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <p className="text-[13.5px] font-medium text-[var(--oc-ink)]">
                            {entry.client || 'Client unlisted'}
                            {entry.lobbyist_name && (
                              <span className="font-normal text-[var(--oc-ink-secondary)]">
                                {' '}
                                · {humanizePersonName(entry.lobbyist_name)}
                              </span>
                            )}
                          </p>
                          {url && (
                            <a
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="focus-ring inline-flex shrink-0 items-center gap-0.5 text-[12px] font-medium text-[var(--oc-accent)] hover:underline"
                            >
                              <span>Registry</span>
                              <ArrowUpRight className="size-3.5" />
                            </a>
                          )}
                        </div>

                        {entry.subject_matter && (
                          <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
                            {cleanText(entry.subject_matter)}
                          </p>
                        )}

                        <p className="mt-1 text-[11.5px] text-[var(--oc-ink-tertiary)]">
                          {entry.linked_item && (
                            <>
                              <span className="font-mono text-[var(--oc-ink-secondary)]">
                                {entry.linked_item}
                              </span>
                              {entry.match_reason ? ' · ' : ''}
                            </>
                          )}
                          {entry.match_reason}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {/* === PROPOSALS TAB (Accountability-Linked by Default) === */}
        {activeTab === 'proposals' && (
          <div>
            {/* Empty Vote-Linked Default State on Non-Planning Topics */}
            {!planningQuery && !showAllUnlinkedProposals && voteLinkedApps.length === 0 ? (
              <div className="flex flex-col gap-3 border-b border-[var(--oc-border)] py-7 sm:flex-row sm:items-center sm:justify-between">
                <p className="max-w-[66ch] text-[13.5px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
                  No development proposals within <span className="tabular-nums">{radiusKm} km</span>{' '}
                  were directly referenced by matched “{topicsProse}” votes or lobbyist filings.
                </p>
                {devApps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAllUnlinkedProposals(true)}
                    className="focus-ring inline-flex shrink-0 items-center justify-center rounded border border-[var(--oc-border-strong)] bg-[var(--oc-bg-subtle)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--oc-ink)] tabular-nums transition-colors hover:bg-[var(--oc-bg-muted)]"
                  >
                    Show all {formatNumber(totalDevInRadius)} nearby planning filings
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Proposals Filter & Scope Bar */}
                <div className="flex flex-col gap-2.5 border-b border-[var(--oc-border)] py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--oc-ink-tertiary)] tabular-nums">
                    {planningQuery ? (
                      <div className="flex flex-wrap items-center gap-1 text-[12.5px]">
                        <button
                          type="button"
                          aria-pressed={!housingLinkedOnly}
                          onClick={() => setHousingLinkedOnly(false)}
                          className={`focus-ring rounded px-2 py-1 transition-colors ${
                            !housingLinkedOnly
                              ? 'bg-[var(--oc-bg-muted)] font-medium text-[var(--oc-ink)]'
                              : 'text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]'
                          }`}
                        >
                          All housing &amp; planning ({formatNumber(topicRelevantApps.length)})
                        </button>
                        <button
                          type="button"
                          aria-pressed={housingLinkedOnly}
                          onClick={() => setHousingLinkedOnly(true)}
                          className={`focus-ring rounded px-2 py-1 transition-colors ${
                            housingLinkedOnly
                              ? 'bg-[var(--oc-bg-muted)] font-medium text-[var(--oc-ink)]'
                              : 'text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]'
                          }`}
                        >
                          Vote / lobbyist-linked ({formatNumber(voteLinkedApps.length)})
                        </button>
                      </div>
                    ) : showAllUnlinkedProposals ? (
                      <>
                        <span>
                          Showing {formatNumber(devApps.length)} nearby planning filings within{' '}
                          {radiusKm} km (general neighbourhood context)
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowAllUnlinkedProposals(false)}
                          className="focus-ring rounded font-medium text-[var(--oc-accent)] hover:underline"
                        >
                          Vote-linked only ({formatNumber(voteLinkedApps.length)})
                        </button>
                      </>
                    ) : (
                      <>
                        <span>
                          {formatNumber(voteLinkedApps.length)}{' '}
                          {voteLinkedApps.length === 1 ? 'proposal' : 'proposals'} directly
                          referenced by matched votes or lobbyist filings
                        </span>
                        {devApps.length > voteLinkedApps.length && (
                          <button
                            type="button"
                            onClick={() => setShowAllUnlinkedProposals(true)}
                            className="focus-ring rounded font-medium text-[var(--oc-accent)] hover:underline"
                          >
                            Show all {formatNumber(totalDevInRadius)} nearby planning filings
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  <FilterInput
                    value={proposalQuery}
                    onChange={setProposalQuery}
                    label="Filter proposals"
                  />
                </div>

                {filteredProposals.length === 0 ? (
                  <div className="py-10 text-[13px] text-[var(--oc-ink-tertiary)]">
                    {proposalQuery ? (
                      <p>
                        No proposals match “{proposalQuery}”.{' '}
                        <button
                          type="button"
                          onClick={() => setProposalQuery('')}
                          className="font-medium text-[var(--oc-accent)] hover:underline"
                        >
                          Clear filter
                        </button>
                      </p>
                    ) : (
                      <p>
                        No proposals within {radiusKm} km were directly referenced by matched votes
                        or lobbyist filings.
                      </p>
                    )}
                  </div>
                ) : (
                  <ul className="divide-y divide-[var(--oc-border)]">
                    {filteredProposals.map((app) => {
                      const url = safeHttpUrl(app.url);
                      const focused = focusedAppId === app.id;
                      const cleanAddress = humanizeAddress(app.address);
                      const linkedMotions = app.linked_motions || [];
                      const linkedLobbyists = app.linked_lobbyists || [];
                      return (
                        <li
                          key={app.id}
                          className={`-mx-2 flex flex-col gap-1.5 px-2 py-3.5 transition-colors sm:flex-row sm:items-start sm:gap-3 ${
                            focused
                              ? 'bg-[var(--oc-accent-subtle)]'
                              : 'hover:bg-[var(--oc-bg-subtle)]'
                          }`}
                        >
                          <div className="w-28 shrink-0">
                            <div className="font-mono text-[12.5px] font-medium text-[var(--oc-ink)] tabular-nums">
                              {formatDistance(app.distance_km)}
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-[var(--oc-ink-tertiary)]">
                              {appTypeLabel(app.application_type)}
                            </div>
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-[13.5px] font-medium text-[var(--oc-ink)]">
                                  {cleanAddress}
                                </h3>
                                {app.is_vote_linked && (
                                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--oc-accent)]">
                                    <span
                                      aria-hidden="true"
                                      className="size-1.5 rounded-full bg-[var(--oc-accent)]"
                                    />
                                    <span>Referenced in matched records</span>
                                  </span>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-3 text-[12px]">
                                <button
                                  type="button"
                                  onClick={() => onLocateApp(app.id)}
                                  className="focus-ring rounded font-medium text-[var(--oc-accent)] hover:underline"
                                >
                                  Locate
                                </button>
                                {url && (
                                  <a
                                    href={url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="focus-ring inline-flex items-center gap-0.5 text-[var(--oc-ink-secondary)] transition-colors hover:text-[var(--oc-ink)]"
                                  >
                                    <span>Filing</span>
                                    <ArrowUpRight className="size-3.5 text-[var(--oc-ink-tertiary)]" />
                                  </a>
                                )}
                              </div>
                            </div>

                            <p className="mt-1 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
                              {cleanText(app.description) ||
                                'No summary description included in the municipal filing.'}
                            </p>

                            {/* Explicit Cross-Links when touched by Council votes or Lobbyist filings */}
                            {(linkedMotions.length > 0 || linkedLobbyists.length > 0) && (
                              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[var(--oc-ink-secondary)]">
                                {linkedMotions.map((lm) => (
                                  <span key={lm.agenda_item} className="font-mono">
                                    Vote {lm.agenda_item}
                                    {lm.councillor_vote ? ` (${lm.councillor_vote})` : ''}
                                  </span>
                                ))}
                                {linkedLobbyists.slice(0, 3).map((ll) => (
                                  <span key={ll.registration_number}>
                                    <span className="font-mono text-[var(--oc-ink-tertiary)]">
                                      {ll.registration_number}
                                    </span>
                                    {ll.client ? ` · ${ll.client}` : ''}
                                  </span>
                                ))}
                                {linkedLobbyists.length > 3 && (
                                  <span className="text-[var(--oc-ink-tertiary)] tabular-nums">
                                    +{linkedLobbyists.length - 3} more
                                  </span>
                                )}
                              </div>
                            )}

                            <p className="mt-1 text-[11.5px] text-[var(--oc-ink-tertiary)] tabular-nums">
                              <span>{app.status || 'Active'}</span>
                              {app.submitted_date && (
                                <>
                                  <span> · </span>
                                  <span>Filed {formatDate(app.submitted_date)}</span>
                                </>
                              )}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </div>
        )}

        {/* === ON-DEMAND MAP TAB === */}
        {activeTab === 'map' && (
          <div className="pt-4">
            <p className="mb-3 text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
              Spatial view of geolocated “{topicsProse}” roll-call votes and vote/lobbyist-referenced
              proposals within <span>{radiusKm} km</span> of{' '}
              <span className="font-mono">{fsa}</span>. Unlinked nearby planning filings can be
              toggled on the map HUD.
            </p>
            <SpatialMap
              center={center}
              radiusKm={radiusKm}
              fsa={fsa}
              neighborhood={neighborhood}
              wardLabel={wardLabel}
              wardGeojson={wardGeojson}
              motions={motions}
              applications={devApps}
              topic={topic}
              focusedAppId={focusedAppId}
              focusedMotionId={focusedMotionId}
              onFocusApp={onFocusApp}
              onFocusMotion={onFocusMotion}
              theme={theme}
            />
          </div>
        )}

        {/* === SOURCES TAB === */}
        {activeTab === 'sources' && (
          <div>
            <div className="border-b border-[var(--oc-border)] py-3 text-[12.5px] text-[var(--oc-ink-secondary)]">
              Ingested directly from official{' '}
              <a
                href="https://open.toronto.ca/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[var(--oc-accent)] hover:underline"
              >
                City of Toronto Open Data
              </a>{' '}
              packages.
            </div>

            {datasets.length === 0 ? (
              <p className="py-10 text-[13px] text-[var(--oc-ink-tertiary)]">
                Loading dataset provenance…
              </p>
            ) : (
              <ul className="divide-y divide-[var(--oc-border)]">
                {datasets.map((ds, idx) => {
                  const pkgUrl = safeHttpUrl(ds.package_url) || 'https://open.toronto.ca/';
                  const resUrl = safeHttpUrl(ds.resource_url);
                  return (
                    <li
                      key={ds.slug || ds.id || idx}
                      className="flex flex-col gap-1.5 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                    >
                      <div className="min-w-0 flex-1">
                        <h3 className="text-[13.5px] font-medium text-[var(--oc-ink)]">
                          {ds.title}
                        </h3>
                        {ds.notes && (
                          <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
                            {ds.notes}
                          </p>
                        )}
                        {ds.last_fetched && (
                          <p className="mt-1 font-mono text-[11px] text-[var(--oc-ink-tertiary)] tabular-nums">
                            Fetched {formatDate(ds.last_fetched)}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-3 text-[12px] sm:flex-col sm:items-end sm:gap-1">
                        <span className="font-mono text-[12px] font-medium text-[var(--oc-ink)] tabular-nums">
                          {formatNumber(ds.row_count)} rows
                        </span>
                        <div className="flex items-center gap-2.5">
                          {resUrl && (
                            <a
                              href={resUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="focus-ring text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)] hover:underline"
                            >
                              Raw
                            </a>
                          )}
                          <a
                            href={pkgUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="focus-ring inline-flex items-center gap-0.5 font-medium text-[var(--oc-accent)] hover:underline"
                          >
                            <span>open.toronto.ca</span>
                            <ArrowUpRight className="size-3.5" />
                          </a>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
