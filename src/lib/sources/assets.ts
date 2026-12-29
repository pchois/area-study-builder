import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { distanceMiles, fetchJson, round } from '../util';

/**
 * Strategic assets: amateur-radio repeaters (Hearham open repeater list, free,
 * no key) and US military installations (HIFLD MIRTA points via the public
 * PASDA ArcGIS service, US only).
 */
const HEARHAM_URL = 'https://hearham.com/api/repeaters/v1';
const HIFLD_MIL_URL =
  'https://imagery.pasda.psu.edu/arcgis/rest/services/pasda/HIFLD_FEMA/MapServer/85/query';

const MAX_REPEATER_FEATURES = 1000;
const MAX_MIL_FEATURES = 50;

function bandForFrequency(hz: number | null): string {
  if (hz === null || !Number.isFinite(hz)) return 'Unknown';
  const mhz = hz / 1e6;
  if (mhz >= 28 && mhz <= 29.7) return '10 m';
  if (mhz >= 50 && mhz <= 54) return '6 m';
  if (mhz >= 144 && mhz <= 148) return '2 m';
  if (mhz >= 222 && mhz <= 225) return '1.25 m';
  if (mhz >= 420 && mhz <= 450) return '70 cm';
  if (mhz >= 902 && mhz <= 928) return '33 cm';
  if (mhz >= 1240 && mhz <= 1300) return '23 cm';
  return `${round(mhz, 2)} MHz`;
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

interface Repeater {
  callsign: string;
  lat: number;
  lon: number;
  distanceMi: number;
  bearing: string;
  frequencyMhz: number | null;
  band: string;
  mode: string | null;
  offsetKhz: number | null;
  tone: string | null;
  city: string | null;
  operational: boolean | null;
}

interface MilSite {
  name: string;
  lat: number;
  lon: number;
  distanceMi: number;
  bearing: string;
  operator: string | null;
  feature: string | null;
  state: string | null;
}

export async function runAssets(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi, isUS } = ctx;
  const urls = [HEARHAM_URL];
  const gaps: string[] = [];

  // ── HAM repeaters ────────────────────────────────────────────────────────
  let repeaters: Repeater[] = [];
  let hamError: string | null = null;
  let hamSource = 'Hearham (live)';
  try {
    // The public endpoint returns the full open repeater list (~25k entries);
    // filter to the study radius client-side. hearham.com does not send CORS
    // headers, so in dev the Vite server proxies /hearham → https://hearham.com;
    // on static hosting (GitHub Pages) both fail and we fall back to a bundled
    // compact snapshot of the same open list (public/data/repeaters.json).
    const qs = `?lat=${location.lat}&lon=${location.lon}&distance=${outerMi}`;
    let list: any[] | null = null;
    try {
      const raw = await fetchJson<any>(`/hearham/api/repeaters/v1${qs}`, { timeoutMs: 75000 });
      list = Array.isArray(raw) ? raw : Array.isArray(raw?.repeaters) ? raw.repeaters : [];
    } catch {
      try {
        const raw = await fetchJson<any>(`${HEARHAM_URL}${qs}`, { timeoutMs: 75000 });
        list = Array.isArray(raw) ? raw : Array.isArray(raw?.repeaters) ? raw.repeaters : [];
      } catch {
        list = null;
      }
    }
    if (!list) {
      const snapUrl = new URL('data/repeaters.json', document.baseURI).toString();
      const snap = await fetchJson<any>(snapUrl, { timeoutMs: 60000 });
      const rows: any[][] = Array.isArray(snap?.repeaters) ? snap.repeaters : [];
      list = rows.map((r) => ({
        callsign: r[0],
        latitude: r[1],
        longitude: r[2],
        city: r[3],
        mode: r[4],
        encode: r[5],
        frequency: r[6] != null ? Number(r[6]) * 1e6 : null,
        offset: r[7] != null ? Number(r[7]) * 1000 : null,
        operational: r[8],
        group: r[9],
      }));
      hamSource = `Hearham open-list snapshot (${snap?.generated || 'bundled'})`;
    }
    repeaters = (list || [])
      .map((r: any) => {
        const lat = Number(r.latitude);
        const lon = Number(r.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        const d = distanceMiles(location.lat, location.lon, lat, lon);
        if (d > outerMi) return null;
        const hz = r.frequency != null ? Number(r.frequency) : null;
        return {
          callsign: String(r.callsign || 'Unknown'),
          lat,
          lon,
          distanceMi: round(d, 1),
          bearing: compass(bearingDeg(location.lat, location.lon, lat, lon)),
          frequencyMhz: hz !== null && Number.isFinite(hz) ? round(hz / 1e6, 4) : null,
          band: bandForFrequency(hz),
          mode: r.mode ? String(r.mode) : null,
          offsetKhz: r.offset != null && Number.isFinite(Number(r.offset)) ? round(Number(r.offset) / 1000, 1) : null,
          tone: r.encode ? String(r.encode) : null,
          city: r.city ? String(r.city) : null,
          operational: r.operational === 1 || r.operational === true ? true : r.operational === 0 ? false : null,
        } as Repeater;
      })
      .filter(Boolean) as Repeater[];
    repeaters.sort((a, b) => a.distanceMi - b.distanceMi);
  } catch (err: any) {
    hamError = `HAM repeater list unavailable (${err?.message || err}).`;
    gaps.push(hamError);
  }

  const hamBands: Record<string, number> = {};
  for (const r of repeaters) hamBands[r.band] = (hamBands[r.band] || 0) + 1;
  const nearestRepeater = repeaters[0] ?? null;

  // ── Military installations (HIFLD, US only) ──────────────────────────────
  let milSites: MilSite[] = [];
  let milError: string | null = null;
  if (isUS) {
    const radiusMi = Math.min(Math.max(outerMi, 25), 100);
    try {
      const params = new URLSearchParams({
        where: '1=1',
        geometry: `${location.lon},${location.lat}`,
        geometryType: 'esriGeometryPoint',
        inSR: '4326',
        distance: String(radiusMi),
        units: 'esriSRUnit_StatuteMile',
        spatialRel: 'esriSpatialRelIntersects',
        outFields: 'siteName,siteOperat,featureDes,featureNam,stateNameC',
        returnGeometry: 'true',
        outSR: '4326',
        f: 'json',
      });
      const data = await fetchJson<any>(`${HIFLD_MIL_URL}?${params}`, { timeoutMs: 45000 });
      if (data?.error) throw new Error(data.error.message || 'HIFLD query error');
      const feats: any[] = data?.features || [];
      milSites = feats
        .map((f: any) => {
          const lat = Number(f?.geometry?.y);
          const lon = Number(f?.geometry?.x);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
          const a = f.attributes || {};
          const d = distanceMiles(location.lat, location.lon, lat, lon);
          return {
            name: String(a.siteName || a.featureNam || 'Military installation'),
            lat,
            lon,
            distanceMi: round(d, 1),
            bearing: compass(bearingDeg(location.lat, location.lon, lat, lon)),
            operator: a.siteOperat ? String(a.siteOperat) : null,
            feature: a.featureDes || a.featureNam ? String(a.featureDes || a.featureNam) : null,
            state: a.stateNameC ? String(a.stateNameC) : null,
          } as MilSite;
        })
        .filter((s): s is MilSite => s !== null && s.distanceMi <= radiusMi);
      milSites.sort((a, b) => a.distanceMi - b.distanceMi);
    } catch (err: any) {
      milError = `Military installation lookup failed (${err?.message || err}).`;
      gaps.push(milError);
    }
  } else {
    gaps.push('Military installations: HIFLD coverage is United States only.');
  }
  const nearestMil = milSites[0] ?? null;
  const milRadiusMi = Math.min(Math.max(outerMi, 25), 100);

  if (hamError && milError) {
    return { status: 'error', message: 'HAM repeater and military installation lookups both failed.', gaps, urls };
  }
  if (hamError && !isUS) {
    return { status: 'error', message: hamError, gaps, urls };
  }

  // ── Layers ───────────────────────────────────────────────────────────────
  const layers: Layer[] = [];

  const repeaterFeatures: LayerFeature[] = repeaters.slice(0, MAX_REPEATER_FEATURES).map((r) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [round(r.lon, 5), round(r.lat, 5)] },
    properties: {
      kind: 'HAM repeater',
      name: `${r.callsign} — ${r.frequencyMhz != null ? `${r.frequencyMhz} MHz` : 'freq n/a'} (${r.band})`,
      callsign: r.callsign,
      frequency_mhz: r.frequencyMhz ?? undefined,
      band: r.band,
      mode: r.mode ?? undefined,
      offset_khz: r.offsetKhz ?? undefined,
      tone: r.tone ?? undefined,
      city: r.city ?? undefined,
      distance_mi: r.distanceMi,
      bearing: r.bearing,
      operational: r.operational ?? undefined,
    },
  }));
  if (repeaterFeatures.length) {
    layers.push({
      id: 'ham-repeaters',
      label: 'Amateur radio repeaters (Hearham)',
      component: 'infrastructure',
      color: '#7b61ff',
      icon: 'placemark_circle',
      features: repeaterFeatures,
      total: repeaters.length,
      shown: repeaterFeatures.length,
      geometryKind: 'point',
      description: `${repeaters.length} open repeater listing(s) within ${outerMi} mi, nearest ${MAX_REPEATER_FEATURES} shown.`,
    });
  }

  const milFeatures: LayerFeature[] = milSites.slice(0, MAX_MIL_FEATURES).map((s) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [round(s.lon, 5), round(s.lat, 5)] },
    properties: {
      kind: 'Military installation',
      name: s.name,
      operator: s.operator ?? undefined,
      feature_type: s.feature ?? undefined,
      distance_mi: s.distanceMi,
      bearing: s.bearing,
    },
  }));
  if (milFeatures.length) {
    layers.push({
      id: 'military-installations',
      label: 'Military installations (HIFLD)',
      component: 'governance',
      color: '#c0392b',
      icon: 'star',
      features: milFeatures,
      total: milSites.length,
      shown: milFeatures.length,
      geometryKind: 'point',
      description: `HIFLD military installations within ${milRadiusMi} mi.`,
    });
  }

  const facts = {
    assets: {
      available: true,
      ham: {
        available: !hamError,
        source: hamSource,
        radiusMi: outerMi,
        totalCount: repeaters.length,
        nearestMi: nearestRepeater ? nearestRepeater.distanceMi : null,
        nearestCallsign: nearestRepeater ? nearestRepeater.callsign : null,
        nearestFrequencyMhz: nearestRepeater ? nearestRepeater.frequencyMhz : null,
        bands: hamBands,
        repeaters: repeaters.slice(0, 1000).map((r) => ({ ...r })),
        error: hamError,
      },
      military: {
        available: isUS && !milError,
        radiusMi: milRadiusMi,
        totalCount: milSites.length,
        nearestMi: nearestMil ? nearestMil.distanceMi : null,
        nearestName: nearestMil ? nearestMil.name : null,
        nearestOperator: nearestMil ? nearestMil.operator : null,
        sites: milSites.slice(0, 20).map(({ lat, lon, ...rest }) => rest),
        error: milError,
      },
    },
  };

  const parts: string[] = [];
  if (!hamError) parts.push(`${repeaters.length} HAM repeater(s) within ${outerMi} mi${hamSource.includes('snapshot') ? ' (bundled snapshot)' : ''}`);
  if (isUS && !milError) parts.push(`${milSites.length} military installation(s) within ${milRadiusMi} mi`);
  if (milError && !isUS) parts.push('military sites skipped (US only)');

  return {
    status: gaps.length ? 'partial' : 'ok',
    message: parts.join(' · ') || 'Asset lookups completed.',
    layers,
    facts,
    gaps,
    urls: isUS && !milError ? [HEARHAM_URL, HIFLD_MIL_URL] : urls,
    count: repeaters.length + milSites.length,
  };
}
