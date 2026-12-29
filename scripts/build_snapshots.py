#!/usr/bin/env python3
"""Build the bundled county/context snapshots for Area Study Builder.

Examples
--------
    python scripts/build_snapshots.py            # download + build everything
    python scripts/build_snapshots.py --only ruca,elections
    python scripts/build_snapshots.py --cache C:/temp/snapbuild --no-download

Outputs (written into public/data/):
    ruca.json              USDA ERS 2020 Rural-Urban Commuting Area codes (ZIP level)
    county-elections.json  County presidential returns 2020 & 2024 (tonmcg compilation)
    county-migration.json  IRS SOI county migration 2022->2023 (inflow/outflow totals)

All sources are free public data; see docs/SNAPSHOTS.md for provenance and caveats.
The script only uses the Python standard library.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import os
import sys
import urllib.request
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "public", "data")

SOURCES = {
    "ruca": {
        "url": "https://www.ers.usda.gov/media/5444/2020-rural-urban-commuting-area-codes-zip-codes.csv?v=10554",
        "file": "ruca-zip.csv",
    },
    "elections2024": {
        "url": "https://raw.githubusercontent.com/tonmcg/US_County_Level_Election_Results_08-24/master/2024_US_County_Level_Presidential_Results.csv",
        "file": "elections2024.csv",
    },
    "elections2020": {
        "url": "https://raw.githubusercontent.com/tonmcg/US_County_Level_Election_Results_08-24/master/2020_US_County_Level_Presidential_Results.csv",
        "file": "elections2020.csv",
    },
    "mig_in": {
        "url": "https://www.irs.gov/pub/irs-soi/countyinflow2223.csv",
        "file": "countyinflow2223.csv",
    },
    "mig_out": {
        "url": "https://www.irs.gov/pub/irs-soi/countyoutflow2223.csv",
        "file": "countyoutflow2223.csv",
    },
    "crime": {
        "url": "https://zenodo.org/records/23772522/files/crime-data.csv?download=1",
        "file": "crime-data.csv",
    },
}

UA = "AreaStudyBuilder-snapshot-builder/1.0 (personal preparedness study tool)"


def fetch(name: str, cache: str, download: bool) -> str:
    spec = SOURCES[name]
    path = os.path.join(cache, spec["file"])
    if os.path.exists(path) and os.path.getsize(path) > 1000:
        return path
    if not download:
        raise SystemExit(f"missing cached file {path} and --no-download was given")
    os.makedirs(cache, exist_ok=True)
    print(f"  downloading {spec['file']} ...", flush=True)
    req = urllib.request.Request(spec["url"], headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=300) as r, open(path, "wb") as f:
        while True:
            chunk = r.read(1 << 16)
            if not chunk:
                break
            f.write(chunk)
    return path


def read_csv(path: str):
    with open(path, "r", encoding="utf-8-sig", errors="replace", newline="") as f:
        yield from csv.DictReader(f)


def write_json(name: str, payload: dict) -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, name)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(payload, f, separators=(",", ":"))
        f.write("\n")
    print(f"  wrote {name}: {os.path.getsize(path) / 1024:.0f} KB")


def today() -> str:
    return dt.date.today().isoformat()


# ───────────────────────────── RUCA ─────────────────────────────

RUCA_SOURCE = "USDA Economic Research Service — 2020 Rural-Urban Commuting Area (RUCA) codes, ZIP-code file (https://www.ers.usda.gov/data-products/rural-urban-commuting-area-codes)"
RUCA_NOTE = (
    "PrimaryRUCA: 1 Metropolitan core · 2 Metropolitan high commuting · 3 Metropolitan low commuting · "
    "4 Micropolitan core · 5 Micropolitan high commuting · 6 Micropolitan low commuting · "
    "7 Small town core · 8 Small town high commuting · 9 Small town low commuting · 10 Rural · 99 Not coded (water). "
    "Rows are [zip, primaryRuca, secondaryRuca]."
)


def build_ruca(cache: str, download: bool) -> None:
    path = fetch("ruca", cache, download)
    rows = []
    for r in read_csv(path):
        z = (r.get("ZIPCode") or "").strip()
        if len(z) != 5 or not z.isdigit():
            continue
        p = (r.get("PrimaryRUCA") or "").strip()
        s = (r.get("SecondaryRUCA") or "").strip()
        if not p:
            continue
        rows.append([z, p, s or p])
    rows.sort(key=lambda x: x[0])
    write_json(
        "ruca.json",
        {
            "generated": today(),
            "source": RUCA_SOURCE,
            "licence": "Public domain (USDA ERS)",
            "note": RUCA_NOTE,
            "count": len(rows),
            "rows": rows,
        },
    )


# ─────────────────────────── elections ───────────────────────────

ELEC_SOURCE = "County presidential election returns 2020 & 2024, compiled in tonmcg/US_County_Level_Election_Results_08-24 (MIT licence; figures scraped from published results — indicative, not canvass-certified)"
ELEC_NOTE = (
    "Rows are [countyFips, year, totalVotes, gopPct, demPct, otherPct, marginPct] with percentages to 1 decimal. "
    "otherPct = 100 - gopPct - demPct (clamped at 0). marginPct = |gopPct - demPct|; see the sign in marginGopPct."
)


def build_elections(cache: str, download: bool) -> None:
    rows = []
    for key, year in (("elections2024", 2024), ("elections2020", 2020)):
        path = fetch(key, cache, download)
        for r in read_csv(path):
            fips = (r.get("county_fips") or "").strip().zfill(5)
            if len(fips) != 5 or not fips.isdigit():
                continue
            try:
                total = int(float(r.get("total_votes") or 0))
                gop = float(r.get("per_gop") or 0) * 100
                dem = float(r.get("per_dem") or 0) * 100
            except ValueError:
                continue
            if total <= 0:
                continue
            gop1, dem1 = round(gop, 1), round(dem, 1)
            other1 = max(0.0, round(100.0 - gop1 - dem1, 1))
            margin = round(gop1 - dem1, 1)
            rows.append([fips, year, total, gop1, dem1, other1, margin])
    rows.sort(key=lambda x: (x[0], x[1]))
    write_json(
        "county-elections.json",
        {
            "generated": today(),
            "source": ELEC_SOURCE,
            "licence": "MIT (compilation repo); underlying results are public record",
            "note": ELEC_NOTE,
            "count": len(rows),
            "rows": rows,
        },
    )


# ─────────────────────────── migration ───────────────────────────

MIG_SOURCE = "IRS Statistics of Income — U.S. and foreign county-to-county migration, tax years 2022–2023 (countyinflow2223.csv / countyoutflow2223.csv)"
MIG_NOTE = (
    "Rows are [countyFips, taxYear, inflowPeople, outflowPeople, netPeople, inflowForeignPeople, outflowForeignPeople]. "
    "People = exemptions (n2); totals come from the IRS 'Total Migration-US and Foreign' (code 96) and "
    "'Total Migration-US' (code 97) rows, so foreign = 96 - 97. Only tax-filing households are counted. "
    "taxYear is the later year of the 2022→2023 flow."
)


def fips5(state: str, county: str) -> str:
    return (state or "").strip().zfill(2) + (county or "").strip().zfill(3)


def build_migration(cache: str, download: bool) -> None:
    inflow_path = fetch("mig_in", cache, download)
    outflow_path = fetch("mig_out", cache, download)

    # per county totals keyed by FIPS
    inflow = defaultdict(lambda: {"total": 0, "us": 0, "foreign": 0})
    outflow = defaultdict(lambda: {"total": 0, "us": 0, "foreign": 0})

    for r in read_csv(inflow_path):
        # y1 = origin (96 = US+Foreign total, 97 = US total, 98 = foreign? see below)
        dst = fips5(r.get("y2_statefips", ""), r.get("y2_countyfips", ""))
        if dst.endswith("000") or not r.get("y2_statefips"):
            continue  # state-level or national rows
        origin_state = (r.get("y1_statefips") or "").strip()
        try:
            n2 = int(float(r.get("n2") or 0))
        except ValueError:
            continue
        cell = inflow[dst]
        if origin_state == "96":
            cell["total"] = n2
        elif origin_state == "97":
            cell["us"] = n2
        elif origin_state in ("98", "99"):
            # "Foreign" total rows, if present in this vintage
            cell["foreign"] = n2

    for r in read_csv(outflow_path):
        src = fips5(r.get("y1_statefips", ""), r.get("y1_countyfips", ""))
        if src.endswith("000") or not r.get("y1_statefips"):
            continue
        dest_state = (r.get("y2_statefips") or "").strip()
        try:
            n2 = int(float(r.get("n2") or 0))
        except ValueError:
            continue
        cell = outflow[src]
        if dest_state == "96":
            cell["total"] = n2
        elif dest_state == "97":
            cell["us"] = n2
        elif dest_state in ("98", "99"):
            cell["foreign"] = n2

    fips_all = sorted(set(inflow) | set(outflow))
    rows = []
    for f in fips_all:
        i, o = inflow.get(f), outflow.get(f)
        if not i or not o:
            continue
        in_total = i["total"] or i["us"]
        out_total = o["total"] or o["us"]
        if in_total == 0 and out_total == 0:
            continue
        in_foreign = i["foreign"] if i["foreign"] else max(0, (i["total"] or 0) - (i["us"] or 0))
        out_foreign = o["foreign"] if o["foreign"] else max(0, (o["total"] or 0) - (o["us"] or 0))
        rows.append([f, 2023, in_total, out_total, in_total - out_total, in_foreign, out_foreign])

    write_json(
        "county-migration.json",
        {
            "generated": today(),
            "source": MIG_SOURCE,
            "licence": "Public domain (IRS)",
            "note": MIG_NOTE,
            "count": len(rows),
            "rows": rows,
        },
    )



# ───────────────────────────── crime ─────────────────────────────

CRIME_SOURCE = (
    "FBI Crime Data Explorer reported offenses (2025, window 2021–2025) compiled per county by Probative Growth, "
    "Zenodo record 23772522 (crime-data.csv) — https://zenodo.org/records/23772522"
)
CRIME_NOTE = (
    "Reported offenses from the agencies that reported to the FBI (counts are what police reported, not a full census; "
    "see coveragePct = share of county residents covered by reporting agencies, and agencies = number of reporting agencies). "
    "Rates are per 100,000 residents of the agencies that reported. rows = "
    "[countyFips, violentPer100k, propertyPer100k, violentCrimes, propertyCrimes, violent5y, property5y, population, coveragePct, agencies]."
)


def build_crime(cache: str, download: bool) -> None:
    path = fetch("crime", cache, download)
    rows = []
    national = None
    states: dict[str, dict] = {}
    for r in read_csv(path):
        level = (r.get("level") or "").strip()
        try:
            v_rate = float(r.get("violent_per_100k") or 0)
            p_rate = float(r.get("property_per_100k") or 0)
        except ValueError:
            continue
        if level == "us":
            national = {
                "year": int(r.get("year") or 0),
                "window": r.get("window") or "",
                "violentPer100k": round(v_rate, 1),
                "propertyPer100k": round(p_rate, 1),
                "population": int(float(r.get("population") or 0)),
            }
            continue
        if level != "county":
            continue
        fips = (r.get("county") or "").strip().zfill(5)
        if len(fips) != 5 or not fips.isdigit():
            continue
        try:
            rows.append(
                [
                    fips,
                    round(v_rate, 1),
                    round(p_rate, 1),
                    int(float(r.get("violent_crimes") or 0)),
                    int(float(r.get("property_crimes") or 0)),
                    int(float(r.get("violent_5y") or 0)),
                    int(float(r.get("property_5y") or 0)),
                    int(float(r.get("population") or 0)),
                    round(float(r.get("coverage_offenses_pct") or 0), 1),
                    int(float(r.get("agencies") or 0)),
                ]
            )
        except ValueError:
            continue
    rows.sort(key=lambda x: x[0])
    write_json(
        "county-crime.json",
        {
            "generated": today(),
            "source": CRIME_SOURCE,
            "licence": "CC-BY-4.0 (Zenodo record 23772522); underlying data: FBI Crime Data Explorer (public record)",
            "note": CRIME_NOTE,
            "year": national["year"] if national else 2025,
            "window": national["window"] if national else "2021-2025",
            "national": national,
            "count": len(rows),
            "rows": rows,
        },
    )


BUILDERS = {"ruca": build_ruca, "elections": build_elections, "migration": build_migration, "crime": build_crime}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", default="ruca,elections,migration,crime", help="comma-separated: ruca,elections,migration,crime")
    ap.add_argument("--cache", default=os.path.join(os.environ.get("LOCALAPPDATA") or os.environ.get("TMPDIR") or "/tmp", "snapbuild"))
    ap.add_argument("--no-download", action="store_true", help="use files already in --cache only")
    args = ap.parse_args(argv)

    names = [n.strip() for n in args.only.split(",") if n.strip()]
    for n in names:
        if n not in BUILDERS:
            raise SystemExit(f"unknown snapshot '{n}' (choices: {', '.join(BUILDERS)})")
    print(f"cache: {args.cache}")
    print(f"out:   {OUT_DIR}")
    for n in names:
        print(f"building {n} ...")
        BUILDERS[n](args.cache, not args.no_download)
    print("done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
