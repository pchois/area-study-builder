import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { distanceMiles, milesToMeters, round } from '../util';

/**
 * OSM Overpass — facilities, utilities and emergency services.
 * Free, no key. Public mirrors used with fallback; heavy multi-category query
 * runs once against the outer ring.
 */

const MIRRORS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

interface CatDef {
  key: string;
  label: string;
  component: Layer['component'];
  icon: string;
  cap: number;
}

const CATS: Record<string, CatDef> = {
  hospital: { key: 'hospital', label: 'Hospitals', component: 'resources', icon: 'placemark_circle', cap: 300 },
  clinic: { key: 'clinic', label: 'Clinics & doctors', component: 'resources', icon: 'placemark_circle', cap: 300 },
  pharmacy: { key: 'pharmacy', label: 'Pharmacies', component: 'resources', icon: 'placemark_circle', cap: 250 },
  police: { key: 'police', label: 'Police stations', component: 'governance', icon: 'ranger_station', cap: 200 },
  fire: { key: 'fire', label: 'Fire stations', component: 'governance', icon: 'danger', cap: 250 },
  ems: { key: 'ems', label: 'Ambulance / EMS stations', component: 'governance', icon: 'placemark_circle', cap: 150 },
  fuel: { key: 'fuel', label: 'Fuel stations', component: 'resources', icon: 'car', cap: 400 },
  supermarket: { key: 'supermarket', label: 'Supermarkets / grocery', component: 'resources', icon: 'placemark_square', cap: 300 },
  convenience: { key: 'convenience', label: 'Convenience stores', component: 'resources', icon: 'placemark_square', cap: 300 },
  hardware: { key: 'hardware', label: 'Hardware / DIY stores', component: 'resources', icon: 'placemark_square', cap: 150 },
  school: { key: 'school', label: 'Schools & colleges (potential shelters)', component: 'resources', icon: 'flag', cap: 250 },
  water: { key: 'water', label: 'Water works / treatment', component: 'infrastructure', icon: 'placemark_circle', cap: 150 },
  substation: { key: 'substation', label: 'Electrical substations', component: 'infrastructure', icon: 'danger', cap: 400 },
  powerplant: { key: 'powerplant', label: 'Power plants', component: 'infrastructure', icon: 'danger', cap: 150 },
  commtower: { key: 'commtower', label: 'Communications towers', component: 'infrastructure', icon: 'placemark_circle', cap: 300 },
  airport: { key: 'airport', label: 'Airports & airfields', component: 'infrastructure', icon: 'placemark_circle', cap: 100 },
  rail: { key: 'rail', label: 'Rail stations', component: 'infrastructure', icon: 'rail', cap: 150 },
  dam: { key: 'dam', label: 'Dams', component: 'hazards', icon: 'danger', cap: 150 },
  nuclear: { key: 'nuclear', label: 'Nuclear power plants (regional)', component: 'hazards', icon: 'danger', cap: 50 },
  farm: { key: 'farm', label: 'Farms & food production', component: 'resources', icon: 'placemark_square', cap: 200 },
  wastewater: { key: 'wastewater', label: 'Wastewater treatment plants', component: 'infrastructure', icon: 'placemark_circle', cap: 100 },
};

function classify(tags: Record<string, string>): string | null {
  const amenity = tags.amenity || '';
  if (amenity === 'hospital') return 'hospital';
  if (amenity === 'clinic' || amenity === 'doctors') return 'clinic';
  if (amenity === 'pharmacy' || tags.shop === 'chemist') return 'pharmacy';
  if (amenity === 'police') return 'police';
  if (amenity === 'fire_station') return 'fire';
  if (amenity === 'ambulance_station') return 'ems';
  if (amenity === 'fuel') return 'fuel';
  if (amenity === 'school' || amenity === 'college') return 'school';
  if (tags.shop === 'supermarket') return 'supermarket';
  if (tags.shop === 'convenience') return 'convenience';
  if (tags.shop === 'hardware' || tags.shop === 'doityourself') return 'hardware';
  if (tags.man_made === 'water_works') return 'water';
  if (tags.man_made === 'wastewater_plant') return 'wastewater';
  if (tags.landuse === 'farmyard' || tags.shop === 'farm') return 'farm';
  if (tags.power === 'substation') return 'substation';
  if (tags.power === 'plant') {
    if (tags['plant:source'] === 'nuclear') return 'nuclear';
    return 'powerplant';
  }
  if (tags.man_made === 'tower' && tags['tower:type'] === 'communication') return 'commtower';
  if (tags.waterway === 'dam') return 'dam';
  if (tags.aeroway === 'aerodrome') return 'airport';
  if (tags.railway === 'station') return 'rail';
  return null;
}

function propertySubset(tags: Record<string, string>): Record<string, any> {
  const addr = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ');
  const cityLine = [tags['addr:city'], tags['addr:state'], tags['addr:postcode']].filter(Boolean).join(', ');
  return {
    name: tags.name || tags.operator || undefined,
    address: [addr, cityLine].filter(Boolean).join(', ') || undefined,
    phone: tags.phone || tags['contact:phone'] || undefined,
    website: tags.website || tags['contact:website'] || undefined,
    operator: tags.operator || undefined,
    beds: tags.beds || undefined,
    emergency: tags.emergency || undefined,
    opening_hours: tags.opening_hours || undefined,
    voltage: tags.voltage || undefined,
  };
}

function buildQuery(outerMi: number, nuclearMi: number): string {
  const r = milesToMeters(outerMi);
  const rn = milesToMeters(nuclearMi);
  return `[out:json][timeout:70];
(
  nwr["amenity"~"^(hospital|clinic|doctors|pharmacy|police|fire_station|ambulance_station|fuel|school|college)$"](around:${r},__LAT__,__LON__);
  nwr["shop"~"^(supermarket|convenience|hardware|doityourself|chemist)$"](around:${r},__LAT__,__LON__);
  nwr["man_made"="water_works"](around:${r},__LAT__,__LON__);
  nwr["man_made"="wastewater_plant"](around:${r},__LAT__,__LON__);
  nwr["landuse"="farmyard"](around:${r},__LAT__,__LON__);
  nwr["shop"="farm"](around:${r},__LAT__,__LON__);
  nwr["power"~"^(substation|plant)$"](around:${r},__LAT__,__LON__);
  nwr["power"="plant"]["plant:source"="nuclear"](around:${rn},__LAT__,__LON__);
  nwr["man_made"="tower"]["tower:type"="communication"](around:${r},__LAT__,__LON__);
  nwr["waterway"="dam"](around:${r},__LAT__,__LON__);
  nwr["aeroway"="aerodrome"](around:${r},__LAT__,__LON__);
  nwr["railway"="station"](around:${r},__LAT__,__LON__);
);
out center tags;`;
}

async function fetchOverpass(query: string): Promise<any> {
  let lastErr: unknown = null;
  for (const url of MIRRORS) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 85000);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: `data=${encodeURIComponent(query)}`,
          signal: ctrl.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (!text.trim().startsWith('{')) throw new Error('Non-JSON response from Overpass mirror');
        const data = JSON.parse(text);
        if (data?.remark && /error|runtime/i.test(String(data.remark))) throw new Error(String(data.remark));
        return data;
      } finally {
        clearTimeout(timer);
      }
    } catch (err: any) {
      lastErr = err?.name === 'AbortError' ? new Error('Overpass mirror timed out') : err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('All Overpass mirrors failed');
}

export async function runOverpass(ctx: StudyContext): Promise<SourceResult> {
  const { location, outerMi } = ctx;
  const nuclearMi = Math.min(Math.max(outerMi * 2, 80), 160);
  const query = buildQuery(outerMi, nuclearMi).replace(/__LAT__/g, String(location.lat)).replace(/__LON__/g, String(location.lon));

  let data: any;
  try {
    data = await fetchOverpass(query);
  } catch (err: any) {
    return {
      status: 'error',
      message: `OpenStreetMap Overpass failed: ${err?.message || err}`,
      gaps: ['OpenStreetMap facilities and infrastructure layers were unavailable (Overpass mirrors failed or timed out).'],
      urls: MIRRORS,
    };
  }

  const elements: any[] = Array.isArray(data?.elements) ? data.elements : [];
  if (!elements.length) {
    return {
      status: 'ok',
      message: 'No matching OSM features found in the study area.',
      facts: { osm: { counts: {}, nearestMi: {}, total: 0 } },
      urls: [MIRRORS[0]],
    };
  }

  const grouped = new Map<string, { lat: number; lon: number; dist: number; tags: Record<string, string>; osmType: string; osmId: number }[]>();
  for (const el of elements) {
    const tags: Record<string, string> = el.tags || {};
    const cat = classify(tags);
    if (!cat) continue;
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const dist = distanceMiles(location.lat, location.lon, lat, lon);
    const arr = grouped.get(cat) || [];
    arr.push({ lat, lon, dist, tags, osmType: el.type, osmId: el.id });
    grouped.set(cat, arr);
  }

  const layers: Layer[] = [];
  const counts: Record<string, number> = {};
  const nearestMi: Record<string, number> = {};
  const nearestName: Record<string, string> = {};

  for (const cat of Object.keys(CATS)) {
    const def = CATS[cat];
    const items = grouped.get(cat) || [];
    counts[cat] = items.length;
    if (!items.length) continue;
    items.sort((a, b) => a.dist - b.dist);
    nearestMi[cat] = round(items[0].dist, 2);
    const nm = items[0].tags.name || items[0].tags.operator || items[0].tags.brand;
    if (nm) nearestName[cat] = String(nm);

    const shownItems = items.slice(0, def.cap);
    const features: LayerFeature[] = shownItems.map((it) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(it.lon, 6), round(it.lat, 6)] },
      properties: {
        category: cat,
        category_label: def.label,
        ...propertySubset(it.tags),
        distance_mi: round(it.dist, 2),
        osm: `${it.osmType}/${it.osmId}`,
      },
    }));

    layers.push({
      id: `osm-${cat}`,
      label: def.label,
      component: def.component,
      color: COMPONENTS[def.component].color,
      icon: def.icon,
      features,
      total: items.length,
      shown: features.length,
      geometryKind: 'point',
      description:
        cat === 'nuclear'
          ? `Nuclear power plants from OpenStreetMap within ${Math.round(nuclearMi)} miles.`
          : `OpenStreetMap ${def.label.toLowerCase()} within ${outerMi} miles, nearest ${def.cap} shown.`,
    });
  }

  // Walkable-distance bands (1 / 2 / 5 straight-line miles) used by the
  // sustainment facts and resilience score.
  const bandCounts: Record<string, Record<string, number>> = { '1': {}, '2': {}, '5': {} };
  for (const cat of Object.keys(CATS)) {
    bandCounts['1'][cat] = 0;
    bandCounts['2'][cat] = 0;
    bandCounts['5'][cat] = 0;
  }
  for (const [cat, items] of grouped) {
    for (const band of ['1', '2', '5'] as const) {
      const limit = Number(band);
      bandCounts[band][cat] = items.filter((it) => it.dist <= limit).length;
    }
  }

  // Airfield split: scheduled-service / regional aerodromes (IATA code or
  // aerodrome:type international/regional) vs smaller strips.
  const airportItems = (grouped.get('airport') || []).slice().sort((a, b) => a.dist - b.dist);
  const isCommercial = (it: { tags: Record<string, string> }) =>
    !!it.tags.iata || /international|regional/i.test(it.tags['aerodrome:type'] || '');
  const commercial = airportItems.filter(isCommercial);
  const smallStrips = airportItems.filter((it) => !isCommercial(it));
  const pickAirport = (it: { tags: Record<string, string>; dist: number } | undefined) =>
    it
      ? { name: it.tags.name || 'Unnamed airfield', distanceMi: round(it.dist, 1) }
      : null;
  const airports = {
    total: airportItems.length,
    commercialCount: commercial.length,
    smallCount: smallStrips.length,
    nearestCommercial: pickAirport(commercial[0]),
    nearestSmall: pickAirport(smallStrips[0]),
  };

  // Substation voltage-class breakdown from OSM `voltage` tags (kV). Tags may list
  // several voltages ("138000;230000"); the highest is used for the class bucket.
  const subKv = { ehv: 0, hvt: 0, sub: 0, dist: 0, unknown: 0, tagged: 0, highestKv: null as number | null, highestName: null as string | null };
  for (const it of grouped.get('substation') || []) {
    const raw = it.tags.voltage || '';
    const vals = raw
      .split(/[;,]/)
      .map((v) => parseFloat(v))
      .filter((v) => Number.isFinite(v) && v > 0);
    if (!vals.length) {
      subKv.unknown += 1;
      continue;
    }
    const maxV = Math.max(...vals);
    const kv = maxV >= 1000 ? maxV / 1000 : maxV;
    subKv.tagged += 1;
    if (subKv.highestKv === null || kv > subKv.highestKv) {
      subKv.highestKv = kv;
      subKv.highestName = it.tags.name ? String(it.tags.name) : null;
    }
    if (kv >= 345) subKv.ehv += 1;
    else if (kv >= 138) subKv.hvt += 1;
    else if (kv >= 69) subKv.sub += 1;
    else subKv.dist += 1;
  }

  // Nearest nuclear plant with coordinates (used by the fallout exposure check).
  const nucItems = [...(grouped.get('nuclear') || [])].sort((a, b) => a.dist - b.dist);
  const nuclearNearest = nucItems.length
    ? {
        name: nucItems[0].tags.name || nucItems[0].tags.operator || 'Nuclear power plant',
        lat: round(nucItems[0].lat, 5),
        lon: round(nucItems[0].lon, 5),
        distanceMi: round(nucItems[0].dist, 1),
      }
    : null;

  // Helpful derived counts used by the threat matrix.
  const facts = {
    osm: {
      counts,
      nearestMi,
      nearestName,
      airports,
      bandCounts,
      total: elements.length,
      nuclearRadiusMi: Math.round(nuclearMi),
      substationKv: subKv,
      nuclearNearest,
    },
  };
  const warnings: string[] = [];
  if (counts.hospital === 0 && outerMi >= 10) warnings.push('No hospitals were mapped in OSM within the outer ring — verify locally.');
  if (counts.police === 0 || counts.fire === 0) warnings.push('Some emergency-service categories had no OSM matches; OpenStreetMap coverage varies by area.');

  return {
    status: warnings.length ? 'partial' : 'ok',
    message: `${elements.length.toLocaleString()} OSM features across ${Object.values(counts).filter((n) => n > 0).length} categories.${warnings.length ? ' ' + warnings.join(' ') : ''}`,
    layers,
    facts,
    gaps: warnings,
    urls: [MIRRORS[0]],
    count: elements.length,
  };
}
