import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Moon, Search, Sun } from 'lucide-react';
import type { PostalCodeEntry } from '../types';
import { formatNumber, formatTopicDisplay, parseTopics } from '../utils/format';

export type ThemeMode = 'light' | 'dark';

const CIVIC_TOPICS = [
  'cycling',
  'childcare',
  'rent',
  'small business',
  'transit',
  'housing',
  'parks',
  'public safety',
  'budget',
  'roads',
  'climate',
  'homelessness',
  'arts & heritage',
  'water & waste',
  'seniors & accessibility',
];

interface TopNavProps {
  postalCode: string;
  topic: string;
  years: number;
  topicsAvailable: string[];
  postalCodes: PostalCodeEntry[];
  totalRecords: number | null;
  datasetsCount: number | null;
  loading: boolean;
  theme: ThemeMode;
  isMapActive: boolean;
  onToggleMap: () => void;
  onToggleTheme: () => void;
  onShareLink: () => Promise<boolean>;
  onOpenProvenance: () => void;
  onSubmitQuery: (override: {
    postalCode?: string;
    topic?: string;
    radiusKm?: number;
    years?: number;
  }) => void;
}

type PostalValidation =
  | { status: 'empty'; compact: string }
  | { status: 'valid'; fsa: string; formatted: string; compact: string }
  | { status: 'incomplete'; compact: string }
  | { status: 'invalid'; message: string; compact: string };

function validateTorontoPostal(raw: string, knownFsas: Set<string>): PostalValidation {
  const compact = raw.replace(/[\s-]+/g, '').toUpperCase();
  if (!compact) return { status: 'empty', compact };
  if (!compact.startsWith('M')) {
    return { status: 'invalid', message: 'Enter a Toronto postal code starting with M', compact };
  }
  if (/^M\d[A-Z]$/.test(compact) || /^M\d[A-Z]\d[A-Z]\d$/.test(compact)) {
    const fsa = compact.slice(0, 3);
    if (knownFsas.size > 0 && !knownFsas.has(fsa)) {
      return { status: 'invalid', message: `${fsa} is not an indexed Toronto FSA`, compact };
    }
    const formatted =
      compact.length === 6 ? `${compact.slice(0, 3)} ${compact.slice(3)}` : compact;
    return { status: 'valid', fsa, formatted, compact };
  }
  if (!/^M(\d([A-Z](\d([A-Z]\d?)?)?)?)?$/.test(compact) || compact.length > 6) {
    return { status: 'invalid', message: 'Use format M5A or M5A 1A1', compact };
  }
  return { status: 'incomplete', compact };
}

export function TopNav({
  postalCode,
  topic,
  years,
  topicsAvailable,
  postalCodes,
  totalRecords,
  datasetsCount,
  loading,
  theme,
  isMapActive,
  onToggleMap,
  onToggleTheme,
  onShareLink,
  onOpenProvenance,
  onSubmitQuery,
}: TopNavProps) {
  const [draftPostal, setDraftPostal] = useState(postalCode.trim().toUpperCase());
  const [postalFocused, setPostalFocused] = useState(false);
  const [postalHint, setPostalHint] = useState<string | null>(null);

  const [topicOpen, setTopicOpen] = useState(false);
  const [topicInput, setTopicInput] = useState('');
  const [copiedShare, setCopiedShare] = useState(false);

  const navRef = useRef<HTMLElement>(null);
  const postalInputRef = useRef<HTMLInputElement>(null);
  const topicSearchRef = useRef<HTMLInputElement>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const knownFsas = useMemo(() => {
    const set = new Set<string>();
    for (const p of postalCodes) {
      if (p.fsa) set.add(p.fsa.trim().toUpperCase());
    }
    return set;
  }, [postalCodes]);

  const activeFsa = postalCode.trim().toUpperCase().replace(/[\s-]+/g, '').slice(0, 3);

  // Sync external postalCode changes (e.g. browser back/forward) when user is not actively typing
  useEffect(() => {
    if (!postalFocused) {
      setDraftPostal(postalCode.trim().toUpperCase());
      setPostalHint(null);
    }
  }, [postalCode, postalFocused]);

  // Global `/` shortcut focuses & selects the direct postal code input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (topicOpen) setTopicOpen(false);
        if (postalHint) setPostalHint(null);
        return;
      }
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target?.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      setTopicOpen(false);
      postalInputRef.current?.focus();
      postalInputRef.current?.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [topicOpen, postalHint]);

  // Outside click closes Topic popover & clears transient hint
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        setTopicOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  useEffect(() => {
    if (topicOpen) {
      window.requestAnimationFrame(() => topicSearchRef.current?.focus());
    }
  }, [topicOpen]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const selectedTopics = useMemo(() => {
    const parsed = parseTopics(topic);
    return parsed.length > 0 ? parsed : ['cycling'];
  }, [topic]);

  const allTopics = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const t of [...CIVIC_TOPICS, ...topicsAvailable, ...selectedTopics]) {
      const k = t.trim().toLowerCase();
      if (k && !seen.has(k)) {
        seen.add(k);
        list.push(k);
      }
    }
    return list;
  }, [topicsAvailable, selectedTopics]);

  const filteredTopics = useMemo(() => {
    const q = topicInput.trim().toLowerCase();
    if (!q) return allTopics;
    return allTopics.filter((t) => t.includes(q));
  }, [allTopics, topicInput]);

  const customTopicCandidate = useMemo(() => {
    const q = topicInput.trim();
    if (!q) return null;
    const exact = allTopics.some((t) => t.toLowerCase() === q.toLowerCase());
    return exact ? null : q;
  }, [topicInput, allTopics]);

  const clearDebounce = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  };

  const skipNextBlurRef = useRef(false);

  const commitPostal = (rawValue: string, source: 'enter' | 'blur' | 'debounce') => {
    clearDebounce();
    const check = validateTorontoPostal(rawValue, knownFsas);
    if (check.status === 'valid') {
      setPostalHint(null);
      if (source === 'enter' || check.fsa !== activeFsa) {
        onSubmitQuery({ postalCode: check.formatted });
      }
      if (source !== 'debounce') {
        setDraftPostal(check.formatted);
      }
      if (source === 'enter') {
        skipNextBlurRef.current = true;
        postalInputRef.current?.blur();
      }
      return;
    }
    if (check.status === 'empty') {
      setPostalHint(null);
      if (source === 'blur' || source === 'enter') {
        setDraftPostal(postalCode.trim().toUpperCase());
      }
      return;
    }
    if (source === 'enter' || source === 'blur') {
      setPostalHint(
        check.status === 'invalid' ? check.message : 'Enter a 3- or 6-character M postal code'
      );
    }
  };

  const handlePostalChange = (nextRaw: string) => {
    const upper = nextRaw.toUpperCase();
    setDraftPostal(upper);
    clearDebounce();

    const check = validateTorontoPostal(upper, knownFsas);
    if (check.status === 'invalid') {
      setPostalHint(check.message);
      return;
    }
    setPostalHint(null);

    if (check.status === 'valid' && check.fsa !== activeFsa) {
      debounceTimerRef.current = window.setTimeout(() => {
        commitPostal(upper, 'debounce');
      }, 550);
    }
  };

  const toggleTopic = (targetTopic: string) => {
    const key = targetTopic.trim().toLowerCase();
    if (!key) return;
    const isSelected = selectedTopics.includes(key);
    let next: string[];
    if (isSelected) {
      if (selectedTopics.length <= 1) return; // keep at least 1 topic selected
      next = selectedTopics.filter((t) => t !== key);
    } else {
      next = [...selectedTopics, key];
    }
    onSubmitQuery({ topic: next.join(',') });
  };

  const addCustomTopic = (rawTopic: string) => {
    const key = rawTopic.trim().toLowerCase();
    if (!key) return;
    setTopicInput('');
    if (!selectedTopics.includes(key)) {
      onSubmitQuery({ topic: [...selectedTopics, key].join(',') });
    }
  };

  const resetToSingleTopic = () => {
    const keep = selectedTopics[0] || 'cycling';
    onSubmitQuery({ topic: keep });
  };

  const topicButtonLabel =
    selectedTopics.length > 1
      ? `${formatTopicDisplay(selectedTopics[0])} +${selectedTopics.length - 1}`
      : formatTopicDisplay(selectedTopics[0] || 'cycling');

  const topicButtonTitle = selectedTopics.map(formatTopicDisplay).join(', ');

  const handleShare = async () => {
    const ok = await onShareLink();
    if (ok) {
      setCopiedShare(true);
      window.setTimeout(() => setCopiedShare(false), 2000);
    }
  };

  const recordsLabel =
    totalRecords && totalRecords > 0
      ? `${formatNumber(totalRecords)} records`
      : datasetsCount
        ? `${datasetsCount} datasets`
        : 'Sources';

  const renderOmnibarControls = () => (
    <div className="flex items-center gap-1.5 sm:gap-2">
      {/* Unified Strip: Direct Postal Input + Topic Selector */}
      <div className="relative inline-flex h-8 items-center divide-x divide-[var(--oc-border)] rounded-md border border-[var(--oc-border)] bg-[var(--oc-bg-subtle)]">
        {/* 1. Direct Postal Code Input (Zero Presets, Zero FSA Dropdown) */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitPostal(draftPostal, 'enter');
          }}
          className="relative flex h-full items-center"
        >
          <label htmlFor="direct-postal-input" className="sr-only">
            Toronto postal code
          </label>
          <input
            ref={postalInputRef}
            id="direct-postal-input"
            type="text"
            inputMode="text"
            value={draftPostal}
            onFocus={() => {
              setPostalFocused(true);
              setTopicOpen(false);
            }}
            onBlur={() => {
              setPostalFocused(false);
              if (skipNextBlurRef.current) {
                skipNextBlurRef.current = false;
                return;
              }
              commitPostal(draftPostal, 'blur');
            }}
            onChange={(e) => handlePostalChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                clearDebounce();
                setPostalHint(null);
                setDraftPostal(postalCode.trim().toUpperCase());
                e.currentTarget.blur();
              }
            }}
            placeholder="Postal code"
            maxLength={7}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={postalHint ? 'true' : 'false'}
            aria-describedby={postalHint ? 'postal-validation-hint' : undefined}
            className="focus-ring h-full w-[90px] rounded-l-md bg-transparent pl-2.5 pr-2 font-mono text-[12px] font-semibold uppercase text-[var(--oc-ink)] tabular-nums placeholder:font-sans placeholder:font-normal placeholder:normal-case placeholder:text-[var(--oc-ink-tertiary)] sm:w-[116px] sm:pr-6 sm:text-[12.5px]"
          />
          {!postalFocused && (
            <kbd
              aria-hidden="true"
              title="Press / to edit postal code"
              className="pointer-events-none absolute right-1.5 top-1/2 hidden -translate-y-1/2 rounded border border-[var(--oc-border)] bg-[var(--oc-bg)] px-1 py-px font-mono text-[10px] leading-none text-[var(--oc-ink-tertiary)] sm:inline-block"
            >
              /
            </kbd>
          )}

          {postalHint && (
            <div
              id="postal-validation-hint"
              role="status"
              className="absolute left-0 top-full z-50 mt-1.5 inline-flex items-center gap-1.5 whitespace-nowrap rounded border border-[var(--oc-border-strong)] bg-[var(--oc-bg-elevated)] px-2.5 py-1 text-[11.5px] text-[var(--oc-ink-secondary)] shadow-[var(--oc-shadow-pop)]"
            >
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-[var(--oc-dot-no)]"
              />
              <span>{postalHint}</span>
            </div>
          )}
        </form>

        {/* 2. Unified Multi-Select Topic Combobox / Custom Issue Input */}
        <div className="relative h-full">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={topicOpen}
            title={topicButtonTitle}
            aria-label={`Issues: ${topicButtonTitle}. Click to select multiple topics or add a custom issue.`}
            onClick={() => {
              setTopicInput('');
              setTopicOpen((curr) => !curr);
            }}
            className="focus-ring inline-flex h-full items-center gap-1.5 rounded-r-md px-2.5 text-[12.5px] transition-colors hover:bg-[var(--oc-bg-muted)]"
          >
            <span className="max-w-[110px] truncate font-medium text-[var(--oc-ink)] tabular-nums sm:max-w-[160px]">
              {topicButtonLabel}
            </span>
            <ChevronDown
              className={`size-3 shrink-0 text-[var(--oc-ink-tertiary)] transition-transform duration-150 ${
                topicOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {topicOpen && (
            <div
              role="dialog"
              aria-label="Select civic topics or add custom issue"
              className="absolute left-0 top-full z-50 mt-1.5 w-[min(288px,calc(100vw-24px))] overflow-hidden rounded-md border border-[var(--oc-border-strong)] bg-[var(--oc-bg-elevated)] shadow-[var(--oc-shadow-pop)] sm:left-0 max-[420px]:-left-20"
            >
              <div className="border-b border-[var(--oc-border)] p-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--oc-ink-tertiary)]" />
                  <input
                    ref={topicSearchRef}
                    type="text"
                    value={topicInput}
                    onChange={(e) => setTopicInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (topicInput.trim()) {
                          addCustomTopic(topicInput.trim());
                        } else if (filteredTopics[0]) {
                          toggleTopic(filteredTopics[0]);
                        }
                      } else if (e.key === 'Escape') {
                        setTopicOpen(false);
                      }
                    }}
                    placeholder="Filter or add any civic issue…"
                    autoComplete="off"
                    className="focus-ring h-8 w-full rounded border border-[var(--oc-border)] bg-[var(--oc-bg-subtle)] pl-8 pr-2.5 text-[12.5px] text-[var(--oc-ink)] placeholder:text-[var(--oc-ink-tertiary)]"
                  />
                </div>
              </div>

              <ul
                role="listbox"
                aria-multiselectable="true"
                aria-label="Civic topics"
                className="max-h-64 divide-y divide-[var(--oc-border)] overflow-y-auto"
              >
                {customTopicCandidate && (
                  <li>
                    <button
                      type="button"
                      onClick={() => addCustomTopic(customTopicCandidate)}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-[12.5px] font-medium text-[var(--oc-accent)] hover:bg-[var(--oc-bg-muted)]"
                    >
                      <span className="truncate">Add “{customTopicCandidate}”</span>
                      <span className="font-mono text-[11px]">↵</span>
                    </button>
                  </li>
                )}
                {filteredTopics.map((t) => {
                  const selected = selectedTopics.includes(t.toLowerCase());
                  const isOnlySelected = selected && selectedTopics.length === 1;
                  return (
                    <li key={t}>
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onClick={() => toggleTopic(t)}
                        title={
                          isOnlySelected ? 'At least one issue must stay selected' : undefined
                        }
                        className={`flex w-full items-center justify-between px-3 py-2 text-left text-[12.5px] transition-colors hover:bg-[var(--oc-bg-muted)] ${
                          isOnlySelected ? 'cursor-default' : ''
                        }`}
                      >
                        <span
                          className={
                            selected
                              ? 'font-medium text-[var(--oc-ink)]'
                              : 'text-[var(--oc-ink-secondary)]'
                          }
                        >
                          {formatTopicDisplay(t)}
                        </span>
                        <span
                          aria-hidden="true"
                          className={`inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
                            selected
                              ? 'border-[var(--oc-ink)] bg-[var(--oc-ink)] text-[var(--oc-bg)]'
                              : 'border-[var(--oc-border-strong)] bg-transparent'
                          }`}
                        >
                          {selected && <Check className="size-3" strokeWidth={2.5} />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>

              <div className="flex items-center justify-between border-t border-[var(--oc-border)] bg-[var(--oc-bg-subtle)] px-3 py-2 text-[12px]">
                {selectedTopics.length > 1 ? (
                  <button
                    type="button"
                    onClick={resetToSingleTopic}
                    className="focus-ring rounded font-medium text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)]"
                  >
                    Clear extras ({selectedTopics.length - 1})
                  </button>
                ) : (
                  <span className="text-[var(--oc-ink-tertiary)]">Select multiple to combine</span>
                )}
                <button
                  type="button"
                  onClick={() => setTopicOpen(false)}
                  className="focus-ring rounded font-medium text-[var(--oc-ink)] hover:underline"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 3. Quiet Inline Window Switch: 1y · 2y */}
      <div
        role="radiogroup"
        aria-label="Time window"
        className="inline-flex h-8 items-center rounded-md border border-[var(--oc-border)] bg-[var(--oc-bg-subtle)] p-0.5"
      >
        {([1, 2] as const).map((y) => {
          const active = years === y;
          return (
            <button
              key={y}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={loading}
              onClick={() => {
                if (years !== y) onSubmitQuery({ years: y });
              }}
              className={`focus-ring h-full rounded-[4px] px-1.5 font-mono text-[11px] tabular-nums transition-colors sm:px-2 sm:text-[11.5px] ${
                active
                  ? 'bg-[var(--oc-bg)] font-medium text-[var(--oc-ink)] shadow-2xs ring-1 ring-[var(--oc-border)]'
                  : 'text-[var(--oc-ink-tertiary)] hover:text-[var(--oc-ink)]'
              }`}
            >
              {y}y
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <header
      ref={navRef}
      className="sticky top-0 z-30 box-border border-b border-[var(--oc-border)] bg-[var(--oc-hud-bg)] backdrop-blur-md lg:h-[52px]"
    >
      {/* Single-mount responsive flex-wrap bar: 1 row (52px) on lg+, 2 compact rows on mobile */}
      <div className="flex flex-wrap items-center lg:h-full lg:flex-nowrap lg:px-6">
        {/* 1. Pure Typographic Wordmark */}
        <div className="order-1 flex h-[46px] shrink-0 items-center gap-5 pl-4 lg:h-full lg:pl-0">
          <div className="flex items-baseline gap-1.5">
            <span className="text-[14.5px] font-semibold text-[var(--oc-ink)]">Open Council</span>
            <span className="text-[12.5px] text-[var(--oc-ink-tertiary)] sm:text-[13px]">
              Toronto
            </span>
          </div>

          <div className="hidden h-4 w-px bg-[var(--oc-border)] lg:block" aria-hidden="true" />
        </div>

        {/* 2. Unified Omnibar Controls (mounted strictly ONCE) */}
        <div className="order-3 flex h-[44px] basis-full items-center border-t border-[var(--oc-border)] px-4 lg:order-2 lg:ml-5 lg:h-full lg:basis-auto lg:border-t-0 lg:px-0">
          {renderOmnibarControls()}
        </div>

        {/* 3. Right Utility Controls: Map Toggle, Provenance Trigger, Share Text Button, Theme Toggle */}
        <div className="order-2 ml-auto flex h-[46px] shrink-0 items-center gap-2.5 pr-4 sm:gap-4 lg:order-3 lg:h-full lg:pr-0">
          <button
            type="button"
            onClick={onToggleMap}
            aria-pressed={isMapActive}
            className={`focus-ring hidden rounded px-1.5 py-0.5 text-[12.5px] font-medium transition-colors sm:inline-block ${
              isMapActive
                ? 'bg-[var(--oc-bg-muted)] text-[var(--oc-ink)]'
                : 'text-[var(--oc-ink-secondary)] hover:text-[var(--oc-ink)]'
            }`}
          >
            Map
          </button>

          <button
            type="button"
            onClick={onOpenProvenance}
            className="focus-ring rounded px-1 py-0.5 font-mono text-[11.5px] text-[var(--oc-ink-secondary)] tabular-nums transition-colors hover:text-[var(--oc-ink)] sm:text-[12px]"
            title="View City of Toronto Open Data datasets"
          >
            {recordsLabel}
          </button>

          <button
            type="button"
            onClick={handleShare}
            aria-live="polite"
            className="focus-ring rounded px-1 py-0.5 text-[12.5px] font-medium text-[var(--oc-ink-secondary)] transition-colors hover:text-[var(--oc-ink)]"
          >
            {copiedShare ? 'Copied' : 'Share'}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="focus-ring inline-flex size-8 items-center justify-center rounded-md border border-[var(--oc-border)] bg-[var(--oc-bg-subtle)] text-[var(--oc-ink-secondary)] transition-colors hover:text-[var(--oc-ink)]"
          >
            {theme === 'dark' ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
          </button>
        </div>
      </div>
    </header>
  );
}
