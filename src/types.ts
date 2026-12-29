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
  matrix: ThreatRow[];
  gaps: string[];
  disclaimer: string;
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
