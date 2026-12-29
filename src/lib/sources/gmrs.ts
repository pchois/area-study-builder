import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { distanceMiles, fetchJson, round } from '../util';

/**
 * GMRS repeaters — myGMRS.com public repeater directory.
 *
 * api.mygmrs.com exposes public read endpoints anonymously (no key), but it
 * sends no CORS header and caps anonymous geo search to 50 mi / 50 rows per
 * page, so the app ships a compact snapshot of the national directory
 * (public/data/gmrs-repeaters.json, regenerated 2026-12-29 from the anonymous
 * API) and filters it to the study ring client-side — same approach as the
 * Hearham amateur-repeater snapshot.
 *
 * Anonymous myGMRS data includes name, town/state, type, status, ORI, travel
 * tone support, coverage radius, HAAT and coordinates rounded to 2 decimals.
 * Frequency and PL tones are only exposed to signed-in myGMRS accounts, so the
 * snapshot does not contain them.
 */
const SNAPSHOT_FILE = 'data/gmrs-repeaters.json';
const MAX_STORED = 1000;

interface GmrsRepeater {
  id: number | null;
  name: string;
  location: string | null;
  state: string | null;
  type: string | null;
  status: string | null;
  ori: string | null;
  travel: string | null;
  lat: number;
  lon: number;
  radiusMi: number | null;
  haatFt: number | null;
  modified: string | null;
  distanceMi: number;
  bearing: string;
}

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function compass(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return dirs[Math.round(deg / 45) % 8];
}

function numOrNull(v: unknown): number | null {
  const n = typeof v === 'number' ? v : v === null || v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function runGmrs(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi } = ctx;
  try {
    const url = new URL(SNAPSHOT_FILE, document.baseURI).toString();
    const snap = await fetchJson<any>(url, { timeoutMs: 30000 });
    const rows: any[][] = Array.isArray(snap?.repeaters) ? snap.repeaters : [];

    const inRange: GmrsRepeater[] = [];
    for (const r of rows) {
      // fields: id, name, location, state, type, status, ori, travel, lat, lon, radius, haat, modified
      const lat = Number(r[8]);
      const lon = Number(r[9]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const d = distanceMiles(location.lat, location.lon, lat, lon);
      if (d > outerMi) continue;
      inRange.push({
        id: numOrNull(r[0]),
        name: String(r[1] || 'Unnamed GMRS repeater'),
        location: r[2] ? String(r[2]) : null,
        state: r[3] ? String(r[3]) : null,
        type: r[4] ? String(r[4]) : null,
        status: r[5] ? String(r[5]) : null,
        ori: r[6] ? String(r[6]) : null,
        travel: r[7] ? String(r[7]) : null,
        lat,
        lon,
        radiusMi: numOrNull(r[10]),
        haatFt: numOrNull(r[11]),
        modified: r[12] ? String(r[12]) : null,
        distanceMi: round(d, 1),
        bearing: compass(bearingDeg(location.lat, location.lon, lat, lon)),
      });
    }
    inRange.sort((a, b) => a.distanceMi - b.distanceMi);

    const onlineCount = inRange.filter((x) => /online/i.test(x.status || '')).length;
    const openCount = inRange.filter((x) => /open/i.test(x.type || '')).length;
    const nearest = inRange[0] || null;

    const features: LayerFeature[] = inRange.slice(0, 300).map((x) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(x.lon, 4), round(x.lat, 4)] },
      properties: {
        kind: 'GMRS repeater',
        name: `${x.name}${x.location ? ` — ${[x.location, x.state].filter(Boolean).join(', ')}` : ''}`,
        type: x.type ?? undefined,
        status: x.status ?? undefined,
        ori: x.ori ?? undefined,
        travel: x.travel ?? undefined,
        coverage_mi: x.radiusMi != null && x.radiusMi > 0 ? x.radiusMi : undefined,
        haat_ft: x.haatFt ?? undefined,
        updated: x.modified ? String(x.modified).slice(0, 10) : undefined,
        distance_mi: x.distanceMi,
        bearing: x.bearing,
        source: 'myGMRS.com (public directory)',
      },
    }));

    const layers: Layer[] = features.length
      ? [
          {
            id: 'gmrs-repeaters',
            label: 'GMRS repeaters (myGMRS)',
            component: 'infrastructure',
            color: '#1f9e8f',
            icon: 'placemark_circle',
            features,
            total: inRange.length,
            shown: features.length,
            geometryKind: 'point',
            description: `${inRange.length} GMRS repeater listing(s) within ${outerMi} mi (myGMRS public directory snapshot); nearest ${Math.min(300, inRange.length)} shown.`,
          },
        ]
      : [];

    const facts = {
      gmrs: {
        available: true,
        source: snap?.source || 'myGMRS.com public repeater directory',
        generated: snap?.generated || null,
        radiusMi: outerMi,
        totalCount: inRange.length,
        onlineCount,
        openCount,
        nearestMi: nearest ? nearest.distanceMi : null,
        nearestName: nearest ? nearest.name : null,
        nearestStatus: nearest ? nearest.status : null,
        repeaters: inRange.slice(0, MAX_STORED),
        note:
          'myGMRS public directory (anonymous access): name, town, type, status, ORI/travel flags, coverage radius, HAAT and coordinates rounded to 2 decimals. Frequencies and PL tones require a myGMRS account and are not included.',
      },
    };

    return {
      status: 'ok',
      message:
        inRange.length === 0
          ? `No GMRS repeaters listed within ${outerMi} mi (myGMRS public directory).`
          : `${inRange.length} GMRS repeater(s) within ${outerMi} mi (${onlineCount} online, ${openCount} open system)${nearest ? `; nearest ${nearest.name} at ${nearest.distanceMi} mi` : ''}.`,
      layers,
      facts,
      urls: ['https://mygmrs.com/repeaters'],
      count: inRange.length,
    };
  } catch (err: any) {
    const msg = `GMRS repeater snapshot could not be loaded (${err?.message || err}).`;
    return { status: 'error', message: msg, gaps: [msg], urls: [SNAPSHOT_FILE] };
  }
}
