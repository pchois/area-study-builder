import * as turf from '@turf/turf';
import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { fetchJson, milesToMeters, round, sqMiles } from '../util';

/**
 * FEMA National Flood Hazard Layer (NFHL), queried through Esri's hosted
 * "USA Flood Hazard Areas" view of FEMA data (free, CORS-enabled, no key).
 * hazards.fema.gov's own REST endpoint was unreachable during development.
 */
const FLOOD_URL =
  'https://services5.arcgis.com/7weheFjxuNkGGiZi/arcgis/rest/services/USA_Flood_Hazard_Areas_view/FeatureServer/0/query';

const OUT_FIELDS = 'FLD_ZONE,ZONE_SUBTY,SFHA_TF,STATIC_BFE,STUDY_TYP,DFIRM_ID';

interface FloodFeature {
  type: 'Feature';
  geometry: any;
  properties: Record<string, any>;
}

function ringsToPolygon(rings: number[][][]): any {
  // Treat each ring as its own polygon; good enough for display and area estimates.
  if (!Array.isArray(rings) || !rings.length) return null;
  if (rings.length === 1) return { type: 'Polygon', coordinates: [rings[0]] };
  return { type: 'MultiPolygon', coordinates: rings.map((r) => [r]) };
}

async function queryFlood(params: Record<string, string>): Promise<any> {
  const qs = new URLSearchParams({ ...params, f: 'json' });
  return fetchJson<any>(`${FLOOD_URL}?${qs}`, { timeoutMs: 45000 });
}

export async function runFlood(ctx: StudyContext): Promise<SourceResult> {
  const { location, ringsMi, outerMi, isUS } = ctx;
  const urls = [FLOOD_URL];
  if (!isUS) {
    return {
      status: 'skipped',
      message: 'FEMA flood data covers the United States only.',
      gaps: ['Flood zone data: not available for this location (FEMA NFHL is US-only). Check the national flood mapping service where you live.'],
      urls,
    };
  }

  const gaps: string[] = [];
  let atAddressZones: { zone: string; subtype?: string; sfha: boolean; bfe?: number | null }[] = [];
  let atAddressError: string | null = null;

  try {
    const pointData = await queryFlood({
      where: '1=1',
      geometry: `${location.lon},${location.lat}`,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      distance: '10',
      units: 'esriSRUnit_Meter',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: OUT_FIELDS,
      returnGeometry: 'false',
      resultRecordCount: '20',
    });
    const attrs: any[] = (pointData?.features || []).map((f: any) => f.attributes || {});
    atAddressZones = attrs
      .map((a) => ({
        zone: String(a.FLD_ZONE || 'Unknown'),
        subtype: a.ZONE_SUBTY || undefined,
        sfha: String(a.SFHA_TF || '').toUpperCase() === 'T',
        bfe: typeof a.STATIC_BFE === 'number' && a.STATIC_BFE > -9000 ? a.STATIC_BFE : null,
      }))
      .sort((a, b) => Number(b.sfha) - Number(a.sfha));
  } catch (err: any) {
    atAddressError = err?.message || String(err);
  }

  // Polygon layer within min(outer, 15 mi), for display.
  const layerRadiusMi = Math.min(outerMi, 15);
  const checkRadiusMi = ringsMi.length ? Math.min(...ringsMi) : 1;
  let sfhaFeatures: FloodFeature[] = [];
  let sfhaSharePct: number | null = null;
  let sfhaShareTruncated = false;
  let sfhaLayerError: string | null = null;

  try {
    const sfhaData = await queryFlood({
      where: "SFHA_TF='T'",
      geometry: `${location.lon},${location.lat}`,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      distance: String(milesToMeters(layerRadiusMi)),
      units: 'esriSRUnit_Meter',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'FLD_ZONE,ZONE_SUBTY,SFHA_TF',
      outSR: '4326',
      returnGeometry: 'true',
      geometryPrecision: '4',
      maxAllowableOffset: '0.0004',
      resultRecordCount: '150',
    });
    for (const f of sfhaData?.features || []) {
      if (!f.geometry?.rings) continue;
      sfhaFeatures.push({
        type: 'Feature',
        geometry: ringsToPolygon(f.geometry.rings),
        properties: f.attributes || {},
      });
    }
  } catch (err: any) {
    sfhaLayerError = err?.message || String(err);
  }

  // Dedicated query for the SFHA share of the smallest ring, so the estimate is
  // not distorted by the capped 15-mile display query.
  try {
    const shareData = await queryFlood({
      where: "SFHA_TF='T'",
      geometry: `${location.lon},${location.lat}`,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      distance: String(milesToMeters(checkRadiusMi)),
      units: 'esriSRUnit_Meter',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'FLD_ZONE,SFHA_TF',
      outSR: '4326',
      returnGeometry: 'true',
      geometryPrecision: '4',
      maxAllowableOffset: '0.00015',
      resultRecordCount: '250',
    });
    const shareFeatures: FloodFeature[] = [];
    for (const f of shareData?.features || []) {
      if (!f.geometry?.rings) continue;
      shareFeatures.push({ type: 'Feature', geometry: ringsToPolygon(f.geometry.rings), properties: f.attributes || {} });
    }
    sfhaShareTruncated = shareFeatures.length >= 250;
    if (!shareFeatures.length) {
      sfhaSharePct = 0;
    } else {
      const circlePoly = turf.circle([location.lon, location.lat], checkRadiusMi, { steps: 48, units: 'miles' });
      const circleAreaM2 = turf.area(circlePoly);
      let interAreaM2 = 0;
      for (const f of shareFeatures) {
        if (!f.geometry) continue;
        try {
          const inter = turf.intersect(turf.featureCollection([circlePoly as any, turf.feature(f.geometry) as any]) as any);
          if (inter) interAreaM2 += turf.area(inter);
        } catch {
          /* malformed polygon from generalization; skip */
        }
      }
      if (circleAreaM2 > 0) sfhaSharePct = Math.min(100, round((interAreaM2 / circleAreaM2) * 100, 1));
    }
  } catch (err: any) {
    if (!sfhaLayerError) sfhaLayerError = err?.message || String(err);
  }

  // Decide the effective zone at the address (any SFHA zone wins over X / unknown).
  const primary = atAddressZones.find((z) => z.sfha) || atAddressZones[0];
  const zoneLabel = primary
    ? primary.subtype
      ? `${primary.zone} (${primary.subtype})`
      : primary.zone
    : null;

  const layers: Layer[] = [];
  if (sfhaFeatures.length) {
    const features: LayerFeature[] = sfhaFeatures.slice(0, 150).map((f) => ({
      type: 'Feature',
      geometry: f.geometry,
      properties: {
        kind: 'Special Flood Hazard Area (SFHA)',
        zone: f.properties.FLD_ZONE || 'Unknown',
        subtype: f.properties.ZONE_SUBTY || undefined,
        high_risk: true,
      },
    }));
    layers.push({
      id: 'flood-sfha',
      label: 'FEMA Special Flood Hazard Areas',
      component: 'hazards',
      color: '#2f7ed8',
      icon: 'danger',
      features,
      total: sfhaFeatures.length,
      shown: features.length,
      geometryKind: 'polygon',
      description: `FEMA NFHL 1%-annual-chance flood zones within ${layerRadiusMi} miles (up to 150 polygons).`,
    });
  }

  const facts = {
    flood: {
      available: !atAddressError || atAddressZones.length > 0,
      zonesAtAddress: atAddressZones,
      zone: primary?.zone || null,
      zoneLabel,
      subtype: primary?.subtype || null,
      baseFloodElevationFt: primary?.bfe ?? null,
      sfhaAtAddress: atAddressZones.some((z) => z.sfha),
      sfhaSharePct,
      sfhaShareRadiusMi: checkRadiusMi,
      sfhaShareTruncated,
      sfhaPolygonsFound: sfhaFeatures.length,
      layerRadiusMi,
      error: atAddressError || sfhaLayerError || undefined,
    },
  };

  if (atAddressError && !sfhaFeatures.length) {
    gaps.push(`FEMA flood lookups failed (${atAddressError}). Flood exposure could not be scored — verify at msc.fema.gov.`);
    return { status: 'error', message: `Flood service error: ${atAddressError}`, facts, gaps, urls };
  }
  if (atAddressError) gaps.push('Flood-zone lookup at the exact address failed, but regional SFHA polygons were retrieved.');
  if (sfhaLayerError) gaps.push('Flood hazard polygon layer could not be retrieved; area share is partial or missing.');
  if (sfhaShareTruncated) gaps.push(`The ${checkRadiusMi}-mile flood-share estimate hit the 250-polygon cap and may understate SFHA coverage.`);
  if (!atAddressZones.length && !atAddressError)
    gaps.push('No FEMA flood zone polygon covers this point (could be unmapped or outside a participating community) — verify at msc.fema.gov.');

  const msgParts = [
    atAddressZones.length
      ? `Address zone: ${zoneLabel}${primary?.sfha ? ' — Special Flood Hazard Area' : ''}`
      : 'No zone polygon at address',
    sfhaSharePct !== null ? `${sfhaSharePct}% of ${checkRadiusMi}-mile ring in SFHA` : null,
  ].filter(Boolean);

  return {
    status: atAddressError || sfhaLayerError ? 'partial' : 'ok',
    message: msgParts.join('; ') + '.',
    layers,
    facts,
    gaps,
    urls,
    count: sfhaFeatures.length,
  };
}

// re-export for potential tests
export const _internal = { sqMiles };
