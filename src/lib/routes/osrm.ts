import type { RouteStep, TravelMode } from '../../types';
import type { LatLon, RawRoute } from './valhalla';

/**
 * OSRM (FOSSGIS public instances, free, no key, CORS enabled).
 * Use case: alternative routes (the public Valhalla server returns a single
 * route per request, while OSRM returns up to 3 alternatives with steps).
 */
const OSRM_BASE = 'https://routing.openstreetmap.de';

const PROFILE_PATH: Record<TravelMode, string> = {
  car: 'routed-car/route/v1/driving',
  motorcycle: 'routed-car/route/v1/driving',
  bicycle: 'routed-bike/route/v1/bike',
  foot: 'routed-foot/route/v1/driving',
};

function instructionFor(step: any): string {
  const type: string = step?.maneuver?.type || '';
  const mod: string = String(step?.maneuver?.modifier || '').replace(/_/g, ' ');
  const name = String(step?.name || step?.ref || '').trim();
  const on = name ? ` onto ${name}` : '';
  switch (type) {
    case 'depart':
      return name ? `Depart on ${name}` : 'Depart';
    case 'arrive':
      return 'Arrive at destination';
    case 'turn':
      return `Turn ${mod}${on}`.replace(/\s+/g, ' ');
    case 'new name':
    case 'continue':
      return `Continue ${mod}${on}`.replace(/\s+/g, ' ');
    case 'merge':
      return `Merge ${mod}${on}`.replace(/\s+/g, ' ');
    case 'fork':
      return `Keep ${mod}${on}`.replace(/\s+/g, ' ');
    case 'end of road':
      return `Turn ${mod}${on}`.replace(/\s+/g, ' ');
    case 'roundabout':
    case 'rotary':
      return `At the roundabout, continue${on}`;
    case 'exit roundabout':
    case 'exit rotary':
      return `Exit the roundabout${on}`;
    case 'on ramp':
      return `Take the ramp${on}`;
    case 'off ramp':
      return `Take the exit${on}`;
    case 'notification':
      return name ? `Continue on ${name}` : 'Continue';
    default:
      return name ? `Continue on ${name}` : 'Continue';
  }
}

export async function osrmAlternatives(
  origin: LatLon,
  dest: LatLon,
  mode: TravelMode,
  count: number,
): Promise<RawRoute[]> {
  const path = PROFILE_PATH[mode];
  const coords = `${origin.lon},${origin.lat};${dest.lon},${dest.lat}`;
  const qs = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
    steps: 'true',
    alternatives: String(Math.max(1, Math.min(3, count))),
  });
  const url = `${OSRM_BASE}/${path}/${coords}?${qs}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 35000);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
    const data = await res.json();
    if (data?.code && data.code !== 'Ok') throw new Error(String(data.message || data.code));
    const routes: any[] = Array.isArray(data?.routes) ? data.routes : [];
    const out: RawRoute[] = [];
    for (const r of routes) {
      const geometry: [number, number][] = (r?.geometry?.coordinates || []).map((c: number[]) => [c[0], c[1]]);
      if (geometry.length < 2) continue;
      const steps: RouteStep[] = ((r?.legs?.[0]?.steps || []) as any[]).map((s) => ({
        instruction: instructionFor(s),
        distanceMi: Math.round((Number(s.distance || 0) / 1609.344) * 100) / 100,
        durationMin: Math.round((Number(s.duration || 0) / 60) * 10) / 10,
      }));
      out.push({
        engine: 'osrm',
        distanceMi: Number(r.distance || 0) / 1609.344,
        durationMin: Number(r.duration || 0) / 60,
        geometry,
        steps,
        hasHighway: null,
      });
    }
    return out;
  } catch (err: any) {
    if (err?.name === 'AbortError') throw new Error('OSRM request timed out');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
