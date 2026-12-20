import type {
  DatasetProvenance,
  HealthResponse,
  LookupResponse,
  PatternsResponse,
  PostalCodeEntry,
  VisualsResponse,
} from './types';

const API_BASE = '/api';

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

export async function getHealth(): Promise<HealthResponse> {
  return fetchJson<HealthResponse>(`${API_BASE}/health`);
}

export async function getPostalCodes(): Promise<PostalCodeEntry[]> {
  const data = await fetchJson<PostalCodeEntry[] | { postal_codes: PostalCodeEntry[] }>(
    `${API_BASE}/postal-codes`
  );
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.postal_codes)) return data.postal_codes;
  return [];
}

export async function getDatasets(): Promise<DatasetProvenance[]> {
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
  const qs = new URLSearchParams({
    postal_code: params.postalCode.trim(),
    topic: params.topic.trim(),
    years: String(params.years),
  });
  return fetchJson<VisualsResponse>(`${API_BASE}/visuals?${qs.toString()}`);
}

export async function exportBriefMarkdown(params: LookupParams): Promise<string> {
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
