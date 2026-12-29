/**
 * Highway exposure measurement. Valhalla reports a has_highway flag for its own
 * route; OSRM alternatives have no such flag, so we fetch OSM motorway/trunk
 * ways for the routes' bounding box once (Overpass mirrors) and measure the
 * share of each route that runs within ~30 m of one.
 */
const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

export interface HighwaySegment {
  a: [number, number]; // [lon, lat]
  b: [number, number];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** bbox = [minLon, minLat, maxLon, maxLat] */
export async function fetchMotorwaySegments(
  bbox: [number, number, number, number],
): Promise<HighwaySegment[] | null> {
  const [w, s, e, n] = bbox;
  // Skip absurdly large boxes (would be a multi-megabyte response).
  if (e - w > 6 || n - s > 6) return null;
  const query = `[out:json][timeout:45];way["highway"~"^(motorway|motorway_link|trunk|trunk_link)$"](${s.toFixed(4)},${w.toFixed(4)},${n.toFixed(4)},${e.toFixed(4)});out geom;`;
  let lastErr: unknown = null;
  for (const url of OVERPASS_MIRRORS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const segs: HighwaySegment[] = [];
      for (const el of data?.elements || []) {
        const g = el?.geometry;
        if (!Array.isArray(g) || g.length < 2) continue;
        for (let i = 1; i < g.length; i++) {
          const a: [number, number] = [g[i - 1].lon, g[i - 1].lat];
          const b: [number, number] = [g[i].lon, g[i].lat];
          if (![a[0], a[1], b[0], b[1]].every(Number.isFinite)) continue;
          segs.push({
            a,
            b,
            minX: Math.min(a[0], b[0]),
            minY: Math.min(a[1], b[1]),
            maxX: Math.max(a[0], b[0]),
            maxY: Math.max(a[1], b[1]),
          });
        }
      }
      return segs;
    } catch (err) {
      lastErr = err;
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
  if (lastErr) throw lastErr;
  throw new Error('Overpass mirrors failed');
}

function segDistanceM(px: number, py: number, seg: HighwaySegment, latRef: number): number {
  const R = 6371000;
  const kx = (Math.PI / 180) * R * Math.cos((latRef * Math.PI) / 180);
  const ky = (Math.PI / 180) * R;
  const ax = (seg.a[0] - px) * kx;
  const ay = (seg.a[1] - py) * ky;
  const bx = (seg.b[0] - px) * kx;
  const by = (seg.b[1] - py) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.sqrt(cx * cx + cy * cy);
}

function haversineMi(a: [number, number], b: [number, number]): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Share (0–100) of route samples that lie within 30 m of a motorway/trunk segment. */
export function highwaySharePct(coords: [number, number][], segments: HighwaySegment[]): number | null {
  if (!segments || !segments.length) return 0;
  if (!coords || coords.length < 2) return null;

  // Resample every ~0.1 mi, max 400 samples.
  const cum: number[] = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineMi(coords[i - 1], coords[i]));
  const total = cum[cum.length - 1];
  if (total <= 0) return null;
  const n = Math.max(2, Math.min(400, Math.ceil(total / 0.1) + 1));
  const samples: [number, number][] = [];
  let idx = 1;
  for (let k = 0; k < n; k++) {
    const target = (total * k) / (n - 1);
    while (idx < cum.length - 1 && cum[idx] < target) idx++;
    const seg = cum[idx] - cum[idx - 1];
    const t = seg > 0 ? (target - cum[idx - 1]) / seg : 0;
    const a = coords[idx - 1];
    const b = coords[idx];
    samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }

  const tolDeg = 0.00045; // ~50 m latitude, bbox prefilter is generous
  let hits = 0;
  for (const p of samples) {
    const [px, py] = p;
    let near = false;
    for (const s of segments) {
      if (px < s.minX - tolDeg || px > s.maxX + tolDeg || py < s.minY - tolDeg || py > s.maxY + tolDeg) continue;
      if (segDistanceM(px, py, s, py) <= 30) {
        near = true;
        break;
      }
    }
    if (near) hits++;
  }
  return Math.round((100 * hits) / samples.length);
}
