import type { RouteStep, RouteWaypoint, TravelMode } from '../../types';

/**
 * Cross-country ("direct", no-roads) routes: a great-circle line from the
 * study centre to the destination, split into compass waypoints. This is a
 * bearing/compass reference to use with a topographic map — it does not avoid
 * water, fences, cliffs or private land.
 */
const R_MI = 3958.7613;

export interface LatLon {
  lat: number;
  lon: number;
}

const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export function gcDistanceMi(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_MI * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a: LatLon, b: LatLon): number {
  const p1 = rad(a.lat);
  const p2 = rad(b.lat);
  const dl = rad(b.lon - a.lon);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** 16-point compass label for a bearing in degrees. */
export function compassHeading(bearing: number): string {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return dirs[Math.round((((bearing % 360) + 360) % 360) / 22.5) % 16];
}

/** Great-circle interpolation between two points (f = 0..1). */
function interpolate(a: LatLon, b: LatLon, f: number): LatLon {
  const p1 = rad(a.lat);
  const l1 = rad(a.lon);
  const p2 = rad(b.lat);
  const l2 = rad(b.lon);
  const d = gcDistanceMi(a, b) / R_MI; // angular distance
  if (d < 1e-9) return { lat: a.lat, lon: a.lon };
  const A = Math.sin((1 - f) * d) / Math.sin(d);
  const B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
  const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
  const z = A * Math.sin(p1) + B * Math.sin(p2);
  return { lat: deg(Math.atan2(z, Math.sqrt(x * x + y * y))), lon: deg(Math.atan2(y, x)) };
}

/** [lon, lat] polyline along the great circle, about one point every `stepMi`. */
export function directGeometry(from: LatLon, to: LatLon, stepMi = 0.25): [number, number][] {
  const dist = gcDistanceMi(from, to);
  const n = Math.max(2, Math.min(600, Math.ceil(dist / stepMi) + 1));
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const p = i === 0 ? from : i === n - 1 ? to : interpolate(from, to, i / (n - 1));
    out.push([p.lon, p.lat]);
  }
  return out;
}

/** Waypoints every 1 mi (every 2 mi on routes longer than 40 mi) with bearing to the next. */
export function directWaypoints(from: LatLon, to: LatLon): RouteWaypoint[] {
  const dist = gcDistanceMi(from, to);
  if (dist <= 0.05) return [];
  const stepMi = dist > 40 ? 2 : 1;
  const n = Math.max(1, Math.ceil(dist / stepMi));
  const wps: RouteWaypoint[] = [];
  for (let i = 0; i < n; i++) {
    const at = i * stepMi;
    const p = at <= 0 ? from : interpolate(from, to, at / dist);
    const nextAt = Math.min(dist, at + stepMi);
    const p2 = interpolate(from, to, nextAt / dist);
    const brg = nextAt > at ? bearingDeg(p, p2) : bearingDeg(p, to);
    wps.push({
      distMi: Math.round(at * 10) / 10,
      bearingDeg: Math.round(brg),
      heading: compassHeading(brg),
      lat: Number(p.lat.toFixed(5)),
      lon: Number(p.lon.toFixed(5)),
    });
  }
  return wps;
}

/** Terrain-adjusted ETA heuristic for off-road travel (documented in the UI). */
export function directDurationMin(mode: TravelMode, distanceMi: number, gainFt: number): number {
  const climbK = Math.max(0, gainFt) / 1000;
  if (mode === 'foot') {
    // Naismith's rule: 3 mph on the flat + 30 min per 1,000 ft of ascent.
    return Math.max(1, Math.round((distanceMi / 3.0 + climbK * 0.5) * 60));
  }
  if (mode === 'bicycle') {
    // Off-road/MTB pace: 9 mph flat + 36 min per 1,000 ft.
    return Math.max(1, Math.round((distanceMi / 9.0 + climbK * 0.6) * 60));
  }
  if (mode === 'motorcycle') {
    // Dirt/off-road motorcycle: 20 mph flat + 15 min per 1,000 ft.
    return Math.max(1, Math.round((distanceMi / 20.0 + climbK * 0.25) * 60));
  }
  return Math.max(1, Math.round((distanceMi / 25.0) * 60));
}

/** Compass steps from the waypoint list (one per waypoint leg). */
export function directSteps(wps: RouteWaypoint[], distMi: number, durationMin: number): RouteStep[] {
  if (!wps.length) return [];
  const steps: RouteStep[] = [];
  for (let i = 0; i < wps.length; i++) {
    const nextDist = i + 1 < wps.length ? wps[i + 1].distMi : distMi;
    const segMi = Math.max(0, nextDist - wps[i].distMi);
    const brg = String(Math.round(wps[i].bearingDeg)).padStart(3, '0');
    steps.push({
      instruction:
        i === wps.length - 1
          ? `Continue ${wps[i].heading} (${brg}°) to the destination — ${segMi.toFixed(1)} mi`
          : `Head ${wps[i].heading} (${brg}°) — next waypoint ${segMi.toFixed(1)} mi`,
      distanceMi: Math.round(segMi * 100) / 100,
      durationMin: Math.round(durationMin * (segMi / Math.max(0.01, distMi))),
    });
  }
  return steps;
}
