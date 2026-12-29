import type { GeocodeInput, Layer, SourceDef, SourceResult, SourceStatus, Study, StudyContext, StudyLocation } from '../types';
import { COMPONENTS } from './components';
import { geocode, lookupCountyFips } from './geocode';
import { buildMatrix } from './scoring';
import { makeId, nowIso } from './util';
import { runFema } from './sources/fema';
import { runFires } from './sources/fires';
import { runFlood } from './sources/flood';
import { runOverpass } from './sources/overpass';
import { runPopulation } from './sources/population';
import { runSeismic } from './sources/seismic';
import { runTerrain } from './sources/terrain';
import { runWeather } from './sources/weather';
import { runNri } from './sources/nri';
import { runEpa } from './sources/epa';
import { runDams } from './sources/dams';
import { runSolar } from './sources/solar';
import { runEnvHealth } from './sources/envhealth';
import { runAssets } from './sources/assets';
import { runPressure } from './sources/pressure';
import { runTactical } from './sources/tactical';
import { assessTactical } from './tactical';
import { deriveSustainment } from './sustainment';
import { computeResilience } from './resilience';

export const DISCLAIMER =
  'Generated automatically from free public datasets (OpenStreetMap, US Census/Census Reporter, FEMA, USGS, NWS, Open-Meteo, NIFC, NASA POWER, EPA FRS (TRI/RMP), USACE NID, EPA radon zones, CDC, Wikidata, Hearham, HIFLD). Data may be incomplete, generalized, or out of date. This is a starting point for personal or community planning — not a substitute for a site-specific hazard assessment, professional engineering, or official emergency-management guidance. Verify critical items locally.';

const SOURCE_DEFS: SourceDef[] = [
  { id: 'overpass', label: 'Facilities, utilities & emergency services (OpenStreetMap)', component: 'resources', run: runOverpass },
  { id: 'population', label: 'Population & housing (US Census / ACS)', component: 'population', run: runPopulation },
  { id: 'flood', label: 'Flood hazard zones (FEMA NFHL)', component: 'hazards', run: runFlood },
  { id: 'seismic', label: 'Seismic hazard & earthquake history (USGS)', component: 'hazards', run: runSeismic },
  { id: 'terrain', label: 'Elevation & relief (USGS 3DEP)', component: 'terrain', run: runTerrain },
  { id: 'weather', label: 'Weather alerts & 10-year climate (NWS / Open-Meteo)', component: 'hazards', run: runWeather },
  { id: 'fema', label: 'Disaster declaration history (OpenFEMA)', component: 'governance', run: runFema },
  { id: 'fires', label: 'Active wildfires (NIFC WFIGS)', component: 'hazards', run: runFires },
  { id: 'nri', label: 'FEMA National Risk Index (NRI)', component: 'hazards', run: runNri },
  { id: 'epa', label: 'Chemical & industrial facilities (EPA ECHO)', component: 'hazards', run: runEpa },
  { id: 'dams', label: 'Dam hazard inventory (USACE NID)', component: 'hazards', run: runDams },
  { id: 'solar', label: 'Solar potential & growing climate (NASA POWER)', component: 'resources', run: runSolar },
  { id: 'envhealth', label: 'Air quality, radon & tick-borne risk (Open-Meteo / EPA / CDC)', component: 'hazards', run: runEnvHealth },
  { id: 'assets', label: 'HAM repeaters & military installations (Hearham / HIFLD)', component: 'governance', run: runAssets },
  { id: 'pressure', label: 'Population pressure model (Wikidata)', component: 'population', run: runPressure },
  { id: 'tactical', label: 'Tactical terrain: approach routes, bridges & rivers (OpenStreetMap)', component: 'terrain', run: runTactical },
];

export interface RunStudyOptions {
  name: string;
  geocodeInput: GeocodeInput;
  ringsMi: number[];
  onProgress?: (statuses: SourceStatus[], phase: 'geocode' | 'sources' | 'scoring' | 'done') => void;
}

function initialStatuses(): SourceStatus[] {
  return [
    { id: 'geocode', label: 'Resolve location (address / coordinates)', component: 'overview', status: 'pending' },
    ...SOURCE_DEFS.map<SourceStatus>((d) => ({ id: d.id, label: d.label, component: d.component, status: 'pending' })),
  ];
}

export async function runStudy(opts: RunStudyOptions): Promise<Study> {
  const ringsMi = Array.from(new Set(opts.ringsMi.map(Number).filter((r) => r > 0))).sort((a, b) => a - b);
  if (!ringsMi.length) throw new Error('Select at least one ring radius.');
  const outerMi = Math.max(...ringsMi);
  const name = opts.name.trim() || 'Untitled Area Study';
  const statuses = initialStatuses();
  const emit = (phase: 'geocode' | 'sources' | 'scoring' | 'done') => opts.onProgress?.(statuses.map((s) => ({ ...s })), phase);

  const update = (id: string, patch: Partial<SourceStatus>) => {
    const i = statuses.findIndex((s) => s.id === id);
    if (i >= 0) statuses[i] = { ...statuses[i], ...patch };
  };

  // 1) Geocode
  emit('geocode');
  update('geocode', { status: 'running' });
  emit('geocode');
  const t0 = performance.now();
  let location: StudyLocation;
  try {
    location = await geocode(opts.geocodeInput);
    const isUS = location.countryCode === 'us';
    if (isUS) {
      const fips = await lookupCountyFips(location.lat, location.lon);
      if (fips) location.countyFips = fips;
    }
    const approxNote = location.approximate ? ` — approximate: ${location.geocodeNote || 'exact address not matched'}` : '';
    update('geocode', {
      status: location.approximate ? 'partial' : 'ok',
      message: `${location.displayName}${approxNote}${location.county ? ` — ${location.county}${location.stateCode ? `, ${location.stateCode}` : ''}` : ''} (${location.resolvedBy})`,
      durationMs: Math.round(performance.now() - t0),
      urls: ['https://geocoding.geo.census.gov', 'https://nominatim.openstreetmap.org', 'https://photon.komoot.io'],
    });
  } catch (err: any) {
    update('geocode', { status: 'error', message: err?.message || String(err), durationMs: Math.round(performance.now() - t0) });
    emit('geocode');
    throw new Error(err?.message || 'Location could not be resolved.');
  }
  emit('geocode');

  const ctx: StudyContext = {
    location,
    ringsMi,
    outerMi,
    isUS: location.countryCode === 'us',
  };

  // 2) Run all sources in parallel; each updates status as it finishes.
  update('geocode', { status: 'ok' });
  emit('sources');
  const results = await Promise.all(
    SOURCE_DEFS.map(async (def) => {
      update(def.id, { status: 'running' });
      emit('sources');
      const started = performance.now();
      try {
        const res = await def.run(ctx);
        update(def.id, {
          status: res.status,
          message: res.message,
          count: res.count,
          durationMs: Math.round(performance.now() - started),
          urls: res.urls,
        });
        emit('sources');
        return { def, res };
      } catch (err: any) {
        const msg = err?.message || String(err);
        update(def.id, { status: 'error', message: msg, durationMs: Math.round(performance.now() - started) });
        emit('sources');
        const failed: SourceResult = { status: 'error', message: msg, gaps: [`${def.label} failed: ${msg}`] };
        return { def, res: failed };
      }
    }),
  );

  // 3) Assemble
  emit('scoring');
  const layers: Layer[] = [];
  const facts: Record<string, any> = {};
  const gaps: string[] = [];
  for (const { res } of results) {
    if (res.layers?.length) layers.push(...res.layers);
    if (res.facts) Object.assign(facts, res.facts);
    if (res.gaps?.length) gaps.push(...res.gaps);
  }
  layers.sort((a, b) => COMPONENTS[a.component].order - COMPONENTS[b.component].order || a.label.localeCompare(b.label));

  // Propagate infrastructure scan availability for the matrix.
  facts.osm = facts.osm || undefined;
  if (location.approximate) {
    gaps.unshift(
      `Study center is approximate (${location.geocodeNote || 'exact address not matched'}). Distances and the map pin reflect that fallback — verify before relying on them.`,
    );
  }
  const uniqueGaps = Array.from(new Set(gaps));

  // Derived products: tactical terrain assessment, walkable-access / stock
  // estimates, and the composite preparedness score.
  assessTactical(facts);
  facts.sustainment = deriveSustainment(facts, layers);
  facts.resilience = computeResilience(facts);

  const matrix = buildMatrix({ location, ringsMi, facts });

  const study: Study = {
    schemaVersion: 1,
    id: makeId('study'),
    name,
    createdAt: nowIso(),
    location,
    ringsMi,
    outerMi,
    facts,
    layers,
    sources: statuses.map((s) => ({ ...s })),
    matrix,
    gaps: uniqueGaps,
    disclaimer: DISCLAIMER,
  };

  emit('done');
  return study;
}

export const SOURCE_META = SOURCE_DEFS.map(({ id, label, component }) => ({ id, label, component }));
