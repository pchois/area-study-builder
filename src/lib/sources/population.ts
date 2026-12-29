import * as turf from '@turf/turf';
import type { SourceResult, StudyContext } from '../../types';
import { fetchJson, round, sqMiles } from '../util';

/**
 * Population & housing characteristics:
 *  - Census TIGERweb (tract boundaries intersecting the study circle)
 *  - Census Reporter API (ACS 5-year tract estimates; free, no key, CORS-enabled)
 *
 * Tract-level point layers are intentionally NOT added to the map: population is
 * reported as ring statistics in the study facts and CSV/report only.
 */

const TIGER_URL =
  'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Tracts_Blocks/MapServer/0/query';
const CR_URL = 'https://api.censusreporter.org/1.0/data/show/latest';
const ACS_TABLES =
  'B01003,B19013,B01002,B25003,B08301,B01001,B11001,B11003,B15003,B23025,B28002,B25077,B25064,B05002,B25103,B25002,B17001';

/** Age brackets built from B01001 (male 003–025, female 027–049). */
const AGE_BUCKETS: { label: string; vars: number[] }[] = [
  { label: '0–4', vars: [3, 27] },
  { label: '5–14', vars: [4, 5, 28, 29] },
  { label: '15–24', vars: [6, 7, 8, 9, 10, 30, 31, 32, 33, 34] },
  { label: '25–34', vars: [11, 12, 35, 36] },
  { label: '35–44', vars: [13, 14, 37, 38] },
  { label: '45–54', vars: [15, 16, 39, 40] },
  { label: '55–64', vars: [17, 18, 19, 41, 42, 43] },
  { label: '65–74', vars: [20, 21, 22, 44, 45, 46] },
  { label: '75+', vars: [23, 24, 25, 47, 48, 49] },
];

/** C24030 industry columns (male + female pairs). */
const INDUSTRY_PAIRS: { label: string; male: string; female: string }[] = [
  { label: 'Agriculture, forestry, fishing & mining', male: 'C24030003', female: 'C24030030' },
  { label: 'Construction', male: 'C24030006', female: 'C24030033' },
  { label: 'Manufacturing', male: 'C24030007', female: 'C24030034' },
  { label: 'Wholesale trade', male: 'C24030008', female: 'C24030035' },
  { label: 'Retail trade', male: 'C24030009', female: 'C24030036' },
  { label: 'Transportation, warehousing & utilities', male: 'C24030010', female: 'C24030037' },
  { label: 'Information', male: 'C24030013', female: 'C24030040' },
  { label: 'Finance, insurance & real estate', male: 'C24030014', female: 'C24030041' },
  { label: 'Professional, scientific & management', male: 'C24030017', female: 'C24030044' },
  { label: 'Educational services & health care', male: 'C24030021', female: 'C24030048' },
  { label: 'Arts, entertainment, food services', male: 'C24030024', female: 'C24030051' },
  { label: 'Other services', male: 'C24030027', female: 'C24030054' },
  { label: 'Public administration', male: 'C24030028', female: 'C24030055' },
];

function ringsToGeometry(rings: number[][][]): any {
  if (!Array.isArray(rings) || !rings.length) return null;
  if (rings.length === 1) return { type: 'Polygon', coordinates: [rings[0]] };
  return { type: 'MultiPolygon', coordinates: rings.map((r) => [r]) };
}

interface TractInfo {
  geoid: string;
  name: string;
  state: string;
  county: string;
  centroid: [number, number];
  areaSqMi: number;
  pop: number;
  income: number | null;
  medianAge: number | null;
  households: number;
  owners: number;
  renters: number;
  commuters: number;
  transit: number;
  // Community profile (ACS detail)
  under18: number;
  age65plus: number;
  familyHouseholds: number;
  marriedCouples: number;
  livingAlone: number;
  pop25plus: number;
  hsPlus: number;
  bachelorPlus: number;
  laborForceTotal: number;
  laborForce: number;
  employed: number;
  unemployed: number;
  homeValue: number | null;
  grossRent: number | null;
  // Extra community detail
  ageBuckets: number[];
  couplesWithKids: number;
  couplesNoKids: number;
  singleParents: number;
  internetSub: number;
  broadband: number;
  foreignBorn: number;
  housingUnits: number;
  vacant: number;
  povertyPop: number;
  povertyUniverse: number;
  propertyTax: number | null;
}

function ageVar(i: number): string {
  return `B01001${String(i).padStart(3, '0')}`;
}

function num(v: any): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export async function runPopulation(ctx: StudyContext): Promise<SourceResult> {
  const { location, ringsMi, outerMi, isUS } = ctx;
  const urls = [TIGER_URL, CR_URL];
  if (!isUS) {
    return {
      status: 'skipped',
      message: 'Census population data covers the United States only.',
      gaps: ['Population & housing profile: not available for this location (US Census sources only). Use the national statistics office for local demographics.'],
      urls,
    };
  }

  const gaps: string[] = [];

  // 1) Tracts intersecting outer ring.
  let tractFeatures: any[] = [];
  try {
    const params = new URLSearchParams({
      where: '1=1',
      geometry: `${location.lon},${location.lat}`,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      distance: String(Math.round(outerMi * 1609.344)),
      units: 'esriSRUnit_Meter',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'GEOID,NAME,STATE,COUNTY',
      outSR: '4326',
      returnGeometry: 'true',
      geometryPrecision: '5',
      f: 'json',
    });
    const data = await fetchJson<any>(`${TIGER_URL}?${params}`, { timeoutMs: 90000 });
    if (data?.error) throw new Error(data.error.message || 'TIGERweb error');
    tractFeatures = data?.features || [];
  } catch (err: any) {
    const msg = `Census tract boundaries could not be retrieved (${err?.message || err}).`;
    return { status: 'error', message: msg, gaps: [msg], urls };
  }

  if (!tractFeatures.length) {
    return {
      status: 'partial',
      message: 'No census tracts intersect the study area (is this a US location?).',
      gaps: ['Census tract boundaries returned no features for this area.'],
      urls,
    };
  }

  // 2) ACS data per county (Census Reporter).
  const countyIds = Array.from(new Set(tractFeatures.map((f) => `${f.attributes?.STATE || ''}${f.attributes?.COUNTY || ''}`).filter((c) => c.length === 5)));
  const acsByGeoid = new Map<string, any>();
  let release: string | null = null;
  const countyErrors: string[] = [];

  for (const cid of countyIds) {
    try {
      const params = new URLSearchParams({ table_ids: ACS_TABLES, geo_ids: `140|05000US${cid}` });
      const data = await fetchJson<any>(`${CR_URL}?${params}`, { timeoutMs: 45000 });
      const d = data?.data || {};
      for (const k of Object.keys(d)) acsByGeoid.set(k.replace(/^14000US/, ''), d[k]);
      if (!release && data?.release?.name) release = data.release.name;
      else if (!release && data?.release) release = String(data.release);
    } catch (err: any) {
      countyErrors.push(`${cid}: ${err?.message || err}`);
    }
  }

  if (!acsByGeoid.size) {
    const msg = `ACS population/housing tables could not be retrieved (${countyErrors.join('; ') || 'no data'}).`;
    return { status: 'error', message: msg, gaps: [msg], urls };
  }
  if (countyErrors.length) gaps.push(`Some counties' ACS data failed: ${countyErrors.join('; ')}`);

  // 3) Build tract info.
  const tracts: TractInfo[] = [];
  for (const f of tractFeatures) {
    const a = f.attributes || {};
    const geoid = String(a.GEOID || '');
    if (!geoid) continue;
    const geom = f.geometry?.rings ? ringsToGeometry(f.geometry.rings) : null;
    if (!geom) continue;
    let centroid: [number, number];
    let areaSqMi = 0;
    try {
      const tf = turf.feature(geom) as any;
      const c = turf.centroid(tf);
      centroid = [(c.geometry.coordinates as number[])[0], (c.geometry.coordinates as number[])[1]];
      areaSqMi = sqMiles(turf.area(tf));
    } catch {
      continue;
    }
    const acs = acsByGeoid.get(geoid);
    const est = (table: string, varName: string): number | null => num(acs?.[table]?.estimate?.[varName]);
    const estN = (table: string, varName: string): number => est(table, varName) ?? 0;
    const under18 = [3, 4, 5, 6, 27, 28, 29, 30].reduce((s, i) => s + estN('B01001', ageVar(i)), 0);
    const age65plus = [20, 21, 22, 23, 24, 25, 44, 45, 46, 47, 48, 49].reduce((s, i) => s + estN('B01001', ageVar(i)), 0);
    const hsPlus = [17, 18, 19, 20, 21, 22, 23, 24, 25].reduce((s, i) => s + estN('B15003', `B15003${String(i).padStart(3, '0')}`), 0);
    const bachelorPlus = [22, 23, 24, 25].reduce((s, i) => s + estN('B15003', `B15003${String(i).padStart(3, '0')}`), 0);
    const ageBuckets = AGE_BUCKETS.map((b) => b.vars.reduce((s, i) => s + estN('B01001', ageVar(i)), 0));
    tracts.push({
      geoid,
      name: String(a.NAME || 'Census tract'),
      state: String(a.STATE || ''),
      county: String(a.COUNTY || ''),
      centroid,
      areaSqMi,
      pop: est('B01003', 'B01003001') ?? 0,
      income: est('B19013', 'B19013001'),
      medianAge: est('B01002', 'B01002001'),
      households: est('B25003', 'B25003001') ?? 0,
      owners: est('B25003', 'B25003002') ?? 0,
      renters: est('B25003', 'B25003003') ?? 0,
      commuters: est('B08301', 'B08301001') ?? 0,
      transit: est('B08301', 'B08301003') ?? 0,
      under18,
      age65plus,
      familyHouseholds: estN('B11001', 'B11001002'),
      marriedCouples: estN('B11001', 'B11001003'),
      livingAlone: estN('B11001', 'B11001008'),
      pop25plus: estN('B15003', 'B15003001'),
      hsPlus,
      bachelorPlus,
      laborForceTotal: estN('B23025', 'B23025001'),
      laborForce: estN('B23025', 'B23025002'),
      employed: estN('B23025', 'B23025004'),
      unemployed: estN('B23025', 'B23025005'),
      homeValue: est('B25077', 'B25077001'),
      grossRent: est('B25064', 'B25064001'),
      ageBuckets,
      couplesWithKids: estN('B11003', 'B11003003'),
      couplesNoKids: estN('B11003', 'B11003007'),
      singleParents: estN('B11003', 'B11003010') + estN('B11003', 'B11003016'),
      internetSub: estN('B28002', 'B28002002'),
      broadband: estN('B28002', 'B28002004'),
      foreignBorn: Math.max(0, estN('B05002', 'B05002001') - estN('B05002', 'B05002002')),
      housingUnits: estN('B25002', 'B25002001'),
      vacant: estN('B25002', 'B25002003'),
      povertyPop: estN('B17001', 'B17001002'),
      povertyUniverse: estN('B17001', 'B17001001'),
      propertyTax: est('B25103', 'B25103001'),
    });
  }

  if (!tracts.length) {
    return {
      status: 'error',
      message: 'Census tract geometries were unusable.',
      gaps: ['Census tract boundaries could not be parsed; population estimates skipped.'],
      urls,
    };
  }

  // 4) Ring statistics by tract-centroid inclusion (fast, documented approximation).
  const ringStats = ringsMi.map((radiusMi) => {
    const circle = turf.circle([location.lon, location.lat], radiusMi, { steps: 64, units: 'miles' });
    let pop = 0;
    let incomeW = 0;
    let incomePop = 0;
    let ageW = 0;
    let agePop = 0;
    let owners = 0;
    let renters = 0;
    let commuters = 0;
    let transit = 0;
    let tractCount = 0;
    // Community profile sums
    let under18 = 0;
    let age65plus = 0;
    let households = 0;
    let familyHouseholds = 0;
    let marriedCouples = 0;
    let livingAlone = 0;
    let pop25plus = 0;
    let hsPlus = 0;
    let bachelorPlus = 0;
    let laborForceTotal = 0;
    let laborForce = 0;
    let employed = 0;
    let unemployed = 0;
    let homeValueW = 0;
    let homeValueHh = 0;
    let grossRentW = 0;
    let grossRentHh = 0;
    // Extra community counters
    const ageBucketTotals = AGE_BUCKETS.map(() => 0);
    let couplesWithKids = 0;
    let couplesNoKids = 0;
    let singleParents = 0;
    let internetSub = 0;
    let broadband = 0;
    let foreignBorn = 0;
    let housingUnits = 0;
    let vacant = 0;
    let povertyPop = 0;
    let povertyUniverse = 0;
    let propertyTaxW = 0;
    let propertyTaxHh = 0;
    for (const t of tracts) {
      if (!turf.booleanPointInPolygon(turf.point(t.centroid), circle)) continue;
      tractCount++;
      pop += t.pop;
      if (t.income !== null && t.pop > 0) {
        incomeW += t.income * t.pop;
        incomePop += t.pop;
      }
      if (t.medianAge !== null && t.pop > 0) {
        ageW += t.medianAge * t.pop;
        agePop += t.pop;
      }
      owners += t.owners;
      renters += t.renters;
      commuters += t.commuters;
      transit += t.transit;
      under18 += t.under18;
      age65plus += t.age65plus;
      households += t.households;
      familyHouseholds += t.familyHouseholds;
      marriedCouples += t.marriedCouples;
      livingAlone += t.livingAlone;
      pop25plus += t.pop25plus;
      hsPlus += t.hsPlus;
      bachelorPlus += t.bachelorPlus;
      laborForceTotal += t.laborForceTotal;
      laborForce += t.laborForce;
      employed += t.employed;
      unemployed += t.unemployed;
      if (t.homeValue !== null && t.households > 0) {
        homeValueW += t.homeValue * t.households;
        homeValueHh += t.households;
      }
      if (t.grossRent !== null && t.households > 0) {
        grossRentW += t.grossRent * t.households;
        grossRentHh += t.households;
      }
      for (let i = 0; i < ageBucketTotals.length; i++) ageBucketTotals[i] += t.ageBuckets[i] || 0;
      couplesWithKids += t.couplesWithKids;
      couplesNoKids += t.couplesNoKids;
      singleParents += t.singleParents;
      internetSub += t.internetSub;
      broadband += t.broadband;
      foreignBorn += t.foreignBorn;
      housingUnits += t.housingUnits;
      vacant += t.vacant;
      povertyPop += t.povertyPop;
      povertyUniverse += t.povertyUniverse;
      if (t.propertyTax !== null && t.households > 0) {
        propertyTaxW += t.propertyTax * t.households;
        propertyTaxHh += t.households;
      }
    }
    const ringArea = sqMiles(turf.area(circle));
    const pct = (n: number, d: number): number | null => (d > 0 ? round((n / d) * 100, 1) : null);
    const otherHouseholds = households - (couplesWithKids + couplesNoKids + singleParents + livingAlone);
    const ageBrackets = AGE_BUCKETS.map((b, i) => ({
      label: b.label,
      count: ageBucketTotals[i],
      pct: pct(ageBucketTotals[i], pop),
    }));
    const householdMix = {
      couplesWithKidsPct: pct(couplesWithKids, households),
      couplesNoKidsPct: pct(couplesNoKids, households),
      singleParentsPct: pct(singleParents, households),
      livingAlonePct: pct(livingAlone, households),
      otherPct: pct(Math.max(0, otherHouseholds), households),
    };
    return {
      radiusMi,
      pop,
      densitySqMi: ringArea > 0 ? round(pop / ringArea, 1) : null,
      medianIncome: incomePop > 0 ? Math.round(incomeW / incomePop) : null,
      medianAge: agePop > 0 ? round(ageW / agePop, 1) : null,
      ownerPct: owners + renters > 0 ? round((owners / (owners + renters)) * 100, 1) : null,
      transitPct: commuters > 0 ? round((transit / commuters) * 100, 1) : null,
      tractsCounted: tractCount,
      // Community & housing detail
      households,
      ageBrackets,
      householdMix,
      internetSubPct: pct(internetSub, households),
      broadbandPct: pct(broadband, households),
      pctUnder18: pct(under18, pop),
      pct65Plus: pct(age65plus, pop),
      familyHouseholdPct: pct(familyHouseholds, households),
      marriedCouplePct: pct(marriedCouples, households),
      livingAlonePct: pct(livingAlone, households),
      hsPlusPct: pct(hsPlus, pop25plus),
      bachelorPlusPct: pct(bachelorPlus, pop25plus),
      laborForcePct: pct(laborForce, laborForceTotal),
      unemploymentPct: employed + unemployed > 0 ? round((unemployed / (employed + unemployed)) * 100, 1) : null,
      medianHomeValue: homeValueHh > 0 ? Math.round(homeValueW / homeValueHh) : null,
      medianGrossRent: grossRentHh > 0 ? Math.round(grossRentW / grossRentHh) : null,
      foreignBornPct: pct(foreignBorn, pop),
      vacancyPct: pct(vacant, housingUnits),
      povertyPct: pct(povertyPop, povertyUniverse),
      medianPropertyTax: propertyTaxHh > 0 ? Math.round(propertyTaxW / propertyTaxHh) : null,
    };
  });

  const outerCircle = turf.circle([location.lon, location.lat], outerMi, { steps: 64, units: 'miles' });
  const inOuter = tracts.filter((t) => turf.booleanPointInPolygon(turf.point(t.centroid), outerCircle));

  const totalPopOuter = ringStats[ringStats.length - 1]?.pop ?? 0;
  const outerRing = ringStats[ringStats.length - 1] || null;
  const community = outerRing
    ? {
        radiusMi: outerRing.radiusMi,
        households: outerRing.households,
        ageBrackets: outerRing.ageBrackets,
        householdMix: outerRing.householdMix,
        broadbandPct: outerRing.broadbandPct,
        internetSubPct: outerRing.internetSubPct,
        pctUnder18: outerRing.pctUnder18,
        pct65Plus: outerRing.pct65Plus,
        familyHouseholdPct: outerRing.familyHouseholdPct,
        marriedCouplePct: outerRing.marriedCouplePct,
        livingAlonePct: outerRing.livingAlonePct,
        hsPlusPct: outerRing.hsPlusPct,
        bachelorPlusPct: outerRing.bachelorPlusPct,
        laborForcePct: outerRing.laborForcePct,
        unemploymentPct: outerRing.unemploymentPct,
        medianHomeValue: outerRing.medianHomeValue,
        medianGrossRent: outerRing.medianGrossRent,
        foreignBornPct: outerRing.foreignBornPct,
        vacancyPct: outerRing.vacancyPct,
        povertyPct: outerRing.povertyPct,
        medianPropertyTax: outerRing.medianPropertyTax,
      }
    : null;

  // County-level employment mix (ACS C24030) for the county containing the site.
  let countyProfile: any = null;
  const primaryCounty = location.countyFips ? location.countyFips.padStart(5, '0') : countyIds[0];
  if (primaryCounty) {
    try {
      const params = new URLSearchParams({ table_ids: 'C24030', geo_ids: `05000US${primaryCounty}` });
      const data = await fetchJson<any>(`${CR_URL}?${params}`, { timeoutMs: 45000 });
      const est = data?.data?.[`05000US${primaryCounty}`]?.C24030?.estimate;
      if (est) {
        const total = Number(est.C24030001) || 0;
        const industries = INDUSTRY_PAIRS.map((p) => {
          const count = (Number(est[p.male]) || 0) + (Number(est[p.female]) || 0);
          return { label: p.label, count, pct: total > 0 ? round((count / total) * 100, 1) : null };
        }).sort((a, b) => b.count - a.count);
        countyProfile = {
          countyFips: primaryCounty,
          name: data?.geography?.[`05000US${primaryCounty}`]?.name || null,
          totalWorkers: total,
          industries,
          source: 'Census ACS 5-year C24030 (county-level, industry by sex)',
        };
      }
    } catch (err: any) {
      gaps.push(`County industry mix (C24030) lookup failed (${err?.message || err}).`);
    }
  }

  const facts = {
    population: {
      acsRelease: release,
      counties: countyIds,
      countyProfile,
      tractsIntersecting: tracts.length,
      tractsInOuterRing: inOuter.length,
      totalPopOuterRing: totalPopOuter,
      rings: ringStats,
      community,
      method: 'Ring statistics include whole tracts whose centroid falls inside each ring; treat as approximate. Community profile uses ACS 5-year tables B01001, B11001, B15003, B23025, B25077 and B25064 aggregated over the outer ring.',
    },
  };

  return {
    status: 'ok',
    message: `${inOuter.length} tracts within ${outerMi} mi; approx. ${totalPopOuter.toLocaleString()} residents inside outer ring${release ? ` (${release})` : ''}.`,
    facts,
    gaps,
    urls,
    count: inOuter.length,
  };
}
