import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { distanceMiles, fetchJson, milesToMeters, round } from '../util';

/**
 * Active wildfires: NIFC WFIGS current incident locations (ArcGIS, free, CORS-enabled).
 * US-only. Time-sensitive snapshot.
 */
const WFIGS_URL =
  'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Incident_Locations_Current/FeatureServer/0/query';

export async function runFires(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi, isUS } = ctx;
  const urls = [WFIGS_URL];
  if (!isUS) {
    return {
      status: 'skipped',
      message: 'WFIGS active-fire feed covers the United States only.',
      gaps: ['Active wildfire snapshot: not available for this location (WFIGS is US-only). Check the national fire agency for local incident data.'],
      urls,
    };
  }

  const radiusMi = Math.min(Math.max(outerMi * 2, 50), 150);
  try {
    const params = new URLSearchParams({
      where: '1=1',
      geometry: `${location.lon},${location.lat}`,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      distance: String(milesToMeters(radiusMi)),
      units: 'esriSRUnit_Meter',
      spatialRel: 'esriSpatialRelIntersects',
      outFields:
        'IncidentName,IncidentTypeCategory,IncidentSize,PercentContained,FireDiscoveryDateTime,POOCounty,POOState,UniqueFireIdentifier,InitialLatitude,InitialLongitude',
      returnGeometry: 'false',
      orderByFields: 'IncidentSize DESC',
      resultRecordCount: '100',
      f: 'json',
    });
    const data = await fetchJson<any>(`${WFIGS_URL}?${params}`, { timeoutMs: 45000 });
    if (data?.error) throw new Error(data.error.message || 'WFIGS error');

    const rows: any[] = data?.features || [];
    const fires = rows
      .map((f) => {
        const a = f.attributes || {};
        const lat = typeof a.InitialLatitude === 'number' ? a.InitialLatitude : null;
        const lon = typeof a.InitialLongitude === 'number' ? a.InitialLongitude : null;
        return {
          name: a.IncidentName || 'Unnamed incident',
          type: a.IncidentTypeCategory || null,
          acres: typeof a.IncidentSize === 'number' ? a.IncidentSize : null,
          percentContained: typeof a.PercentContained === 'number' ? a.PercentContained : null,
          discovered: a.FireDiscoveryDateTime ? new Date(a.FireDiscoveryDateTime).toISOString() : null,
          county: a.POOCounty || null,
          state: a.POOState || null,
          id: a.UniqueFireIdentifier || null,
          lat,
          lon,
          distanceMi: lat !== null && lon !== null ? round(distanceMiles(location.lat, location.lon, lat, lon), 1) : null,
        };
      })
      .sort((a, b) => (b.acres ?? 0) - (a.acres ?? 0));

    const withCoords = fires.filter((f) => f.lat !== null && f.lon !== null);
    const features: LayerFeature[] = withCoords.slice(0, 60).map((f) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(f.lon as number, 4), round(f.lat as number, 4)] },
      properties: {
        kind: 'Active wildfire',
        name: f.name,
        acres: f.acres ?? undefined,
        percent_contained: f.percentContained ?? undefined,
        discovered_utc: f.discovered ?? undefined,
        county: f.county ?? undefined,
        state: f.state ?? undefined,
        distance_mi: f.distanceMi ?? undefined,
      },
    }));

    const layers: Layer[] = [];
    if (features.length) {
      layers.push({
        id: 'active-fires',
        label: 'Active wildfire incidents (NIFC WFIGS)',
        component: 'hazards',
        color: '#ff8c00',
        icon: 'danger',
        features,
        total: fires.length,
        shown: features.length,
        geometryKind: 'point',
        description: `Current wildland-fire incidents within ${Math.round(radiusMi)} miles; largest ${features.length} shown.`,
      });
    }

    const nearest = withCoords.length ? Math.min(...withCoords.map((f) => f.distanceMi ?? Infinity)) : null;
    const facts = {
      fires: {
        count: fires.length,
        radiusMi: Math.round(radiusMi),
        nearestMi: nearest !== null && Number.isFinite(nearest) ? round(nearest, 1) : null,
        fires: fires.slice(0, 20).map(({ lat, lon, ...rest }) => rest),
        snapshot: 'Current active incidents at time of run; WFIGS updates continuously.',
      },
    };

    return {
      status: 'ok',
      message: fires.length
        ? `${fires.length} active incident(s) within ${Math.round(radiusMi)} mi; nearest ${facts.fires.nearestMi ?? '?'} mi.`
        : `No active WFIGS incidents within ${Math.round(radiusMi)} mi.`,
      layers,
      facts,
      urls,
      count: fires.length,
    };
  } catch (err: any) {
    const msg = `Active wildfire lookup failed (${err?.message || err}).`;
    return { status: 'error', message: msg, gaps: [msg], urls };
  }
}
