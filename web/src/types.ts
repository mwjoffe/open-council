import type { GeoJsonObject } from 'geojson';

export interface Coordinates {
  lat: number;
  lng: number;
}

export interface QueryMeta {
  postal_code: string;
  fsa: string;
  topic: string;
  topics?: string[];
  radius_km: number;
  years: number;
  center: Coordinates;
  neighborhood: string;
  ward_geojson?: GeoJsonObject | null;
}

export interface CouncillorInfo {
  name: string;
  ward_number: number;
  ward_name: string;
  email: string | null;
  phone: string | null;
  website: string | null;
  source_url: string | null;
}

export interface CitationItem {
  id: number;
  label: string;
  title: string;
  vote: string | null;
  date: string | null;
  tally: string | null;
  kind: string;
  url: string | null;
  snippet: string;
}

export interface SummaryBlock {
  sentences: string[];
  text: string;
  mode: string;
  verified: boolean;
  citations: CitationItem[];
}

export interface LobbyistLinkCompact {
  id?: number;
  lobbyist_name?: string;
  client?: string;
  subject_matter?: string;
  date?: string | null;
  registration_number?: string;
  match_reason?: string;
  match_confidence?: string | number;
  url?: string | null;
}

export interface MotionRecord {
  id: number;
  agenda_item: string;
  title: string;
  date: string | null;
  committee: string | null;
  councillor_name?: string;
  councillor_vote: string;
  tally: string | null;
  result: string | null;
  distance_km: number | null;
  match_score: number;
  spatial_reason: string;
  lobbyist_links: LobbyistLinkCompact[];
  url: string | null;
  plain_excerpt: string;
  matched_topics?: string[];
  lat?: number | null;
  lng?: number | null;
  matched_address?: string | null;
}

export interface LobbyistEntry {
  id: number;
  lobbyist_name: string;
  client: string;
  subject_matter: string;
  date: string | null;
  registration_number: string;
  linked_item: string | null;
  match_reason: string;
  match_confidence: string | number;
  url: string | null;
}

export interface LinkedMotionRef {
  agenda_item: string;
  title: string;
  councillor_vote?: string;
  date?: string | null;
  url?: string | null;
}

export interface LinkedLobbyistRef {
  registration_number: string;
  client?: string;
  lobbyist_name?: string;
  url?: string | null;
}

export interface DevelopmentApplication {
  id: number;
  app_id?: string | null;
  address: string;
  application_type: string;
  status: string;
  description: string;
  lat: number;
  lng: number;
  distance_km: number;
  submitted_date: string | null;
  url: string | null;
  is_vote_linked?: boolean;
  topic_relevant?: boolean;
  linked_motions?: LinkedMotionRef[];
  linked_lobbyists?: LinkedLobbyistRef[];
}

export interface LookupStats {
  total_motions_matched: number;
  yes_votes: number;
  no_votes: number;
  absent_votes: number;
  lobbyist_links_count: number;
  dev_apps_in_radius: number;
  vote_linked_dev_apps?: number;
  topic_relevant_dev_apps?: number;
}

export interface LookupResponse {
  query: QueryMeta;
  councillor: CouncillorInfo;
  summary: SummaryBlock;
  motions: MotionRecord[];
  lobbyist_entries: LobbyistEntry[];
  development_applications: DevelopmentApplication[];
  topics_available: string[];
  stats: LookupStats;
}

export interface PostalCodeEntry {
  fsa: string;
  neighborhood: string;
  ward_number: number;
  ward_name: string;
  lat: number;
  lng: number;
  source?: string;
}

export interface DatasetProvenance {
  id?: string | number;
  slug?: string;
  title: string;
  package_url: string | null;
  resource_url: string | null;
  last_fetched: string | null;
  row_count: number;
  notes?: string | null;
}

export interface HealthResponse {
  status: string;
  db_ready?: boolean;
  db_exists?: boolean;
  datasets?: number;
  table_counts?: Record<string, number>;
  counts?: Record<string, number>;
  total_records?: number;
  [key: string]: unknown;
}

export type WorkspaceView = 'patterns' | 'visuals' | 'library';

export interface TermCouncillorSpan {
  name: string;
  votes: number;
  first_date: string | null;
  last_date: string | null;
}

export interface PatternsBaseline {
  total_motions_city: number;
  contested_motions_city: number;
  unanimous_rate_pct: number;
  seat_votes_in_window: number;
  seat_contested_votes: number;
  mayor_name: string;
  mayor_alignment_pct: number;
  mayor_alignment_shared: number;
  council_avg_mayor_alignment_pct: number;
  mayor_alignment_rank: number;
  mayor_alignment_total_wards: number;
  attendance_pct: number;
  council_avg_attendance_pct: number;
  term_councillors: TermCouncillorSpan[];
}

export interface PatternInsight {
  id: string;
  kind: 'alignment' | 'dissent' | 'lobbying' | 'deviation' | 'attendance' | 'bloc' | string;
  metric: string;
  headline: string;
  detail: string;
  evidence_agenda_item?: string | null;
  evidence_topic?: string | null;
  action_label?: string | null;
}

export interface AlignmentPeer {
  name: string;
  ward_number: number;
  ward_name: string;
  agreement_pct: number;
  agree: number;
  shared: number;
  is_mayor: boolean;
}

export interface ContestedVoteItem {
  agenda_item: string;
  title: string;
  meeting_date: string | null;
  committee: string | null;
  motion_action?: string | null;
  councillor_name: string;
  councillor_vote: string;
  mayor_vote?: string | null;
  result: string | null;
  yes_count: number;
  no_count: number;
  absent_count: number;
  margin: number;
  tags: string[];
  topics: string[];
  url: string | null;
}

export interface RepeatLobbyClient {
  client: string;
  lobbyist_name: string;
  filings_count: number;
  contested_votes_touched: number;
  sample_registration: string;
  sample_agenda_item: string;
  sample_days_before: number;
  url: string | null;
}

export interface PreVoteLobbyEvent {
  registration_number: string;
  lobbyist_name: string;
  client: string;
  subject_matter: string;
  communication_date: string | null;
  vote_date: string | null;
  days_before: number;
  agenda_item: string;
  motion_title: string;
  councillor_vote: string;
  result: string | null;
  match_reason: string;
  url: string | null;
}

export interface PreVoteLobbyingBlock {
  window_days: number;
  total_filings_in_window: number;
  unique_clients: number;
  note: string;
  repeat_clients: RepeatLobbyClient[];
  events: PreVoteLobbyEvent[];
}

export interface TopicProfileItem {
  topic: string;
  seat_yes_pct: number;
  seat_no_pct: number;
  seat_contested_count: number;
  council_yes_pct: number;
  council_contested_count: number;
  deviation_pts: number;
}

export interface QuarterlyTrendPoint {
  quarter: string;
  contested_votes: number;
  mayor_alignment_pct: number;
  attendance_pct: number;
  councillor_names: string[];
}

export interface PatternsResponse {
  query: {
    postal_code: string;
    fsa: string;
    topic: string;
    topics?: string[];
    years: number;
    neighborhood: string;
  };
  councillor: {
    name: string;
    ward_number: number;
    ward_name: string;
    email: string | null;
    phone: string | null;
    website: string | null;
    source_url?: string | null;
  };
  baseline: PatternsBaseline;
  insights: PatternInsight[];
  alignment: {
    allies: AlignmentPeer[];
    opponents: AlignmentPeer[];
    spectrum: AlignmentPeer[];
  };
  contested_votes: ContestedVoteItem[];
  pre_vote_lobbying: PreVoteLobbyingBlock;
  topic_profile: TopicProfileItem[];
  quarterly_trend: QuarterlyTrendPoint[];
}

export interface LandscapePoint {
  ward_number: number;
  ward_name: string;
  name: string;
  is_mayor: boolean;
  is_selected: boolean;
  x: number;
  y: number;
  agreement_with_seat_pct: number;
  agree: number;
  shared: number;
  mayor_alignment_pct: number;
  attendance_pct: number;
  contested_votes: number;
  top_allies: number[];
}

export interface HeatmapAxisSeat {
  ward_number: number;
  short_label: string;
  name: string;
  ward_name: string;
  is_mayor: boolean;
  agreement_with_seat_pct: number;
}

export interface HeatmapCell {
  pct: number;
  agree: number;
  shared: number;
}

export interface ChoroplethWard {
  ward_number: number;
  ward_name: string;
  councillor_name: string;
  agreement_pct: number;
  agree: number;
  shared: number;
  mayor_alignment_pct: number;
  is_selected: boolean;
  centroid_lat: number;
  centroid_lng: number;
  geojson: GeoJsonObject;
}

export interface MarginSampleItem {
  agenda_item: string;
  title: string;
  result: string | null;
  councillor_vote: string;
  is_minority: boolean;
  meeting_date: string | null;
  url?: string | null;
}

export interface MarginBin {
  id: string;
  label: string;
  total_city: number;
  seat_voted: number;
  seat_majority: number;
  seat_minority: number;
  sample_items: MarginSampleItem[];
}

export interface MonthlyLobbyingPoint {
  month: string;
  label: string;
  contested_votes: number;
  pre_vote_filings: number;
  top_client: string;
  sample_agenda_item: string;
  sample_title: string;
  is_spike: boolean;
}

export interface VisualsResponse {
  query: {
    postal_code: string;
    fsa: string;
    topic: string;
    topics?: string[];
    years: number;
    ward_number: number;
    neighborhood: string;
  };
  councillor: {
    name: string;
    ward_number: number;
    ward_name: string;
  };
  landscape: {
    method: string;
    variance_explained_pct: number;
    points: LandscapePoint[];
  };
  heatmap: {
    order: HeatmapAxisSeat[];
    cells: HeatmapCell[][];
    min_pct: number;
    max_pct: number;
  };
  choropleth: {
    wards: ChoroplethWard[];
  };
  margin_distribution: {
    bins: MarginBin[];
  };
  monthly_lobbying: {
    months: MonthlyLobbyingPoint[];
  };
}
