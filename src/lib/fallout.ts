/**
 * Nuclear fallout exposure — qualitative, wind-based check.
 *
 * Not a plume model. The study's nearest nuclear power plant (OpenStreetMap,
 * within the regional nuclear radius) is compared with the prevailing wind
 * direction from the Open-Meteo 10-year archive: if the plant sits upwind of the
 * study centre on typical days, the site is downwind of the plant under the
 * prevailing wind; if the plant is downwind, the typical plume would be carried
 * away; otherwise it is crosswind. Distance bands follow the FEMA/NRC planning
 * zones (10-mile EPZ, 50-mile ingestion pathway, 100-mile regional).
 */
import { round } from './util';

export interface FalloutCheck {
  available: boolean;
  plant: { name: string; distanceMi: number; bearingDeg: number; direction: string } | null;
  wind: { prevailingFromDeg: number; prevailingFromLabel: string; winterFromLabel: string | null; summerFromLabel: string | null } | null;
  zone: string | null;
  relation: 'site-downwind-of-plant' | 'plant-downwind-of-site' | 'crosswind' | null;
  relationText: string;
  risk: string | null;
  guidance: string[];
  method: string;
}

const DIRS8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const dirLabel = (deg: number): string => DIRS8[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) - Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function angleDiff(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
}

export function deriveFallout(facts: Record<string, any>, location: { lat: number; lon: number }): FalloutCheck {
  const plantRaw = facts.osm?.nuclearNearest;
  const windRaw = facts.climate?.wind;
  const guidance = [
    'Inside the 10-mile emergency planning zone (EPZ): know the siren/alert system and where the state pre-distributes potassium iodide (KI) — take KI only on official instruction.',
    'Fallout from any distance: get inside, stay inside, stay tuned — close windows and doors, turn off fans or AC that draw outside air, move to a basement or an interior room, and keep a battery radio.',
    'Shelter for at least 24–48 hours before moving unless officials direct otherwise — leaving through a plume is worse than sheltering.',
    'A wind-direction check is not a plume model: dose depends on release size, weather, terrain and distance downwind. FEMA/NRC plume modelling is not part of this study.',
  ];
  const method =
    'Qualitative check: nearest nuclear plant (OpenStreetMap) bearing from the study centre vs prevailing wind direction (Open-Meteo 10-year archive circular mean, direction the wind blows FROM). Distance bands: 10 mi EPZ, 50 mi ingestion pathway, 100 mi regional. Not a dose or plume model.';

  if (!facts.osm?.counts) {
    return {
      available: false,
      plant: null,
      wind: null,
      zone: null,
      relation: null,
      relationText: 'OpenStreetMap facility scan unavailable — nuclear plant proximity was not assessed (retry the OpenStreetMap source).',
      risk: null,
      guidance,
      method,
    };
  }

  if (!plantRaw) {
    return {
      available: false,
      plant: null,
      wind: null,
      zone: null,
      relation: null,
      relationText: 'No nuclear power plant was found in OpenStreetMap within the regional nuclear radius (80–160 mi, depending on the study ring).',
      risk: null,
      guidance,
      method,
    };
  }

  const lat0 = location.lat;
  const lon0 = location.lon;

  const plant = {
    name: String(plantRaw.name || 'Nuclear power plant'),
    distanceMi: Number(plantRaw.distanceMi),
    bearingDeg: typeof plantRaw.lat === 'number' && typeof plantRaw.lon === 'number' ? Math.round(bearingDeg(lat0, lon0, plantRaw.lat, plantRaw.lon)) % 360 : NaN,
    direction: '',
  };
  if (Number.isFinite(plant.bearingDeg)) plant.direction = dirLabel(plant.bearingDeg);

  const wind = windRaw
    ? {
        prevailingFromDeg: Number(windRaw.prevailingFromDeg),
        prevailingFromLabel: String(windRaw.prevailingFromLabel || dirLabel(Number(windRaw.prevailingFromDeg))),
        winterFromLabel: windRaw.winterFromLabel ? String(windRaw.winterFromLabel) : null,
        summerFromLabel: windRaw.summerFromLabel ? String(windRaw.summerFromLabel) : null,
      }
    : null;

  const d = plant.distanceMi;
  const zone =
    d < 10
      ? 'within 10 mi — inside the 10-mile emergency planning zone (EPZ)'
      : d <= 50
        ? '10–50 mi — inside the 50-mile ingestion-pathway planning zone'
        : d <= 100
          ? '50–100 mi — regional'
          : 'beyond 100 mi — regional only';

  if (!wind || !Number.isFinite(plant.bearingDeg)) {
    return {
      available: true,
      plant: { ...plant, bearingDeg: Number.isFinite(plant.bearingDeg) ? plant.bearingDeg : null as any, direction: plant.direction || 'n/a' },
      wind,
      zone,
      relation: null,
      relationText: `Nearest plant: ${plant.name}, ${round(d, 1)} mi away${plant.direction ? ` to the ${plant.direction}` : ''}. ${zone}. Wind direction was not available, so upwind/downwind was not assessed.`,
      risk: null,
      guidance,
      method,
    };
  }

  const toDeg = (wind.prevailingFromDeg + 180) % 360; // direction the wind carries a plume TO
  const b = plant.bearingDeg;
  let relation: FalloutCheck['relation'];
  if (angleDiff(b, wind.prevailingFromDeg) <= 45) relation = 'site-downwind-of-plant';
  else if (angleDiff(b, toDeg) <= 45) relation = 'plant-downwind-of-site';
  else relation = 'crosswind';

  let relationText: string;
  let risk: string;
  if (relation === 'site-downwind-of-plant') {
    risk = 'Elevated (wind geometry only)';
    relationText = `Nearest plant: ${plant.name}, ${round(d, 1)} mi to the ${plant.direction} (${plant.bearingDeg}°). The plant lies upwind of the site under the prevailing ${wind.prevailingFromLabel} wind (wind blows from ${wind.prevailingFromLabel} toward ${dirLabel(toDeg)}), so on typical days the site is downwind of the plant. ${zone[0].toUpperCase()}${zone.slice(1)}.`;
  } else if (relation === 'plant-downwind-of-site') {
    risk = 'Lower (wind geometry only)';
    relationText = `Nearest plant: ${plant.name}, ${round(d, 1)} mi to the ${plant.direction} (${plant.bearingDeg}°). The plant lies downwind of the site under the prevailing ${wind.prevailingFromLabel} wind, so a typical plume would be carried away from the site. ${zone[0].toUpperCase()}${zone.slice(1)}.`;
  } else {
    risk = 'Crosswind (wind geometry only)';
    relationText = `Nearest plant: ${plant.name}, ${round(d, 1)} mi to the ${plant.direction} (${plant.bearingDeg}°). The plant is crosswind of the site under the prevailing ${wind.prevailingFromLabel} wind (wind blows from ${wind.prevailingFromLabel} toward ${dirLabel(toDeg)}). ${zone[0].toUpperCase()}${zone.slice(1)}.`;
  }
  if (wind.winterFromLabel || wind.summerFromLabel) {
    relationText += ` Seasonal normals: winter wind from ${wind.winterFromLabel ?? '—'}, summer from ${wind.summerFromLabel ?? '—'} — the relation can flip by season.`;
  }

  return {
    available: true,
    plant: { ...plant, bearingDeg: b },
    wind,
    zone,
    relation,
    relationText,
    risk,
    guidance,
    method,
  };
}
