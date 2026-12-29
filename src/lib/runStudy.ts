import type { GeocodeInput, Layer, SourceDef, SourceMeta, SourceResult, SourceStatus, Study, StudyContext, StudyLocation } from '../types';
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
import { runGmrs } from './sources/gmrs';
import { runUtilities } from './sources/utilities';
import { deriveAnalyst } from './analyst';
import { runCountyContext } from './sources/countyContext';
import { runCountyCompare } from './sources/countyCompare';
import { deriveFallout } from './fallout';
import { deriveLegal } from './legal';
import { assessTactical } from './tactical';
import { deriveSustainment } from './sustainment';
import { computeResilience } from './resilience';
import { deriveVerdict } from './verdict';

export const DISCLAIMER =
  'Generated automatically from free public datasets (OpenStreetMap, US Census/Census Reporter, FEMA, USGS, NWS, Open-Meteo, NIFC, NASA POWER, EPA FRS (TRI/RMP), USACE NID, EPA radon zones, CDC, Wikidata, Hearham, myGMRS, HIFLD, EPA ICIS-NPDES). Data may be incomplete, generalized, or out of date. This is a starting point for personal or community planning — not a substitute for a site-specific hazard assessment, professional engineering, or official emergency-management guidance. Verify critical items locally.';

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
  { id: 'gmrs', label: 'GMRS repeaters (myGMRS public directory)', component: 'infrastructure', run: runGmrs },
  { id: 'utilities', label: 'Electric grid & water utilities (HIFLD transmission / EPA wastewater)', component: 'infrastructure', run: runUtilities },
  { id: 'countyContext', label: 'County context: elections, migration, crime & rural-urban code (bundled snapshots)', component: 'governance', run: runCountyContext },
  { id: 'countyCompare', label: 'County comparison: county vs nearby counties, state & US (Census Reporter ACS)', component: 'population', run: runCountyCompare },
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
  const sourceMeta: Record<string, SourceMeta> = {};
  for (const { def, res } of results) {
    if (res.layers?.length) layers.push(...res.layers);
    if (res.facts) Object.assign(facts, res.facts);
    if (res.gaps?.length) gaps.push(...res.gaps);
    sourceMeta[def.id] = {
      factsKeys: res.facts ? Object.keys(res.facts) : [],
      layerIds: (res.layers || []).map((l) => l.id),
      gaps: res.gaps || [],
    };
  }
  sortLayers(layers);

  if (location.approximate) {
    gaps.unshift(approxGap(location) as string);
  }
  const uniqueGaps = Array.from(new Set(gaps));

  // Derived products: tactical terrain assessment, walkable-access / stock
  // estimates, the composite preparedness score and the threat verdict.
  const matrix = finalizeDerived(facts, layers, location, ringsMi);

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
    sourceMeta,
    matrix,
    gaps: uniqueGaps,
    disclaimer: DISCLAIMER,
  };

  emit('done');
  return study;
}

// ───────────────────────── retry failed sources ─────────────────────────

/** Legacy saved studies predate sourceMeta; fall back to the facts keys each source writes. */
const DEFAULT_FACTS_KEYS: Record<string, string[]> = {
  overpass: ['osm'],
  population: ['population'],
  flood: ['flood'],
  seismic: ['seismic'],
  terrain: ['terrain'],
  weather: ['nws', 'alerts', 'climate'],
  fema: ['fema'],
  fires: ['fires'],
  nri: ['nri'],
  epa: ['epa'],
  dams: ['dams'],
  solar: ['solar'],
  envhealth: ['environment'],
  assets: ['assets'],
  pressure: ['pressure'],
  tactical: ['tactical'],
  gmrs: ['gmrs'],
  utilities: ['utilities'],
  countyContext: ['elections', 'migration', 'crime', 'ruca'],
  countyCompare: ['countyCompare'],
};

function approxGap(location: StudyLocation): string | null {
  return location.approximate
    ? `Study center is approximate (${location.geocodeNote || 'exact address not matched'}). Distances and the map pin reflect that fallback — verify before relying on them.`
    : null;
}

function sortLayers(layers: Layer[]): void {
  layers.sort((a, b) => COMPONENTS[a.component].order - COMPONENTS[b.component].order || a.label.localeCompare(b.label));
}

function finalizeDerived(facts: Record<string, any>, layers: Layer[], location: StudyLocation, ringsMi: number[]) {
  facts.osm = facts.osm || undefined;
  assessTactical(facts);
  facts.sustainment = deriveSustainment(facts, layers);
  facts.resilience = computeResilience(facts);
  facts.verdict = deriveVerdict(facts);
  facts.analyst = deriveAnalyst(facts);
  facts.fallout = deriveFallout(facts, location);
  facts.legal = deriveLegal(location, facts);
  return buildMatrix({ location, ringsMi, facts });
}

function rebuildGaps(location: StudyLocation, meta: Record<string, SourceMeta>): string[] {
  const gaps: string[] = [];
  const ag = approxGap(location);
  if (ag) gaps.push(ag);
  for (const def of SOURCE_DEFS) {
    const g = meta[def.id]?.gaps;
    if (g?.length) gaps.push(...g);
  }
  return Array.from(new Set(gaps));
}

/** Source ids that failed or came back partial and can be retried. */
export function failedSourceIds(study: Study): string[] {
  const known = new Set(SOURCE_DEFS.map((d) => d.id));
  return study.sources
    .filter((s) => (s.status === 'error' || s.status === 'partial') && known.has(s.id))
    .map((s) => s.id);
}

export interface RetrySourcesOptions {
  /** Specific source ids to retry; defaults to every failed/partial source. */
  ids?: string[];
  onProgress?: (statuses: SourceStatus[]) => void;
}

/**
 * Re-run only the failed (or listed) sources against the saved study and merge
 * their facts, layers and gaps back in, then recompute the derived products.
 * Legacy studies without sourceMeta are rebuilt with a full fresh run.
 */
export async function retrySources(study: Study, opts: RetrySourcesOptions = {}): Promise<Study> {
  const defs = new Map(SOURCE_DEFS.map((d) => [d.id, d] as const));
  const ids = (opts.ids?.length ? opts.ids : failedSourceIds(study)).filter((id) => defs.has(id));
  if (!ids.length) return study;

  if (!study.sourceMeta) {
    const fresh = await runStudy({
      name: study.name,
      geocodeInput: { mode: 'coords', lat: study.location.lat, lon: study.location.lon },
      ringsMi: study.ringsMi,
      onProgress: (st) => opts.onProgress?.(st),
    });
    return { ...fresh, id: study.id, createdAt: study.createdAt, name: study.name };
  }

  const ctx: StudyContext = {
    location: study.location,
    ringsMi: study.ringsMi,
    outerMi: study.outerMi,
    isUS: study.location.countryCode === 'us',
  };
  const statuses: SourceStatus[] = study.sources.map((s) => ({ ...s }));
  const setStatus = (id: string, patch: Partial<SourceStatus>) => {
    const i = statuses.findIndex((s) => s.id === id);
    if (i >= 0) statuses[i] = { ...statuses[i], ...patch };
  };
  const emit = () => opts.onProgress?.(statuses.map((s) => ({ ...s })));

  for (const id of ids) setStatus(id, { status: 'running', message: 'Retrying…', durationMs: undefined, count: undefined });
  emit();

  const settled = await Promise.all(
    ids.map(async (id) => {
      const def = defs.get(id)!;
      const started = performance.now();
      try {
        const res = await def.run(ctx);
        setStatus(id, {
          status: res.status,
          message: res.message,
          count: res.count,
          durationMs: Math.round(performance.now() - started),
          urls: res.urls,
        });
        emit();
        return { id, res };
      } catch (err: any) {
        const msg = err?.message || String(err);
        setStatus(id, { status: 'error', message: msg, durationMs: Math.round(performance.now() - started), urls: undefined });
        emit();
        const failed: SourceResult = { status: 'error', message: msg, gaps: [`${def.label} failed: ${msg}`] };
        return { id, res: failed };
      }
    }),
  );

  const facts: Record<string, any> = { ...study.facts };
  let layers: Layer[] = [...study.layers];
  const meta: Record<string, SourceMeta> = { ...study.sourceMeta };

  for (const { id, res } of settled) {
    const prev = meta[id] || { factsKeys: DEFAULT_FACTS_KEYS[id] || [], layerIds: [], gaps: [] };
    for (const k of prev.factsKeys) delete facts[k];
    if (prev.layerIds.length) {
      const drop = new Set(prev.layerIds);
      layers = layers.filter((l) => !drop.has(l.id));
    }
    if (res.facts) Object.assign(facts, res.facts);
    if (res.layers?.length) layers.push(...res.layers);
    meta[id] = {
      factsKeys: res.facts ? Object.keys(res.facts) : [],
      layerIds: (res.layers || []).map((l) => l.id),
      gaps: res.gaps || [],
    };
  }
  sortLayers(layers);

  const matrix = finalizeDerived(facts, layers, study.location, study.ringsMi);

  return {
    ...study,
    facts,
    layers,
    sources: statuses,
    sourceMeta: meta,
    matrix,
    gaps: rebuildGaps(study.location, meta),
  };
}

export const SOURCE_META = SOURCE_DEFS.map(({ id, label, component }) => ({ id, label, component }));
