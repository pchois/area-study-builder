import type { RouteStep, TravelMode } from '../../types';

/**
 * Valhalla routing (FOSSGIS public server, free, no key, CORS enabled).
 * Used for the primary route of each mode because it supports all four travel
 * modes (auto / motorcycle / bicycle / pedestrian), "avoid highways" costing
 * options, turn-by-turn maneuvers and a has_highway summary flag.
 */
const VALHALLA_URL = 'https://valhalla1.openstreetmap.de/route';

export interface LatLon {
  lat: number;
  lon: number;
}

export interface RawRoute {
  engine: 'valhalla' | 'osrm' | 'direct';
  distanceMi: number;
  durationMin: number;
  geometry: [number, number][];
  steps: RouteStep[];
  hasHighway?: boolean | null;
}

/** Decode a polyline (Google algorithm, precision 1e6 for Valhalla) into [lon, lat] pairs. */
export function decodePolyline(str: string, precision = 1e6): [number, number][] {
  const out: [number, number][] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  while (index < str.length) {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    out.push([lon / precision, lat / precision]);
  }
  return out;
}

function costingFor(mode: TravelMode): string {
  return mode === 'car' ? 'auto' : mode;
}

export async function valhallaRoute(
  origin: LatLon,
  dest: LatLon,
  mode: TravelMode,
  avoidHighways: boolean,
): Promise<RawRoute> {
  const costing = costingFor(mode);
  const body: Record<string, any> = {
    locations: [
      { lat: origin.lat, lon: origin.lon },
      { lat: dest.lat, lon: dest.lon },
    ],
    costing,
    directions_options: { units: 'miles', language: 'en-US' },
  };
  if (avoidHighways && (mode === 'car' || mode === 'motorcycle')) {
    body.costing_options = { [costing]: { use_highways: 0.0, use_tolls: 0.0 } };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 35000);
  try {
    const res = await fetch(VALHALLA_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Valhalla HTTP ${res.status}${text ? ` — ${text.slice(0, 120).replace(/\s+/g, ' ')}` : ''}`);
    }
    const data = await res.json();
    if (data?.error) throw new Error(String(data.error_description || data.error_code || data.error));
    const leg = data?.trip?.legs?.[0];
    if (!leg) throw new Error('Valhalla returned no route');
    const shape: string = leg.shape || '';
    const geometry = decodePolyline(shape, 1e6);
    if (geometry.length < 2) throw new Error('Valhalla returned an empty shape');

    const steps: RouteStep[] = (leg.maneuvers || []).map((m: any) => ({
      instruction: String(m.instruction || m.verbal_pre_transition_instruction || 'Continue'),
      distanceMi: Math.round(Number(m.length || 0) * 100) / 100,
      durationMin: Math.round((Number(m.time || 0) / 60) * 10) / 10,
    }));

    const summary = leg.summary || data?.trip?.summary || {};
    return {
      engine: 'valhalla',
      distanceMi: Number(summary.length ?? 0),
      durationMin: Number(summary.time ?? 0) / 60,
      geometry,
      steps,
      hasHighway: summary.has_highway !== undefined ? !!summary.has_highway : null,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') throw new Error('Valhalla request timed out');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
