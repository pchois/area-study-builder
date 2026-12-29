import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { distanceMiles, fetchJson, pad2, round } from '../util';

/**
 * Seismic hazard:
 *  - USGS ASCE 7-22 design ground motions (free, no key)
 *  - USGS earthquake catalog (FDSN event service) within the study radius
 */
const DESIGN_URL = 'https://earthquake.usgs.gov/ws/building-codes/asce7-22/calculate';
const QUAKE_URL = 'https://earthquake.usgs.gov/fdsnws/event/1/query';

export async function runSeismic(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi, isUS } = ctx;
  const urls = [DESIGN_URL, QUAKE_URL];
  const gaps: string[] = [];
  const facts: Record<string, any> = {};
  const layers: Layer[] = [];
  let designOk = false;
  let quakeOk = false;

  // 1) Design ground motions (US building code maps).
  if (isUS) {
    try {
      const qs = new URLSearchParams({
        latitude: String(location.lat),
        longitude: String(location.lon),
        riskCategory: 'III',
        siteClass: 'D',
        title: 'Area Study',
      });
      const d = await fetchJson<any>(`${DESIGN_URL}?${qs}`, { timeoutMs: 30000 });
      const data = d?.response?.data;
      if (data) {
        designOk = true;
        facts.seismicDesign = {
          pgam: data.pgam ?? null,
          pga: data.pga ?? null,
          ss: data.ss ?? null,
          s1: data.s1 ?? null,
          sds: data.sds ?? null,
          sd1: data.sd1 ?? null,
          sdc: data.sdc ?? null,
          tl: data.tl ?? null,
          reference: 'ASCE 7-22, Risk Category III, Site Class D',
        };
      }
    } catch (err: any) {
      gaps.push(`USGS design ground-motion lookup failed (${err?.message || err}).`);
    }
  } else {
    gaps.push('USGS ASCE 7 design maps apply to the United States only; seismic hazard estimated from the earthquake catalog alone.');
  }

  // 2) Historical earthquakes (FDSN), last 50 years, M>=3 within outer radius.
  try {
    const end = new Date();
    const start = new Date(end.getTime());
    start.setFullYear(start.getFullYear() - 50);
    const fmt = (dt: Date) => `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    const qs = new URLSearchParams({
      format: 'geojson',
      latitude: String(location.lat),
      longitude: String(location.lon),
      maxradiuskm: String(round(outerMi * 1.609344, 1)),
      minmagnitude: '3.0',
      starttime: fmt(start),
      endtime: fmt(end),
      orderby: 'time',
      limit: '200',
    });
    const data = await fetchJson<any>(`${QUAKE_URL}?${qs}`, { timeoutMs: 30000 });
    const feats: any[] = Array.isArray(data?.features) ? data.features : [];
    quakeOk = true;

    const quakes = feats.map((f) => ({
      mag: f.properties?.mag ?? null,
      place: f.properties?.place ?? '',
      time: f.properties?.time ? new Date(f.properties.time).toISOString() : null,
      depthKm: Array.isArray(f.geometry?.coordinates) ? round(f.geometry.coordinates[2], 1) : null,
      lon: Array.isArray(f.geometry?.coordinates) ? f.geometry.coordinates[0] : null,
      lat: Array.isArray(f.geometry?.coordinates) ? f.geometry.coordinates[1] : null,
      url: f.properties?.url ?? undefined,
    }));
    const mags = quakes.map((q) => q.mag).filter((m): m is number => typeof m === 'number');
    const maxMag = mags.length ? Math.max(...mags) : null;
    const recent = quakes.slice(0, 10);

    facts.seismicHistory = {
      count: quakes.length,
      maxMagnitude: maxMag,
      windowYears: 50,
      minMagnitude: 3.0,
      radiusMi: outerMi,
      recent,
      cappedAt200: quakes.length >= 200,
    };

    const shown = quakes
      .filter((q) => q.lat !== null && q.lon !== null)
      .slice(0, 100)
      .map<LayerFeature>((q) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [round(q.lon, 4), round(q.lat, 4)] },
        properties: {
          kind: 'Earthquake',
          name: `M${q.mag} — ${q.place}`,
          magnitude: q.mag,
          depth_km: q.depthKm,
          time_utc: q.time,
          distance_mi: q.lat !== null && q.lon !== null ? round(distanceMiles(location.lat, location.lon, q.lat, q.lon), 1) : undefined,
        },
      }));
    if (shown.length) {
      layers.push({
        id: 'earthquakes',
        label: 'Earthquakes M≥3.0, last 50 years (USGS)',
        component: 'hazards',
        color: COMPONENTS.hazards.color,
        icon: 'danger',
        features: shown,
        total: quakes.length,
        shown: shown.length,
        geometryKind: 'point',
        description: `USGS earthquake catalog within ${outerMi} miles; most recent ${shown.length} of ${quakes.length} shown.`,
      });
    }
  } catch (err: any) {
    gaps.push(`USGS earthquake catalog lookup failed (${err?.message || err}).`);
  }

  facts.seismic = {
    design: facts.seismicDesign || null,
    history: facts.seismicHistory || null,
  };
  delete facts.seismicDesign;
  delete facts.seismicHistory;

  if (!designOk && !quakeOk) {
    return { status: 'error', message: 'USGS seismic services were unavailable.', gaps, urls };
  }
  if (!designOk || !quakeOk) {
    return {
      status: 'partial',
      message: [designOk ? 'Design ground motions retrieved' : null, quakeOk ? `${facts.seismic.history?.count ?? 0} M≥3 events in 50 yrs` : null]
        .filter(Boolean)
        .join('; ') + '.',
      layers,
      facts,
      gaps,
      urls,
      count: facts.seismic.history?.count,
    };
  }

  const d = facts.seismic.design;
  return {
    status: 'ok',
    message: `PGA ${d.pgam} g, S_S ${d.ss} g, S_1 ${d.s1} g (SDC ${d.sdc}); ${facts.seismic.history?.count ?? 0} M≥3 earthquakes within ${outerMi} mi since ${new Date().getFullYear() - 50}.`,
    layers,
    facts,
    gaps,
    urls,
    count: facts.seismic.history?.count,
  };
}
