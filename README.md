# Open Council

**Proof of concept for discovering patterns and insights in public municipal councillor voting records** — built on real City of Toronto Open Data (`open.toronto.ca`).

Instead of another static table of roll-call votes, **Open Council** layers a statistical pattern-discovery and visualization engine directly on top of a browsable civic record library.

![Open Council — Toronto 25-Ward Contested-Vote Choropleth](docs/visuals-choropleth.png)

## What It Does

Enter any Toronto postal code (e.g. `M5A`, `M4M`, `M5V`) and one or more civic issues (`cycling`, `transit`, `housing`, `public safety`, `budget`, `roads`, `climate`, `homelessness`, `arts & heritage`, `water & waste`, `seniors & accessibility`, `childcare`, `rent`, `small business`, `parks`, or custom keywords):

### 1. Patterns (`Patterns`)
- **Contested-Vote Mayor Alignment & Rank** — Computed strictly on non-unanimous votes (filtering out rubber-stamp motions where Council votes together).
- **Voting Blocs (Allies & Opponents)** — Pairwise `agree / shared` rates across all 25 wards + the Mayor on contested votes, plotted on a 1D alignment spectrum.
- **Broke-Ranks & Close-Margin Votes** — Flags lone dissents, small-minority votes (`≤4`), and breaks from the Mayor, with inline sub-motion and full councillor roll-call breakdowns.
- **30-Day Pre-Vote Lobbying Window** — Surfaces Lobbyist Registry filings dated `0–30 days` before contested votes and highlights repeat clients (explicitly labeled as timing correlation, not proof of influence).
- **15-Topic Deviation Profile & Quarterly Trend** — Compares a seat's contested-vote `Yes %` against the Council average across all 15 topics, with an explicit low-sample (`<5`) tier and term-transition markers.

![Open Council — Patterns & Insights](docs/patterns-light.png)

### 2. Deep Visualizations (`Visuals`)
- **Toronto 25-Ward Alignment Choropleth** — Pure-SVG GeoJSON map (`cos(43.65°)` corrected) shaded by contested-vote agreement or Mayor alignment; click any ward to switch seats.
- **2D Council Voting Landscape (Classical MDS)** — Symmetric 26×26 eigendecomposition of the contested-vote agreement matrix (`67.4%` variance explained) with ally connectors.
- **26×26 Seriated Coalition Heatmap** — Ideologically ordered matrix so voting blocs cluster along the diagonal, with dynamic `agree / shared` crosshair hover.
- **Vote Margin & Minority Dissent Histogram** — Shows how close Council votes actually are (`1–2` votes through `Unanimous`) and highlights minority dissents with click-to-inspect motions.
- **Monthly Pre-Vote Lobbying & Contested Votes Timeline** — Highlights spike months (`≥ mean + 1σ`) where lobbying surged ahead of contested votes.

![Open Council — 26x26 Seriated Coalition Heatmap](docs/visuals-heatmap.png)

### 3. Record Library (`Library`)
- **Citation-Locked 3-Sentence Brief** — Grounded strictly in real roll-call votes, Lobbyist Registry filings, and vote-linked planning proposals, with inline `[1]`–`[4]` citations and Markdown export.
- **Manual Evidence Ledger** — Filterable `Votes`, `Lobbying`, `Proposals` (defaulting strictly to vote/lobbyist-linked proposals), on-demand `Map`, and `Sources` tabs.

## Data Sources

All data is fetched live from the [City of Toronto Open Data Portal](https://open.toronto.ca/) CKAN API via [`scripts/ingest_toronto.py`](scripts/ingest_toronto.py) (pure Python stdlib, ~5 seconds):

- Members of Toronto City Council – Voting Record
- Lobbyist Registry
- Development Applications
- Committee & Council Agendas / Meeting Metadata
- City Wards GeoJSON (25-ward model)
- Elected Officials Directory

See [`data/SCHEMA.md`](data/SCHEMA.md) for the normalized SQLite + FTS5 schema. No fabricated records are used.

## Architecture

```
open-council/
├── scripts/
│   └── ingest_toronto.py    # Fetches real open.toronto.ca data into SQLite + FTS5
├── server/                  # FastAPI analytics & retrieval engine (pure Python stdlib math)
│   ├── main.py              # REST endpoints (/api/patterns, /api/visuals, /api/lookup, /api/votes/{item}/roll-call, /api/export)
│   ├── patterns.py          # Contested-vote alignment, dissent, 30-day lobbying & topic DNA
│   ├── visuals.py           # 2D Classical MDS, seriated 26x26 matrix, simplified GeoJSON choropleth, spikes
│   ├── retrieval.py         # 15-topic expansion, multi-topic parsing & BM25 scoring
│   ├── lobbyist_linker.py   # FTS5 & keyword/address Lobbyist Registry cross-linker
│   ├── spatial.py           # Postal FSA normalization, Haversine filter & address matching
│   └── synthesizer.py       # Citation-locked 3-sentence brief generator
├── web/                     # React + Vite + TypeScript + Tailwind v4 frontend (pure SVG charts)
└── data/
    └── SCHEMA.md            # SQLite schema & dataset provenance notes
```

## Quick Start

### 1. Ingest Toronto Open Data
```bash
python3 scripts/ingest_toronto.py
```
This creates `data/open_council.db` (~28 MB) in ~5 seconds using live `open.toronto.ca` feeds.

### 2. Run the FastAPI Backend
```bash
python3 -m venv server/.venv
server/.venv/bin/pip install -r server/requirements.txt
server/.venv/bin/uvicorn server.main:app --host 127.0.0.1 --port 8787
```

### 3. Run the Frontend
```bash
cd web
npm install
npm run dev
```
Open `http://127.0.0.1:5173` (Vite proxies `/api` to `http://127.0.0.1:8787`).

## Notes & Limitations

- **Proof of concept:** Pre-vote lobbying timing reflects date proximity between public Lobbyist Registry filings and contested votes — correlation, **not** proof of influence.
- **Agenda text:** Toronto's Open Data voting CSV provides item titles and procedural motion descriptions rather than full staff-report narratives; each vote links directly to the official TMMIS agenda page for the full report.
- **Term transitions:** In wards where councillors changed during the lookback window, seat totals combine votes cast by both representatives and explicitly note the split.

## License

MIT
