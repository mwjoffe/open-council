export function LoadingSkeleton() {
  return (
    <div
      className="mx-auto w-full max-w-[1200px] animate-pulse px-5 py-8 sm:px-10"
      aria-busy="true"
      aria-label="Loading council record"
    >
      {/* Seat & Councillor Header Skeleton */}
      <div className="border-b border-[var(--oc-border)] pb-7">
        <div className="h-3.5 w-72 rounded bg-[var(--oc-bg-muted)]" />
        <div className="mt-2.5 h-7 w-52 rounded bg-[var(--oc-bg-muted)]" />
        <div className="mt-5 h-4 w-80 max-w-full rounded bg-[var(--oc-bg-muted)]" />
        <div className="mt-2.5 h-[2px] w-full bg-[var(--oc-bg-muted)]" />
      </div>

      {/* 2-Column Accountability Hero Skeleton: Brief + Lobbyist Snapshot */}
      <div className="grid grid-cols-1 gap-8 border-b border-[var(--oc-border)] py-8 lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-10">
        <div>
          <div className="flex justify-between">
            <div className="h-4 w-52 rounded bg-[var(--oc-bg-muted)]" />
            <div className="h-4 w-28 rounded bg-[var(--oc-bg-muted)]" />
          </div>
          <div className="mt-5 space-y-3.5">
            <div className="h-12 w-full rounded bg-[var(--oc-bg-muted)]" />
            <div className="h-12 w-full rounded bg-[var(--oc-bg-muted)]" />
            <div className="h-12 w-11/12 rounded bg-[var(--oc-bg-muted)]" />
          </div>
          <div className="mt-6 space-y-2 border-t border-[var(--oc-border)] pt-3">
            <div className="h-6 w-full rounded bg-[var(--oc-bg-muted)]" />
            <div className="h-6 w-full rounded bg-[var(--oc-bg-muted)]" />
            <div className="h-6 w-full rounded bg-[var(--oc-bg-muted)]" />
          </div>
        </div>

        <div className="space-y-3 lg:border-l lg:border-[var(--oc-border)] lg:pl-8">
          <div className="h-4 w-36 rounded bg-[var(--oc-bg-muted)]" />
          <div className="h-3.5 w-56 rounded bg-[var(--oc-bg-muted)]" />
          <div className="space-y-2.5 pt-2">
            <div className="h-10 w-full rounded bg-[var(--oc-bg-muted)]" />
            <div className="h-10 w-full rounded bg-[var(--oc-bg-muted)]" />
            <div className="h-10 w-full rounded bg-[var(--oc-bg-muted)]" />
          </div>
        </div>
      </div>

      {/* Full-Width Civic Ledger Skeleton */}
      <div className="pt-7">
        <div className="flex gap-6 border-b border-[var(--oc-border)] pb-3">
          <div className="h-4 w-16 rounded bg-[var(--oc-bg-muted)]" />
          <div className="h-4 w-20 rounded bg-[var(--oc-bg-muted)]" />
          <div className="h-4 w-24 rounded bg-[var(--oc-bg-muted)]" />
          <div className="h-4 w-12 rounded bg-[var(--oc-bg-muted)]" />
        </div>
        <div className="mt-4 space-y-4">
          <div className="h-14 w-full rounded bg-[var(--oc-bg-muted)]" />
          <div className="h-14 w-full rounded bg-[var(--oc-bg-muted)]" />
          <div className="h-14 w-full rounded bg-[var(--oc-bg-muted)]" />
        </div>
      </div>
    </div>
  );
}
