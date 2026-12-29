# Data snapshot drafts (crime, elections, migration, RUCA)

These are the four datasets the reference report has that the app does not yet collect.
They are all **free, no-key** public data, but none of them is a CORS-enabled browser
API, so each one follows the same pattern as the existing repeater snapshots
(`public/data/repeaters.json`, `public/data/gmrs-repeaters.json`): a small JSON file
built offline from the official public download, shipped in `public/data/`, fetched at
run time with `fetchJson(new URL('data/<file>.json', document.baseURI))`, filtered in
the browser, and degraded gracefully (`facts.<key>.available = false` + a gap line) if
the file is missing.

**Status:** all four are **built** by `scripts/build_snapshots.py` into
`public/data/county-elections.json`, `county-crime.json`, `county-migration.json` and
`ruca.json`, and are loaded by `src/lib/sources/countyContext.ts` (one "County context"
source). Rebuild with `python scripts/build_snapshots.py [--only ruca,elections,migration,crime]`.
**Crime actual source:** the CDE bulk Table 10 archive was not directly downloadable, so
the build uses the Zenodo compilation of FBI CDE reported county offenses (record
23772522, `crime-data.csv`, CC-BY-4.0; 2025, window 2021–2025, with coverage % and
agency count) — a single county row per FIPS: `[fips, violentPer100k, propertyPer100k,
violentCrimes, propertyCrimes, violent5y, property5y, population, coveragePct, agencies]`,
plus a national row. It has no year-over-year series (single year), so the "change vs
prior year" line from the reference is not shown. The civil-unrest/crime matrix row now
sets its likelihood from the county violent-crime rate vs the US rate.

## Conventions for every snapshot

- **File:** `public/data/<name>.json`, written by a one-off build step (a Node or
  Python script that is run manually, not at app runtime).
- **Top level:** `{ "generated": "YYYY-MM-DD", "source": "<dataset name + URL>",
  "licence": "<public domain / CC0 / …>", "note": "<one-line caveat>", "rows": [...] }`.
- **Rows are compact arrays, not objects** (same as the repeater snapshots) to keep the
  payload small; the loader maps them to named objects and adds distances/bearings.
- **Size budget:** ≤ 400 KB per snapshot (gzip on Pages cuts this ~4×). If a dataset is
  bigger, pre-filter it (e.g. drop territories, round numbers, keep only the fields
  listed below).
- **Failure mode:** missing/unparseable file → source returns `status: 'ok'` with a
  single gap line ("snapshot not bundled"), never an error banner.
- **Provenance:** add a row to the README source table and the in-app source list with
  the snapshot's `generated` date, the way Hearham and myGMRS are documented today.

---

## 1. County crime — `public/data/county-crime.json`

| | |
|---|---|
| **Source** | FBI Crime Data Explorer bulk download — "Table 10: Offenses Known to Law Enforcement by State by County" (the CDE *API* requires a free API key; the bulk archive does not) |
| **Download** | <https://cde.ucr.cjis.gov/LATEST/webapp/#/pages/downloads> → "Summary Reporting System / Table 10" ZIP of XLSX files, one year per release |
| **Licence** | Public domain (US federal data) |
| **Grain** | County × year (latest full year; optionally keep previous year for the trend) |

Columns to pull from the Table 10 sheets (per county):

- `fips` (5-digit county FIPS), `county`, `state`, `year`
- `population` (county population reported by agencies)
- `violent` = murder + rape + robbery + aggravated assault; `property` = burglary +
  larceny-theft + motor vehicle theft (+ arson, kept separate if present)
- `agencies` (number of reporting agencies in the county) and `coveragePct` if the
  sheet provides the "population covered" note — useful to flag under-reporting
- Pre-compute `violentRate` and `propertyRate` per 100,000 and a `nationalRate` pair
  in the file header, so the app only has to compare two numbers.
- Keep the previous year's rates (`violentRatePrev`, `propertyRatePrev`) for the
  year-over-year change the reference shows.

Row shape: `[fips, year, population, violent, property, violentRate, propertyRate,
violentRatePrev, propertyRatePrev, agencies]` — ~3,150 counties × ~70 bytes ≈ **220 KB**.

App use: Threat-assessment row "Civil unrest / crime" (currently unscored), a
"Crime (FBI UCR 2023, county)" fact card, and a county-vs-national line in the PDF.
Caveats to print: agency participation varies; 2021 onward is NIBRS-based so rates
are not strictly comparable to older SRS years.

**If the Table 10 archive is not reachable:** fall back to state UCR open-data portals
(52 formats — a per-state adapter is not worth it) and leave the row unscored with a
gap line. Do **not** scrape the CDE web app.

---

## 2. County presidential election results — `public/data/county-elections.json`

| | |
|---|---|
| **Source** | MIT Election Lab–style county returns compiled by `tonmcg/US_County_Level_Election_Results_08-24` (GitHub raw CSV, 2024 file; 2020 file in the same repo for a trend) |
| **Download** | `https://raw.githubusercontent.com/tonmcg/US_County_Level_Election_Results_08-24/master/2024_US_County_Level_Presidential_Results.csv` (also `2020_US_County_Level_Presidential_Results.csv`) |
| **Licence** | Repo is MIT-licensed; the numbers are scraped from news results — cite as "compiled county presidential returns (2024)" and treat as indicative, not canvass-certified |
| **Grain** | County × election year |

Columns (CSV): `state_name, county_fips, county_name, votes_gop, votes_dem,
total_votes, diff, per_gop, per_dem, per_point_diff`. Pull only what is shown:
`[fips, year, total, gopPct (1 decimal), demPct, otherPct, margin]` — ~3,150 rows ×
~40 bytes × 2 years ≈ **260 KB**; bundle 2024 only first (~130 KB) if space matters.

App use: "Political landscape (county presidential vote, 2024)" in the Community
chapter — descriptive only (GOP/DEM share and margin), no judgement or "freedom"
score; plus a note that county totals are unofficial compilations.

**Alternative if that repo disappears:** Harvard Dataverse MEDSL county presidential
returns (public, keyless file download, needs the file ID pinned in the build script).

---

## 3. County migration — `public/data/county-migration.json`

| | |
|---|---|
| **Source** | IRS SOI tax-stats county-to-county migration, tax year 2022–2023 (inflow + outflow CSVs) |
| **Download** | `https://www.irs.gov/pub/irs-soi/countyinflow2223.csv`, `https://www.irs.gov/pub/irs-soi/countyoutflow2223.csv` |
| **Licence** | Public domain (IRS) |
| **Grain** | County (destination row = `y2_*`, origin row = `y1_*`), returns & exemptions (people) & AGI |

The files are flows: each row is an origin→destination pair (`y1_statefips,y1_countyfips,
y2_statefips,y2_countyfips,…,n1,n2,agi`). The build script aggregates per county:

- `inflowReturns`, `inflowPeople`, `inflowAgi` = sum of rows where `y2_*` = county
- `outflowReturns`, `outflowPeople`, `outflowAgi` = sum where `y1_*` = county
- `netPeople = inflowPeople − outflowPeople` (positive = net arrivals)
- Split domestic vs foreign using the total rows the IRS provides (`y2_statefips` 96/97
  totals; treat "US and Foreign" minus "US" as foreign) so the table can show
  "domestic / international" the way the reference does.

Row shape: `[fips, year, inflowPeople, outflowPeople, netPeople, netDomesticPeople,
inflowAgi]` — ~3,143 counties × ~45 bytes ≈ **140 KB**.

App use: "Community stability — net arrivals (IRS SOI 2022→2023)" table in the
Community chapter, plus an input to the Homestead/"community" resilience dimension.
Caveat: only tax-filing households are counted (coverage is high but not universal);
year labels are tax years.

**Live fallback (no snapshot):** ACS table `B07001` (geographical mobility, moved in
the past year) via Census Reporter, already a keyless source in this app — it gives a
same-year in/out proxy without bundling anything, at the cost of a ninth Census request.

---

## 4. USDA Rural-Urban Commuting Area code — `public/data/ruca.json`

| | |
|---|---|
| **Source** | USDA Economic Research Service, 2020 Rural-Urban Commuting Area (RUCA) codes |
| **Download** | ZIP-code file (1.7 MB CSV): `https://www.ers.usda.gov/media/5444/2020-rural-urban-commuting-area-codes-zip-codes.csv?v=10554` · census-tract file (23.9 MB CSV): `https://www.ers.usda.gov/media/5443/2020-rural-urban-commuting-area-codes-census-tracts.csv?v=78146` |
| **Licence** | Public domain (USDA ERS) |
| **Grain** | ZIP code (recommended) or census tract |

Recommended: bundle the **ZIP-code** file, because the geocoder already returns the
study's ZIP/postcode (US) and it is the small file.

- Row shape: `[zip, primaryRuca, secondaryRuca]` — ~42,000 ZIPs × ~10 bytes ≈ **420 KB**;
  drop point ZIPs (`ZIPCodeType = "Post Office"`) if the row count needs cutting.
- Description strings (the `PrimaryRUCA` labels: 1 Metropolitan core … 10 Rural) are
  embedded as a 10-entry lookup in the source module, not repeated per row.
- Lookup: study `location.postcode` → primary RUCA → label (e.g. "4 — Micropolitan
  core"). If the study has no ZIP (coordinates-only input, or the geocoder did not
  return one), try the tract version only if it was bundled; otherwise mark the
  self-sufficiency RUCA line as "not available" with a gap note — do **not** guess.
- Census-tract variant (if chosen instead): [tractFIPS, primaryRuca] ≈ 85,000 rows ≈
  1.5 MB — above the size budget, so only ship it gzipped or filtered to population >
  0; the point→tract lookup reuses the TIGERweb tracts call already made by the
  population source.

App use: "Self-sufficiency" block of the Climate & food chapter (rural-urban class);
also feeds the Homesteader archetype note in the analyst assessment.

---

## Suggested order

1. **Elections** and **RUCA** — single small CSV each, one fetch, no aggregation; quickest win.
2. **Migration** — two CSVs and a group-by (one afternoon).
3. **Crime** — the Table 10 archive is XLSX-in-ZIP and needs an annual manual refresh; build last.

All four are additive: each is a new key in `facts`, one row in `SOURCE_DEFS`, one fact
card, one PDF section. They do not change the existing sources.
