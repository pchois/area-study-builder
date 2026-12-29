/**
 * Route elevation profile. Primary source: Valhalla /height on the public FOSSGIS
 * server (one request for up to ~600 points, CORS, no key). Fallback: Open-Meteo
 * elevation, whose free tier is rate-limited per IP (600/min, 5,000/hour,
 * 10,000/day) and behind the fallback it is serialized and cached.
 * Identical sample sets are cached (the cross-country "direct" line has the
 * same geometry for every mode).
 */
const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';

export interface ElevationResult {
  gainFt: number;
  lossFt: number;
  maxGradePct: number;
  terrainLabel: string;
  profileFt: number[];
}

// Serialize elevation requests so a burst of routes doesn't trip the rate limit.
let elevChain: Promise<unknown> = Promise.resolve();
let lastElevAt = 0;
const ELEV_SPACING_MS = 500;
function enqueueElevation<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const wait = Math.max(0, lastElevAt + ELEV_SPACING_MS - Date.now());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastElevAt = Date.now();
    return fn();
  };
  const p = elevChain.then(run, run);
  elevChain = p.catch(() => undefined);
  return p;
}

// Cache elevation arrays by sample key (identical geometries: e.g. the shared direct line).
const responseCache = new Map<string, number[]>();

/**
 * Valhalla /height (same FOSSGIS server as the routing): one request for up to
 * ~600 points, returns metres, CORS enabled, no key — primary source.
 */
async function fetchValhallaHeights(pts: [number, number][]): Promise<number[] | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch('https://valhalla1.openstreetmap.de/height', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ shape: pts.map(([lon, lat]) => ({ lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)) })) }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const h = Array.isArray(data?.height) ? data.height.map(Number) : null;
    if (!h || h.length !== pts.length) return null;
    if (h.some((v: number) => !Number.isFinite(v) || v < -500 || v > 9000)) return null;
    return h;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Open-Meteo elevation — fallback when Valhalla /height is unavailable. */
async function fetchOpenMeteoElevation(url: string): Promise<any> {
  return enqueueElevation(async () => {
    let result: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20000);
      try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (res.status === 429) return null; // hourly quota exhausted — don't spin
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        result = await res.json();
        return result;
      } catch {
        if (attempt < 2) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      } finally {
        clearTimeout(timer);
      }
    }
    return result;
  });
}

function distMi(a: [number, number], b: [number, number]): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Sample n points evenly along the polyline (by distance). */
function sampleAlong(coords: [number, number][], n: number): { pts: [number, number][]; totalMi: number; segMi: number } {
  const cum: number[] = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + distMi(coords[i - 1], coords[i]));
  const total = cum[cum.length - 1];
  const pts: [number, number][] = [];
  if (total <= 0) return { pts: [coords[0], coords[coords.length - 1]], totalMi: 0, segMi: 0 };
  for (let k = 0; k < n; k++) {
    const target = (total * k) / (n - 1);
    let i = 1;
    while (i < cum.length - 1 && cum[i] < target) i++;
    const seg = cum[i] - cum[i - 1];
    const t = seg > 0 ? (target - cum[i - 1]) / seg : 0;
    const a = coords[i - 1];
    const b = coords[i];
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return { pts, totalMi: total, segMi: total / (n - 1) };
}

export async function elevationForRoute(coords: [number, number][]): Promise<ElevationResult | null> {
  if (!coords || coords.length < 2) return null;
  // Rough length check first (cheap) to pick the sample count.
  let approxMi = 0;
  for (let i = 1; i < coords.length; i++) approxMi += distMi(coords[i - 1], coords[i]);
  const n = Math.max(2, Math.min(100, Math.ceil(approxMi / 0.5) + 1));
  const { pts, segMi } = sampleAlong(coords, n);
  if (pts.length < 2) return null;

  const lats = pts.map((p) => p[1].toFixed(5)).join(',');
  const lons = pts.map((p) => p[0].toFixed(5)).join(',');
  const url = `${ELEVATION_URL}?latitude=${lats}&longitude=${lons}`;
  try {
    // Primary: Valhalla /height (one request, no rate-limit issues).
    // Fallback: Open-Meteo elevation (hourly quota: 5,000 calls/IP).
    const cacheKey = `${lats}|${lons}`;
    let elevM: number[] | null = responseCache.get(cacheKey) ?? null;
    if (!elevM) {
      elevM = await fetchValhallaHeights(pts);
    }
    if (!elevM) {
      const data = await fetchOpenMeteoElevation(url);
      elevM = Array.isArray(data?.elevation) ? data.elevation.map(Number) : null;
      if (elevM && (elevM.length !== pts.length || elevM.some((v) => !Number.isFinite(v)))) elevM = null;
    }
    if (!elevM || elevM.length < 2) return null;
    if (!responseCache.has(cacheKey)) responseCache.set(cacheKey, elevM);
    // Smooth twice with a 3-point moving average: the DEM samples are quantised, which
    // would otherwise turn a flat route into phantom gain and sawtooth spikes.
    const smoothOnce = (arr: number[]) =>
      arr.map((v, i) => (i === 0 || i === arr.length - 1 ? v : Math.round((arr[i - 1] + 2 * v + arr[i + 1]) / 4)));
    const profileFt = smoothOnce(smoothOnce(elevM.map((m) => Math.round(m * 3.28084))));

    let gainFt = 0;
    let lossFt = 0;
    let maxGrade = 0;
    for (let i = 1; i < profileFt.length; i++) {
      const d = profileFt[i] - profileFt[i - 1];
      if (d >= 2) gainFt += d;
      else if (d <= -2) lossFt += -d;
      if (segMi > 0 && Math.abs(d) >= 2) {
        const g = (Math.abs(d) * 0.3048) / (segMi * 1609.344);
        if (g > maxGrade) maxGrade = g;
      }
    }
    const gainPerMi = segMi > 0 ? gainFt / (segMi * (profileFt.length - 1)) : 0;
    let terrainLabel = 'Flat';
    if (maxGrade >= 0.09 || gainPerMi >= 350) terrainLabel = 'Steep sections';
    else if (gainPerMi >= 180) terrainLabel = 'Hilly';
    else if (gainPerMi >= 80) terrainLabel = 'Rolling';
    return {
      gainFt: Math.round(gainFt),
      lossFt: Math.round(lossFt),
      maxGradePct: Math.round(Math.min(60, maxGrade * 100) * 10) / 10,
      terrainLabel,
      profileFt,
    };
  } catch {
    return null;
  }
}
