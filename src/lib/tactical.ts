import { round } from './util';

/**
 * Defensibility assessment derived from the terrain samples (USGS 3DEP) and
 * the tactical OSM scan (approach roads, bridges, rivers). Transparent
 * heuristic: it scores information, not a guarantee of safety.
 */
export interface TacticalAssessment {
  score: number;
  rating: 'Poor' | 'Fair' | 'Good' | 'Strong';
  highGround: {
    label: string;
    direction: string;
    elevationFt: number | null;
    reliefAboveCenterFt: number | null;
  } | null;
  approachQuadrants: string[];
  considerations: string[];
  method: string;
}

export function assessTactical(facts: Record<string, any>): void {
  const t = facts.tactical;
  if (!t?.available) return;

  const samples: any[] = Array.isArray(facts.terrain?.samples) ? facts.terrain.samples : [];
  const center = samples.find((s) => s?.label === 'Study center');
  const centerFt: number | null = typeof center?.elevationFt === 'number' ? center.elevationFt : null;
  const offCenter = samples.filter((s) => s?.label !== 'Study center' && typeof s?.elevationFt === 'number');

  let highGround: TacticalAssessment['highGround'] = null;
  if (offCenter.length) {
    const highest = offCenter.reduce((a, b) => (a.elevationFt >= b.elevationFt ? a : b));
    const isCenterHighest = centerFt !== null && centerFt >= highest.elevationFt;
    if (isCenterHighest) {
      highGround = {
        label: 'Study center (highest sampled point)',
        direction: 'Center',
        elevationFt: centerFt,
        reliefAboveCenterFt: 0,
      };
    } else {
      highGround = {
        label: highest.label,
        direction: String(highest.label || '').charAt(0) || '—',
        elevationFt: highest.elevationFt,
        reliefAboveCenterFt: centerFt !== null ? round(highest.elevationFt - centerFt, 0) : null,
      };
    }
  } else if (centerFt !== null) {
    highGround = { label: 'Study center', direction: 'Center', elevationFt: centerFt, reliefAboveCenterFt: 0 };
  }

  const reliefFt = typeof facts.terrain?.reliefFt === 'number' ? facts.terrain.reliefFt : 0;
  const quadrants = (t.quadrants || {}) as Record<string, number>;
  const approachQuadrants = Object.keys(quadrants).filter((q) => (quadrants[q] || 0) > 0);
  const riverCount = typeof t.riverCount === 'number' ? t.riverCount : 0;
  const bridgeCount = typeof t.bridgeCount === 'number' ? t.bridgeCount : 0;
  const roadCount = typeof t.roadCount === 'number' ? t.roadCount : 0;

  // Score components (max 100).
  const reliefScore = Math.min(25, reliefFt / 12);
  const highGroundScore =
    highGround?.direction === 'Center'
      ? 15
      : highGround?.reliefAboveCenterFt != null && highGround.reliefAboveCenterFt >= 25
        ? 20
        : highGround
          ? 10
          : 5;
  const approachScore = roadCount === 0 ? 10 : approachQuadrants.length <= 2 ? 25 : approachQuadrants.length === 3 ? 15 : 5;
  const waterScore = riverCount > 0 ? (bridgeCount > 0 && bridgeCount <= 2 ? 15 : 8) : 5;
  const chokepointScore = bridgeCount > 0 ? 10 : 5;
  const base = 5;

  const score = Math.round(Math.min(100, Math.max(0, base + reliefScore + highGroundScore + approachScore + waterScore + chokepointScore)));
  const rating: TacticalAssessment['rating'] = score >= 75 ? 'Strong' : score >= 55 ? 'Good' : score >= 35 ? 'Fair' : 'Poor';

  const considerations: string[] = [];
  considerations.push(
    `Sampled relief is ${reliefFt.toLocaleString('en-US')} ft across the study rings${centerFt !== null ? `; center elevation ${centerFt.toLocaleString('en-US')} ft` : ''}.`,
  );
  if (highGround) {
    if (highGround.direction === 'Center') {
      considerations.push('The study center is the highest sampled point — local high ground is at or near the site.');
    } else if (highGround.reliefAboveCenterFt != null) {
      considerations.push(
        `Highest sampled ground lies to the ${highGround.direction} (${highGround.label}): ${highGround.elevationFt?.toLocaleString('en-US')} ft, +${highGround.reliefAboveCenterFt.toLocaleString('en-US')} ft above the center.`,
      );
    }
  }
  if (roadCount === 0) {
    considerations.push('No motorway/trunk/primary roads were mapped within the scan radius — approach-route analysis is limited by OSM coverage or a genuinely roadless area.');
  } else {
    considerations.push(
      `${roadCount} major road route(s) approach from ${approachQuadrants.length} quadrant(s) (${['N', 'E', 'S', 'W'].map((q) => `${q}:${quadrants[q] || 0}`).join(', ')}).`,
    );
  }
  if (riverCount > 0) {
    considerations.push(`${riverCount} named river/canal corridor(s) in range; ${bridgeCount} bridge crossing(s) mapped — crossings are the main movement chokepoints.`);
  } else if (bridgeCount > 0) {
    considerations.push(`${bridgeCount} bridge feature(s) mapped within range — potential movement chokepoints.`);
  }
  considerations.push('Terrain and routes are sampled/modeled from public data; verify line-of-sight, cover, and seasonality on the ground.');

  t.assessment = {
    score,
    rating,
    highGround,
    approachQuadrants,
    considerations,
    method:
      'Additive heuristic (max 100): relief up to 25, high ground up to 20, limited approach quadrants up to 25, water barrier up to 15, bridge chokepoints up to 10, base 5.',
  } satisfies TacticalAssessment;
}
