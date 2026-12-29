import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { distanceMiles, fetchJson, round } from '../util';

/**
 * USACE National Inventory of Dams (NID) — dam locations, hazard class, condition.
 * Public NID feature service on the USACE geospatial ArcGIS server (free, no key,
 * CORS-enabled). US-only.
 */
const NID_QUERY_URL =
  'https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/NID_v1/FeatureServer/0/query';
/** USACE's own service (no CORS header; reached via the Vite dev proxy when available). */
const NID_USACE_PROXY_URL = '/usace/nid/FeatureServer/0/query';
const NID_USACE_DIRECT_URL =
  'https://geospatial.sec.usace.army.mil/dls/rest/services/NID/National_Inventory_of_Dams_Public_Service/FeatureServer/0/query';

const MAX_DISPLAY = 50;
const OUT_FIELDS = [
  'NIDID',
  'NAME',
  'LATITUDE',
  'LONGITUDE',
  'HAZARD_POTENTIAL',
  'DAM_HEIGHT',
  'NID_HEIGHT',
  'NID_STORAGE',
  'YEAR_COMPLETED',
  'CONDITION_ASSESSMENT',
  'EAP_PREPARED',
  'PRIMARY_PURPOSE',
  'STATE',
  'COUNTYSTATE',
].join(',');

const HAZARD_COLORS: Record<string, string> = {
  High: '#e4572e',
  Significant: '#f2b134',
  Low: '#2fa84f',
};

interface DamRecord {
  name: string;
  lat: number;
  lon: number;
  distanceMi: number;
  hazardClass: string | null;
  height: number | null;
  storage: number | null;
  yearCompleted: number | null;
  conditionAssessment: string | null;
  eapStatus: string | null;
  purpose: string | null;
  state: string | null;
  county: string | null;
  nidId: string | null;
}

export async function runDams(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi, isUS } = ctx;
  const urls = [NID_QUERY_URL];
  const gaps: string[] = [];

  if (!isUS) {
    return {
      status: 'skipped',
      message: 'USACE NID covers the United States only.',
      gaps: ['Dam inventory: not available (US-only).'],
      urls,
    };
  }

  const radiusMi = Math.min(Math.max(outerMi, 10), 50);

  try {
    const params = new URLSearchParams({
      where: '1=1',
      geometry: `${location.lon},${location.lat}`,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      distance: String(Math.round(radiusMi * 1609.344)),
      units: 'esriSRUnit_Meter',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: OUT_FIELDS,
      returnGeometry: 'false',
      resultRecordCount: '1000',
      f: 'json',
    });

    let data: any;
    let usedUrl = NID_QUERY_URL;
    const tries: [string, string][] = [
      [NID_QUERY_URL, 'NID (ArcGIS Online mirror)'],
      [NID_USACE_PROXY_URL, 'USACE proxy'],
      [NID_USACE_DIRECT_URL, 'USACE direct'],
    ];
    let lastErr: unknown = null;
    for (const [url, label] of tries) {
      try {
        data = await fetchJson<any>(`${url}?${params}`, {
          timeoutMs: 45000,
          headers: { Accept: 'application/json' },
        });
        if (data?.error) throw new Error(data.error.message || 'NID service error');
        usedUrl = url;
        break;
      } catch (err) {
        lastErr = err;
        gaps.push(`NID lookup via ${label} failed (${(err as any)?.message || err}).`);
      }
    }
    if (!data) throw lastErr instanceof Error ? lastErr : new Error('NID service unavailable');
    urls[0] = usedUrl;
    if (usedUrl === NID_QUERY_URL) gaps.length = 0;

    const raw: any[] = Array.isArray(data?.features) ? data.features : [];
    const dams: DamRecord[] = raw
      .map((f: any) => {
        const a = f.attributes || {};
        const lat = Number(a.LATITUDE);
        const lon = Number(a.LONGITUDE);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
        const d = distanceMiles(location.lat, location.lon, lat, lon);
        if (d > radiusMi) return null;
        return {
          name: a.NAME || 'Unnamed dam',
          lat,
          lon,
          distanceMi: round(d, 1),
          hazardClass: a.HAZARD_POTENTIAL || null,
          height:
            typeof a.NID_HEIGHT === 'number' && a.NID_HEIGHT > 0
              ? a.NID_HEIGHT
              : typeof a.DAM_HEIGHT === 'number'
                ? a.DAM_HEIGHT
                : null,
          storage: typeof a.NID_STORAGE === 'number' ? a.NID_STORAGE : null,
          yearCompleted: typeof a.YEAR_COMPLETED === 'number' ? a.YEAR_COMPLETED : null,
          conditionAssessment: a.CONDITION_ASSESSMENT || null,
          eapStatus: a.EAP_PREPARED || null,
          purpose: a.PRIMARY_PURPOSE || null,
          state: a.STATE || null,
          county: a.COUNTYSTATE || null,
          nidId: a.NIDID || null,
        } as DamRecord;
      })
      .filter(Boolean) as DamRecord[];

    dams.sort((a, b) => a.distanceMi - b.distanceMi);

    if (!dams.length) {
      return {
        status: 'ok',
        message: `No NID dams within ${radiusMi} mi.`,
        facts: {
          dams: {
            available: true,
            radiusMi,
            totalCount: 0,
            highCount: 0,
            significantCount: 0,
            lowCount: 0,
            dams: [],
            nearestMi: null,
            nearestName: null,
            nearestHazard: null,
          },
        },
        urls,
        count: 0,
      };
    }

    const highCount = dams.filter((d) => /high/i.test(d.hazardClass || '')).length;
    const sigCount = dams.filter((d) => /significant/i.test(d.hazardClass || '')).length;
    const lowCount = dams.filter((d) => /low/i.test(d.hazardClass || '')).length;
    const nearest = dams[0] ?? null;

    // EAP records among high-hazard dams (only where the NID record carries a value).
    const highDams = dams.filter((d) => /high/i.test(d.hazardClass || ''));
    const eapYes = (v: string | null) => /^y/i.test(String(v || ''));
    const highEapKnown = highDams.filter((d) => d.eapStatus !== null && d.eapStatus !== '');
    const highWithEap = highEapKnown.filter((d) => eapYes(d.eapStatus)).length;
    const missingEapCount = highEapKnown.length ? highEapKnown.length - highWithEap : null;
    const eapCompliancePct = highEapKnown.length ? round((highWithEap / highEapKnown.length) * 100, 0) : null;
    const thisYear = new Date().getFullYear();
    const ages = dams.map((d) => (d.yearCompleted && d.yearCompleted > 1800 ? thisYear - d.yearCompleted : null)).filter((x): x is number => x !== null);
    const avgAgeYears = ages.length ? round(ages.reduce((a, b) => a + b, 0) / ages.length, 0) : null;
    const purposeCounts: Record<string, number> = {};
    for (const d of dams) {
      if (!d.purpose) continue;
      const key = String(d.purpose);
      purposeCounts[key] = (purposeCounts[key] || 0) + 1;
    }
    const primaryPurposes = Object.entries(purposeCounts)
      .map(([purpose, count]) => ({ purpose, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    // Build map layer
    const features: LayerFeature[] = dams.slice(0, MAX_DISPLAY).map((d) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(d.lon, 4), round(d.lat, 4)] },
      properties: {
        kind: 'Dam',
        name: d.name,
        distance_mi: d.distanceMi,
        hazard_class: d.hazardClass ?? '—',
        height_ft: d.height ?? undefined,
        storage_acre_ft: d.storage ?? undefined,
        year_completed: d.yearCompleted ?? undefined,
        condition: d.conditionAssessment ?? undefined,
        eap: d.eapStatus ?? undefined,
        color: HAZARD_COLORS[d.hazardClass || ''] || COMPONENTS.hazards.color,
      },
    }));

    const layers: Layer[] = [
      {
        id: 'nid-dams',
        label: 'Dams (USACE NID)',
        component: 'hazards',
        color: COMPONENTS.hazards.color,
        icon: 'danger',
        features,
        total: dams.length,
        shown: features.length,
        geometryKind: 'point',
        description: `National Inventory of Dams within ${radiusMi} mi; ${highCount} high-hazard, ${sigCount} significant, ${lowCount} low.`,
      },
    ];

    const facts = {
      dams: {
        available: true,
        radiusMi,
        totalCount: dams.length,
        highCount,
        significantCount: sigCount,
        lowCount,
        eapCompliancePct,
        missingEapCount,
        eapHighHazardCount: highEapKnown.length,
        avgAgeYears,
        primaryPurposes,
        nearestMi: nearest ? nearest.distanceMi : null,
        nearestName: nearest ? nearest.name : null,
        nearestHazard: nearest ? nearest.hazardClass : null,
        dams: dams.slice(0, 20).map(({ lat, lon, ...rest }) => rest),
        source: 'USACE National Inventory of Dams (public feature service)',
      },
    };

    return {
      status: 'ok',
      message: `${dams.length} NID dam(s) within ${radiusMi} mi (${highCount} high-hazard, ${sigCount} significant); nearest ${nearest ? `${nearest.name} at ${nearest.distanceMi} mi` : '—'}.`,
      layers,
      facts,
      gaps,
      urls,
      count: dams.length,
    };
  } catch (err: any) {
    const msg = `NID dam lookup failed (${err?.message || err}).`;
    return { status: 'error', message: msg, gaps: [msg], urls };
  }
}
