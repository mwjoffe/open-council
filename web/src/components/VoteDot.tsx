import { classifyVote, voteLabel } from '../utils/format';

export function VoteDot({ vote }: { vote: string | null | undefined }) {
  const cat = classifyVote(vote);
  if (cat === 'yes') {
    return (
      <span
        aria-hidden="true"
        className="inline-block size-1.5 shrink-0 rounded-full bg-[var(--oc-dot-yes)]"
      />
    );
  }
  if (cat === 'no') {
    return (
      <span
        aria-hidden="true"
        className="inline-block size-1.5 shrink-0 rounded-full bg-[var(--oc-dot-no)]"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-block size-1.5 shrink-0 rounded-full border-[1.5px] border-[var(--oc-dot-absent)]"
    />
  );
}

export function VoteStatus({
  vote,
  className = '',
}: {
  vote: string | null | undefined;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`}>
      <VoteDot vote={vote} />
      <span className="font-medium text-[var(--oc-ink)]">{voteLabel(vote)}</span>
    </span>
  );
}
