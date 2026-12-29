import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { fetchJson, round } from '../util';

/**
 * Terrain: USGS Elevation Point Query Service (3DEP) — free, no key.
 * Samples the center plus 8 points (4 at mid-ring, 4 at outer ring) to
 * describe elevation and local relief.
 */
const EPQS_URL = 'https://epqs.nationalmap.gov/v1/json';

async function elevationAt(lon: number, lat: number): Promise<number | null> {
  try {
    const url = `${EPQS_URL}?x=${lon}&y=${lat}&wkid=4326&units=Feet&includeDate=false`;
    const d = await fetchJson<any>(url, { timeoutMs: 20000 });
    const v = Number(d?.value);
    return Number.isFinite(v) && v > -100000 ? v : null;
  } catch {
    return null;
  }
}

export async function runTerrain(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi, isUS } = ctx;
  const urls = [EPQS_URL];
  if (!isUS) {
    return {
      status: 'skipped',
      message: 'USGS elevation service covers the United States only.',
      gaps: ['Terrain elevation: not retrieved (USGS 3DEP is US-only). Use a global DEM such as Copernicus GLO-30 or OpenTopography.'],
      urls,
    };
  }

  const { lat, lon } = location;
  const midMi = outerMi / 2;
  const dLat = (mi: number) => mi / 69.0;
  const dLon = (mi: number) => mi / (69.0 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));

  const samples: { label: string; lat: number; lon: number; distanceMi: number; elevationFt: number | null }[] = [];
  samples.push({ label: 'Study center', lat, lon, distanceMi: 0, elevationFt: null });
  const dirs = [
    { name: 'N', dlat: 1, dlon: 0 },
    { name: 'E', dlat: 0, dlon: 1 },
    { name: 'S', dlat: -1, dlon: 0 },
    { name: 'W', dlat: 0, dlon: -1 },
  ];
  for (const r of [midMi, outerMi]) {
    for (const d of dirs) {
      samples.push({
        label: `${d.name} at ${r} mi`,
        lat: lat + d.dlat * dLat(r),
        lon: lon + d.dlon * dLon(r),
        distanceMi: r,
        elevationFt: null,
      });
    }
  }

  const results = await Promise.all(samples.map((s) => elevationAt(s.lon, s.lat)));
  results.forEach((v, i) => (samples[i].elevationFt = v === null ? null : Math.round(v)));

  const valid = samples.map((s) => s.elevationFt).filter((v): v is number => v !== null);
  if (!valid.length) {
    return {
      status: 'error',
      message: 'USGS elevation service returned no values.',
      gaps: ['Terrain elevation could not be retrieved from USGS EPQS.'],
      urls,
    };
  }

  const features: LayerFeature[] = samples
    .filter((s) => s.elevationFt !== null)
    .map((s) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(s.lon, 5), round(s.lat, 5)] },
      properties: {
        kind: 'Elevation sample',
        name: `${s.label}: ${s.elevationFt?.toLocaleString()} ft`,
        elevation_ft: s.elevationFt,
        distance_mi: round(s.distanceMi, 2),
      },
    }));

  const layers: Layer[] = [
    {
      id: 'elevation-samples',
      label: 'Elevation samples (USGS 3DEP)',
      component: 'terrain',
      color: COMPONENTS.terrain.color,
      icon: 'triangle',
      features,
      total: samples.length,
      shown: features.length,
      geometryKind: 'point',
      description: 'Elevation sampled at the center and at 4 compass points on the mid and outer rings.',
    },
  ];

  const minFt = Math.min(...valid);
  const maxFt = Math.max(...valid);
  const facts = {
    terrain: {
      centerElevationFt: samples[0].elevationFt,
      minFt,
      maxFt,
      reliefFt: maxFt - minFt,
      samples: samples.map((s) => ({ label: s.label, lat: round(s.lat, 5), lon: round(s.lon, 5), elevationFt: s.elevationFt })),
      source: 'USGS 3DEP Elevation Point Query Service',
    },
  };

  const partial = results.some((v) => v === null);
  return {
    status: partial ? 'partial' : 'ok',
    message: `Center elevation ${samples[0].elevationFt?.toLocaleString()} ft; sampled relief ${(maxFt - minFt).toLocaleString()} ft (${minFt.toLocaleString()}–${maxFt.toLocaleString()} ft).`,
    layers,
    facts,
    gaps: partial ? ['Some elevation sample points failed; terrain relief may be incomplete.'] : [],
    urls,
  };
}
