import type { Study, RouteHazard } from '../../types';

type Pt = [number, number];
type BBox = [number, number, number, number]; // minLon, minLat, maxLon, maxLat

export interface HazardAnalysis {
  hazards: RouteHazard[];
  outsideStudyRing: boolean;
  bridgeCount: number;
  floodCrossings: number;
}

function bboxOverlap(a: BBox, b: BBox): boolean {
  return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
}

function haversineMi(a: Pt, b: Pt): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function routeLengthMi(coords: Pt[]): number {
  let d = 0;
  for (let i = 1; i < coords.length; i++) d += haversineMi(coords[i - 1], coords[i]);
  return d;
}

/** Point on the polyline at a given distance from the start (miles). */
function pointAlongMi(coords: Pt[], cum: number[], target: number): Pt {
  let i = 1;
  while (i < cum.length - 1 && cum[i] < target) i++;
  const seg = cum[i] - cum[i - 1];
  const t = seg > 0 ? Math.max(0, Math.min(1, (target - cum[i - 1]) / seg)) : 0;
  const a = coords[i - 1];
  const b = coords[i];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function pointToLineMi(p: Pt, coords: Pt[]): number {
  const R = 6371000;
  const latRef = p[1];
  const kx = (Math.PI / 180) * R * Math.cos((latRef * Math.PI) / 180);
  const ky = (Math.PI / 180) * R;
  let best = Infinity;
  for (let i = 1; i < coords.length; i++) {
    const ax = (coords[i - 1][0] - p[0]) * kx;
    const ay = (coords[i - 1][1] - p[1]) * ky;
    const bx = (coords[i][0] - p[0]) * kx;
    const by = (coords[i][1] - p[1]) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const d = Math.sqrt(cx * cx + cy * cy);
    if (d < best) best = d;
  }
  return best / 1609.344;
}

function geomBbox(f: any): BBox | null {
  const g = f?.geometry;
  if (!g) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const walk = (c: any): void => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === 'number' && typeof c[1] === 'number') {
      if (c[0] < minX) minX = c[0];
      if (c[0] > maxX) maxX = c[0];
      if (c[1] < minY) minY = c[1];
      if (c[1] > maxY) maxY = c[1];
    } else {
      for (const x of c) walk(x);
    }
  };
  walk(g.coordinates);
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
  return [minX, minY, maxX, maxY];
}

/** Ray-casting point-in-outer-ring test for Polygon / MultiPolygon features. */
function pointInFeature(pt: Pt, f: any): boolean {
  const g = f?.geometry;
  if (!g) return false;
  const polys: any[] = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const [x, y] = pt;
  for (const poly of polys) {
    const ring = poly?.[0];
    if (!Array.isArray(ring) || ring.length < 4) continue;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0];
      const yi = ring[i][1];
      const xj = ring[j][0];
      const yj = ring[j][1];
      const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (intersect) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

/** Does the route touch the polygon? Samples the route (~0.05 mi) and tests each point. */
function routeTouchesFeature(coords: Pt[], cum: number[], lengthMi: number, f: any): boolean {
  const fb = geomBbox(f);
  if (!fb) return false;
  let rb: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const c of coords) {
    if (c[0] < rb[0]) rb[0] = c[0];
    if (c[1] < rb[1]) rb[1] = c[1];
    if (c[0] > rb[2]) rb[2] = c[0];
    if (c[1] > rb[3]) rb[3] = c[1];
  }
  if (!bboxOverlap(fb, rb)) return false;
  const n = Math.max(2, Math.min(4000, Math.ceil(lengthMi / 0.05) + 1));
  for (let k = 0; k < n; k++) {
    const p = pointAlongMi(coords, cum, (lengthMi * k) / (n - 1));
    if (p[0] < fb[0] || p[0] > fb[2] || p[1] < fb[1] || p[1] > fb[3]) continue;
    if (pointInFeature(p, f)) return true;
  }
  return false;
}

/**
 * Evaluate hazards along a route using the study's own map layers:
 * FEMA flood zones (SFHA polygons), NWS alert polygons, high-hazard dams,
 * EPA TRI/RMP facilities, active wildfires and bridge chokepoints.
 */
export function analyzeRouteHazards(study: Study, coords: Pt[]): HazardAnalysis {
  const hazards: RouteHazard[] = [];
  if (!coords || coords.length < 2) {
    return { hazards, outsideStudyRing: false, bridgeCount: 0, floodCrossings: 0 };
  }
  const cum: number[] = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineMi(coords[i - 1], coords[i]));
  const lengthMi = Math.max(0.05, cum[cum.length - 1]);

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of coords) {
    if (c[0] < minX) minX = c[0];
    if (c[0] > maxX) maxX = c[0];
    if (c[1] < minY) minY = c[1];
    if (c[1] > maxY) maxY = c[1];
  }
  const routeBbox: BBox = [minX, minY, maxX, maxY];

  let floodCrossings = 0;
  let bridgeCount = 0;
  let outsideStudyRing = false;

  // ── Flood zones (polygons) ──
  const flood = study.layers.find((l) => l.id === 'flood-sfha');
  if (flood?.features?.length) {
    const zones = new Set<string>();
    for (const f of flood.features) {
      if (!routeTouchesFeature(coords, cum, lengthMi, f)) continue;
      floodCrossings++;
      zones.add(String((f.properties as any)?.zone || 'SFHA'));
    }
    if (floodCrossings > 0) {
      const zoneList = [...zones].slice(0, 4).join(', ');
      hazards.push({
        type: 'Flood zone',
        label: `Crosses ${floodCrossings} FEMA flood-hazard zone${floodCrossings === 1 ? '' : 's'}${zoneList ? ` (zone ${zoneList})` : ''}`,
      });
    }
  }

  // ── NWS alert polygons ──
  const alerts = study.layers.find((l) => l.id === 'nws-alerts');
  if (alerts?.features?.length) {
    const seen = new Set<string>();
    for (const f of alerts.features) {
      if (!routeTouchesFeature(coords, cum, lengthMi, f)) continue;
      const p = (f.properties as any) || {};
      const label = `${p.name || p.event || 'Weather alert'}${p.severity ? ` — ${p.severity}` : ''}`;
      if (seen.has(label)) continue;
      seen.add(label);
      if (seen.size <= 3) hazards.push({ type: 'Weather alert', label });
    }
  }

  // ── Point layers ──
  const pointNear = (layerId: string, withinMi: number, predicate?: (p: any) => boolean): Array<{ props: any; d: number }> => {
    const layer = study.layers.find((l) => l.id === layerId);
    if (!layer?.features?.length) return [];
    const pad = withinMi / 69 + 0.01;
    const padLon = pad / Math.max(0.2, Math.cos((((minY + maxY) / 2) * Math.PI) / 180));
    const box: BBox = [minX - padLon, minY - pad, maxX + padLon, maxY + pad];
    const out: Array<{ props: any; d: number }> = [];
    for (const f of layer.features) {
      const geom = f.geometry as any;
      if (!geom || geom.type !== 'Point') continue;
      const [x, y] = geom.coordinates as Pt;
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      const props = (f.properties as any) || {};
      if (predicate && !predicate(props)) continue;
      const d = pointToLineMi([x, y], coords);
      if (d <= withinMi) out.push({ props, d });
    }
    return out.sort((a, b) => a.d - b.d);
  };

  // Bridges (chokepoints) within ~100 m
  const bridges = pointNear('bridge-crossings', 0.06);
  bridgeCount = bridges.length;
  if (bridgeCount > 0) {
    hazards.push({
      type: 'Bridge chokepoint',
      label: `${bridgeCount} bridge crossing${bridgeCount === 1 ? '' : 's'} along the route`,
    });
  }

  // High-hazard dams within 0.5 mi
  const dams = pointNear('nid-dams', 0.5, (p) => /high/i.test(String(p?.hazard_class || '')));
  if (dams.length) {
    hazards.push({
      type: 'High-hazard dam',
      label: `${dams.length} high-hazard dam${dams.length === 1 ? '' : 's'} within 0.5 mi${dams[0].props?.name ? ` (nearest: ${dams[0].props.name})` : ''}`,
    });
  }

  // EPA TRI/RMP facilities within 0.5 mi
  const epa = pointNear('epa-facilities', 0.5);
  if (epa.length) {
    hazards.push({
      type: 'Chemical facility',
      label: `${epa.length} EPA TRI/RMP facilit${epa.length === 1 ? 'y' : 'ies'} within 0.5 mi${epa[0].props?.name ? ` (nearest: ${epa[0].props.name})` : ''}`,
    });
  }

  // Active wildfires within 5 mi
  const fires = pointNear('active-fires', 5);
  if (fires.length) {
    hazards.push({
      type: 'Active wildfire',
      label: `${fires.length} active wildfire${fires.length === 1 ? '' : 's'} within 5 mi${fires[0].props?.name ? ` (nearest: ${fires[0].props.name})` : ''}`,
    });
  }

  // Does the route leave the study ring? (sample every ~1 mi)
  const steps = Math.max(2, Math.min(80, Math.ceil(lengthMi)));
  const center: Pt = [study.location.lon, study.location.lat];
  for (let i = 0; i <= steps; i++) {
    const p = pointAlongMi(coords, cum, (lengthMi * i) / steps);
    if (haversineMi(center, p) > study.outerMi + 0.5) {
      outsideStudyRing = true;
      break;
    }
  }
  if (outsideStudyRing) {
    hazards.push({
      type: 'Study area',
      label: `Leaves the study area (${study.outerMi} mi ring) — hazards are only evaluated inside it`,
    });
  }

  return { hazards, outsideStudyRing, bridgeCount, floodCrossings };
}
