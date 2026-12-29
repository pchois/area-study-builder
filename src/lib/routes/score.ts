import type { RouteAlternative, TravelMode } from '../../types';

const HAZARD_PENALTY: Record<string, number> = {
  'Flood zone': 12,
  'Weather alert': 8,
  'Active wildfire': 12,
  'High-hazard dam': 6,
  'Chemical facility': 4,
  'Bridge chokepoint': 3,
  'Study area': 4,
};

export interface ScoreContext {
  mode: TravelMode;
  bestDistanceMi: number;
  bestDurationMin: number;
  avoidHighways: boolean;
}

/**
 * Rule-based, transparent travel-suitability score (0–100, higher = better for
 * an evacuation-style trip): penalises highway exposure, hazards along the
 * route, and extra distance/time versus the best alternative in the same mode.
 */
export function scoreAlternative(alt: RouteAlternative, ctx: ScoreContext): { score: number; reasons: string[] } {
  let score = 100;
  const reasons: string[] = [];

  // Highway exposure
  if (alt.highwaySharePct != null) {
    if (alt.highwaySharePct > 0) {
      const p = Math.min(50, 1.0 * alt.highwaySharePct);
      score -= p;
      reasons.push(`${alt.highwaySharePct}% on motorways/trunk roads (−${Math.round(p)})`);
    } else {
      reasons.push('No motorway/trunk exposure');
    }
  } else if (alt.hasHighway === true) {
    score -= 25;
    reasons.push('Uses highways (−25)');
  } else if (alt.hasHighway === false) {
    reasons.push('No highways');
  }

  // Cross-country (direct) lines ignore fences, cliffs and private land
  if (alt.engine === 'direct') {
    score -= 10;
    reasons.push('Cross-country line — no roads, bends around large water; fences, cliffs and private land are not avoided (−10)');
  }

  // Hazards along the route
  for (const h of alt.hazards) {
    const p = HAZARD_PENALTY[h.type] ?? 4;
    score -= p;
    reasons.push(`${h.label} (−${p})`);
  }

  // Distance and time versus the best alternative for this mode
  if (ctx.bestDistanceMi > 0 && Number.isFinite(alt.distanceMi)) {
    const extraPct = ((alt.distanceMi - ctx.bestDistanceMi) / ctx.bestDistanceMi) * 100;
    if (extraPct > 1) {
      const p = Math.min(20, 0.3 * extraPct);
      score -= p;
      reasons.push(`${Math.round(extraPct)}% longer than the shortest option (−${Math.round(p)})`);
    }
  }
  if (ctx.bestDurationMin > 0 && Number.isFinite(alt.durationMin)) {
    const extraPct = ((alt.durationMin - ctx.bestDurationMin) / ctx.bestDurationMin) * 100;
    if (extraPct > 1) {
      const p = Math.min(20, 0.25 * extraPct);
      score -= p;
      reasons.push(`${Math.round(extraPct)}% slower than the fastest option (−${Math.round(p)})`);
    }
  }

  return { score: Math.max(0, Math.min(100, Math.round(score))), reasons };
}
