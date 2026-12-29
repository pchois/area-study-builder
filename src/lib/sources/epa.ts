import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { distanceMiles, fetchJson, round } from '../util';

/**
 * EPA chemical / industrial facilities — Toxics Release Inventory (TRI) and
 * Risk Management Plan (RMP) sites, from EPA's Facility Registry Service
 * feature layers on ArcGIS Online (free, no key, CORS-enabled). US-only.
 */
const TRI_URL =
  'https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/FRS_INTERESTS_TRI/FeatureServer/0/query';
const RMP_URL =
  'https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/FRS_INTERESTS_RMP/FeatureServer/0/query';

const MAX_DISPLAY = 50;
const OUT_FIELDS = 'REGISTRY_ID,PRIMARY_NAME,LOCATION_ADDRESS,CITY_NAME,STATE_CODE,POSTAL_CODE,LATITUDE83,LONGITUDE83';

interface EpFacility {
  name: string;
  lat: number;
  lon: number;
  distanceMi: number;
  registryId: string | null;
  programs: string[];
  tri: boolean;
  rmp: boolean;
  address: string | null;
  city: string | null;
  state: string | null;
}

async function queryProgram(url: string, location: StudyContext['location'], radiusMi: number, program: string): Promise<EpFacility[]> {
  const params = new URLSearchParams({
    where: '1=1',
    geometry: `${location.lon},${location.lat}`,
    geometryType: 'esriGeometryPoint',
    inSR: '4326',
    distance: String(radiusMi),
    units: 'esriSRUnit_StatuteMile',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: OUT_FIELDS,
    returnGeometry: 'false',
    resultRecordCount: '1000',
    f: 'json',
  });
  const data = await fetchJson<any>(`${url}?${params}`, { timeoutMs: 45000 });
  if (data?.error) throw new Error(data.error.message || `${program} service error`);
  const feats: any[] = data?.features || [];
  const out: EpFacility[] = [];
  for (const f of feats) {
    const a = f.attributes || {};
    const lat = Number(a.LATITUDE83);
    const lon = Number(a.LONGITUDE83);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const d = distanceMiles(location.lat, location.lon, lat, lon);
    if (d > radiusMi) continue;
    out.push({
      name: String(a.PRIMARY_NAME || 'Unnamed facility'),
      lat,
      lon,
      distanceMi: round(d, 1),
      registryId: a.REGISTRY_ID ? String(a.REGISTRY_ID) : null,
      programs: [program],
      tri: program === 'TRI',
      rmp: program === 'RMP',
      address: a.LOCATION_ADDRESS ? String(a.LOCATION_ADDRESS) : null,
      city: a.CITY_NAME ? String(a.CITY_NAME) : null,
      state: a.STATE_CODE ? String(a.STATE_CODE) : null,
    });
  }
  return out;
}

export async function runEpa(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi, isUS } = ctx;
  const urls = [TRI_URL, RMP_URL];

  if (!isUS) {
    return {
      status: 'skipped',
      message: 'EPA ECHO/TRI/RMP data covers the United States only.',
      gaps: ['Chemical facility inventory: not available (US-only).'],
      urls,
    };
  }

  const radiusMi = Math.min(Math.max(outerMi, 10), 50);

  try {
    const [tri, rmp] = await Promise.all([
      queryProgram(TRI_URL, location, radiusMi, 'TRI'),
      queryProgram(RMP_URL, location, radiusMi, 'RMP'),
    ]);

    // Merge by registry id (or name) so a facility in both programs is listed once.
    const merged = new Map<string, EpFacility>();
    for (const f of [...tri, ...rmp]) {
      const key = f.registryId || `${f.name.toLowerCase()}|${f.lat.toFixed(3)}|${f.lon.toFixed(3)}`;
      const existing = merged.get(key);
      if (existing) {
        if (!existing.programs.includes(f.programs[0])) existing.programs.push(f.programs[0]);
        existing.tri = existing.tri || f.tri;
        existing.rmp = existing.rmp || f.rmp;
      } else {
        merged.set(key, { ...f, programs: [...f.programs] });
      }
    }
    const facilities = Array.from(merged.values()).sort((a, b) => a.distanceMi - b.distanceMi);
    const triCount = facilities.filter((f) => f.tri).length;
    const rmpCount = facilities.filter((f) => f.rmp).length;

    if (!facilities.length) {
      return {
        status: 'ok',
        message: `No EPA TRI/RMP facilities within ${radiusMi} mi.`,
        facts: {
          epa: {
            available: true,
            radiusMi,
            totalCount: 0,
            triCount: 0,
            rmpCount: 0,
            nearestMi: null,
            nearestName: null,
            facilities: [],
            source: 'EPA Facility Registry Service (TRI & RMP)',
          },
        },
        urls,
        count: 0,
      };
    }

    const nearest = facilities[0];
    const features: LayerFeature[] = facilities.slice(0, MAX_DISPLAY).map((f) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(f.lon, 5), round(f.lat, 5)] },
      properties: {
        kind: 'Chemical / industrial facility',
        name: f.name,
        programs: f.programs.join(', '),
        address: f.address ?? undefined,
        city: f.city ?? undefined,
        state: f.state ?? undefined,
        distance_mi: f.distanceMi,
        registry_id: f.registryId ?? undefined,
      },
    }));

    const layers: Layer[] = [
      {
        id: 'epa-facilities',
        label: 'Chemical & industrial facilities (EPA TRI/RMP)',
        component: 'hazards',
        color: COMPONENTS.hazards.color,
        icon: 'danger',
        features,
        total: facilities.length,
        shown: features.length,
        geometryKind: 'point',
        description: `EPA TRI/RMP facilities within ${radiusMi} mi; ${facilities.length} found, nearest ${MAX_DISPLAY} shown.`,
      },
    ];

    const facts = {
      epa: {
        available: true,
        radiusMi,
        totalCount: facilities.length,
        triCount,
        rmpCount,
        nearestMi: nearest.distanceMi,
        nearestName: nearest.name,
        facilities: facilities.slice(0, 20).map(({ lat, lon, ...rest }) => rest),
        source: 'EPA Facility Registry Service (TRI & RMP)',
      },
    };

    return {
      status: 'ok',
      message: `${facilities.length} EPA TRI/RMP facility(ies) within ${radiusMi} mi (${triCount} TRI, ${rmpCount} RMP); nearest ${nearest.name} at ${nearest.distanceMi} mi.`,
      layers,
      facts,
      urls,
      count: facilities.length,
    };
  } catch (err: any) {
    const msg = `EPA TRI/RMP lookup failed (${err?.message || err}).`;
    return { status: 'error', message: msg, gaps: [msg], urls };
  }
}
