# Open Council — SQLite Database Schema & Provenance

- **Database path:** `/Users/michaelmini/.gemini/antigravity/scratch/open-council/data/open_council.db` (28.43 MB)
- **Generated (UTC):** `2026-12-19T22:45:38.723746+00:00`
- **Source API:** `https://ckan0.cf.opendata.inter.prod-toronto.ca/api/3/action/`
- **Data policy:** 100% real City of Toronto Open Data records. Zero fabricated votes, lobbyists, or applications.

## Table Row Counts & Date Ranges

| Table | Rows | Date Range |
| --- | ---: | --- |
| `datasets` | 6 | metadata |
| `wards` | 25 | 25-ward model (GeoJSON) |
| `councillors` | 26 | 2026-2030 active roster (+ 2022-2026 mapping) |
| `postal_codes` | 101 | Toronto FSAs |
| `votes` | 22,138 | `2024-12-02` to `2026-12-10` |
| `agendas` | 556 | `2024-12-02` to `2026-12-10` |
| `lobbyist_entries` | 16,238 | `2024-01-02` to `2026-12-18` |
| `development_applications` | 1,683 | `2022-01-06` to `2026-12-03` |

## Normalized Tables

- **`datasets`**: `(id, slug, title, package_url, resource_url, last_fetched, row_count, notes)`
- **`wards`**: `(ward_number, ward_name, centroid_lat, centroid_lng, geojson)`
- **`councillors`**: `(id, name, ward_number, ward_name, email, phone, website, source_url)` — `ward_number = 0` denotes the Mayor (city-wide).
- **`postal_codes`**: `(fsa, neighborhood, ward_number, ward_name, lat, lng, source)` — verified via point-in-polygon against City Wards GeoJSON and real Development Applications address centroids.
- **`votes`**: `(id, agenda_item, title, committee, meeting_date, motion_text, councillor_name, ward_number, vote, tally, result, url, source_dataset, raw_ref)`
- **`agendas`**: `(id, agenda_item, title, committee, meeting_date, summary, decision_status, ward_mentions, url, source_dataset)` — `ward_mentions` is a JSON array of ward ints.
- **`lobbyist_entries`**: `(id, registration_number, lobbyist_name, client_name, subject_matter, subject_category, communication_date, target_office, linked_ward, url, source_dataset)`
- **`development_applications`**: `(id, app_id, address, app_type, status, description, ward_number, lat, lng, submitted_date, url, source_dataset)` — `lat`/`lng` are WGS84 converted from MTM Zone 10 (EPSG:2952).

## Full-Text Search (FTS5) Virtual Tables

- `votes_fts(agenda_item, title, motion_text, committee)` -> `content='votes', content_rowid='id'`
- `agendas_fts(agenda_item, title, summary, committee)` -> `content='agendas', content_rowid='id'`
- `lobbyist_fts(lobbyist_name, client_name, subject_matter, subject_category, target_office)` -> `content='lobbyist_entries', content_rowid='id'`
- `dev_apps_fts(app_id, address, app_type, status, description)` -> `content='development_applications', content_rowid='id'`

## City of Toronto Open Data Sources

- **Wards and Elected Councillors** (`wards-and-elected-councillors`, 25 rows): https://open.toronto.ca/dataset/wards-and-elected-councillors/
  - Resource: `https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/a2a33cd7-877e-4b68-af54-dfe8a6b53170/resource/8d621291-bc8e-482c-ada4-e32c52d6dbdf/download/ward-and-elected-councillor-4326.geojson`
  - Notes: 25-ward model GeoJSON polygons paired with active elected councillors (source updated 2026-11).
- **Elected Officials' Contact Information** (`elected-officials-contact-information`, 26 rows): https://open.toronto.ca/dataset/elected-officials-contact-information/
  - Resource: `https://ckan0.cf.opendata.inter.prod-toronto.ca/datastore/dump/fd371915-7a1d-4b29-8d4c-51361d3c6d12`
  - Notes: Official Mayor and 25 Ward Councillors contact directory (2026-2030 + 2022-2026 name mapping).
- **Development Applications** (`development-applications`, 1,683 rows): https://open.toronto.ca/dataset/development-applications/
  - Resource: `https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/0aa7e480-9b48-4919-98e0-6af7615b7809/resource/77f8a66a-bd43-40e6-b6c9-12a2b03a5032/download/development-applications.csv`
  - Notes: Filtered to applications submitted >= 2024-01-01 or still active (>= 2022-01-01) with valid WGS84 coordinates (converted from MTM Zone 10).
- **Members of Toronto City Council - Voting Record** (`members-of-toronto-city-council-voting-record`, 22,138 rows): https://open.toronto.ca/dataset/members-of-toronto-city-council-voting-record/
  - Resource: `https://ckan0.cf.opendata.inter.prod-toronto.ca/datastore/dump/f3177e43-eb5a-43f1-99e3-e252774634cd`
  - Notes: Roll-call votes >= 2024-12-01 from 2022-2026 and 2026-2030 council terms, linked to TMMIS agenda items.
- **Committee & Council Agendas (TMMIS Items + Meeting Schedules)** (`city-council-and-committees-meeting-schedule-reports`, 556 rows): https://open.toronto.ca/dataset/city-council-and-committees-meeting-schedule-reports/
  - Resource: `https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/3bfab808-105b-45ab-8d92-cf1916594653/resource/de912ecb-4f78-4688-bcf0-3da3f2a407dd/download/meeting-schedule-all-committees-2022-2026.csv`
  - Notes: Distinct TMMIS agenda items synthesized from >= 2024-12-01 voting record with direct secure.toronto.ca/council/agenda-item.do links.
- **Lobbyist Registry** (`lobbyist-registry`, 16,238 rows): https://open.toronto.ca/dataset/lobbyist-registry/
  - Resource: `https://ckan0.cf.opendata.inter.prod-toronto.ca/dataset/6a87b8bf-f4df-4762-b5dc-bf393336687b/resource/94c1fe59-7247-4b92-b213-950f71e04aff/download/lobbyactivity.zip`
  - Notes: Active City of Toronto Lobbyist Registry communications & subject matters filtered to 2024-01-01 onward.

## Key Caveats for Backend Queries

- `votes.ward_number = 0` represents the Mayor (Olivia Chow). Filter `ward_number = :w` for the local ward councillor.
- `lobbyist_entries.linked_ward` is only populated when a communication explicitly targets a ward office, ward councillor, or mentions a ward/ward name in the particulars. Many city-wide filings have `linked_ward IS NULL` and should be matched by keyword/topic.
- `development_applications` coordinates are converted from MTM Zone 10 (NAD83 / EPSG:2952) to WGS84; a small fraction of legacy records in NAD27 differ by ~20m, which is negligible for 0.5–2 km Haversine queries.
- `agendas` items are derived from real roll-call items in the Voting Record and link directly to `https://secure.toronto.ca/council/agenda-item.do?item=<agenda_item>`.
