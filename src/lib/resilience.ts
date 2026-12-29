import { round } from './util';

/**
 * Composite preparedness ("resilience") score derived entirely from facts the
 * study already collected. Six weighted dimensions, each built from explicit
 * 0–100 factors so the result is auditable and reproducible.
 *
 * This is a planning heuristic, not an official rating.
 */
export interface ResilienceFactor {
  label: string;
  value: string;
  points: number;
}

export interface ResilienceDimension {
  id: string;
  label: string;
  weight: number;
  score: number | null;
  factors: ResilienceFactor[];
}

export interface ResilienceResult {
  available: boolean;
  overall: number | null;
  band: string;
  dimensions: ResilienceDimension[];
  method: string;
  missing: string[];
}

const INCOME_MEDIAN_US = 74580; // ACS 2022 US median household income (approx.)

function factor(label: string, value: string, points: number): ResilienceFactor {
  return { label, value, points: Math.max(0, Math.min(100, Math.round(points))) };
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function dim(id: string, label: string, weight: number, factors: ResilienceFactor[]): ResilienceDimension {
  if (!factors.length) return { id, label, weight, score: null, factors: [] };
  const score = Math.round(factors.reduce((s, f) => s + f.points, 0) / factors.length);
  return { id, label, weight, score, factors };
}

function nriPoints(rating: string | null | undefined): number | null {
  if (!rating) return null;
  const s = String(rating).toLowerCase();
  if (s.includes('very low')) return 95;
  if (s.includes('relatively low')) return 85;
  if (s.includes('relatively moderate')) return 65;
  if (s.includes('relatively high')) return 45;
  if (s.includes('very high')) return 25;
  return null;
}

export function computeResilience(facts: Record<string, any>): ResilienceResult {
  const osm = facts.osm;
  const counts: Record<string, number> = osm?.counts || {};
  const nearest: Record<string, number> = osm?.nearestMi || {};
  const band5: Record<string, number> = osm?.bandCounts?.['5'] || {};
  const band1: Record<string, number> = osm?.bandCounts?.['1'] || {};
  const pop = facts.population;
  const outer = Array.isArray(pop?.rings) ? pop.rings[pop.rings.length - 1] : null;
  const community = pop?.community || null;
  const env = facts.environment;
  const solar = facts.solar;
  const nri = facts.nri?.available ? facts.nri : null;

  const dimensions: ResilienceDimension[] = [];

  // 1) Infrastructure & utilities
  {
    const f: ResilienceFactor[] = [];
    const hMi = num(nearest.hospital);
    if (hMi !== null) {
      f.push(
        factor(
          'Nearest hospital',
          `${hMi} mi`,
          hMi <= 10 ? 90 : hMi <= 20 ? 75 : hMi <= 30 ? 55 : 35,
        ),
      );
    }
    if (num(counts.water) !== null) {
      const w = counts.water;
      f.push(factor('Water treatment works in ring', String(w), w >= 2 ? 90 : w === 1 ? 70 : 30));
    }
    const fuel5 = num(band5.fuel) ?? num(counts.fuel);
    if (fuel5 !== null) {
      f.push(
        factor(
          'Fuel stations within 5 mi',
          String(fuel5),
          fuel5 >= 5 ? 90 : fuel5 >= 2 ? 75 : fuel5 === 1 ? 55 : 30,
        ),
      );
    }
    if (num(counts.commtower) !== null) {
      const c = counts.commtower;
      f.push(factor('Communications towers', String(c), c >= 3 ? 85 : c >= 1 ? 65 : 35));
    }
    if (num(counts.substation) !== null) {
      const s = counts.substation;
      f.push(factor('Electrical substations', String(s), s >= 1 ? 80 : 40));
    }
    dimensions.push(dim('infrastructure', 'Infrastructure & utilities', 0.2, f));
  }

  // 2) Emergency services & governance
  {
    const f: ResilienceFactor[] = [];
    if (num(counts.fire) !== null) {
      const c = counts.fire;
      f.push(factor('Fire stations', String(c), c >= 2 ? 90 : c === 1 ? 70 : 30));
    }
    if (num(counts.police) !== null) {
      const c = counts.police;
      f.push(factor('Police stations', String(c), c >= 2 ? 85 : c === 1 ? 65 : 35));
    }
    const ev = num(facts.fema?.totalEvents);
    if (facts.fema?.available && ev !== null) {
      f.push(
        factor(
          `FEMA declarations since ${facts.fema?.sinceYear ?? 2005}`,
          String(ev),
          ev === 0 ? 90 : ev <= 2 ? 75 : ev <= 5 ? 60 : ev <= 10 ? 45 : 30,
        ),
      );
    }
    dimensions.push(dim('emergency', 'Emergency services & governance', 0.15, f));
  }

  // 3) Hazards & environment
  {
    const f: ResilienceFactor[] = [];
    const nriPts = nriPoints(nri?.overall?.rating);
    if (nriPts !== null) f.push(factor('FEMA NRI overall risk', String(nri?.overall?.rating), nriPts));
    const sfha = num(facts.flood?.sfhaSharePct);
    if (sfha !== null) {
      f.push(
        factor(
          'Special flood hazard area share',
          `${sfha}%`,
          sfha <= 0 ? 95 : sfha <= 5 ? 85 : sfha <= 15 ? 65 : sfha <= 30 ? 45 : 25,
        ),
      );
    }
    const radon = num(env?.radon?.zone);
    if (radon !== null) {
      f.push(
        factor('EPA radon zone', String(radon), radon === 3 ? 90 : radon === 2 ? 65 : 40),
      );
    }
    const aqi = num(env?.air?.usAqi);
    if (aqi !== null) {
      f.push(
        factor('Current US AQI', String(aqi), aqi <= 50 ? 90 : aqi <= 100 ? 70 : aqi <= 150 ? 50 : aqi <= 200 ? 30 : 15),
      );
    }
    const lyme = env?.lyme?.level;
    if (lyme && lyme !== 'Unknown') {
      f.push(factor('Tick-borne (Lyme) proxy', String(lyme), lyme === 'Low' ? 90 : lyme === 'Moderate' ? 65 : 40));
    }
    dimensions.push(dim('hazards', 'Hazards & environment', 0.2, f));
  }

  // 4) Community & housing
  {
    const f: ResilienceFactor[] = [];
    const density = num(outer?.densitySqMi);
    if (density !== null) {
      f.push(
        factor(
          'Population density (outer ring)',
          `${density}/sq mi`,
          density < 50 ? 80 : density <= 500 ? 85 : density <= 2000 ? 65 : density <= 5000 ? 50 : 35,
        ),
      );
    }
    const income = num(outer?.medianIncome);
    if (income !== null) {
      const ratio = income / INCOME_MEDIAN_US;
      f.push(
        factor(
          'Median household income',
          `$${income.toLocaleString('en-US')}`,
          ratio >= 1.2 ? 95 : ratio >= 1 ? 82 : ratio >= 0.75 ? 65 : ratio >= 0.5 ? 45 : 30,
        ),
      );
    }
    const owner = num(outer?.ownerPct);
    if (owner !== null) {
      f.push(
        factor('Owner-occupied housing', `${owner}%`, owner >= 80 ? 95 : owner >= 60 ? 80 : owner >= 40 ? 65 : 45),
      );
    }
    const unemp = num(community?.unemploymentPct);
    if (unemp !== null) {
      f.push(
        factor('Unemployment rate', `${unemp}%`, unemp <= 4 ? 90 : unemp <= 6 ? 75 : unemp <= 8 ? 60 : 40),
      );
    }
    dimensions.push(dim('community', 'Community & housing', 0.15, f));
  }

  // 5) Sustainment: food, water, energy
  {
    const f: ResilienceFactor[] = [];
    const psh = num(solar?.peakSunHours);
    if (psh !== null) {
      f.push(
        factor('Peak sun hours', `${psh} h/day`, psh >= 5 ? 95 : psh >= 4 ? 75 : psh >= 3 ? 55 : 35),
      );
    }
    if (solar?.hardinessZone) {
      const z = parseFloat(String(solar.hardinessZone));
      if (Number.isFinite(z)) {
        f.push(
          factor(
            'USDA hardiness zone',
            String(solar.hardinessZone),
            z >= 7 ? 85 : z >= 5 ? 65 : z >= 3 ? 45 : 30,
          ),
        );
      }
    }
    const sm5 = num(band5.supermarket) ?? num(counts.supermarket);
    if (sm5 !== null) {
      f.push(
        factor('Supermarkets within 5 mi', String(sm5), sm5 >= 3 ? 90 : sm5 >= 1 ? 70 : 35),
      );
    }
    const water5 = num(band5.convenience) ?? num(counts.convenience);
    if (water5 !== null) {
      f.push(
        factor('Convenience stores within 5 mi', String(water5), water5 >= 3 ? 85 : water5 >= 1 ? 65 : 35),
      );
    }
    dimensions.push(dim('sustainment', 'Food, water & energy', 0.2, f));
  }

  // 6) Security & access
  {
    const f: ResilienceFactor[] = [];
    const pi = num(facts.pressure?.pressureIndex);
    if (facts.pressure?.available && pi !== null) {
      f.push(
        factor(
          'Population pressure index',
          `${pi}/100`,
          pi < 30 ? 90 : pi < 50 ? 70 : pi < 70 ? 45 : 25,
        ),
      );
    }
    const tac = num(facts.tactical?.assessment?.score);
    if (tac !== null) {
      f.push(factor('Tactical terrain score', `${tac}/100`, tac));
    }
    const walkableHosp1 = num(band1.hospital);
    if (walkableHosp1 !== null) {
      f.push(factor('Hospital within 1 mi', walkableHosp1 > 0 ? 'Yes' : 'No', walkableHosp1 > 0 ? 85 : 45));
    }
    dimensions.push(dim('security', 'Security & access', 0.1, f));
  }

  const scored = dimensions.filter((d) => d.score !== null);
  const missing = dimensions.filter((d) => d.score === null).map((d) => d.label);
  if (!scored.length) {
    return {
      available: false,
      overall: null,
      band: 'Insufficient data',
      dimensions,
      method: 'No scored dimensions — underlying facts were unavailable.',
      missing,
    };
  }
  const weightSum = scored.reduce((s, d) => s + d.weight, 0);
  const overall = Math.round(scored.reduce((s, d) => s + (d.score as number) * d.weight, 0) / weightSum);
  const band = overall >= 75 ? 'High' : overall >= 60 ? 'Moderate-High' : overall >= 45 ? 'Moderate' : overall >= 30 ? 'Low' : 'Very Low';

  return {
    available: true,
    overall,
    band,
    dimensions,
    missing,
    method:
      'Weighted average of six dimensions (infrastructure 20%, hazards 20%, sustainment 20%, community 15%, emergency services 15%, security 10%). Each dimension averages explicit 0–100 factors from the study facts; dimensions with no data are dropped and weights renormalize. Planning heuristic only.',
  };
}

export const _resilienceInternal = { round };
