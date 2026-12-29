/**
 * Analyst assessment — the rule-based "so what" layer.
 *
 * Everything here is derived from facts the study already collected (no extra
 * network calls): a recommendation verdict, strongest reason, largest planning
 * weakness, first three actions, stockpile depth grade, scenario fit, scout
 * archetype fit, per-system character ratings (power / water / communications /
 * medical / food) and a cascading-failure narrative. Every number quoted in
 * the text comes from the facts passed in; thresholds are documented constants.
 */
import { round } from './util';

export interface AnalystAction {
  action: string;
  reason: string;
}

export interface ScenarioFit {
  excellent: string[];
  good: string[];
  poor: string[];
}

export interface ArchetypeFit {
  name: string;
  fit: boolean;
  note: string;
}

export interface CharacterRating {
  key: string;
  label: string;
  rating: 'HIGH' | 'MODERATE' | 'LOW' | 'VERY LOW';
  note: string;
}

export interface AnalystAssessment {
  available: boolean;
  /** Composite planning score 0–100 (preparedness weighted with hazard). */
  score: number | null;
  band: string;
  recommendation: string;
  recommendationNote: string;
  strongestReason: string;
  largestWeakness: string;
  firstActions: AnalystAction[];
  stockpile: { grade: string; foodDays: number | null; fuelDays: number | null; note: string };
  bestFor: { name: string; fit: 'Strong' | 'Good' | 'Weak'; score: number | null }[];
  scenarioFit: ScenarioFit;
  archetypes: ArchetypeFit[];
  characters: CharacterRating[];
  cascade: string;
  percentile: string | null;
  method: string;
}

/** Fallback action for the weakest preparedness dimension. */
const DIMENSION_ACTIONS: Record<string, string> = {
  infrastructure: 'Harden utilities: add water storage and a power-independent backup (generator/solar + battery), and a way to pump or haul water when the grid is down.',
  hazards: 'Work the top hazard exposure first: insurance/evacuation trigger, hardening, and a written plan for the hazard rated highest in this study.',
  sustainment: 'Build a 14–30 day food, water and fuel buffer and a rain-capture or stored-water plan; local retail stock is only a few days deep.',
  community: 'Build a mutual-aid network now (neighbours, church, volunteer fire/EMS) — local ties are the fastest recovery resource after a disruption.',
  emergency: 'Confirm emergency-service coverage, sign up for local alerts, and keep a go-bag, cash and two weeks of critical medicines ready.',
  security: 'Stage a layered access plan: sightlines, lighting, a defensible core and pre-planned alternate routes out.',
};

function clamp(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** Linear score: value at lo → 0, value at hi → 100 (either direction). */
function lin(v: number | null | undefined, lo: number, hi: number): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const t = (v - lo) / (hi - lo);
  return clamp(t * 100);
}

function avg(nums: (number | null)[]): number | null {
  const ok = nums.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  if (!ok.length) return null;
  return ok.reduce((a, b) => a + b, 0) / ok.length;
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export function deriveAnalyst(facts: Record<string, any>): AnalystAssessment {
  const res = facts.resilience || {};
  const verdict = facts.verdict || {};
  const sustain = facts.sustainment || {};
  const osm = facts.osm || {};
  const counts: Record<string, number> = osm.counts || {};
  const climate = facts.climate || {};
  const solar = facts.solar || {};
  const community = facts.population?.community || {};
  const nri = facts.nri || {};
  const pressure = facts.pressure || {};
  const assets = facts.assets || {};
  const gmrs = facts.gmrs || {};
  const util = facts.utilities || {};
  const tx = util.transmission || {};

  const prepared: number | null = typeof res.overall === 'number' ? res.overall : null;
  const threat: number | null = typeof verdict.score === 'number' ? verdict.score : null;

  const score: number | null =
    prepared !== null && threat !== null
      ? clamp(0.65 * prepared + 0.35 * (100 - threat))
      : prepared !== null
        ? prepared
        : null;

  // ── recommendation ────────────────────────────────────────────────────
  let band = 'Insufficient data';
  let recommendation = 'Insufficient data';
  let recommendationNote = 'The preparedness score or threat level could not be computed — rerun the study and retry any failed sources.';
  if (score !== null) {
    if (score >= 78) {
      band = 'Recommended';
      recommendation = 'Recommended';
      recommendationNote = 'Strong preparedness profile relative to the hazard exposure: a viable primary residence with routine preparation.';
    } else if (score >= 62) {
      band = 'Conditionally recommended';
      recommendation = 'Conditionally recommended';
      recommendationNote = 'Workable as a primary residence with deliberate preparation in the weak areas listed below.';
    } else if (score >= 45) {
      band = 'Workable with substantial preparation';
      recommendation = 'Workable only with substantial preparation';
      recommendationNote = 'The gap between the preparedness profile and the hazard exposure is large — plan the weak areas before committing.';
    } else if (score >= 30) {
      band = 'Marginal';
      recommendation = 'Marginal — major gaps';
      recommendationNote = 'Significant structural gaps (services, hazards or sustainment) — treat as a second choice unless those gaps are closed directly.';
    } else {
      band = 'Not recommended';
      recommendation = 'Not recommended without major intervention';
      recommendationNote = 'Low preparedness index against a high hazard load; the site would need major investment to be a sound base.';
    }
  }

  // ── strongest reason / largest weakness from the resilience dimensions ──
  const dims: any[] = Array.isArray(res.dimensions) ? res.dimensions.filter((d: any) => d && typeof d.score === 'number') : [];
  const sortedDims = [...dims].sort((a, b) => b.score - a.score);
  const bestDim = sortedDims[0];
  const worstDim = sortedDims[sortedDims.length - 1];
  const factorLine = (d: any, best: boolean): string => {
    const fs: any[] = Array.isArray(d.factors) ? [...d.factors].sort((a, b) => (best ? b.points - a.points : a.points - b.points)) : [];
    const f = fs[0];
    return f ? `${f.label} (${f.value})` : d.label;
  };

  let strongestReason: string;
  if (bestDim) {
    strongestReason = `${bestDim.label} scores ${bestDim.score}/100 — the strongest factor is ${factorLine(bestDim, true)}.`;
  } else if (verdict.primaryConcerns?.length) {
    const low = verdict.lowestConcerns?.[0];
    strongestReason = low
      ? `${low.hazard} is rated ${low.rating} (lowest hazard load here).`
      : 'No resilience dimension could be scored from the collected data.';
  } else {
    strongestReason = 'No scored factors were available — run the study again to populate the preparedness profile.';
  }

  let largestWeakness: string;
  if (worstDim) {
    largestWeakness = `${worstDim.label} scores ${worstDim.score}/100 — the weakest factor is ${factorLine(worstDim, false)}.`;
  } else if (verdict.primaryConcerns?.length) {
    largestWeakness = `${verdict.primaryConcerns[0].hazard} is rated ${verdict.primaryConcerns[0].rating} by FEMA NRI.`;
  } else {
    largestWeakness = 'No scored factors were available.';
  }

  // ── first three actions ────────────────────────────────────────────────
  const firstActions: AnalystAction[] = [];
  const prepareFirst: any[] = Array.isArray(verdict.prepareFirst) ? verdict.prepareFirst : [];
  for (const p of prepareFirst.slice(0, 2)) {
    if (p?.action) firstActions.push({ action: String(p.action), reason: `FEMA NRI rates ${p.hazard} among the top hazards here.` });
  }
  if (firstActions.length < 3) {
    const weakId = worstDim?.id;
    const action = (weakId && DIMENSION_ACTIONS[weakId]) || DIMENSION_ACTIONS.sustainment;
    if (weakId) firstActions.push({ action, reason: `Weakest preparedness dimension: ${worstDim.label} (${worstDim.score}/100).` });
    else firstActions.push({ action, reason: 'Baseline sustainment applies to every site.' });
  }
  if (firstActions.length < 3 && sustain.foodBufferDays != null && sustain.foodBufferDays < 7) {
    firstActions.push({
      action: 'Keep at least 14 days of shelf-stable food and 1 gallon of water per person per day — retail stock here is estimated at a few days.',
      reason: `Estimated local retail food buffer: ${sustain.foodBufferDays} day(s).`,
    });
  }
  while (firstActions.length < 3) {
    firstActions.push({
      action: 'Rehearse the plan: a written evacuation trigger, a printed copy of the routes and contacts, and a 72-hour no-power drill.',
      reason: 'Plans that are not rehearsed fail first in a real disruption.',
    });
  }

  // ── stockpile depth ──────────────────────────────────────────────────
  const foodDays = typeof sustain.foodBufferDays === 'number' ? sustain.foodBufferDays : null;
  const fuelDays = typeof sustain.fuelBufferDays === 'number' ? sustain.fuelBufferDays : null;
  const floor = avg([foodDays, fuelDays]);
  let stockGrade = 'Unknown';
  if (floor !== null) {
    if (floor >= 14) stockGrade = 'Deep (14+ days)';
    else if (floor >= 7) stockGrade = 'Solid (7–13 days)';
    else if (floor >= 3) stockGrade = 'Modest (3–6 days)';
    else stockGrade = 'Thin (<3 days)';
  }
  const stockpile = {
    grade: stockGrade,
    foodDays,
    fuelDays,
    note:
      floor !== null
        ? `Estimated retail stock within 5 mi: food ${foodDays ?? '—'} day(s), fuel ${fuelDays ?? '—'} day(s). Heuristic only (store days-of-stock × trade area ÷ local population) — a household should hold its own 14–30 day buffer.`
        : 'Retail stock estimates were not available (OpenStreetMap counts or ring population missing).',
  };

  // ── scenario fit ─────────────────────────────────────────────────────
  // The outer ring in population.rings carries density & median age; community is a
  // trimmed copy of the same ring without those two fields.
  const rings: any[] = Array.isArray(facts.population?.rings) ? facts.population.rings : [];
  const outerRing: any = rings.length ? rings.reduce((a, b) => ((b?.radiusMi ?? 0) > (a?.radiusMi ?? 0) ? b : a)) : null;
  let growingDays: number | null = climate.frost?.growingDays ?? null;
  let frostFree = false;
  const freezeDays = typeof climate.freezeDays32PerYear === 'number' ? climate.freezeDays32PerYear : null;
  if (growingDays === null && freezeDays !== null && freezeDays < 0.5) {
    growingDays = 330; // effectively year-round; 330 used as a scoring proxy
    frostFree = true;
  }
  const seasonText =
    growingDays === null
      ? 'growing season — days'
      : frostFree
        ? 'growing season effectively year-round (frost-free)'
        : `growing season ${growingDays} days`;
  const peakSun = typeof solar.peakSunHours === 'number' ? solar.peakSunHours : null;
  const density: number | null = community.densitySqMi ?? outerRing?.densitySqMi ?? null;
  const medianAge: number | null = community.medianAge ?? outerRing?.medianAge ?? null;
  const pct65 = community.pct65Plus ?? null;
  const pctUnder18 = community.pctUnder18 ?? null;
  const familyPct = community.familyHouseholdPct ?? null;
  const unemployment = community.unemploymentPct ?? null;
  const hospitals = counts.hospital ?? 0;
  const schools = counts.school ?? 0;
  const farms = counts.farm ?? 0;
  const pressureIndex = typeof pressure.pressureIndex === 'number' ? pressure.pressureIndex : null;
  const prep = prepared;

  const scenarios: { name: string; score: number | null }[] = [
    {
      name: 'Employment / conventional living',
      score: avg([lin(unemployment, 10, 3), prep, lin(density, 50, 1500)]),
    },
    {
      name: 'Retiree / low-stress lifestyle',
      score: avg([lin(pct65, 10, 30), hospitals >= 2 ? 80 : hospitals === 1 ? 60 : 30, prep]),
    },
    {
      name: 'Families with children',
      score: avg([lin(pctUnder18, 12, 26), lin(familyPct, 45, 75), schools >= 10 ? 80 : schools >= 3 ? 60 : 35]),
    },
    {
      name: 'Off-grid / self-reliance',
      score: avg([lin(peakSun, 3.5, 6), lin(growingDays, 150, 260), density !== null ? lin(density, 800, 60) : null, threat !== null ? 100 - threat : null]),
    },
    {
      name: 'Food production / homesteading',
      score: avg([lin(growingDays, 150, 260), farms >= 30 ? 85 : farms >= 8 ? 65 : 40, lin(peakSun, 3.5, 6)]),
    },
    {
      name: 'Bug-out / retreat base',
      score: avg([lin(density, 1500, 80), pressureIndex !== null ? 100 - pressureIndex : null, threat !== null ? 100 - threat : null, prep]),
    },
  ];
  const bestFor = scenarios.map((s) => ({
    name: s.name,
    score: s.score !== null ? Math.round(s.score) : null,
    fit: (s.score !== null && s.score >= 68 ? 'Strong' : s.score !== null && s.score >= 48 ? 'Good' : 'Weak') as 'Strong' | 'Good' | 'Weak',
  }));
  const scenarioFit: ScenarioFit = {
    excellent: bestFor.filter((b) => b.fit === 'Strong').map((b) => b.name),
    good: bestFor.filter((b) => b.fit === 'Good').map((b) => b.name),
    poor: bestFor.filter((b) => b.fit === 'Weak').map((b) => b.name),
  };

  // ── scout archetype fit ───────────────────────────────────────────────
  const archetypes: ArchetypeFit[] = [
    {
      name: 'Homesteader',
      fit: (growingDays ?? 0) >= 180 && (peakSun ?? 0) >= 4.2 && (density === null || density < 1200),
      note: `${seasonText[0].toUpperCase()}${seasonText.slice(1)}, solar ${peakSun ?? '—'} peak-sun h/day, density ${density ?? '—'}/sq mi${facts.ruca?.available ? `, USDA RUCA ${facts.ruca.label}` : ''}.`,
    },
    {
      name: 'Climate Haven',
      fit: threat !== null && threat <= 42 && (bestDim?.score ?? 0) >= 55,
      note: threat !== null ? `Threat level ${threat}/100 (${verdict.band || '—'}); strongest dimension ${bestDim?.label || '—'} ${bestDim?.score ?? '—'}/100.` : 'Threat level unavailable.',
    },
    {
      name: 'Food Belt',
      fit: (growingDays ?? 0) >= 200 && (farms >= 15 || (growingDays ?? 0) >= 230),
      note: `${seasonText[0].toUpperCase()}${seasonText.slice(1)}; ${farms} mapped farm/farm-yard entries in the ring.`,
    },
    {
      name: 'Retreat / isolation',
      fit: density !== null && density < 250 && (pressureIndex === null || pressureIndex < 45),
      note: `Density ${density ?? '—'}/sq mi${pressureIndex !== null ? `, population-pressure index ${pressureIndex}/100` : ''}.`,
    },
    {
      name: 'Bug Out base',
      fit: pressureIndex !== null && pressureIndex <= 45 && threat !== null && threat <= 55,
      note: pressureIndex !== null ? `Population-pressure index ${pressureIndex}/100 (${pressure.band || '—'}); threat ${threat}/100.` : 'Pressure model unavailable.',
    },
  ];

  // ── per-system character ratings ──────────────────────────────────────
  const substations = counts.substation ?? 0;
  const txTotal = tx.total ?? null;
  const txHigh = tx.classes ? (tx.classes.ehv || 0) + (tx.classes.hvt || 0) : null;
  const power: CharacterRating = {
    key: 'power',
    label: 'Power',
    rating:
      (substations >= 40 || (txHigh ?? 0) >= 8) ? 'HIGH' : substations >= 12 || (txHigh ?? 0) >= 2 || (txTotal ?? 0) > 0 ? 'MODERATE' : substations > 0 ? 'LOW' : 'VERY LOW',
    note: `${substations} substation(s) (OSM); ${txTotal ?? '—'} transmission line segment(s)${util.radiusMi ? ` within ${util.radiusMi} mi` : ''}${tx.highestKv ? `, highest ${tx.highestKv} kV${tx.highestOwner ? ` (${tx.highestOwner})` : ''}` : ''}.`,
  };
  const waterWorks = counts.water ?? 0;
  const wastewater = counts.wastewater ?? 0;
  const epaWw = util.wastewater?.count ?? null;
  const water: CharacterRating = {
    key: 'water',
    label: 'Water',
    rating: waterWorks >= 8 ? 'HIGH' : waterWorks >= 2 ? 'MODERATE' : waterWorks > 0 ? 'LOW' : 'VERY LOW',
    note: `${waterWorks} water works/treatment plant(s) (OSM), ${wastewater} wastewater plant(s) (OSM)${epaWw !== null ? `, ${epaWw} EPA wastewater facility(ies)` : ''}.`,
  };
  const towers = counts.commtower ?? 0;
  const hamCount = assets.ham?.totalCount ?? null;
  const gmrsCount = gmrs.totalCount ?? null;
  const comms: CharacterRating = {
    key: 'comms',
    label: 'Communications',
    rating: towers >= 40 ? 'HIGH' : towers >= 10 ? 'MODERATE' : towers > 0 ? 'LOW' : 'VERY LOW',
    note: `${towers} communication tower(s) (OSM)${hamCount !== null ? `, ${hamCount} HAM repeater(s)` : ''}${gmrsCount !== null ? `, ${gmrsCount} GMRS repeater(s)` : ''}.`,
  };
  const medical: CharacterRating = {
    key: 'medical',
    label: 'Medical',
    rating: hospitals >= 3 ? 'HIGH' : hospitals >= 1 ? 'MODERATE' : (counts.clinic ?? 0) > 0 ? 'LOW' : 'VERY LOW',
    note: `${hospitals} hospital(s)${sustain.bedsPer1000 != null ? `, ${sustain.bedsPer1000} beds/1,000` : ''}${counts.clinic ? `, ${counts.clinic} clinic(s)` : ''}.`,
  };
  const supermarkets =
    typeof sustain.supermarketsWithin5Mi === 'number'
      ? sustain.supermarketsWithin5Mi
      : typeof sustain.counts?.supermarket?.['5'] === 'number'
        ? sustain.counts.supermarket['5']
        : 0;
  const food: CharacterRating = {
    key: 'food',
    label: 'Food',
    rating: supermarkets >= 8 ? 'HIGH' : supermarkets >= 3 ? 'MODERATE' : supermarkets > 0 ? 'LOW' : 'VERY LOW',
    note: `${supermarkets} supermarket(s) within 5 mi; retail food buffer ≈ ${foodDays ?? '—'} day(s).`,
  };
  const characters = [power, water, comms, medical, food];

  // ── cascading-failure narrative ───────────────────────────────────────
  const cascadeParts: string[] = [];
  cascadeParts.push(
    `Power is the keystone: ${waterWorks} water works, ${wastewater} wastewater plant(s), ${counts.fuel ?? 0} fuel station(s) and ${towers} communication tower(s) in the ring all depend on it.`,
  );
  cascadeParts.push(
    'In a regional outage fuel pumps go first (0–48 h), then drinking-water pumping and refrigeration; cell sites ride battery/generator backup for roughly 4–72 h before coverage degrades.',
  );
  if ((hamCount ?? 0) + (gmrsCount ?? 0) > 0) {
    cascadeParts.push(
      `The independent fallback is radio: ${hamCount ?? 0} HAM and ${gmrsCount ?? 0} GMRS repeater(s) are listed within the ring — useful only if you hold a programmed, licensed radio and a charged battery.`,
    );
  }
  cascadeParts.push(
    `Local retail food stock is estimated at ${foodDays ?? '—'} day(s) and fuel at ${fuelDays ?? '—'} day(s); treat the household buffer as the real limit once stores empty.`,
  );
  const cascade = cascadeParts.join(' ');

  // ── percentile line from NRI ──────────────────────────────────────────
  let percentile: string | null = null;
  const p = nri.percentile;
  if (p && typeof p.nationalPct === 'number' && p.nationalTotal) {
    percentile = `${ordinal(p.nationalPct)} percentile of ${p.nationalTotal.toLocaleString('en-US')} US counties for FEMA NRI natural-hazard risk (${p.nationalRankHigh.toLocaleString('en-US')}th highest)` +
      (p.stateAbbr && typeof p.statePct === 'number' ? `; ${ordinal(p.statePct)} percentile in ${p.stateAbbr} (rank ${p.stateRankHigh} of ${p.stateTotal})` : '') +
      '.';
  }

  return {
    available: score !== null || !!bestDim,
    score,
    band,
    recommendation,
    recommendationNote,
    strongestReason,
    largestWeakness,
    firstActions: firstActions.slice(0, 3),
    stockpile,
    bestFor,
    scenarioFit,
    archetypes,
    characters,
    cascade,
    percentile,
    method:
      'Rule-based synthesis: composite = 65% preparedness index + 35% (100 − threat level). Recommendation bands: ≥78 Recommended, 62–77 Conditionally recommended, 45–61 Workable with substantial preparation, 30–44 Marginal, <30 Not recommended. Scenario-fit and archetype thresholds are documented in src/lib/analyst.ts. Planning heuristic only.',
  };
}
