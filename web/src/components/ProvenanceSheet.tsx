import { useEffect } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import type { DatasetProvenance } from '../types';
import { formatDate, formatNumber, safeHttpUrl } from '../utils/format';

interface ProvenanceSheetProps {
  open: boolean;
  onClose: () => void;
  datasets: DatasetProvenance[];
  totalRecords: number | null;
}

export function ProvenanceSheet({
  open,
  onClose,
  datasets,
  totalRecords,
}: ProvenanceSheetProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="provenance-sheet-title"
        className="flex h-dvh w-full max-w-lg flex-col border-l border-[var(--oc-border)] bg-[var(--oc-bg)] shadow-[var(--oc-shadow-pop)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--oc-border)] px-6 py-4">
          <div>
            <h2
              id="provenance-sheet-title"
              className="text-[16px] font-semibold text-[var(--oc-ink)]"
            >
              Data Provenance
            </h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--oc-ink-secondary)] tabular-nums">
              {totalRecords ? `${formatNumber(totalRecords)} indexed records across ` : ''}
              {datasets.length || 6} official{' '}
              <a
                href="https://open.toronto.ca/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-[var(--oc-accent)] hover:underline"
              >
                open.toronto.ca
              </a>{' '}
              datasets
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close data provenance"
            className="focus-ring inline-flex size-7 items-center justify-center rounded text-[var(--oc-ink-tertiary)] transition-colors hover:bg-[var(--oc-bg-muted)] hover:text-[var(--oc-ink)]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-2">
          {datasets.length === 0 ? (
            <p className="py-8 text-[13px] text-[var(--oc-ink-tertiary)]">
              Loading City of Toronto dataset metadata…
            </p>
          ) : (
            <ul className="divide-y divide-[var(--oc-border)]">
              {datasets.map((ds, idx) => {
                const pkgUrl = safeHttpUrl(ds.package_url) || 'https://open.toronto.ca/';
                const resUrl = safeHttpUrl(ds.resource_url);
                return (
                  <li key={ds.slug || ds.id || idx} className="py-4">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="text-[13.5px] font-medium text-[var(--oc-ink)]">{ds.title}</h3>
                      <span className="shrink-0 font-mono text-[12px] text-[var(--oc-ink-secondary)] tabular-nums">
                        {formatNumber(ds.row_count)} rows
                      </span>
                    </div>
                    {ds.notes && (
                      <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--oc-ink-secondary)] text-pretty">
                        {ds.notes}
                      </p>
                    )}
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--oc-ink-tertiary)]">
                      <span className="font-mono tabular-nums">
                        {ds.last_fetched ? `Fetched ${formatDate(ds.last_fetched)}` : 'Live snapshot'}
                      </span>
                      <div className="flex items-center gap-3">
                        {resUrl && (
                          <a
                            href={resUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="focus-ring hover:text-[var(--oc-ink)] hover:underline"
                          >
                            Raw resource
                          </a>
                        )}
                        <a
                          href={pkgUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="focus-ring inline-flex items-center gap-0.5 font-medium text-[var(--oc-accent)] hover:underline"
                        >
                          <span>Dataset</span>
                          <ArrowUpRight className="size-3" />
                        </a>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
