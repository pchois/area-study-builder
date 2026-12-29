import type { Feature, Geometry } from 'geojson';

export type ComponentId =
  | 'overview'
  | 'terrain'
  | 'hazards'
  | 'infrastructure'
  | 'population'
  | 'governance'
  | 'resources';

export type LayerFeature = Feature<Geometry, Record<string, any>>;

export interface Layer {
  id: string;
  label: string;
  component: ComponentId;
  color: string;
  icon?: string;
  features: LayerFeature[];
  /** total features returned by the source (before display cap) */
  total: number;
  /** number of features included in the layer (capped) */
  shown: number;
  description?: string;
  geometryKind?: 'point' | 'polygon' | 'line' | 'mixed';
  truncatedForStorage?: boolean;
}

export type SourceState = 'pending' | 'running' | 'ok' | 'partial' | 'error' | 'skipped';

export interface SourceStatus {
  id: string;
  label: string;
  component: ComponentId;
  status: SourceState;
  message?: string;
  count?: number;
  durationMs?: number;
  urls?: string[];
}

export type Confidence = 'High' | 'Medium' | 'Low' | 'None';

export interface ThreatRow {
  id: string;
  threat: string;
  category: string;
  likelihood: number | null;
  impact: number;
  exposure: string;
  warningTime: string;
  keyIndicators: string;
  mitigations: string;
  evidence: string;
  sources: string;
  confidence: Confidence;
  notes: string;
  /** original likelihood before user edits, used by "reset" */
  baseLikelihood: number | null;
  baseImpact: number;
  baseNotes: string;
  baseMitigations: string;
}

export interface AddressParts {
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip?: string;
}

export type GeocodeInput =
  | { mode: 'address'; parts: AddressParts }
  | { mode: 'coords'; lat: number; lon: number };

export interface StudyLocation {
  input: string;
  displayName: string;
  lat: number;
  lon: number;
  address: Record<string, string>;
  city?: string;
  county?: string;
  state?: string;
  stateCode?: string;
  postcode?: string;
  country?: string;
  countryCode?: string;
  countyFips?: string;
  resolvedBy: string;
  /** structured address as entered by the user (address mode only) */
  parts?: AddressParts;
  /** true when the exact address was not matched and a street/ZIP/city centroid was used */
  approximate?: boolean;
  geocodeNote?: string;
  /** normalized address string returned by the census geocoder, when used */
  matchedAddress?: string;
}

export interface Study {
  schemaVersion: 1;
  id: string;
  name: string;
  createdAt: string;
  location: StudyLocation;
  ringsMi: number[];
  outerMi: number;
  facts: Record<string, any>;
  layers: Layer[];
  sources: SourceStatus[];
  /** Per-source bookkeeping so a failed source can be retried without re-running everything. */
  sourceMeta?: Record<string, SourceMeta>;
  /** Travel / evacuation routes planned from the study centre (optional). */
  routes?: RoutesState;
  matrix: ThreatRow[];
  gaps: string[];
  disclaimer: string;
}

export type TravelMode = 'car' | 'motorcycle' | 'bicycle' | 'foot';

export interface RouteStep {
  instruction: string;
  distanceMi: number;
  durationMin: number;
}

export interface RouteHazard {
  type: string;
  label: string;
}

export interface RouteWaypoint {
  /** Distance from the origin along the route (miles). */
  distMi: number;
  bearingDeg: number;
  heading: string;
  lat: number;
  lon: number;
}

export interface RouteAlternative {
  id: string;
  /** Display label assigned after ranking: A, B, C… */
  label: string;
  engine: 'valhalla' | 'osrm' | 'direct';
  distanceMi: number;
  durationMin: number;
  /** [lon, lat] pairs */
  geometry: [number, number][];
  steps: RouteStep[];
  /** Compass waypoints (direct cross-country routes). */
  waypoints?: RouteWaypoint[];
  /** Note for cross-country routes, e.g. a water detour. */
  directNote?: string;
  hasHighway?: boolean | null;
  highwaySharePct?: number | null;
  elevationGainFt?: number | null;
  elevationLossFt?: number | null;
  maxGradePct?: number | null;
  terrainLabel?: string | null;
  /** Sampled elevation profile (ft) along the route, for sparklines/briefs. */
  elevationProfileFt?: number[] | null;
  hazards: RouteHazard[];
  hazardCount: number;
  score: number;
  scoreReasons: string[];
}

export interface RouteModeResult {
  mode: TravelMode;
  ok: boolean;
  error?: string;
  alternatives: RouteAlternative[];
}

export interface RouteDestination {
  id: string;
  label: string;
  address: string;
  lat: number;
  lon: number;
  results?: RouteModeResult[];
  computedAt?: string;
}

export interface RoutesOptions {
  modes: TravelMode[];
  avoidHighways: boolean;
  /** Maximum alternatives per mode (including the primary route). */
  alternatives: number;
  /** Also offer a straight-line cross-country (no roads) option for motorcycle, bicycle and foot. Default on. */
  offRoad?: boolean;
}

export interface RoutesState {
  options: RoutesOptions;
  destinations: RouteDestination[];
}

/** Route line drawn on the study map preview. */
export interface RouteOverlay {
  id: string;
  color: string;
  label: string;
  coords: [number, number][];
}

export interface SourceMeta {
  /** fact keys this source wrote into study.facts */
  factsKeys: string[];
  /** layer ids this source emitted */
  layerIds: string[];
  /** data gaps contributed by this source */
  gaps: string[];
}

export interface SourceResult {
  status: 'ok' | 'partial' | 'error' | 'skipped';
  message?: string;
  layers?: Layer[];
  facts?: Record<string, any>;
  gaps?: string[];
  urls?: string[];
  count?: number;
}

export interface StudyContext {
  location: StudyLocation;
  ringsMi: number[];
  outerMi: number;
  isUS: boolean;
}

export interface SourceDef {
  id: string;
  label: string;
  component: ComponentId;
  run: (ctx: StudyContext) => Promise<SourceResult>;
}
