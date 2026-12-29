/**
 * Threat-level verdict derived from the FEMA National Risk Index hazard
 * ratings plus the scored threat matrix. Rule-based and fully transparent:
 * every rating shown comes straight from the NRI; the 0–100 score is the
 * average of the hazard rating points mapped below.
 */

export interface VerdictHazard {
  hazard: string;
  rating: string;
  points: number;
}

export interface VerdictAction {
  hazard: string;
  action: string;
}

export interface ThreatVerdict {
  available: boolean;
  /** 0–100 structural threat level (higher = greater threat). */
  score: number | null;
  band: string;
  summary: string;
  primaryConcerns: VerdictHazard[];
  lowestConcerns: VerdictHazard[];
  prepareFirst: VerdictAction[];
  nriOverall: string | null;
  method: string;
}

/** NRI rating text → threat points (higher = more threatening). */
const RATING_POINTS: [RegExp, number][] = [
  [/^very high/i, 90],
  [/^relatively high/i, 70],
  [/^relatively moderate/i, 50],
  [/^relatively low/i, 30],
  [/^very low/i, 10],
];

const ACTIONS: Record<string, string> = {
  Drought: 'Deepen stored water and add rain capture; plan drought-tolerant food production.',
  Lightning: 'Add surge protection at the panel; protect vehicles, panels and antennas.',
  'Strong wind': 'Secure outdoor items, trim hazard trees, and plan for multi-day outages.',
  Tornado: 'Identify your shelter room, practice the drill, and keep helmets and sturdy shoes there.',
  'Heat wave': 'Plan access to cooled space, store extra water, and check on neighbors.',
  Hail: 'Store vehicles under cover, reinforce roof and skylights, and keep tarps on hand.',
  'Cold wave': 'Insulate pipes, stock 7 days of supplies, and plan a safe heat source with a CO alarm.',
  'Ice storm': 'Plan for days without power and ice-load risk on trees and lines; stock food and fuel.',
  'Winter weather': 'Insulate pipes, stock 7 days of supplies, and keep a winter car kit.',
  Earthquake: 'Anchor furniture and the water heater, know the gas shutoff, and keep shoes by the bed.',
  Hurricane: 'Know your evacuation zone, keep a storm kit, and document property before the season.',
  'Riverine flooding': 'Carry flood insurance, plan a route to higher ground, and store valuables above flood depth.',
  'Coastal flooding': 'Know your surge zone and evacuation route; keep documents and valuables elevated.',
  Wildfire: 'Create defensible space, harden vents, pack go-bags, and know two egress routes.',
  Landslide: 'Watch slope stability in heavy rain and identify an alternate route out.',
  Avalanche: 'Check avalanche forecasts before travel and avoid steep lee slopes in winter.',
};

function pointsFor(rating: string | null | undefined): number | null {
  if (!rating) return null;
  for (const [re, pts] of RATING_POINTS) if (re.test(rating)) return pts;
  return null;
}

export function deriveVerdict(facts: Record<string, any>): ThreatVerdict {
  const nri = facts.nri?.available ? facts.nri : null;
  const hazards: Record<string, string | null> = nri?.hazards || {};

  const rated: VerdictHazard[] = [];
  for (const [hazard, rating] of Object.entries(hazards)) {
    const pts = pointsFor(rating);
    if (pts !== null && rating) rated.push({ hazard, rating, points: pts });
  }

  const base = {
    nriOverall: nri?.overall?.rating ?? null,
    method:
      'Threat level = average of FEMA NRI hazard-rating points (Very High 90, Relatively High 70, Relatively Moderate 50, Relatively Low 30, Very Low 10) across all rated hazards for the county. Primary concerns are the highest-rated hazards; actions map from hazard type to standard preparedness steps.',
  };

  if (!rated.length) {
    return {
      available: false,
      score: null,
      band: 'Unknown',
      summary: nri?.overall?.rating
        ? `FEMA NRI rates county-level risk ${nri.overall.rating}; per-hazard ratings were not returned.`
        : 'No hazard ratings were available to build a threat verdict.',
      primaryConcerns: [],
      lowestConcerns: [],
      prepareFirst: [],
      ...base,
    };
  }

  const avg = rated.reduce((s, h) => s + h.points, 0) / rated.length;
  const score = Math.round(avg);
  const band = score >= 70 ? 'High' : score >= 55 ? 'Elevated' : score >= 40 ? 'Moderate' : score >= 25 ? 'Low' : 'Very Low';

  const sortedDesc = [...rated].sort((a, b) => b.points - a.points || a.hazard.localeCompare(b.hazard));
  const sortedAsc = [...rated].sort((a, b) => a.points - b.points || a.hazard.localeCompare(b.hazard));
  const primaryConcerns = sortedDesc.slice(0, 5);
  const lowestConcerns = sortedAsc.slice(0, 5);

  const top = sortedDesc[0];
  const second = sortedDesc[1];
  const lowest = sortedAsc[0];
  const parts: string[] = [];
  if (top) {
    parts.push(
      second
        ? `${top.hazard} (${top.rating}) and ${second.hazard} (${second.rating}) are the primary concerns here`
        : `${top.hazard} (${top.rating}) is the primary concern here`,
    );
    if (lowest && lowest.hazard !== top.hazard) {
      parts.push(`${lowest.hazard} (${lowest.rating}) is the lowest-rated hazard`);
    }
  }
  if (nri?.overall?.rating) parts.push(`FEMA NRI rates the county overall ${nri.overall.rating}`);
  const summary = parts.join('; ') + '.';

  const prepareFirst: VerdictAction[] = sortedDesc.slice(0, 3).map((h) => ({
    hazard: h.hazard,
    action: ACTIONS[h.hazard] || 'Review the threat matrix mitigations for this hazard.',
  }));

  return {
    available: true,
    score,
    band,
    summary,
    primaryConcerns,
    lowestConcerns,
    prepareFirst,
    ...base,
  };
}
