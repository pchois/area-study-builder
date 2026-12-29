import type { SourceResult, StudyContext } from '../../types';
import { fetchJson } from '../util';

/**
 * County context snapshots — bundled public data that has no CORS-enabled API:
 *
 *  - County presidential election results 2020 & 2024  (data/county-elections.json)
 *  - IRS SOI county migration 2022→2023               (data/county-migration.json)
 *  - County crime rates, FBI CDE 2025 (2021–2025)      (data/county-crime.json)
 *  - USDA ERS 2020 Rural-Urban Commuting Area code    (data/ruca.json)
 *
 * Built by scripts/build_snapshots.py; see docs/SNAPSHOTS.md. All three are
 * optional: a missing file only drops that block (facts.<key>.available = false
 * and a gap line) and the rest of the study is unaffected.
 */

const RUCA_LABELS: Record<string, string> = {
  '1': 'Metropolitan core',
  '2': 'Metropolitan high commuting',
  '3': 'Metropolitan low commuting',
  '4': 'Micropolitan core',
  '5': 'Micropolitan high commuting',
  '6': 'Micropolitan low commuting',
  '7': 'Small town core',
  '8': 'Small town high commuting',
  '9': 'Small town low commuting',
  '10': 'Rural',
  '99': 'Not coded (water)',
};

async function loadSnapshot(name: string): Promise<any | null> {
  try {
    const url = new URL(`data/${name}`, document.baseURI).toString();
    return await fetchJson<any>(url, { timeoutMs: 30000 });
  } catch {
    return null;
  }
}

export async function runCountyContext(ctx: StudyContext): Promise<SourceResult> {
  const { location, isUS } = ctx;
  const gaps: string[] = [];
  const urls = [
    'https://en.wikipedia.org/wiki/United_States_presidential_election',
    'https://www.irs.gov/statistics/soi-tax-stats-migration-data-2022-2023',
    'https://zenodo.org/records/23772522',
    'https://www.ers.usda.gov/data-products/rural-urban-commuting-area-codes',
  ];

  if (!isUS) {
    return {
      status: 'skipped',
      message: 'County context snapshots (elections, migration, crime, RUCA) cover the United States only.',
      gaps: ['County context snapshots: not available (US-only).'],
      urls,
    };
  }

  const fips = location.countyFips ? location.countyFips.padStart(5, '0') : null;
  const facts: Record<string, any> = {};
  const parts: string[] = [];

  // ── elections ────────────────────────────────────────────────────────
  const elec = await loadSnapshot('county-elections.json');
  if (!elec) {
    gaps.push('County elections snapshot (data/county-elections.json) is not bundled.');
    facts.elections = { available: false };
  } else if (!fips) {
    gaps.push('County elections skipped: county FIPS unknown.');
    facts.elections = { available: false };
  } else {
    const rows: any[][] = Array.isArray(elec.rows) ? elec.rows : [];
    const hit = rows.filter((r) => String(r[0]).padStart(5, '0') === fips);
    if (!hit.length) {
      gaps.push(`County elections: no rows for county FIPS ${fips} in the snapshot.`);
      facts.elections = { available: false };
    } else {
      const years = hit
        .map((r) => ({
          year: Number(r[1]),
          totalVotes: Number(r[2]),
          gopPct: Number(r[3]),
          demPct: Number(r[4]),
          otherPct: Number(r[5]),
          marginGopPct: Number(r[6]),
        }))
        .sort((a, b) => b.year - a.year);
      const latest = years[0];
      facts.elections = {
        available: true,
        countyFips: fips,
        years,
        latest,
        source: elec.source,
        generated: elec.generated || null,
        note: elec.note || null,
      };
      parts.push(
        `elections ${latest.year}: GOP ${latest.gopPct}% / DEM ${latest.demPct}% (${latest.marginGopPct >= 0 ? 'R' : 'D'} +${Math.abs(latest.marginGopPct).toFixed(1)})`,
      );
    }
  }

  // ── migration ────────────────────────────────────────────────────────
  const mig = await loadSnapshot('county-migration.json');
  if (!mig) {
    gaps.push('County migration snapshot (data/county-migration.json) is not bundled.');
    facts.migration = { available: false };
  } else if (!fips) {
    gaps.push('County migration skipped: county FIPS unknown.');
    facts.migration = { available: false };
  } else {
    const rows: any[][] = Array.isArray(mig.rows) ? mig.rows : [];
    const r = rows.find((x) => String(x[0]).padStart(5, '0') === fips);
    if (!r) {
      gaps.push(`County migration: no row for county FIPS ${fips} in the snapshot.`);
      facts.migration = { available: false };
    } else {
      const inflow = Number(r[2]);
      const outflow = Number(r[3]);
      const net = Number(r[4]);
      const inflowForeign = Number(r[5]);
      const outflowForeign = Number(r[6]);
      facts.migration = {
        available: true,
        countyFips: fips,
        taxYear: Number(r[1]),
        inflowPeople: inflow,
        outflowPeople: outflow,
        netPeople: net,
        netDomesticPeople: net - (inflowForeign - outflowForeign),
        inflowForeignPeople: inflowForeign,
        outflowForeignPeople: outflowForeign,
        source: mig.source,
        generated: mig.generated || null,
        note: mig.note || null,
      };
      parts.push(`migration ${r[1]}: net ${net >= 0 ? '+' : ''}${net.toLocaleString('en-US')} people`);
    }
  }

  // ── crime (FBI CDE 2025, 2021–2025 window) ───────────────────────────
  const crime = await loadSnapshot('county-crime.json');
  if (!crime) {
    gaps.push('County crime snapshot (data/county-crime.json) is not bundled.');
    facts.crime = { available: false };
  } else if (!fips) {
    gaps.push('County crime skipped: county FIPS unknown.');
    facts.crime = { available: false };
  } else {
    const rows: any[][] = Array.isArray(crime.rows) ? crime.rows : [];
    const r = rows.find((x) => String(x[0]).padStart(5, '0') === fips);
    if (!r) {
      gaps.push(`County crime: no row for county FIPS ${fips} in the snapshot.`);
      facts.crime = { available: false };
    } else {
      const violentPer100k = Number(r[1]);
      const propertyPer100k = Number(r[2]);
      const national = crime.national || null;
      facts.crime = {
        available: true,
        countyFips: fips,
        year: Number(crime.year || 2025),
        window: crime.window || '2021-2025',
        violentPer100k,
        propertyPer100k,
        violentCrimes: Number(r[3]),
        propertyCrimes: Number(r[4]),
        violent5y: Number(r[5]),
        property5y: Number(r[6]),
        population: Number(r[7]),
        coveragePct: Number(r[8]),
        agencies: Number(r[9]),
        national,
        vsNationalViolent: national?.violentPer100k ? Math.round((violentPer100k / national.violentPer100k) * 100) : null,
        vsNationalProperty: national?.propertyPer100k ? Math.round((propertyPer100k / national.propertyPer100k) * 100) : null,
        source: crime.source,
        licence: crime.licence || null,
        generated: crime.generated || null,
        note: crime.note || null,
      };
      parts.push(
        `crime ${crime.year || 2025}: ${violentPer100k} violent / ${propertyPer100k} property per 100k` +
          (national ? ` (US ${national.violentPer100k} / ${national.propertyPer100k})` : ''),
      );
    }
  }

  // ── RUCA (ZIP-level) ─────────────────────────────────────────────────
  const ruca = await loadSnapshot('ruca.json');
  if (!ruca) {
    gaps.push('USDA RUCA snapshot (data/ruca.json) is not bundled.');
    facts.ruca = { available: false };
  } else {
    const zipRaw = (location.postcode || '').trim();
    const m = zipRaw.match(/^(\d{5})/);
    const zip = m ? m[1] : null;
    const rows: any[][] = Array.isArray(ruca.rows) ? ruca.rows : [];
    const hit = zip ? rows.find((x) => String(x[0]) === zip) : null;
    if (!zip || !hit) {
      gaps.push(
        zip
          ? `USDA RUCA: ZIP ${zip} not found in the snapshot.`
          : 'USDA RUCA: the geocoder did not return a ZIP code for this location.',
      );
      facts.ruca = { available: false, zip };
    } else {
      const primary = String(hit[1]);
      const secondary = hit[2] != null ? String(hit[2]) : null;
      const description = RUCA_LABELS[primary] || `RUCA ${primary}`;
      // Primary RUCA 7-10 => small town / rural; 1-3 metro; 4-6 micropolitan.
      const bucket = /^[1-3]/.test(primary) ? 'Metropolitan' : /^[4-6]/.test(primary) ? 'Micropolitan' : /^[7-9]/.test(primary) ? 'Small town' : primary === '10' ? 'Rural' : 'Unclassified';
      facts.ruca = {
        available: true,
        zip,
        primary,
        secondary,
        description,
        bucket,
        label: `${primary} — ${description}`,
        source: ruca.source,
        generated: ruca.generated || null,
      };
      parts.push(`RUCA ${primary} (${description})`);
    }
  }

  const okCount = [facts.elections?.available, facts.migration?.available, facts.crime?.available, facts.ruca?.available].filter(Boolean).length;
  if (okCount === 0) {
    const msg = 'County context snapshots could not be read (elections, migration, crime, RUCA).';
    return { status: 'error', message: msg, gaps, urls };
  }

  return {
    status: okCount === 4 ? 'ok' : 'partial',
    message: parts.join('; ') + '.',
    facts,
    gaps,
    urls,
    count: okCount,
  };
}
