import { round } from './util';

/**
 * Defensibility assessment derived from the terrain samples (USGS 3DEP) and
 * the tactical OSM scan (approach roads, bridges, rivers). Transparent
 * heuristic: it scores information, not a guarantee of safety.
 */
export interface TacticalSubscore {
  id: string;
  label: string;
  /** 0–100, or null when public data cannot score this dimension. */
  score: number | null;
  confidence: 'High' | 'Medium' | 'Low' | 'None';
  priority: string;
  summary: string;
  implications: string[];
}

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
  subscores: TacticalSubscore[];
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

  // ── Four sub-assessments, each with an explicit confidence ──────────────
  const elevScore = Math.round(Math.min(100, ((reliefScore + highGroundScore) / 45) * 100));
  const approachScore100 =
    roadCount === 0 ? null : approachQuadrants.length <= 2 ? 100 : approachQuadrants.length === 3 ? 65 : 30;
  const chokepointScore100 =
    riverCount > 0 || bridgeCount > 0
      ? riverCount > 0 && bridgeCount > 0
        ? bridgeCount <= 2
          ? 90
          : 70
        : riverCount > 0
          ? 60
          : 65
      : 35;

  const subscores: TacticalSubscore[] = [
    {
      id: 'elevation',
      label: 'Elevation & high ground',
      score: elevScore,
      confidence: samples.length >= 8 ? 'High' : 'Medium',
      priority: 'Advantage',
      summary:
        highGround?.direction && highGround.direction !== 'Center' && highGround.reliefAboveCenterFt != null
          ? `Relief of ${reliefFt.toLocaleString('en-US')} ft sampled; higher ground to the ${highGround.direction} (+${highGround.reliefAboveCenterFt.toLocaleString('en-US')} ft above the center).`
          : `Relief of ${reliefFt.toLocaleString('en-US')} ft sampled; the study center is the highest sampled point.`,
      implications:
        highGround?.direction && highGround.direction !== 'Center'
          ? [
              `Use the high ground to the ${highGround.direction} for observation over the approaches.`,
              'Mount antennas on the highest reachable point to extend radio range.',
              'Pick one vantage that overlooks your most likely approach.',
            ]
          : [
              'Local high ground is at or near the site — confirm line-of-sight on the ground.',
              'Antenna placement is less constrained here; still check the horizon in each direction.',
            ],
    },
    {
      id: 'approach',
      label: 'Likely approach routes',
      score: approachScore100,
      confidence: roadCount > 0 ? 'Medium' : 'Low',
      priority: approachQuadrants.length <= 2 ? 'Advantage' : 'Priority',
      summary:
        roadCount === 0
          ? 'No motorway/trunk/primary roads were mapped in range — the road picture is incomplete or the area is genuinely remote.'
          : `${roadCount} major road route(s) approach from ${approachQuadrants.length} quadrant(s) (${['N', 'E', 'S', 'W']
              .map((q) => `${q}:${quadrants[q] || 0}`)
              .join(', ')}).`,
      implications:
        approachQuadrants.length >= 3
          ? [
              'Approaches arrive from several directions — plan man-made control points at the driveway and road.',
              'Pick which route you would watch first and pre-identify a rally point.',
            ]
          : [
              'Most approach traffic funnels through one or two quadrants — watch those first.',
              'Map the ways in and note which crossing or bridge you would hold.',
            ],
    },
    {
      id: 'chokepoints',
      label: 'Natural chokepoints',
      score: chokepointScore100,
      confidence: riverCount > 0 || bridgeCount > 0 ? 'Medium' : 'Low',
      priority: chokepointScore100 >= 70 ? 'Advantage' : 'Priority',
      summary:
        riverCount > 0
          ? `${riverCount} named river/canal corridor(s) and ${bridgeCount} mapped bridge crossing(s) in range — crossings are the movement pinch points.`
          : bridgeCount > 0
            ? `${bridgeCount} bridge crossing(s) mapped in range; no named river corridor matched.`
            : 'No river corridors or bridges were mapped in range — fairly open ground with few natural barriers.',
      implications:
        bridgeCount > 0 || riverCount > 0
          ? [
              'Decide which crossing or pinch point you would watch or hold first.',
              'Water barriers also limit your own movement — identify a fallback crossing.',
            ]
          : [
              'With few natural barriers, plan man-made control points at the driveway and road.',
              'Open ground means longer sightlines in both directions — use terrain, not waterways, as cover.',
            ],
    },
    {
      id: 'property',
      label: 'Property access & cover',
      score: null,
      confidence: 'None',
      priority: 'Verify on site',
      summary:
        'Site-level access, cover and concealment depend on the parcel, tree cover and structures — not derivable from public aggregate data.',
      implications: [
        'Walk the property edge and note how many ways in exist and which are visible from the road.',
        'Check cover and concealment at the driveway, outbuildings and property line.',
        'Clear sightlines along the property edge so you can see who is arriving.',
      ],
    },
  ];

  t.assessment = {
    score,
    rating,
    highGround,
    approachQuadrants,
    considerations,
    subscores,
    method:
      'Additive heuristic (max 100): relief up to 25, high ground up to 20, limited approach quadrants up to 25, water barrier up to 15, bridge chokepoints up to 10, base 5.',
  } satisfies TacticalAssessment;
}
