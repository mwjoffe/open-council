export type VoteCategory = 'yes' | 'no' | 'absent' | 'other';

export function classifyVote(vote: string | null | undefined): VoteCategory {
  if (!vote) return 'other';
  const v = vote.trim().toLowerCase();
  if (v === 'yes' || v === 'in favour' || v === 'yea' || v === 'carried' || v.startsWith('yes')) {
    return 'yes';
  }
  if (v === 'no' || v === 'against' || v === 'nay' || v.startsWith('no')) {
    return 'no';
  }
  if (v.includes('absent') || v.includes('declared interest') || v.includes('excused') || v.includes('vacant')) {
    return 'absent';
  }
  return 'other';
}

export function voteLabel(vote: string | null | undefined): string {
  const cat = classifyVote(vote);
  if (cat === 'yes') return 'Yes';
  if (cat === 'no') return 'No';
  if (cat === 'absent') return 'Absent';
  return vote?.trim() || 'Recorded';
}

export function formatTally(tally: string | null | undefined): string | null {
  if (!tally) return null;
  return tally.trim().replace(/(\d+)\s*-\s*(\d+)/g, '$1–$2');
}

export function formatDate(raw: string | null | undefined): string {
  if (!raw) return 'Date unavailable';
  const cleaned = raw.split('T')[0];
  const parsed = new Date(`${cleaned}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString('en-CA', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function formatMonthYear(raw: string | null | undefined): string {
  if (!raw) return '';
  const parsed = new Date(`${raw.split('T')[0]}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString('en-CA', { year: 'numeric', month: 'short' });
}

export function formatYearOnly(raw: string | null | undefined): string {
  if (!raw) return '';
  const m = raw.match(/\b(20\d{2})\b/);
  return m ? m[1] : '';
}

const APP_TYPE_LABELS: Record<string, string> = {
  SA: 'Site Plan',
  OZ: 'Rezoning',
  CD: 'Condominium',
  SB: 'Subdivision',
  PL: 'Part Lot Control',
  MV: 'Minor Variance',
  CO: 'Consent',
};

export function appTypeLabel(code: string | null | undefined): string {
  if (!code) return 'Planning Filing';
  return APP_TYPE_LABELS[code.trim().toUpperCase()] || code;
}

// Repairs stray Windows-1252 punctuation that leaks through some City CSV exports
export function cleanText(s: string | null | undefined): string {
  return (s || '')
    .replace(/\u0092/g, '’')
    .replace(/\u0091/g, '‘')
    .replace(/[\u0093\u0094]/g, '"')
    .replace(/\u0096/g, '–')
    .replace(/\u0097/g, '—')
    .replace(/\s+/g, ' ')
    .trim();
}

const UPPER_TOKENS = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW', 'ON', 'TTC', 'GO']);
const LOWER_WORDS = new Set(['and', 'at', 'of', 'the', 'to']);

/**
 * Formats municipal street addresses in clean human title-case and strips
 * redundant trailing postal FSA tags like "(M5A)".
 */
export function humanizeAddress(raw: string | null | undefined): string {
  if (!raw) return '';
  const stripped = cleanText(raw)
    .replace(/\s*\([M][0-9][A-Z]\)\s*$/i, '')
    .trim();
  if (!stripped) return '';

  // If already mixed-case (has both upper and lower letters) and no ALL-CAPS words >= 4 chars, keep clean
  const words = stripped.split(/\s+/);
  return words
    .map((word, idx) => {
      const bare = word.replace(/^[([{]+|[)\]},.;:]+$/g, '');
      const prefix = word.slice(0, word.indexOf(bare));
      const suffix = word.slice(word.indexOf(bare) + bare.length);
      if (!bare) return word;

      const upper = bare.toUpperCase();
      if (UPPER_TOKENS.has(upper)) {
        return `${prefix}${upper}${suffix}`;
      }
      // Ordinals like 1ST, 2ND, 3RD, 4TH or unit ranges like 134A
      if (/^\d+(ST|ND|RD|TH)$/i.test(bare)) {
        return `${prefix}${bare.toLowerCase()}${suffix}`;
      }
      if (/^\d+[A-Z]$/i.test(bare)) {
        return `${prefix}${upper}${suffix}`;
      }
      const lower = bare.toLowerCase();
      if (idx > 0 && LOWER_WORDS.has(lower)) {
        return `${prefix}${lower}${suffix}`;
      }
      // Hyphenated or slash-separated segments (e.g. St-Clair)
      const cased = lower
        .split(/([-/'’])/)
        .map((part) => {
          if (!part || /^[-/'’]$/.test(part)) return part;
          if (part.startsWith('mc') && part.length > 2) {
            return `Mc${part.charAt(2).toUpperCase()}${part.slice(3)}`;
          }
          return `${part.charAt(0).toUpperCase()}${part.slice(1)}`;
        })
        .join('');
      return `${prefix}${cased}${suffix}`;
    })
    .join(' ');
}

const ATTRIBUTION_RE = /\s+[-–—]\s+by\s+((?:Councillor|Mayor|Deputy Mayor)\b.+)$/i;

/**
 * Splits noisy TMMIS "- by Councillor X, seconded by Councillor Y" tails
 * from the primary motion headline so ledger rows read cleanly.
 */
export function splitMotionTitle(raw: string | null | undefined): {
  headline: string;
  attribution: string | null;
} {
  const cleaned = cleanText(raw);
  const match = cleaned.match(ATTRIBUTION_RE);
  if (!match || match.index === undefined) {
    return { headline: cleaned, attribution: null };
  }
  return {
    headline: cleaned.slice(0, match.index).trim(),
    attribution: `Moved by ${match[1].trim()}`,
  };
}

export function humanizeCitationTitle(kind: string, label: string, title: string): string {
  const cleanedTitle = cleanText(title);
  if (kind === 'vote') {
    return splitMotionTitle(cleanedTitle).headline;
  }
  if (kind === 'development') {
    const normLabel = humanizeAddress(label);
    const codeMatch = cleanedTitle.match(/^([A-Z]{2})\s+at\s+(.+)$/i);
    if (codeMatch) {
      const typeLabel = appTypeLabel(codeMatch[1]);
      const addr = humanizeAddress(codeMatch[2]);
      if (addr.toLowerCase() === normLabel.toLowerCase()) {
        return `${typeLabel} Application`;
      }
      return `${typeLabel} · ${addr}`;
    }
    // Strip trailing "at <address>" when label already displays the address
    const atIdx = cleanedTitle.toLowerCase().lastIndexOf(' at ');
    if (atIdx > 0) {
      const prefix = cleanedTitle.slice(0, atIdx).trim();
      const addrPart = humanizeAddress(cleanedTitle.slice(atIdx + 4));
      if (normLabel && addrPart.toLowerCase() === normLabel.toLowerCase()) {
        return prefix;
      }
    }
    return humanizeAddress(cleanedTitle);
  }
  return cleanedTitle;
}

export function shortNeighborhood(neighborhood: string | null | undefined): string {
  if (!neighborhood) return '';
  return neighborhood.split('/')[0].trim();
}

export function formatTopicDisplay(topic: string | null | undefined): string {
  const cleaned = (topic || '').trim();
  if (!cleaned) return 'Issue';
  return cleaned
    .split(/\s+/)
    .map((w) => `${w.charAt(0).toUpperCase()}${w.slice(1)}`)
    .join(' ');
}

export function parseTopics(raw: string | string[] | null | undefined): string[] {
  const parts = Array.isArray(raw) ? raw : (raw || '').split(',');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const t = p.trim().toLowerCase();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

/** "cycling,transit" -> "Cycling & Transit"; 3+ -> "Cycling, Rent & Transit". */
export function formatTopicsLabel(raw: string | string[] | null | undefined): string {
  const topics = parseTopics(raw).map(formatTopicDisplay);
  if (topics.length === 0) return 'Issue';
  if (topics.length === 1) return topics[0];
  return `${topics.slice(0, -1).join(', ')} & ${topics[topics.length - 1]}`;
}

/** Plain-prose variant for sentences: "cycling and transit". */
export function formatTopicsProse(raw: string | string[] | null | undefined): string {
  const topics = parseTopics(raw);
  if (topics.length <= 1) return topics[0] || 'this issue';
  if (topics.length === 2) return `${topics[0]} and ${topics[1]}`;
  return `${topics.slice(0, -1).join(', ')}, and ${topics[topics.length - 1]}`;
}

/**
 * Normalizes ALL-CAPS registrant names (e.g. "KRISTINE ZWICKER" -> "Kristine Zwicker")
 * while leaving mixed-case names ("Deirdre McCracken") untouched.
 */
export function humanizePersonName(raw: string | null | undefined): string {
  const cleaned = cleanText(raw);
  if (!cleaned) return '';
  const lettersOnly = cleaned.replace(/[^A-Za-z]/g, '');
  if (!lettersOnly || lettersOnly !== lettersOnly.toUpperCase()) {
    return cleaned;
  }
  return cleaned
    .toLowerCase()
    .replace(/(^|[\s-/'’])([a-z])/g, (_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`)
    .replace(/\bMc([a-z])/g, (_, ch: string) => `Mc${ch.toUpperCase()}`);
}

export function escapeHtml(s: string | null | undefined): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatDistance(km: number | null | undefined): string {
  if (km === null || km === undefined || Number.isNaN(km)) return 'Ward-wide';
  const meters = km * 1000;
  if (meters < 15) return 'steps';
  if (km < 1) {
    const rounded = Math.max(10, Math.round(meters / 10) * 10);
    return `${rounded} m`;
  }
  return `${km.toFixed(1).replace(/\.0$/, '')} km`;
}

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '0';
  return n.toLocaleString('en-CA');
}

export function safeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return null;
}

export function buildLocalMarkdownBrief(params: {
  postalCode: string;
  neighborhood: string;
  wardLabel: string;
  councillorName: string;
  topic: string;
  summaryText: string;
  citations: Array<{
    id: number;
    label: string;
    title: string;
    vote: string | null;
    date: string | null;
    tally: string | null;
    url: string | null;
  }>;
}): string {
  const lines = [
    `# Open Council — ${params.postalCode} (${params.neighborhood})`,
    '',
    `- **Issue:** ${params.topic}`,
    `- **Ward:** ${params.wardLabel}`,
    `- **Councillor:** ${params.councillorName}`,
    '',
    '## Brief',
    '',
    params.summaryText,
    '',
    '## Sources',
    '',
    ...params.citations.map((c) => {
      const meta = [
        c.date ? formatDate(c.date) : null,
        c.vote ? `Vote: ${c.vote}` : null,
        c.tally ? `Tally: ${c.tally}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const link = c.url ? ` — [Official Record](${c.url})` : '';
      return `[${c.id}] **${c.label || c.title}**${meta ? ` (${meta})` : ''}${link}`;
    }),
  ];
  return lines.join('\n');
}
