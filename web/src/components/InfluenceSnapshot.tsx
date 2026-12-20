import { useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type {
  DevelopmentApplication,
  LobbyistEntry,
  LookupStats,
  MotionRecord,
} from '../types';
import {
  cleanText,
  formatDistance,
  formatNumber,
  humanizeAddress,
  humanizePersonName,
  safeHttpUrl,
} from '../utils/format';

interface InfluenceSnapshotProps {
  motions: MotionRecord[];
  lobbyists: LobbyistEntry[];
  devApps: DevelopmentApplication[];
  stats: LookupStats;
  onOpenLobbyingTab: () => void;
  onOpenProposalsTab: () => void;
  onLocateApp: (appId: number) => void;
}

interface GroupedRegistration {
  key: string;
  registrationNumber: string;
  client: string;
  lobbyists: string[];
  linkedItem: string | null;
  matchReason: string;
  url: string | null;
}

export function InfluenceSnapshot({
  motions,
  lobbyists,
  devApps,
  stats,
  onOpenLobbyingTab,
  onOpenProposalsTab,
  onLocateApp,
}: InfluenceSnapshotProps) {
  const lobbiedMotionsCount = useMemo(
    () =>
      motions.filter((m) => Array.isArray(m.lobbyist_links) && m.lobbyist_links.length > 0).length,
    [motions]
  );

  const voteLinkedApps = useMemo(
    () => devApps.filter((a) => Boolean(a.is_vote_linked)),
    [devApps]
  );

  const voteLinkedCount = stats.vote_linked_dev_apps ?? voteLinkedApps.length;
  const totalRegistrations = Math.max(stats.lobbyist_links_count, lobbyists.length);

  const topRegistrations = useMemo<GroupedRegistration[]>(() => {
    const map = new Map<string, GroupedRegistration>();
    for (const entry of lobbyists) {
      const key = entry.registration_number || `lob-${entry.id}`;
      const existing = map.get(key);
      if (existing) {
        const cleanName = humanizePersonName(entry.lobbyist_name);
        if (cleanName && !existing.lobbyists.includes(cleanName)) {
          existing.lobbyists.push(cleanName);
        }
        if (!existing.linkedItem && entry.linked_item) {
          existing.linkedItem = entry.linked_item;
        }
      } else {
        const cleanName = humanizePersonName(entry.lobbyist_name);
        map.set(key, {
          key,
          registrationNumber: entry.registration_number || 'Registry',
          client: cleanText(entry.client) || 'Client unlisted',
          lobbyists: cleanName ? [cleanName] : [],
          linkedItem: entry.linked_item,
          matchReason: cleanText(entry.match_reason),
          url: safeHttpUrl(entry.url),
        });
      }
      if (map.size >= 4) {
        // continue collecting names for already-seen registrations, skip new keys beyond 4
        continue;
      }
    }
    return Array.from(map.values()).slice(0, 4);
  }, [lobbyists]);

  return (
    <aside aria-label="Lobbyist and influence snapshot">
      {/* Header Row */}
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-[13.5px] font-semibold text-[var(--oc-ink)]">
          Lobbying &amp; Influence
        </h2>
        {totalRegistrations > 0 && (
          <button
            type="button"
            onClick={onOpenLobbyingTab}
            className="focus-ring rounded text-[12px] font-medium text-[var(--oc-ink-secondary)] tabular-nums transition-colors hover:text-[var(--oc-ink)]"
          >
            All {formatNumber(totalRegistrations)} →
          </button>
        )}
      </div>

      {/* Hairline Accountability Metrics */}
      <div className="mt-2 flex flex-wrap items-center gap-x-3.5 gap-y-1 border-b border-[var(--oc-border)] pb-3 text-[12px] text-[var(--oc-ink-secondary)] tabular-nums">
        <span className="whitespace-nowrap">
          <span className="font-mono font-medium text-[var(--oc-ink)]">
            {formatNumber(lobbiedMotionsCount)}
          </span>{' '}
          {lobbiedMotionsCount === 1 ? 'motion' : 'motions'} lobbied
        </span>
        <span className="whitespace-nowrap">
          <span className="font-mono font-medium text-[var(--oc-ink)]">
            {formatNumber(totalRegistrations)}
          </span>{' '}
          matched {totalRegistrations === 1 ? 'registration' : 'registrations'}
        </span>
        {voteLinkedCount > 0 && (
          <button
            type="button"
            onClick={onOpenProposalsTab}
            className="focus-ring whitespace-nowrap rounded text-left transition-colors hover:text-[var(--oc-ink)] hover:underline"
          >
            <span className="font-mono font-medium text-[var(--oc-ink)]">
              {formatNumber(voteLinkedCount)}
            </span>{' '}
            vote-linked {voteLinkedCount === 1 ? 'proposal' : 'proposals'}
          </button>
        )}
      </div>

      {/* Top Matched Lobbying Clients / Firms */}
      {topRegistrations.length === 0 ? (
        <p className="py-4 text-[12.5px] leading-relaxed text-[var(--oc-ink-tertiary)]">
          No Lobbyist Registry communications matched this issue and time window.
        </p>
      ) : (
        <ul className="divide-y divide-[var(--oc-border)]">
          {topRegistrations.map((reg) => {
            const conciseReason = reg.matchReason
              ? reg.matchReason.split(';')[0].trim()
              : null;
            return (
              <li key={reg.key} className="py-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <button
                    type="button"
                    onClick={onOpenLobbyingTab}
                    title={reg.client}
                    className="focus-ring min-w-0 flex-1 truncate text-left text-[13px] font-medium text-[var(--oc-ink)] hover:underline"
                  >
                    {reg.client}
                  </button>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="font-mono text-[11px] text-[var(--oc-ink-tertiary)] tabular-nums">
                      {reg.registrationNumber}
                    </span>
                    {reg.url && (
                      <a
                        href={reg.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open Lobbyist Registry record ${reg.registrationNumber}`}
                        title="Open official Lobbyist Registry search"
                        className="focus-ring inline-flex items-center rounded text-[var(--oc-ink-tertiary)] transition-colors hover:text-[var(--oc-ink)]"
                      >
                        <ArrowUpRight className="size-3.5" />
                      </a>
                    )}
                  </div>
                </div>

                <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11.5px] text-[var(--oc-ink-secondary)]">
                  {reg.lobbyists.length > 0 && (
                    <span className="truncate">{reg.lobbyists.slice(0, 2).join(', ')}</span>
                  )}
                  {reg.linkedItem ? (
                    <>
                      {reg.lobbyists.length > 0 && (
                        <span className="text-[var(--oc-border-strong)]" aria-hidden="true">
                          ·
                        </span>
                      )}
                      <span className="shrink-0 font-mono text-[11px] text-[var(--oc-ink-tertiary)]">
                        {reg.linkedItem}
                      </span>
                    </>
                  ) : conciseReason ? (
                    <>
                      {reg.lobbyists.length > 0 && (
                        <span className="text-[var(--oc-border-strong)]" aria-hidden="true">
                          ·
                        </span>
                      )}
                      <span className="truncate text-[var(--oc-ink-tertiary)]">
                        {conciseReason}
                      </span>
                    </>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {/* Proposals Touched by Votes / Lobbying (shown ONLY when vote_linked_dev_apps > 0) */}
      {voteLinkedApps.length > 0 && (
        <div className="mt-4 border-t border-[var(--oc-border)] pt-3">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[12px] font-medium text-[var(--oc-ink-secondary)]">
              Proposals touched by votes / lobbying
            </h3>
            {voteLinkedApps.length > 3 && (
              <button
                type="button"
                onClick={onOpenProposalsTab}
                className="focus-ring text-[11.5px] text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]"
              >
                View all
              </button>
            )}
          </div>

          <ul className="mt-1 divide-y divide-[var(--oc-border)]">
            {voteLinkedApps.slice(0, 3).map((app) => {
              const cleanAddr = humanizeAddress(app.address);
              const url = safeHttpUrl(app.url);
              const linkedMotionCount = app.linked_motions?.length ?? 0;
              const linkedLobbyCount = app.linked_lobbyists?.length ?? 0;
              const refSummary = [
                linkedMotionCount > 0
                  ? `${linkedMotionCount} ${linkedMotionCount === 1 ? 'vote' : 'votes'}`
                  : null,
                linkedLobbyCount > 0
                  ? `${linkedLobbyCount} lobbyist ${linkedLobbyCount === 1 ? 'filing' : 'filings'}`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ');

              return (
                <li key={app.id} className="py-2 text-[12px]">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium text-[var(--oc-ink)]">{cleanAddr}</span>
                    <div className="flex shrink-0 items-center gap-2 tabular-nums">
                      <span className="font-mono text-[11px] text-[var(--oc-ink-tertiary)]">
                        {formatDistance(app.distance_km)}
                      </span>
                      <button
                        type="button"
                        onClick={() => onLocateApp(app.id)}
                        className="focus-ring rounded font-medium text-[var(--oc-accent)] hover:underline"
                      >
                        Map
                      </button>
                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Official filing for ${cleanAddr}`}
                          className="focus-ring inline-flex items-center text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]"
                        >
                          <ArrowUpRight className="size-3.5" />
                        </a>
                      )}
                    </div>
                  </div>
                  <p className="mt-0.5 truncate text-[11.5px] text-[var(--oc-ink-tertiary)]">
                    {app.application_type}
                    {refSummary ? ` · ${refSummary}` : ''}
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </aside>
  );
}
