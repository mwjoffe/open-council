import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  exportBriefMarkdown,
  getDatasets,
  getHealth,
  getPatterns,
  getPostalCodes,
  getVisuals,
  lookupCouncil,
} from './api';
import type {
  CitationItem,
  DatasetProvenance,
  HealthResponse,
  LookupResponse,
  PatternsResponse,
  PostalCodeEntry,
  VisualsResponse,
  WorkspaceView,
} from './types';
import { TopNav, type ThemeMode } from './components/TopNav';
import { SeatHeader } from './components/SeatHeader';
import { PatternsView } from './components/PatternsView';
import { VisualsView } from './components/VisualsView';
import { BriefSection } from './components/BriefSection';
import { InfluenceSnapshot } from './components/InfluenceSnapshot';
import { LedgerSection, type LedgerTab } from './components/LedgerSection';
import { ProvenanceSheet } from './components/ProvenanceSheet';
import { LoadingSkeleton } from './components/LoadingSkeleton';
import {
  buildLocalMarkdownBrief,
  humanizeAddress,
  parseTopics,
} from './utils/format';

const VALID_RADII = [0.5, 1, 2];
const VALID_YEARS = [1, 2];

const WARD_FALLBACK_FSA: Record<number, string> = {
  1: 'M9W',
  2: 'M9C',
  3: 'M8V',
  4: 'M6S',
  5: 'M6M',
  6: 'M3H',
  7: 'M3N',
  8: 'M4R',
  9: 'M6H',
  10: 'M5V',
  11: 'M5S',
  12: 'M4V',
  13: 'M5A',
  14: 'M4M',
  15: 'M4N',
  16: 'M3C',
  17: 'M2J',
  18: 'M2N',
  19: 'M4E',
  20: 'M1N',
  21: 'M1P',
  22: 'M1T',
  23: 'M1S',
  24: 'M1G',
  25: 'M1C',
};

function parseUrlQuery(): {
  postalCode: string;
  topic: string;
  radiusKm: number;
  years: number;
  view: WorkspaceView;
} {
  if (typeof window === 'undefined') {
    return { postalCode: 'M5A', topic: 'cycling', radiusKm: 1, years: 2, view: 'patterns' };
  }
  const sp = new URLSearchParams(window.location.search);
  const rawPostal = (sp.get('postal') || sp.get('postal_code') || 'M5A').trim().toUpperCase();
  const rawTopicList = parseTopics(sp.get('topic') || 'cycling');
  const rawTopic = (rawTopicList.length > 0 ? rawTopicList : ['cycling']).join(',');
  const parsedRadius = Number(sp.get('radius') ?? sp.get('radius_km'));
  const radiusKm = VALID_RADII.includes(parsedRadius) ? parsedRadius : 1;
  const parsedYears = Number(sp.get('years'));
  const years = VALID_YEARS.includes(parsedYears) ? parsedYears : 2;
  const rawView = (sp.get('view') || '').trim().toLowerCase();
  const view: WorkspaceView =
    rawView === 'library' ? 'library' : rawView === 'visuals' ? 'visuals' : 'patterns';
  return {
    postalCode: rawPostal || 'M5A',
    topic: rawTopic,
    radiusKm,
    years,
    view,
  };
}

function buildShareUrl(params: {
  postalCode: string;
  topic: string;
  radiusKm: number;
  years: number;
  view: WorkspaceView;
}): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('postal', params.postalCode.trim().toUpperCase());
  url.searchParams.set('topic', params.topic.trim());
  url.searchParams.set('radius', String(params.radiusKm));
  url.searchParams.set('years', String(params.years));
  url.searchParams.set('view', params.view);
  return url.toString().replace(/%2C/gi, ',');
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  }
}

export function App() {
  const initialQuery = useMemo(() => parseUrlQuery(), []);

  const [postalCode, setPostalCode] = useState(initialQuery.postalCode);
  const [topic, setTopic] = useState(initialQuery.topic);
  const [radiusKm, setRadiusKm] = useState(initialQuery.radiusKm);
  const [years, setYears] = useState(initialQuery.years);
  const [view, setView] = useState<WorkspaceView>(initialQuery.view);

  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window === 'undefined') return 'light';
    try {
      const saved = localStorage.getItem('oc-theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // ignore storage access issues
    }
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  });

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [postalCodes, setPostalCodes] = useState<PostalCodeEntry[]>([]);
  const [datasets, setDatasets] = useState<DatasetProvenance[]>([]);

  const [result, setResult] = useState<LookupResponse | null>(null);
  const [patterns, setPatterns] = useState<PatternsResponse | null>(null);
  const [visuals, setVisuals] = useState<VisualsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<LedgerTab>('votes');
  const [focusAgendaItem, setFocusAgendaItem] = useState<string | null>(null);
  const [focusedAppId, setFocusedAppId] = useState<number | null>(null);
  const [focusedMotionId, setFocusedMotionId] = useState<number | null>(null);
  const [provenanceOpen, setProvenanceOpen] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('oc-theme', theme);
    } catch {
      // ignore storage restrictions
    }
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  useEffect(() => {
    setFocusedAppId(null);
    setFocusedMotionId(null);
  }, [result]);

  const syncUrlParams = useCallback(
    (params: {
      postalCode: string;
      topic: string;
      radiusKm: number;
      years: number;
      view: WorkspaceView;
    }) => {
      if (typeof window === 'undefined') return;
      const nextUrl = buildShareUrl(params);
      const parsed = new URL(nextUrl);
      window.history.replaceState(null, '', `${parsed.pathname}${parsed.search}`);
    },
    []
  );

  const handleViewChange = useCallback(
    (nextView: WorkspaceView) => {
      setView(nextView);
      syncUrlParams({
        postalCode,
        topic,
        radiusKm,
        years,
        view: nextView,
      });
    },
    [postalCode, topic, radiusKm, years, syncUrlParams]
  );

  const scrollToLedger = useCallback(() => {
    window.requestAnimationFrame(() => {
      const el = document.getElementById('civic-ledger');
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.top < 60 || rect.top > window.innerHeight - 160) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }, []);

  const handleLocateApp = useCallback(
    (id: number) => {
      setFocusedMotionId(null);
      setFocusedAppId(id);
      handleViewChange('library');
      setActiveTab('map');
      scrollToLedger();
    },
    [handleViewChange, scrollToLedger]
  );

  const handleLocateMotion = useCallback(
    (id: number) => {
      setFocusedAppId(null);
      setFocusedMotionId(id);
      handleViewChange('library');
      setActiveTab('map');
      scrollToLedger();
    },
    [handleViewChange, scrollToLedger]
  );

  const handleToggleMap = useCallback(() => {
    if (view === 'library' && activeTab === 'map') {
      setActiveTab('votes');
      return;
    }
    handleViewChange('library');
    setActiveTab('map');
    scrollToLedger();
  }, [view, activeTab, handleViewChange, scrollToLedger]);

  const handleJumpToTab = useCallback(
    (tab: LedgerTab) => {
      handleViewChange('library');
      setActiveTab(tab);
      scrollToLedger();
    },
    [handleViewChange, scrollToLedger]
  );

  const devAppIdForCitation = useCallback(
    (c: CitationItem): number | null => {
      if (!result) return null;
      const normLabel = humanizeAddress(c.label).toLowerCase();
      const normTitle = humanizeAddress(c.title).toLowerCase();
      const hit = result.development_applications.find((a) => {
        const addr = humanizeAddress(a.address).toLowerCase();
        return (
          addr === normLabel ||
          (normLabel.length > 3 && addr.includes(normLabel)) ||
          (addr.length > 3 && normTitle.includes(addr))
        );
      });
      return hit ? hit.id : null;
    },
    [result]
  );

  const totalIndexedRecords = useMemo(() => {
    if (datasets.length > 0) {
      return datasets.reduce((sum, d) => sum + (Number(d.row_count) || 0), 0);
    }
    if (typeof health?.total_records === 'number') {
      return health.total_records;
    }
    if (health?.table_counts && typeof health.table_counts === 'object') {
      const coreKeys = ['votes', 'agendas', 'lobbyist_entries', 'development_applications'];
      return coreKeys.reduce((sum, k) => sum + (Number(health.table_counts?.[k]) || 0), 0);
    }
    return null;
  }, [datasets, health]);

  const runLookup = useCallback(
    async (override?: {
      postalCode?: string;
      topic?: string;
      radiusKm?: number;
      years?: number;
      view?: WorkspaceView;
      focusItem?: string | null;
    }) => {
      const nextPostal = (override?.postalCode ?? postalCode).trim().toUpperCase();
      const rawTopicArr = parseTopics(override?.topic ?? topic);
      const nextTopic = (rawTopicArr.length > 0 ? rawTopicArr : ['cycling']).join(',');
      const nextRadius = override?.radiusKm ?? radiusKm;
      const nextYears = override?.years ?? years;
      const nextView = override?.view ?? view;

      if (!nextPostal) return;

      if (override?.postalCode !== undefined) setPostalCode(nextPostal);
      if (override?.topic !== undefined) setTopic(nextTopic);
      if (override?.radiusKm !== undefined) setRadiusKm(nextRadius);
      if (override?.years !== undefined) setYears(nextYears);
      if (override?.view !== undefined) setView(nextView);
      if (override?.focusItem !== undefined) {
        setFocusAgendaItem(override.focusItem);
      } else {
        setFocusAgendaItem(null);
      }

      syncUrlParams({
        postalCode: nextPostal,
        topic: nextTopic,
        radiusKm: nextRadius,
        years: nextYears,
        view: nextView,
      });

      setLoading(true);
      setError(null);
      try {
        const [lookupRes, patternsRes, visualsRes] = await Promise.allSettled([
          lookupCouncil({
            postalCode: nextPostal,
            topic: nextTopic,
            radiusKm: nextRadius,
            years: nextYears,
          }),
          getPatterns({
            postalCode: nextPostal,
            topic: nextTopic,
            years: nextYears,
          }),
          getVisuals({
            postalCode: nextPostal,
            topic: nextTopic,
            years: nextYears,
          }),
        ]);

        if (lookupRes.status === 'fulfilled') {
          setResult(lookupRes.value);
        }
        if (patternsRes.status === 'fulfilled') {
          setPatterns(patternsRes.value);
        }
        if (visualsRes.status === 'fulfilled') {
          setVisuals(visualsRes.value);
        }
        if (
          lookupRes.status === 'rejected' &&
          patternsRes.status === 'rejected' &&
          visualsRes.status === 'rejected'
        ) {
          const reason = lookupRes.reason;
          throw reason instanceof Error
            ? reason
            : new Error('Unable to load City of Toronto council records.');
        }
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to load City of Toronto council records.';
        setError(msg);
      } finally {
        setLoading(false);
      }
    },
    [postalCode, topic, radiusKm, years, view, syncUrlParams]
  );

  useEffect(() => {
    let active = true;

    async function bootstrap() {
      const [hRes, pcRes, dsRes] = await Promise.allSettled([
        getHealth(),
        getPostalCodes(),
        getDatasets(),
      ]);
      if (!active) return;
      if (hRes.status === 'fulfilled') setHealth(hRes.value);
      if (pcRes.status === 'fulfilled') setPostalCodes(pcRes.value);
      if (dsRes.status === 'fulfilled') setDatasets(dsRes.value);
    }

    bootstrap();
    runLookup(initialQuery);

    const onPopState = () => {
      const q = parseUrlQuery();
      runLookup(q);
    };
    window.addEventListener('popstate', onPopState);

    return () => {
      active = false;
      window.removeEventListener('popstate', onPopState);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleOpenVoteInLibrary = useCallback(
    (agendaItem: string, preferredTopic?: string | null) => {
      const inCurrentMotions = result?.motions.some(
        (m) => m.agenda_item.toLowerCase() === agendaItem.toLowerCase()
      );
      setActiveTab('votes');
      if (!inCurrentMotions && preferredTopic && preferredTopic.trim()) {
        runLookup({
          topic: preferredTopic.trim().toLowerCase(),
          view: 'library',
          focusItem: agendaItem,
        });
      } else {
        setFocusAgendaItem(agendaItem);
        handleViewChange('library');
      }
      scrollToLedger();
    },
    [result, runLookup, handleViewChange, scrollToLedger]
  );

  const handleSelectTopicInLibrary = useCallback(
    (nextSingleTopic: string) => {
      setActiveTab('votes');
      runLookup({
        topic: nextSingleTopic.trim().toLowerCase(),
        view: 'library',
        focusItem: null,
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [runLookup]
  );

  const handleSelectWard = useCallback(
    (wardNumber: number) => {
      if (!wardNumber || wardNumber < 1) return;
      const currentWard =
        result?.councillor.ward_number ??
        patterns?.councillor.ward_number ??
        visuals?.councillor.ward_number;
      if (currentWard === wardNumber) return;

      const preferred = WARD_FALLBACK_FSA[wardNumber];
      const match =
        (preferred &&
          postalCodes.find((p) => p.ward_number === wardNumber && p.fsa === preferred)) ||
        postalCodes.find((p) => p.ward_number === wardNumber);
      const nextFsa = match?.fsa || preferred;
      if (!nextFsa) return;

      runLookup({
        postalCode: nextFsa,
        view: 'visuals',
        focusItem: null,
      });
    },
    [postalCodes, result, patterns, visuals, runLookup]
  );

  const handleShareLink = useCallback(async (): Promise<boolean> => {
    const activeParams = {
      postalCode: postalCode || result?.query.fsa || patterns?.query.fsa || 'M5A',
      topic: result?.query.topic || patterns?.query.topic || topic,
      radiusKm: result?.query.radius_km ?? radiusKm,
      years: result?.query.years ?? patterns?.query.years ?? years,
      view,
    };
    syncUrlParams(activeParams);
    const shareUrl = buildShareUrl(activeParams);
    return copyTextToClipboard(shareUrl);
  }, [result, patterns, postalCode, topic, radiusKm, years, view, syncUrlParams]);

  const getBriefMarkdown = async (): Promise<string> => {
    if (!result) return '';
    try {
      return await exportBriefMarkdown({
        postalCode: result.query.postal_code,
        topic: result.query.topic,
        radiusKm: result.query.radius_km,
        years: result.query.years,
      });
    } catch {
      return buildLocalMarkdownBrief({
        postalCode: result.query.fsa || result.query.postal_code,
        neighborhood: result.query.neighborhood,
        wardLabel: `Ward ${result.councillor.ward_number} — ${result.councillor.ward_name}`,
        councillorName: result.councillor.name,
        topic: result.query.topic,
        summaryText: result.summary.text || result.summary.sentences.join(' '),
        citations: result.summary.citations || [],
      });
    }
  };

  const handleCopyBrief = async (): Promise<boolean> => {
    if (!result) return false;
    const text = await getBriefMarkdown();
    return copyTextToClipboard(text);
  };

  const handleDownloadMarkdown = async (): Promise<boolean> => {
    if (!result) return false;
    const markdown = await getBriefMarkdown();
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slugTopic = result.query.topic
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    a.href = url;
    a.download = `open-council-${result.query.fsa.toLowerCase()}-${slugTopic || 'brief'}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
  };

  const activeCouncillor =
    result?.councillor ||
    patterns?.councillor ||
    (visuals?.councillor
      ? {
          ...visuals.councillor,
          email: null,
          phone: null,
          website: null,
        }
      : null);
  const activeFsa =
    result?.query.fsa || patterns?.query.fsa || visuals?.query.fsa || postalCode;
  const activeNeighborhood =
    result?.query.neighborhood ||
    patterns?.query.neighborhood ||
    visuals?.query.neighborhood ||
    '';
  const activeTopic =
    result?.query.topic || patterns?.query.topic || visuals?.query.topic || topic;

  return (
    <div className="min-h-dvh bg-[var(--oc-bg)] text-[var(--oc-ink)]">
      {/* Single-Row 52px Top Navigation with Direct Postal Input & Multi-Select Topics */}
      <TopNav
        postalCode={postalCode}
        topic={activeTopic}
        years={result?.query.years ?? patterns?.query.years ?? years}
        topicsAvailable={result?.topics_available || []}
        postalCodes={postalCodes}
        totalRecords={totalIndexedRecords}
        datasetsCount={datasets.length > 0 ? datasets.length : null}
        loading={loading}
        theme={theme}
        isMapActive={view === 'library' && activeTab === 'map'}
        onToggleMap={handleToggleMap}
        onToggleTheme={toggleTheme}
        onShareLink={handleShareLink}
        onOpenProvenance={() => setProvenanceOpen(true)}
        onSubmitQuery={runLookup}
      />

      {/* Inline Error Banner */}
      {error && !loading && (
        <div
          role="alert"
          className="border-b border-[var(--oc-border)] bg-[var(--oc-bg-subtle)]"
        >
          <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-3 px-5 py-3 text-[13px] sm:px-10">
            <p className="text-[var(--oc-ink)]">
              <span className="font-medium">Unable to load council record:</span>{' '}
              <span className="text-[var(--oc-ink-secondary)]">{error}</span>
            </p>
            <button
              type="button"
              onClick={() => runLookup()}
              className="focus-ring rounded border border-[var(--oc-border-strong)] bg-[var(--oc-bg)] px-2.5 py-1 text-[12px] font-medium text-[var(--oc-ink)] hover:bg-[var(--oc-bg-muted)]"
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace: Patterns | Visuals | Library */}
      <main>
        {loading && !result && !patterns && !visuals ? (
          <LoadingSkeleton />
        ) : activeCouncillor ? (
          <div
            className={`mx-auto w-full max-w-[1200px] px-5 py-8 sm:px-10 transition-opacity duration-150 ${
              loading ? 'pointer-events-none opacity-60' : 'opacity-100'
            }`}
          >
            {/* Shared Seat & Councillor Header + Patterns | Visuals | Library Mode Switch */}
            <SeatHeader
              councillor={activeCouncillor}
              fsa={activeFsa}
              neighborhood={activeNeighborhood}
              activeView={view}
              onViewChange={handleViewChange}
              stats={result?.stats || null}
              motions={result?.motions || []}
              patternsBaseline={patterns?.baseline || null}
            />

            {view === 'patterns' ? (
              patterns ? (
                <PatternsView
                  data={patterns}
                  selectedTopicRaw={activeTopic}
                  onOpenLibrary={() => handleViewChange('library')}
                  onOpenLobbyingInLibrary={() => handleJumpToTab('lobbying')}
                  onOpenVoteInLibrary={handleOpenVoteInLibrary}
                  onSelectTopicInLibrary={handleSelectTopicInLibrary}
                />
              ) : (
                <div className="py-12 text-[13px] text-[var(--oc-ink-tertiary)]">
                  Loading contested voting patterns…
                </div>
              )
            ) : view === 'visuals' ? (
              visuals ? (
                <VisualsView
                  data={visuals}
                  theme={theme}
                  onSelectWard={handleSelectWard}
                  onOpenVoteInLibrary={handleOpenVoteInLibrary}
                />
              ) : (
                <div className="py-12 text-[13px] text-[var(--oc-ink-tertiary)]">
                  Loading deep council visualizations…
                </div>
              )
            ) : result ? (
              <>
                {/* Two-Column Accountability Hero: 3-Sentence Brief + Lobbyist & Influence Snapshot */}
                <div className="grid grid-cols-1 gap-8 border-b border-[var(--oc-border)] py-8 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-10">
                  <div className="min-w-0">
                    <BriefSection
                      summary={result.summary}
                      topic={result.query.topic}
                      fsa={result.query.fsa}
                      radiusKm={result.query.radius_km}
                      onCopyBrief={handleCopyBrief}
                      onDownloadMarkdown={handleDownloadMarkdown}
                      devAppIdForCitation={devAppIdForCitation}
                      onLocateApp={handleLocateApp}
                    />
                  </div>

                  <div className="min-w-0 border-t border-[var(--oc-border)] pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
                    <InfluenceSnapshot
                      motions={result.motions}
                      lobbyists={result.lobbyist_entries}
                      devApps={result.development_applications}
                      stats={result.stats}
                      onOpenLobbyingTab={() => handleJumpToTab('lobbying')}
                      onOpenProposalsTab={() => handleJumpToTab('proposals')}
                      onLocateApp={handleLocateApp}
                    />
                  </div>
                </div>

                {/* Full-Width Civic Ledger: Votes · Lobbying · Proposals · Map · Sources */}
                <LedgerSection
                  activeTab={activeTab}
                  onTabChange={setActiveTab}
                  motions={result.motions}
                  lobbyists={result.lobbyist_entries}
                  devApps={result.development_applications}
                  datasets={datasets}
                  stats={result.stats}
                  topic={result.query.topic}
                  fsa={result.query.fsa}
                  neighborhood={result.query.neighborhood}
                  center={result.query.center}
                  wardLabel={`Ward ${result.councillor.ward_number}`}
                  wardGeojson={result.query.ward_geojson}
                  radiusKm={result.query.radius_km}
                  years={result.query.years}
                  councillorName={result.councillor.name}
                  focusedAppId={focusedAppId}
                  focusedMotionId={focusedMotionId}
                  onFocusApp={setFocusedAppId}
                  onFocusMotion={setFocusedMotionId}
                  onLocateApp={handleLocateApp}
                  onLocateMotion={handleLocateMotion}
                  theme={theme}
                  focusAgendaItem={focusAgendaItem}
                  onClearFocusAgendaItem={() => setFocusAgendaItem(null)}
                />
              </>
            ) : (
              <div className="py-12 text-[13px] text-[var(--oc-ink-tertiary)]">
                Loading Library records…
              </div>
            )}

            <footer className="mt-14 border-t border-[var(--oc-border)] pt-4 text-[11.5px] text-[var(--oc-ink-tertiary)]">
              <span>Open Council · Toronto municipal records sourced from </span>
              <a
                href="https://open.toronto.ca/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)] hover:underline"
              >
                open.toronto.ca
              </a>
            </footer>
          </div>
        ) : null}
      </main>

      {/* Slide-Over Data Provenance Sheet */}
      <ProvenanceSheet
        open={provenanceOpen}
        onClose={() => setProvenanceOpen(false)}
        datasets={datasets}
        totalRecords={totalIndexedRecords}
      />
    </div>
  );
}

export default App;
