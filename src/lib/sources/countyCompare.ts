import type { SourceResult, StudyContext } from '../../types';
import { distanceMiles, fetchJson, round } from '../util';

/**
 * County comparison — the county containing the study versus the five nearest
 * counties, its state and the United States, on the same ACS measures:
 *
 *   median household income, median home value, effective property-tax rate
 *   (median real estate taxes paid ÷ median home value), owner-occupied share,
 *   bachelor's degree or higher, poverty rate, vacancy rate.
 *
 * Neighbouring counties come from TIGERweb (counties whose polygon intersects a
 * 60-mile buffer, ranked by distance from study point to polygon centroid).
 * Values come from Census Reporter's keyless `data/show/latest` endpoint
 * (ACS 5-year for counties, ACS 1-year for state and national).
 */
const CR_URL = 'https://api.censusreporter.org/1.0/data/show/latest';
const TIGER_COUNTIES =
  'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/1/query';
const TABLES = 'B19013,B25077,B25103,B25003,B15003,B17001,B25002';
const NRI_URL =
  'https://services.arcgis.com/XG15cJAlne2vxtgt/arcgis/rest/services/National_Risk_Index_Counties/FeatureServer/0/query';
const NEIGHBOURS_MAX = 5;
const SEARCH_RADIUS_MI = 60;

interface Metrics {
  medianIncome: number | null;
  medianHomeValue: number | null;
  medianPropertyTax: number | null;
  propertyTaxRatePct: number | null;
  ownerPct: number | null;
  bachelorPlusPct: number | null;
  povertyPct: number | null;
  vacancyPct: number | null;
}

function metricsFor(geo: any): Metrics {
  const est = (table: string, varName: string): number | null => {
    const v = Number(geo?.[table]?.estimate?.[varName]);
    return Number.isFinite(v) && v > 0 ? v : v === 0 ? 0 : null;
  };
  const income = est('B19013', 'B19013001');
  const homeValue = est('B25077', 'B25077001');
  const tax = est('B25103', 'B25103001');
  const tenureTotal = est('B25003', 'B25003001');
  const owners = est('B25003', 'B25003002');
  const eduTotal = est('B15003', 'B15003001');
  const bach = [22, 23, 24, 25].reduce((s, i) => s + (est('B15003', `B15003${String(i).padStart(3, '0')}`) ?? 0), 0);
  const povTotal = est('B17001', 'B17001001');
  const pov = est('B17001', 'B17001002');
  const huTotal = est('B25002', 'B25002001');
  const vacant = est('B25002', 'B25002003');
  const pct = (n: number | null, d: number | null): number | null => (n !== null && d && d > 0 ? round((n / d) * 100, 1) : null);
  return {
    medianIncome: income !== null ? Math.round(income) : null,
    medianHomeValue: homeValue !== null ? Math.round(homeValue) : null,
    medianPropertyTax: tax !== null ? Math.round(tax) : null,
    propertyTaxRatePct: tax !== null && homeValue ? round((tax / homeValue) * 100, 2) : null,
    ownerPct: pct(owners, tenureTotal),
    bachelorPlusPct: pct(bach, eduTotal),
    povertyPct: pct(pov, povTotal),
    vacancyPct: pct(vacant, huTotal),
  };
}

function ringCentroid(geom: any): [number, number] | null {
  const rings: number[][][] = Array.isArray(geom?.rings) ? geom.rings : [];
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const ring of rings) {
    for (const pt of ring) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      sx += Number(pt[0]);
      sy += Number(pt[1]);
      n += 1;
    }
  }
  return n ? [sx / n, sy / n] : null;
}

async function fetchCounties(points: { fips: string; name: string }[]): Promise<{ data: Record<string, any>; geography: Record<string, any>; release: string | null } | null> {
  if (!points.length) return null;
  const params = new URLSearchParams({
    table_ids: TABLES,
    geo_ids: points.map((p) => `05000US${p.fips}`).join(','),
  });
  try {
    const d = await fetchJson<any>(`${CR_URL}?${params}`, { timeoutMs: 60000 });
    return { data: d?.data || {}, geography: d?.geography || {}, release: d?.release?.name || d?.release || null };
  } catch {
    return null;
  }
}

export async function runCountyCompare(ctx: StudyContext): Promise<SourceResult> {
  const { location, isUS } = ctx;
  const urls = [TIGER_COUNTIES.split('?')[0], CR_URL];

  if (!isUS) {
    return {
      status: 'skipped',
      message: 'County comparison uses US Census ACS data (US-only).',
      gaps: ['County comparison: not available (US-only).'],
      urls,
    };
  }
  if (!location.countyFips) {
    return {
      status: 'skipped',
      message: 'County FIPS unknown — county comparison skipped.',
      gaps: ['County comparison skipped: county FIPS unknown.'],
      urls,
    };
  }
  const fips = location.countyFips.padStart(5, '0');
  const stateFips = fips.slice(0, 2);

  // 1) Find this county + nearby counties from TIGERweb.
  let nearby: { fips: string; name: string; distanceMi: number }[] = [];
  let thisName: string | null = null;
  try {
    const params = new URLSearchParams({
      where: '1=1',
      geometry: JSON.stringify({ x: location.lon, y: location.lat }),
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      distance: String(SEARCH_RADIUS_MI),
      units: 'esriSRUnit_StatuteMile',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'GEOID,NAME',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
    });
    const d = await fetchJson<any>(`${TIGER_COUNTIES}?${params}`, { timeoutMs: 45000 });
    for (const f of d?.features || []) {
      const gid = String(f.attributes?.GEOID || '');
      const nm = String(f.attributes?.NAME || gid);
      if (!gid) continue;
      const c = ringCentroid(f.geometry);
      const dist = c ? distanceMiles(location.lat, location.lon, c[1], c[0]) : null;
      if (gid === fips) {
        thisName = nm;
        continue;
      }
      if (dist === null) continue;
      nearby.push({ fips: gid, name: nm, distanceMi: round(dist, 1) });
    }
    nearby.sort((a, b) => a.distanceMi - b.distanceMi);
    nearby = nearby.slice(0, NEIGHBOURS_MAX);
  } catch (err: any) {
    const msg = `County neighbour lookup failed (${err?.message || err}).`;
    return { status: 'error', message: msg, gaps: [msg], urls };
  }

  // 2) County + neighbour metrics.
  const countyList = [{ fips, name: thisName || `County ${fips}` }, ...nearby.map((n) => ({ fips: n.fips, name: n.name }))];
  const countyRes = await fetchCounties(countyList);
  if (!countyRes || !countyRes.data[`05000US${fips}`]) {
    const msg = 'County comparison: Census Reporter returned no data for this county.';
    return { status: 'error', message: msg, gaps: [msg], urls };
  }
  const nameOf = (gf: string, fallback: string) => countyRes.geography?.[gf]?.name || fallback;
  const countyRow = {
    fips,
    name: nameOf(`05000US${fips}`, thisName || `County ${fips}`),
    distanceMi: 0,
    ...metricsFor(countyRes.data[`05000US${fips}`]),
    thisCounty: true,
  };
  const neighbourRows = nearby
    .map((n) => {
      const d = countyRes.data[`05000US${n.fips}`];
      if (!d) return null;
      return { fips: n.fips, name: nameOf(`05000US${n.fips}`, n.name), distanceMi: n.distanceMi, ...metricsFor(d), thisCounty: false };
    })
    .filter(Boolean);

  // 2b) FEMA NRI composite risk for the county and its neighbours (regional rank).
  let nriRank: any = null;
  try {
    const fipsList = [countyRow, ...(neighbourRows as any[])].map((x) => `'${x.fips}'`).join(',');
    const p = new URLSearchParams({
      where: `STCOFIPS IN (${fipsList})`,
      outFields: 'STCOFIPS,RISK_SCORE,RISK_RATNG',
      returnGeometry: 'false',
      f: 'json',
    });
    const d = await fetchJson<any>(`${NRI_URL}?${p}`, { timeoutMs: 30000 });
    const byFips: Record<string, { score: number | null; rating: string | null }> = {};
    for (const f of d?.features || []) {
      const a = f.attributes || {};
      const k = String(a.STCOFIPS || '').padStart(5, '0');
      if (k) byFips[k] = { score: typeof a.RISK_SCORE === 'number' ? round(a.RISK_SCORE, 1) : null, rating: a.RISK_RATNG ? String(a.RISK_RATNG) : null };
    }
    const apply = (r: any) => {
      const n = byFips[r.fips];
      r.nriScore = n?.score ?? null;
      r.nriRating = n?.rating ?? null;
    };
    apply(countyRow);
    (neighbourRows as any[]).forEach(apply);
    const ranked = [countyRow, ...(neighbourRows as any[])].filter((r) => typeof r.nriScore === 'number').sort((a, b) => a.nriScore - b.nriScore);
    if (ranked.length > 1) {
      nriRank = {
        rank: ranked.findIndex((r) => r.fips === fips) + 1,
        of: ranked.length,
        lowest: { name: ranked[0].name, score: ranked[0].nriScore },
        highest: { name: ranked[ranked.length - 1].name, score: ranked[ranked.length - 1].nriScore },
        note: 'FEMA NRI composite risk score (0–100, higher = riskier), county level, ranked among this county and its neighbours (lower score = lower risk).',
      };
    }
  } catch {
    nriRank = null;
  }

  // 3) State and national benchmarks (Census Reporter 04000US / 01000US).
  let stateRow: any = null;
  let nationalRow: any = null;
  try {
    const params = new URLSearchParams({
      table_ids: TABLES,
      geo_ids: `04000US${stateFips},01000US`,
    });
    const d = await fetchJson<any>(`${CR_URL}?${params}`, { timeoutMs: 45000 });
    const d2 = d?.data || {};
    if (d2[`04000US${stateFips}`]) {
      stateRow = {
        code: location.stateCode || stateFips,
        name: d?.geography?.[`04000US${stateFips}`]?.name || location.state || 'State',
        ...metricsFor(d2[`04000US${stateFips}`]),
      };
    }
    if (d2['01000US']) {
      nationalRow = { name: 'United States', ...metricsFor(d2['01000US']) };
    }
  } catch {
    // State/national benchmarks are optional.
  }

  const release = countyRes.release || null;
  const facts = {
    countyCompare: {
      available: true,
      countyFips: fips,
      county: countyRow,
      neighbours: neighbourRows,
      state: stateRow,
      national: nationalRow,
      nriRank,
      release,
      source: 'Census Reporter (ACS 5-year, county; ACS 1-year for state/national) · TIGERweb counties for neighbours',
      note:
        `Neighbours are the ${NEIGHBOURS_MAX} closest counties (by centroid) whose boundary falls within ${SEARCH_RADIUS_MI} mi of the study point. ` +
        'Property-tax rate = median real estate taxes paid ÷ median home value (an effective rate, not the local millage). ' +
        'County figures are ACS 5-year; state and national benchmarks may be ACS 1-year (different release). Margins of error are not shown.',
    },
  };

  const income = countyRow.medianIncome ? `$${countyRow.medianIncome.toLocaleString('en-US')}` : '—';
  return {
    status: 'ok',
    message: `${countyRow.name}: median income ${income}, home value ${countyRow.medianHomeValue ? `$${countyRow.medianHomeValue.toLocaleString('en-US')}` : '—'}, tax rate ${countyRow.propertyTaxRatePct ?? '—'}% — compared with ${neighbourRows.length} nearby counties${stateRow ? ', state' : ''}${nationalRow ? ' and US' : ''}.`,
    facts,
    urls,
    count: neighbourRows.length,
  };
}
