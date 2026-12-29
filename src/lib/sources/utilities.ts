import type { Layer, SourceResult, StudyContext } from '../../types';
import { fetchJson } from '../util';

/**
 * Electric grid & water utilities inventory.
 *
 * - Transmission lines: HIFLD "U.S. Electric Power Transmission Lines"
 *   (archived HIFLD layer mirrored on ArcGIS Online, keyless, CORS *). The
 *   VOLTAGE field is in kV; -999999 means "not available".
 * - Wastewater treatment facilities: EPA FRS / ICIS-NPDES wastewater Treatment
 *   Plants (EPA GeoPlatform feature service, keyless, CORS *).
 * - Drinking water / treatment plant counts come from the OpenStreetMap
 *   facility scan (facts.osm) and are combined in the delivered inventory.
 */
const TX_URL =
  'https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/US_Electric_Power_Transmission_Lines/FeatureServer/0/query';
const WW_URL =
  'https://services.arcgis.com/cJ9YHowT8TU7DUyn/arcgis/rest/services/FRS_Wastewater/FeatureServer/0/query';

/** Voltage class buckets (kV), same breakpoints the reference reports use. */
export const VOLTAGE_CLASSES: { id: string; label: string; min: number; max: number }[] = [
  { id: 'ehv', label: 'Extra-high voltage (≥345 kV)', min: 345, max: 100000 },
  { id: 'hvt', label: 'High-voltage transmission (138–344 kV)', min: 138, max: 344 },
  { id: 'sub', label: 'Sub-transmission (69–137 kV)', min: 69, max: 137 },
  { id: 'dist', label: 'Distribution (<69 kV)', min: 0, max: 68 },
];

export function voltageClass(kv: number | null): string {
  if (kv === null || !Number.isFinite(kv) || kv <= 0) return 'unknown';
  for (const c of VOLTAGE_CLASSES) if (kv >= c.min && kv <= c.max) return c.id;
  return 'dist';
}

function pointGeom(lat: number, lon: number, outerMi: number): Record<string, string> {
  return {
    geometry: JSON.stringify({ x: lon, y: lat }),
    geometryType: 'esriGeometryPoint',
    inSR: '4326',
    distance: String(outerMi),
    units: 'esriSRUnit_StatuteMile',
    spatialRel: 'esriSpatialRelIntersects',
  };
}

export async function runUtilities(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi, isUS } = ctx;
  const urls = [TX_URL.split('/query')[0], WW_URL.split('/query')[0]];

  if (!isUS) {
    return {
      status: 'skipped',
      message: 'Grid & water utility inventories cover the United States only.',
      gaps: ['Grid & water utility inventory: not available (US-only).'],
      urls,
    };
  }

  // 1) Transmission lines within the outer ring (HIFLD archive).
  let tx: any = null;
  let txError: string | null = null;
  try {
    const params = new URLSearchParams({
      ...pointGeom(location.lat, location.lon, outerMi),
      where: '1=1',
      outFields: 'VOLTAGE,VOLT_CLASS,OWNER,STATUS',
      returnGeometry: 'false',
      resultRecordCount: '2000',
      f: 'json',
    });
    const data = await fetchJson<any>(`${TX_URL}?${params}`, { timeoutMs: 45000 });
    if (data?.error) throw new Error(data.error.message || 'HIFLD transmission service error');
    const feats: any[] = data?.features || [];
    const total = typeof data?.exceededTransferLimit !== 'undefined' && data.exceededTransferLimit ? Math.max(feats.length, 2000) : feats.length;
    const classCounts: Record<string, number> = { ehv: 0, hvt: 0, sub: 0, dist: 0, unknown: 0 };
    const owners: Record<string, number> = {};
    let highestKv: number | null = null;
    let highestOwner: string | null = null;
    let inService = 0;
    let unknownVoltage = 0;
    for (const f of feats) {
      const a = f.attributes || {};
      const kvRaw = Number(a.VOLTAGE);
      const kv = Number.isFinite(kvRaw) && kvRaw > 0 && kvRaw < 1500 ? kvRaw : null;
      if (kv === null) unknownVoltage += 1;
      classCounts[voltageClass(kv)] = (classCounts[voltageClass(kv)] || 0) + 1;
      if (kv !== null && (highestKv === null || kv > highestKv)) {
        highestKv = kv;
        highestOwner = a.OWNER && a.OWNER !== 'NOT AVAILABLE' ? String(a.OWNER) : null;
      }
      const owner = a.OWNER && a.OWNER !== 'NOT AVAILABLE' ? String(a.OWNER).trim() : null;
      if (owner) owners[owner] = (owners[owner] || 0) + 1;
      if (/in service/i.test(String(a.STATUS || ''))) inService += 1;
    }
    const topOwners = Object.entries(owners)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, count]) => ({ name, count }));
    tx = {
      total,
      capped: total > feats.length,
      inService,
      unknownVoltage,
      highestKv,
      highestOwner,
      classes: classCounts,
      topOwners,
    };
  } catch (err: any) {
    txError = `Transmission lines lookup failed (${err?.message || err}).`;
    tx = null;
  }

  // 2) Wastewater treatment facilities within the outer ring (EPA ICIS-NPDES).
  let ww: { count: number | null } = { count: null };
  let wwError: string | null = null;
  try {
    const params = new URLSearchParams({
      ...pointGeom(location.lat, location.lon, outerMi),
      where: '1=1',
      returnCountOnly: 'true',
      f: 'json',
    });
    const data = await fetchJson<any>(`${WW_URL}?${params}`, { timeoutMs: 45000 });
    if (data?.error) throw new Error(data.error.message || 'EPA wastewater service error');
    ww = { count: typeof data?.count === 'number' ? data.count : null };
  } catch (err: any) {
    wwError = `Wastewater facility lookup failed (${err?.message || err}).`;
  }

  const facts = {
    utilities: {
      available: !!(tx || ww.count !== null),
      radiusMi: outerMi,
      transmission: tx,
      wastewater: ww,
      source: 'HIFLD U.S. Electric Power Transmission Lines (archive) · EPA FRS/ICIS-NPDES wastewater facilities',
      note:
        'Transmission line voltages come from HIFLD (kV; "unknown" where the source leaves voltage blank). Drinking-water and treatment-plant counts come from OpenStreetMap. Counts are facilities intersecting the outer ring.',
    },
  };

  if (!tx && ww.count === null) {
    const msg = [txError, wwError].filter(Boolean).join(' ');
    return { status: 'error', message: msg || 'Utility inventory unavailable.', gaps: [msg], urls };
  }

  // No map layer for this source (inventory only).
  const layers: Layer[] = [];
  const parts: string[] = [];
  if (tx) {
    parts.push(
      `${tx.total} transmission line segment(s) within ${outerMi} mi` +
        (tx.highestKv ? ` (highest ${tx.highestKv} kV${tx.highestOwner ? ` — ${tx.highestOwner}` : ''})` : '') +
        `, ${tx.classes.hvt + tx.classes.ehv} at ≥138 kV`,
    );
  }
  if (ww.count !== null) parts.push(`${ww.count} EPA wastewater treatment facility(ies)`);

  const gaps: string[] = [];
  if (txError) gaps.push(txError);
  if (wwError) gaps.push(wwError);

  return {
    status: tx && ww.count !== null ? 'ok' : 'partial',
    message: parts.join('; ') + '.',
    gaps,
    facts,
    urls,
    count: (tx?.total || 0) + (ww.count || 0),
  };
}
