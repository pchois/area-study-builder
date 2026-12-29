import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { distanceMiles, milesToMeters, round } from '../util';

/**
 * Tactical terrain inputs (OpenStreetMap via Overpass): major approach roads,
 * bridge crossings and named rivers inside the study ring. The defensibility
 * assessment itself is derived in lib/tactical.ts once terrain elevations are
 * assembled (see runStudy).
 */
const MIRRORS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const SECTORS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function sectorFor(deg: number): (typeof SECTORS)[number] {
  return SECTORS[Math.round(deg / 45) % 8];
}

function buildQuery(lat: number, lon: number, radiusMi: number): string {
  const r = milesToMeters(radiusMi);
  return `[out:json][timeout:50];
(
  way["highway"~"^(motorway|trunk|primary)$"](around:${r},${lat},${lon});
  way["bridge"="yes"]["highway"~"^(motorway|trunk|primary|secondary)$"](around:${r},${lat},${lon});
  way["waterway"~"^(river|canal)$"](around:${r},${lat},${lon});
);
out tags center;`;
}

async function fetchOverpass(query: string): Promise<any> {
  let lastErr: unknown = null;
  for (const url of MIRRORS) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 60000);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: `data=${encodeURIComponent(query)}`,
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (!text.trim().startsWith('{')) throw new Error('Non-JSON response from Overpass mirror');
        const data = JSON.parse(text);
        if (data?.remark && /error|runtime/i.test(String(data.remark))) throw new Error(String(data.remark));
        return data;
      } finally {
        clearTimeout(timer);
      }
    } catch (err: any) {
      lastErr = err?.name === 'AbortError' ? new Error('Overpass mirror timed out') : err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('All Overpass mirrors failed');
}

interface RoadRoute {
  name: string;
  ref: string | null;
  roadClass: string;
  distanceMi: number;
  bearing: string;
  bearingDeg: number;
  segments: number;
}

interface BridgePoint {
  name: string;
  lat: number;
  lon: number;
  distanceMi: number;
  bearing: string;
}

export async function runTactical(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi } = ctx;
  const radiusMi = Math.min(Math.max(outerMi, 5), 30);
  const query = buildQuery(location.lat, location.lon, radiusMi);

  let data: any;
  try {
    data = await fetchOverpass(query);
  } catch (err: any) {
    const msg = `Tactical terrain scan (Overpass) failed: ${err?.message || err}`;
    return { status: 'error', message: msg, gaps: [`Tactical terrain: ${msg}`], urls: MIRRORS };
  }

  const elements: any[] = Array.isArray(data?.elements) ? data.elements : [];
  const routeMap = new Map<string, RoadRoute>();
  const bridges: BridgePoint[] = [];
  const riverMap = new Map<string, { name: string; distanceMi: number; bearing: string }>();
  const roadSegments: { lat: number; lon: number; name: string; ref: string | null; roadClass: string; distanceMi: number; bearing: string; bearingDeg: number }[] = [];

  for (const el of elements) {
    const tags: Record<string, string> = el.tags || {};
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const dist = distanceMiles(location.lat, location.lon, lat, lon);
    if (dist > radiusMi) continue;
    const bDeg = bearingDeg(location.lat, location.lon, lat, lon);
    const bSec = sectorFor(bDeg);

    const hw = tags.highway || '';
    if (/^(motorway|trunk|primary)$/.test(hw)) {
      const name = tags.name || tags.ref || 'Unnamed major road';
      const ref = tags.ref || null;
      const key = `${ref || ''}|${name}`;
      roadSegments.push({ lat, lon, name, ref, roadClass: hw, distanceMi: round(dist, 1), bearing: bSec, bearingDeg: round(bDeg, 0) });
      const existing = routeMap.get(key);
      if (existing) {
        existing.segments += 1;
        if (dist < existing.distanceMi) {
          existing.distanceMi = round(dist, 1);
          existing.bearing = bSec;
          existing.bearingDeg = round(bDeg, 0);
        }
      } else {
        routeMap.set(key, {
          name,
          ref,
          roadClass: hw,
          distanceMi: round(dist, 1),
          bearing: bSec,
          bearingDeg: round(bDeg, 0),
          segments: 1,
        });
      }
    }

    // Only road bridges count as movement chokepoints (bridge=yes also tags
    // culverts, footbridges and boardwalks).
    if (tags.bridge === 'yes' && tags.highway) {
      bridges.push({
        name: tags.name || (tags.ref ? `Bridge ${tags.ref}` : 'Unnamed bridge'),
        lat,
        lon,
        distanceMi: round(dist, 1),
        bearing: bSec,
      });
    }

    if (/^(river|canal)$/.test(tags.waterway || '')) {
      const name = tags.name || `Unnamed ${tags.waterway}`;
      const existing = riverMap.get(name);
      if (!existing || dist < existing.distanceMi) {
        riverMap.set(name, { name, distanceMi: round(dist, 1), bearing: bSec });
      }
    }
  }

  const routes = Array.from(routeMap.values()).sort((a, b) => a.distanceMi - b.distanceMi);
  bridges.sort((a, b) => a.distanceMi - b.distanceMi);
  const rivers = Array.from(riverMap.values()).sort((a, b) => a.distanceMi - b.distanceMi);

  // Distinct approach routes by compass quadrant (N/E/S/W).
  const quadrants: Record<'N' | 'E' | 'S' | 'W', number> = { N: 0, E: 0, S: 0, W: 0 };
  for (const r of routes) {
    const deg = r.bearingDeg;
    const q = deg >= 315 || deg < 45 ? 'N' : deg >= 45 && deg < 135 ? 'E' : deg >= 135 && deg < 225 ? 'S' : 'W';
    quadrants[q] += 1;
  }

  // ── Layers ───────────────────────────────────────────────────────────────
  const layers: Layer[] = [];

  const routeFeatures: LayerFeature[] = roadSegments.slice(0, 150).map((s) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [round(s.lon, 5), round(s.lat, 5)] },
    properties: {
      kind: 'Major road segment',
      name: s.ref ? `${s.ref}${s.name && s.name !== s.ref ? ` — ${s.name}` : ''}` : s.name,
      road_class: s.roadClass,
      road_ref: s.ref ?? undefined,
      distance_mi: s.distanceMi,
      bearing: s.bearing,
    },
  }));
  if (routeFeatures.length) {
    layers.push({
      id: 'approach-routes',
      label: 'Major approach roads',
      component: 'terrain',
      color: '#c0703a',
      icon: 'car',
      features: routeFeatures,
      total: roadSegments.length,
      shown: routeFeatures.length,
      geometryKind: 'point',
      description: `Motorway/trunk/primary road segments within ${radiusMi} mi (OpenStreetMap, segment midpoints; nearest 150 shown).`,
    });
  }

  const bridgeFeatures: LayerFeature[] = bridges.slice(0, 100).map((b) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [round(b.lon, 5), round(b.lat, 5)] },
    properties: {
      kind: 'Bridge / crossing',
      name: b.name,
      distance_mi: b.distanceMi,
      bearing: b.bearing,
    },
  }));
  if (bridgeFeatures.length) {
    layers.push({
      id: 'bridge-crossings',
      label: 'Bridge crossings (chokepoints)',
      component: 'terrain',
      color: '#b08d57',
      icon: 'danger',
      features: bridgeFeatures,
      total: bridges.length,
      shown: bridgeFeatures.length,
      geometryKind: 'point',
      description: `OpenStreetMap bridges on motorway/trunk/primary/secondary roads within ${radiusMi} mi.`,
    });
  }

  const facts = {
    tactical: {
      available: true,
      radiusMi,
      roadCount: routes.length,
      roadSegments: roadSegments.length,
      routes: routes.slice(0, 20),
      roadClasses: roadSegments.reduce<Record<string, number>>((acc, s) => {
        acc[s.roadClass] = (acc[s.roadClass] || 0) + 1;
        return acc;
      }, {}),
      quadrants,
      bridgeCount: bridges.length,
      nearestBridge: bridges[0]
        ? { name: bridges[0].name, distanceMi: bridges[0].distanceMi, bearing: bridges[0].bearing }
        : null,
      rivers: rivers.slice(0, 10),
      riverCount: rivers.length,
      source: 'OpenStreetMap (Overpass)',
    },
  };

  return {
    status: 'ok',
    message: `${routes.length} major road route(s) across ${Object.values(quadrants).filter((n) => n > 0).length} quadrant(s); ${bridges.length} bridge(s); ${rivers.length} named river/canal(s) within ${radiusMi} mi.`,
    layers,
    facts,
    urls: MIRRORS,
    count: routes.length + bridges.length,
  };
}
