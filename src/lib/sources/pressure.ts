import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { distanceMiles, fetchJson, round } from '../util';

/**
 * "Golden Horde" population-pressure model.
 *
 * Finds population centers around the study area (Wikidata Query Service —
 * free, no key, global) and applies a gravity model (population / distance^1.5)
 * to estimate the direction and scale of inbound population pressure if nearby
 * metros evacuate. This is a transparent heuristic, not a forecast.
 */
const WD_SPARQL_URL = 'https://query.wikidata.org/sparql';

const MIN_POP = 5000;
const GRAVITY_K = 8000;
const AVG_EVAC_SPEED_MPH = 30;
/** Transparent scenario assumption: share of a source metro's population that takes to the roads. */
const EVAC_SHARE = 0.2;

const SECTORS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function sectorFor(deg: number): (typeof SECTORS)[number] {
  return SECTORS[Math.round(deg / 45) % 8];
}

function pressureBand(index: number): string {
  if (index >= 70) return 'Severe';
  if (index >= 50) return 'High';
  if (index >= 30) return 'Moderate';
  return 'Low';
}

interface Center {
  name: string;
  pop: number;
  lat: number;
  lon: number;
  distanceMi: number;
  bearing: number;
  sector: (typeof SECTORS)[number];
  weight: number;
  sharePct: number;
  etaHours: number;
}

export async function runPressure(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi } = ctx;
  const urls = [WD_SPARQL_URL];
  const radiusMi = Math.min(Math.max(Math.round(outerMi * 4), 120), 250);

  const dLat = radiusMi / 69.0;
  const dLon = radiusMi / (69.0 * Math.max(0.2, Math.cos((location.lat * Math.PI) / 180)));
  const west = round(location.lon - dLon, 3);
  const east = round(location.lon + dLon, 3);
  const south = round(location.lat - dLat, 3);
  const north = round(location.lat + dLat, 3);

  const query = `SELECT ?item ?itemLabel ?pop ?coord WHERE {
  SERVICE wikibase:box {
    ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:cornerWest "Point(${west} ${south})"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerEast "Point(${east} ${north})"^^geo:wktLiteral .
  }
  VALUES ?type { wd:Q515 wd:Q3957 wd:Q1549591 wd:Q486972 }
  ?item wdt:P31/wdt:P279* ?type .
  ?item wdt:P1082 ?pop .
  FILTER(?pop >= ${MIN_POP})
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
}
ORDER BY DESC(?pop)
LIMIT 600`;

  let bindings: any[] = [];
  try {
    const params = new URLSearchParams({ query, format: 'json' });
    const data = await fetchJson<any>(`${WD_SPARQL_URL}?${params}`, {
      timeoutMs: 90000,
      headers: { Accept: 'application/sparql-results+json' },
    });
    bindings = data?.results?.bindings || [];
  } catch (err: any) {
    const msg = `Population center query (Wikidata) failed: ${err?.message || err}`;
    return {
      status: 'error',
      message: msg,
      gaps: [`Golden Horde population pressure model: ${msg}`],
      urls,
    };
  }

  if (!bindings.length) {
    return {
      status: 'partial',
      message: `No populated places with ${MIN_POP.toLocaleString()}+ residents found within ${radiusMi} mi (Wikidata).`,
      facts: {
        pressure: {
          available: false,
          radiusMi,
          centersCount: 0,
          pressureIndex: 0,
          band: 'Low',
          message: 'No population centers found in the query box.',
        },
      },
      urls,
    };
  }

  // Parse, dedupe and filter by true distance.
  const seen = new Set<string>();
  const raw: Center[] = [];
  for (const b of bindings) {
    const name = b?.itemLabel?.value ? String(b.itemLabel.value) : '';
    const coord = b?.coord?.value ? String(b.coord.value) : '';
    const pop = Number(b?.pop?.value);
    if (!name || !Number.isFinite(pop)) continue;
    const m = coord.match(/Point\(([-\d.]+)\s+([-\d.]+)\)/);
    if (!m) continue;
    const lon = Number(m[1]);
    const lat = Number(m[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const d = distanceMiles(location.lat, location.lon, lat, lon);
    if (d > radiusMi) continue;
    // Drop metro-area / urban-area aggregate items (they double-count their cities).
    if (/(metropolitan area|metro area|urban area|^greater\s)/i.test(name)) continue;
    const dedupeKey = `${name.toLowerCase()}|${pop}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const bearing = bearingDeg(location.lat, location.lon, lat, lon);
    raw.push({
      name,
      pop,
      lat,
      lon,
      distanceMi: round(d, 1),
      bearing: round(bearing, 0),
      sector: sectorFor(bearing),
      weight: 0,
      sharePct: 0,
      etaHours: 0,
    });
  }

  if (!raw.length) {
    return {
      status: 'partial',
      message: 'Population centers were returned but none fell inside the model radius.',
      facts: {
        pressure: { available: false, radiusMi, centersCount: 0, pressureIndex: 0, band: 'Low' },
      },
      urls,
    };
  }

  // Gravity weights: dense nearby metros dominate.
  let totalW = 0;
  for (const c of raw) {
    const dEff = Math.max(c.distanceMi, 5);
    c.weight = c.pop / Math.pow(dEff, 1.5);
    totalW += c.weight;
  }

  const centers: Center[] = raw
    .map((c) => ({
      ...c,
      sharePct: totalW > 0 ? round((c.weight / totalW) * 100, 1) : 0,
      etaHours: round(c.distanceMi / AVG_EVAC_SPEED_MPH, 1),
    }))
    .sort((a, b) => b.weight - a.weight);

  const pressureIndex = Math.round((100 * totalW) / (totalW + GRAVITY_K));
  const band = pressureBand(pressureIndex);

  const sectorStats = SECTORS.map((s) => {
    const inSector = centers.filter((c) => c.sector === s);
    const w = inSector.reduce((sum, c) => sum + c.weight, 0);
    const pop = inSector.reduce((sum, c) => sum + c.pop, 0);
    return {
      sector: s,
      centers: inSector.length,
      population: pop,
      sharePct: totalW > 0 ? round((w / totalW) * 100, 1) : 0,
    };
  });
  const populatedSectors = sectorStats.filter((s) => s.centers > 0);
  const highestSector = [...populatedSectors].sort((a, b) => b.sharePct - a.sharePct)[0] || null;
  const quietestApproach = [...populatedSectors].sort((a, b) => a.sharePct - b.sharePct)[0] || null;

  const nearest = [...centers].sort((a, b) => a.distanceMi - b.distanceMi)[0] || null;
  const nearestLarge =
    [...centers].filter((c) => c.pop >= 50000).sort((a, b) => a.distanceMi - b.distanceMi)[0] || null;
  const popWithin25 = centers.filter((c) => c.distanceMi <= 25).reduce((s, c) => s + c.pop, 0);
  const popWithin50 = centers.filter((c) => c.distanceMi <= 50).reduce((s, c) => s + c.pop, 0);
  const popWithin100 = centers.filter((c) => c.distanceMi <= 100).reduce((s, c) => s + c.pop, 0);
  // "One tank / two-hour drive" reach: centres within 60 straight-line miles (30 mph × 2 h).
  const popWithin2HourDrive = centers
    .filter((c) => c.etaHours <= 2)
    .reduce((s, c) => s + c.pop, 0);

  // Modelled exodus corridors: the top pressure sources, the direction flow would
  // arrive from, a scenario flow volume (population × EVAC_SHARE) and a tier.
  const corridors = centers.slice(0, 8).map((c) => {
    const estFlow = Math.round(c.pop * EVAC_SHARE);
    return {
      source: c.name,
      clusterPopulation: c.pop,
      distanceMi: c.distanceMi,
      bearingFromSite: c.sector,
      heading: sectorFor((c.bearing + 180) % 360),
      estFlow,
      tier: estFlow >= 120000 ? 'HIGH' : estFlow >= 40000 ? 'MODERATE' : 'LOW',
      pressureSharePct: c.sharePct,
      etaHours: c.etaHours,
    };
  });

  const pressureFacts = {
    available: true,
    radiusMi,
    centersCount: centers.length,
    totalPopulationInRadius: centers.reduce((s, c) => s + c.pop, 0),
    populationWithin25Mi: popWithin25,
    populationWithin50Mi: popWithin50,
    populationWithin100Mi: popWithin100,
    populationWithin2HourDrive: popWithin2HourDrive,
    populationWithinRadiusMi: centers.reduce((s, c) => s + c.pop, 0),
    corridors,
    pressureIndex,
    band,
    nearestCenter: nearest
      ? { name: nearest.name, population: nearest.pop, distanceMi: nearest.distanceMi, bearing: nearest.sector, etaHours: nearest.etaHours }
      : null,
    nearestMajor: nearestLarge
      ? { name: nearestLarge.name, population: nearestLarge.pop, distanceMi: nearestLarge.distanceMi, bearing: nearestLarge.sector, etaHours: nearestLarge.etaHours }
      : null,
    highestSector,
    quietestApproach,
    sectors: sectorStats,
    topCenters: centers.slice(0, 10).map((c) => ({
      name: c.name,
      population: c.pop,
      distanceMi: c.distanceMi,
      bearing: c.sector,
      etaHours: c.etaHours,
      pressureSharePct: c.sharePct,
    })),
    method:
      'Gravity model: weight = population / max(distance, 5 mi)^1.5. Index = 100 × W / (W + 8,000). Arrival time assumes 30 mph average evacuation speed; "within 2-hour drive" = centres within 60 straight-line miles. Corridor flow is a scenario estimate (population × 20% assumed to evacuate), not a forecast of actual movement.',
    source: 'Wikidata Query Service (populated places, population ≥ 5,000)',
  };

  // ── Layers ───────────────────────────────────────────────────────────────
  const centerFeatures: LayerFeature[] = centers.slice(0, 120).map((c) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [round(c.lon, 5), round(c.lat, 5)] },
    properties: {
      kind: 'Population center',
      name: `${c.name} (${c.pop.toLocaleString('en-US')})`,
      population: c.pop,
      distance_mi: c.distanceMi,
      bearing: c.sector,
      pressure_share_pct: c.sharePct,
      eta_hours: c.etaHours,
    },
  }));

  const corridorFeatures: LayerFeature[] = centers.slice(0, 8).map((c) => ({
    type: 'Feature',
    geometry: {
      type: 'LineString',
      coordinates: [
        [round(c.lon, 5), round(c.lat, 5)],
        [round(location.lon, 5), round(location.lat, 5)],
      ],
    },
    properties: {
      kind: 'Pressure corridor',
      name: `${c.name} → study area (${c.sharePct}% of pressure)`,
      population: c.pop,
      distance_mi: c.distanceMi,
      bearing: c.sector,
      eta_hours: c.etaHours,
    },
  }));

  const layers: Layer[] = [
    {
      id: 'population-centers',
      label: 'Population centers (Golden Horde)',
      component: 'population',
      color: COMPONENTS.population.color,
      icon: 'placemark_circle',
      features: centerFeatures,
      total: centers.length,
      shown: centerFeatures.length,
      geometryKind: 'point',
      description: `Populated places with ${MIN_POP.toLocaleString('en-US')}+ residents within ${radiusMi} mi (Wikidata); nearest 120 by pressure weight shown.`,
    },
  ];
  if (corridorFeatures.length) {
    layers.push({
      id: 'pressure-corridors',
      label: 'Population pressure corridors',
      component: 'population',
      color: '#8e44ad',
      icon: 'placemark_circle',
      features: corridorFeatures,
      total: corridorFeatures.length,
      shown: corridorFeatures.length,
      geometryKind: 'line',
      description: 'Straight-line corridors from the top pressure contributors to the study center (not road routes).',
    });
  }

  return {
    status: 'ok',
    message: `${centers.length} population centers within ${radiusMi} mi; pressure index ${pressureIndex}/100 (${band}); main pressure from ${highestSector?.sector || '—'}, quietest approach ${quietestApproach?.sector || '—'}${nearestLarge ? `; nearest major metro ${nearestLarge.name} at ${nearestLarge.distanceMi} mi (~${nearestLarge.etaHours} h at ${AVG_EVAC_SPEED_MPH} mph)` : ''}.`,
    layers,
    facts: { pressure: pressureFacts },
    urls,
    count: centers.length,
  };
}
