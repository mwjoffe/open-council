import type {
  DatasetProvenance,
  HealthResponse,
  LookupResponse,
  PatternsResponse,
  PostalCodeEntry,
  VisualsResponse,
} from './types';

const API_BASE = '/api';
const STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true';
const STATIC_BASE = `${import.meta.env.BASE_URL}static-data`;

export interface RollCallSubMotion {
  meeting_date: string;
  committee: string;
  action: string;
  description: string;
  result: string;
  yes: string[];
  no: string[];
  absent: string[];
}

export interface RollCallResponse {
  agenda_item: string;
  title: string;
  url: string;
  sub_motions: RollCallSubMotion[];
}

let postalCache: PostalCodeEntry[] | null = null;
let geoCache: Record<string, unknown> | null = null;
let rollCallCache: Record<string, RollCallResponse> | null = null;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.detail) {
        detail = typeof errBody.detail === 'string' ? errBody.detail : JSON.stringify(errBody.detail);
      }
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

function normalizeFsa(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.slice(0, 3);
}

function topicSlug(topic: string): string {
  return topic.trim().toLowerCase().replace(/\s+/g, '-').replace(/&/g, 'and');
}

async function resolvePostalEntry(postalCode: string): Promise<PostalCodeEntry> {
  const list = await getPostalCodes();
  const fsa = normalizeFsa(postalCode);
  const match = list.find((p) => p.fsa.toUpperCase() === fsa);
  if (!match) {
    throw new Error(`Postal code "${postalCode.trim().toUpperCase()}" not found in Toronto index.`);
  }
  return match;
}

async function loadWardsGeojson(): Promise<Record<string, unknown>> {
  if (!geoCache) {
    geoCache = await fetchJson<Record<string, unknown>>(`${STATIC_BASE}/wards-geojson.json`);
  }
  return geoCache;
}

export async function getHealth(): Promise<HealthResponse> {
  if (STATIC_MODE) {
    return fetchJson<HealthResponse>(`${STATIC_BASE}/health.json`);
  }
  return fetchJson<HealthResponse>(`${API_BASE}/health`);
}

export async function getPostalCodes(): Promise<PostalCodeEntry[]> {
  if (STATIC_MODE) {
    if (postalCache) return postalCache;
    const data = await fetchJson<{ postal_codes: PostalCodeEntry[] }>(`${STATIC_BASE}/postal-codes.json`);
    postalCache = Array.isArray(data.postal_codes) ? data.postal_codes : [];
    return postalCache;
  }
  const data = await fetchJson<PostalCodeEntry[] | { postal_codes: PostalCodeEntry[] }>(
    `${API_BASE}/postal-codes`
  );
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.postal_codes)) return data.postal_codes;
  return [];
}

export async function getDatasets(): Promise<DatasetProvenance[]> {
  if (STATIC_MODE) {
    const data = await fetchJson<{ datasets: DatasetProvenance[] }>(`${STATIC_BASE}/datasets.json`);
    return Array.isArray(data.datasets) ? data.datasets : [];
  }
  const data = await fetchJson<DatasetProvenance[] | { datasets: DatasetProvenance[] }>(
    `${API_BASE}/datasets`
  );
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.datasets)) return data.datasets;
  return [];
}

export interface LookupParams {
  postalCode: string;
  topic: string;
  radiusKm: number;
  years: number;
}

export async function lookupCouncil(params: LookupParams): Promise<LookupResponse> {
  if (STATIC_MODE) {
    const entry = await resolvePostalEntry(params.postalCode);
    const ward = Number(entry.ward_number || 13);
    const topics = params.topic
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    const primaryTopic = topics[0] || 'cycling';
    const slug = topicSlug(primaryTopic);

    let data: LookupResponse;
    if (ward === 13 && topics.length === 1) {
      try {
        data = await fetchJson<LookupResponse>(`${STATIC_BASE}/lookup/w13-${slug}.json`);
      } catch {
        data = await fetchJson<LookupResponse>(`${STATIC_BASE}/lookup/w13-cycling.json`);
      }
    } else {
      data = await fetchJson<LookupResponse>(`${STATIC_BASE}/lookup/w${ward}-cycling.json`);
    }

    const geo = await loadWardsGeojson();
    const wardGeo = geo[String(ward)] ?? null;
    return {
      ...data,
      query: {
        ...data.query,
        postal_code: params.postalCode.trim().toUpperCase(),
        fsa: entry.fsa.toUpperCase(),
        neighborhood: entry.neighborhood || data.query.neighborhood,
        center: { lat: entry.lat, lng: entry.lng },
        ward_geojson: wardGeo as LookupResponse['query']['ward_geojson'],
      },
    };
  }

  const qs = new URLSearchParams({
    postal_code: params.postalCode.trim(),
    topic: params.topic.trim(),
    radius_km: String(params.radiusKm),
    years: String(params.years),
  });
  return fetchJson<LookupResponse>(`${API_BASE}/lookup?${qs.toString()}`);
}

export async function getPatterns(params: {
  postalCode: string;
  topic: string;
  years: number;
}): Promise<PatternsResponse> {
  if (STATIC_MODE) {
    const entry = await resolvePostalEntry(params.postalCode);
    const ward = Number(entry.ward_number || 13);
    const data = await fetchJson<PatternsResponse>(`${STATIC_BASE}/patterns/w${ward}.json`);
    const parsedTopics = params.topic
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    return {
      ...data,
      query: {
        ...data.query,
        postal_code: params.postalCode.trim().toUpperCase(),
        fsa: entry.fsa.toUpperCase(),
        neighborhood: entry.neighborhood || data.query.neighborhood,
        topic: parsedTopics.join(',') || data.query.topic,
        topics: parsedTopics.length > 0 ? parsedTopics : data.query.topics,
      },
    };
  }

  const qs = new URLSearchParams({
    postal_code: params.postalCode.trim(),
    topic: params.topic.trim(),
    years: String(params.years),
  });
  return fetchJson<PatternsResponse>(`${API_BASE}/patterns?${qs.toString()}`);
}

export async function getVisuals(params: {
  postalCode: string;
  topic: string;
  years: number;
}): Promise<VisualsResponse> {
  if (STATIC_MODE) {
    const entry = await resolvePostalEntry(params.postalCode);
    const ward = Number(entry.ward_number || 13);
    const [data, geo] = await Promise.all([
      fetchJson<VisualsResponse>(`${STATIC_BASE}/visuals/w${ward}.json`),
      loadWardsGeojson(),
    ]);
    return {
      ...data,
      query: {
        ...data.query,
        postal_code: params.postalCode.trim().toUpperCase(),
        fsa: entry.fsa.toUpperCase(),
        neighborhood: entry.neighborhood || data.query.neighborhood,
      },
      choropleth: {
        ...data.choropleth,
        wards: data.choropleth.wards.map((w) => ({
          ...w,
          geojson: (geo[String(w.ward_number)] ?? null) as typeof w.geojson,
        })),
      },
    };
  }

  const qs = new URLSearchParams({
    postal_code: params.postalCode.trim(),
    topic: params.topic.trim(),
    years: String(params.years),
  });
  return fetchJson<VisualsResponse>(`${API_BASE}/visuals?${qs.toString()}`);
}

export async function getVoteRollCall(agendaItem: string): Promise<RollCallResponse> {
  if (STATIC_MODE) {
    if (!rollCallCache) {
      rollCallCache = await fetchJson<Record<string, RollCallResponse>>(`${STATIC_BASE}/roll-calls.json`);
    }
    const found = rollCallCache[agendaItem];
    if (!found) {
      throw new Error(`No roll-call votes found for ${agendaItem}.`);
    }
    return found;
  }
  return fetchJson<RollCallResponse>(`${API_BASE}/votes/${encodeURIComponent(agendaItem)}/roll-call`);
}

export async function exportBriefMarkdown(params: LookupParams): Promise<string> {
  if (STATIC_MODE) {
    const d = await lookupCouncil(params);
    const lines = [
      `# Open Council Brief — ${d.query.fsa} (${d.councillor.ward_name})`,
      '',
      `**Councillor:** ${d.councillor.name}  `,
      `**Topic:** ${d.query.topic}  `,
      `**Radius:** ${d.query.radius_km} km · **Window:** ${d.query.years} years`,
      '',
      '## 3-Sentence Summary',
      '',
      d.summary.text,
      '',
      '## Sources',
      '',
      ...d.summary.citations.map((c) => `- **[${c.id}]** ${c.label} — ${c.title} (${c.date}) ${c.url}`),
    ];
    return lines.join('\n');
  }

  const qs = new URLSearchParams({
    postal_code: params.postalCode.trim(),
    topic: params.topic.trim(),
    radius_km: String(params.radiusKm),
    years: String(params.years),
    format: 'markdown',
  });
  const res = await fetch(`${API_BASE}/export?${qs.toString()}`);
  if (!res.ok) {
    throw new Error(`Export failed (${res.status})`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const body = await res.json();
    if (typeof body === 'string') return body;
    if (body?.markdown) return body.markdown;
    if (body?.content) return body.content;
    return JSON.stringify(body, null, 2);
  }
  return res.text();
}
