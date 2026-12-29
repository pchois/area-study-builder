import JSZip from 'jszip';
import type { Layer, Study } from '../types';
import { COMPONENT_LIST, hexToKml } from './components';
import { cdata, dateStamp, escapeXml, round, slugify } from './util';
import { riskBand, riskScore } from './scoring';

/**
 * KML/KMZ builder.
 *
 * IMPORTANT: descriptions are deliberately PLAIN TEXT (no HTML tags, no CSS).
 * Google Earth Pro turns newlines in plain descriptions into line breaks, while
 * Google Earth (web) displays description markup literally in its side panel —
 * so embedding HTML here makes raw tags show up in the UI.
 */

const ICON_BASE = 'http://maps.google.com/mapfiles/kml/shapes/';
const ICON_FILES: Record<string, string> = {
  placemark_circle: 'placemark_circle.png',
  placemark_square: 'placemark_square.png',
  danger: 'danger.png',
  flag: 'flag.png',
  car: 'car.png',
  rail: 'rail.png',
  ranger_station: 'ranger_station.png',
  triangle: 'triangle.png',
  star: 'star.png',
  info: 'info-i_maps.png',
};

/** Layers that are computed for the report but intentionally left off the map. */
const EXCLUDED_LAYERS = new Set(['census-tracts']);

function iconHref(icon?: string): string {
  const f = ICON_FILES[icon || ''] || ICON_FILES.placemark_circle;
  return `${ICON_BASE}${f}`;
}

function tf(n: number, digits = 5): string {
  return Number(n).toFixed(digits);
}

function pointCoords(lon: number, lat: number): string {
  return `${tf(lon, 6)},${tf(lat, 6)},0`;
}

function ringCoords(ring: number[][]): string {
  return ring.map((c) => `${tf(c[0], 5)},${tf(c[1], 5)},0`).join(' ');
}

function polygonXml(geom: any): string {
  const polys: number[][][][] = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  if (!polys.length) return '';
  const parts = polys.map((rings) => {
    if (!rings.length) return '';
    const outer = `<outerBoundaryIs><LinearRing><coordinates>${ringCoords(rings[0])}</coordinates></LinearRing></outerBoundaryIs>`;
    const inners = rings
      .slice(1)
      .map((r) => `<innerBoundaryIs><LinearRing><coordinates>${ringCoords(r)}</coordinates></LinearRing></innerBoundaryIs>`)
      .join('');
    return `<Polygon>${outer}${inners}</Polygon>`;
  });
  return parts.length === 1 ? parts[0] : `<MultiGeometry>${parts.join('')}</MultiGeometry>`;
}

function lineXml(geom: any): string {
  const lines: number[][][] = geom.type === 'LineString' ? [geom.coordinates] : geom.type === 'MultiLineString' ? geom.coordinates : [];
  if (!lines.length) return '';
  if (geom.type === 'LineString') {
    return `<LineString><tessellate>1</tessellate><coordinates>${lineCoords(lines[0])}</coordinates></LineString>`;
  }
  return `<MultiGeometry>${lines.map((l) => `<LineString><tessellate>1</tessellate><coordinates>${lineCoords(l)}</coordinates></LineString>`).join('')}</MultiGeometry>`;
}

function lineCoords(line: number[][]): string {
  return line.map((c) => `${tf(c[0], 5)},${tf(c[1], 5)},0`).join(' ');
}

function ringLine(lon: number, lat: number, radiusMi: number): number[][] {
  const pts: number[][] = [];
  const steps = 96;
  const dLat = radiusMi / 69.0;
  const dLon = radiusMi / (69.0 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return pts;
}

// ───────────────────────── Plain-text descriptions ─────────────────────────

const PROP_LABELS: Record<string, string> = {
  category_label: 'Category',
  kind: 'Type',
  distance_mi: 'Distance (mi)',
  population: 'Population',
  median_household_income_usd: 'Median household income ($)',
  median_age: 'Median age',
  area_sq_mi: 'Area (sq mi)',
  density_per_sq_mi: 'Density (per sq mi)',
  owner_occupied_pct: 'Owner-occupied (%)',
  elevation_ft: 'Elevation (ft)',
  acres: 'Acres',
  percent_contained: 'Percent contained',
  discovered_utc: 'Discovered (UTC)',
  magnitude: 'Magnitude',
  depth_km: 'Depth (km)',
  time_utc: 'Time (UTC)',
  zone: 'Flood zone',
  subtype: 'Zone subtype',
  high_risk: 'High-risk zone (SFHA)',
  severity: 'Severity',
  urgency: 'Urgency',
  headline: 'Headline',
  ends: 'Ends',
  phone: 'Phone',
  website: 'Website',
  operator: 'Operator',
  address: 'Address',
  opening_hours: 'Hours',
  beds: 'Beds',
  emergency: 'Emergency',
  lat: 'Latitude',
  lon: 'Longitude',
  callsign: 'Callsign',
  frequency_mhz: 'Frequency (MHz)',
  offset_khz: 'Offset (kHz)',
  coverage_mi: 'Coverage radius (mi)',
  haat_ft: 'HAAT (ft)',
  ori: 'ORI (Open Repeater Initiative)',
  travel: 'Travel tone (141.3)',
  updated: 'Updated',
  source: 'Source',
  operational: 'Operational',
};

function propLabel(key: string): string {
  return PROP_LABELS[key] || key.replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

function fmtVal(v: any): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('en-US') : String(Math.round(v * 100) / 100);
  return String(v);
}

/** Plain-text placemark details: "Label: value" lines. */
function featureText(props: Record<string, any>, layerId?: string): string {
  const skip = new Set(['name', 'osm', 'geoid', 'kind', 'category', 'category_label']);
  const lines: string[] = [];
  if (props.category_label) lines.push(`Category: ${props.category_label}`);
  if (layerId === 'flood-sfha') lines.push('Type: Special Flood Hazard Area (SFHA)');
  for (const [k, v] of Object.entries(props)) {
    if (skip.has(k) || v === undefined || v === null || v === '') continue;
    lines.push(`${propLabel(k)}: ${fmtVal(v)}`);
  }
  return lines.join('\n');
}

/** Plain-text header + disclaimer used for the Document and the study-center placemark. */
function summaryText(study: Study): string {
  const loc = study.location;
  const lines: string[] = [
    `AREA STUDY: ${study.name}`,
    `Location: ${loc.displayName}`,
    `Coordinates: ${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}`,
    `Generated: ${new Date(study.createdAt).toUTCString()}`,
    `Study rings: ${study.ringsMi.map((r) => `${r} mi`).join(' / ')}`,
  ];
  if (loc.approximate) lines.push(`Note: approximate location — ${loc.geocodeNote || 'exact address not matched'}`);
  const res = study.facts?.resilience;
  if (res?.available) lines.push(`Preparedness score: ${res.overall}/100 (${res.band})`);
  const pressure = study.facts?.pressure;
  if (pressure?.available) {
    lines.push(
      `Population pressure: ${pressure.pressureIndex}/100 (${pressure.band})${pressure.highestSector ? `, main pressure from ${pressure.highestSector.sector}` : ''}`,
    );
  }
  const tac = study.facts?.tactical?.assessment;
  if (tac) lines.push(`Tactical terrain: ${tac.score}/100 (${tac.rating})`);
  const env = study.facts?.environment;
  if (env?.available) {
    const bits: string[] = [];
    if (env.air?.usAqi != null) bits.push(`AQI ${env.air.usAqi}${env.air.category ? ` (${env.air.category})` : ''}`);
    if (env.radon?.zone) bits.push(`radon Zone ${env.radon.zone}`);
    if (env.lyme) bits.push(`Lyme ${env.lyme.ratePer100k}/100k (${env.lyme.level})`);
    if (bits.length) lines.push(`Environment: ${bits.join('; ')}`);
  }
  lines.push('', study.disclaimer);
  return lines.join('\n');
}

function mapLayers(study: Study): Layer[] {
  return study.layers.filter((l) => !EXCLUDED_LAYERS.has(l.id));
}

// ───────────────────────── KML document ─────────────────────────

export function buildKml(study: Study): string {
  const loc = study.location;
  const center = [loc.lon, loc.lat];
  const layers = mapLayers(study);
  const summary = summaryText(study);
  const out: string[] = [];

  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<kml xmlns="http://www.opengis.net/kml/2.2">');
  out.push('<Document>');
  out.push(`<name>${escapeXml(study.name)} — Area Study</name>`);
  out.push(`<description>${cdata(summary)}</description>`);
  out.push('<open>1</open>');

  // Styles
  const styleDefs: string[] = [];
  for (const layer of layers) {
    const kmlColor = hexToKml(layer.color);
    const icon = layer.icon ? iconHref(layer.icon) : iconHref('placemark_circle');
    styleDefs.push(`<Style id="ly-${escapeXml(layer.id)}">
      <IconStyle><color>${kmlColor}</color><scale>0.9</scale><Icon><href>${icon}</href></Icon></IconStyle>
      <LabelStyle><scale>0.75</scale></LabelStyle>
      <LineStyle><color>${kmlColor}</color><width>2</width></LineStyle>
      <PolyStyle><color>${hexToKml(layer.color, '40')}</color><fill>1</fill><outline>1</outline></PolyStyle>
    </Style>`);
  }
  styleDefs.push(`<Style id="ring"><LineStyle><color>${hexToKml('#ff0000')}</color><width>4</width></LineStyle></Style>`);
  styleDefs.push(
    `<Style id="center"><IconStyle><color>ff00d0ff</color><scale>1.3</scale><Icon><href>${iconHref('star')}</href></Icon></IconStyle><LabelStyle><scale>1</scale></LabelStyle></Style>`,
  );
  out.push(styleDefs.join('\n'));

  // Overview: study center + rings (no extra summary/source placemarks on the map)
  out.push('<Folder><name>00 Overview</name><open>1</open>');
  out.push(
    `<Placemark><name>${escapeXml(study.name)} — Study Center</name><styleUrl>#center</styleUrl><description>${cdata(summary)}</description><Point><coordinates>${pointCoords(center[0], center[1])}</coordinates></Point></Placemark>`,
  );
  out.push('<Folder><name>Study rings</name><open>1</open>');
  for (const r of study.ringsMi) {
    const ring = ringLine(center[0], center[1], r);
    out.push(
      `<Placemark><name>${r}-mile ring</name><styleUrl>#ring</styleUrl><LineString><tessellate>1</tessellate><coordinates>${lineCoords(ring)}</coordinates></LineString></Placemark>`,
    );
  }
  out.push('</Folder>');
  out.push('</Folder>');

  // Component folders
  for (const comp of COMPONENT_LIST) {
    if (comp.id === 'overview') continue;
    const compLayers = layers.filter((l) => l.component === comp.id);
    if (!compLayers.length) continue;
    out.push(
      `<Folder><name>${escapeXml(comp.label)}</name><open>0</open><description>${cdata(`${comp.label} layers for the area study "${study.name}".`)}</description>`,
    );
    for (const layer of compLayers) {
      out.push(layerKml(layer));
    }
    out.push('</Folder>');
  }

  out.push('</Document>');
  out.push('</kml>');
  return out.join('\n');
}

function layerKml(layer: Layer): string {
  const countNote = layer.total > layer.shown ? `${layer.shown} of ${layer.total} shown` : `${layer.shown} feature${layer.shown === 1 ? '' : 's'}`;
  const desc = [layer.description || '', `${countNote}.`].filter(Boolean).join('\n');
  const parts: string[] = [];
  parts.push(`<Folder><name>${escapeXml(layer.label)} (${countNote})</name><open>0</open><description>${cdata(desc)}</description>`);
  for (const f of layer.features) {
    const g: any = f.geometry;
    if (!g) continue;
    const props = f.properties || {};
    let geoms = '';
    let name = String(props.name || props.kind || layer.label);
    if (g.type === 'Point' && Array.isArray(g.coordinates)) {
      geoms = `<Point><coordinates>${pointCoords(g.coordinates[0], g.coordinates[1])}</coordinates></Point>`;
    } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
      geoms = polygonXml(g);
      if (layer.id === 'flood-sfha') {
        name = `SFHA zone ${props.zone ?? '?'}${props.subtype ? ` — ${props.subtype}` : ''}`;
      } else if (!name || name === layer.label) {
        name = String(props.kind || layer.label);
      }
    } else if (g.type === 'LineString' || g.type === 'MultiLineString') {
      geoms = lineXml(g);
    } else {
      continue;
    }
    const text = featureText(props, layer.id);
    parts.push(
      `<Placemark><name>${escapeXml(name)}</name><styleUrl>#ly-${escapeXml(layer.id)}</styleUrl>${text ? `<description>${cdata(text)}</description>` : ''}${geoms}</Placemark>`,
    );
  }
  parts.push('</Folder>');
  return parts.join('\n');
}

export function studyFileBase(study: Study): string {
  return `${slugify(study.name)}-${dateStamp(new Date(study.createdAt || Date.now()))}`;
}

export async function buildKmzBlob(study: Study): Promise<Blob> {
  const kml = buildKml(study);
  const zip = new JSZip();
  zip.file('doc.kml', kml, { compression: 'DEFLATE', compressionOptions: { level: 6 } });
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.google-earth.kmz' });
  return blob;
}

export function buildMatrixCsv(study: Study): string {
  const cols = [
    'Study',
    'Generated (UTC)',
    'Threat',
    'Category',
    'Likelihood (1-5)',
    'Impact (1-5)',
    'Risk Score (LxI)',
    'Risk Band',
    'Exposure / Vulnerability',
    'Warning Time',
    'Key Indicators',
    'Mitigations',
    'Evidence',
    'Sources',
    'Confidence',
    'Notes',
  ];
  const esc = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines: string[] = [];
  lines.push(cols.map(esc).join(','));
  for (const r of study.matrix) {
    const score = riskScore(r);
    lines.push(
      [
        study.name,
        study.createdAt,
        r.threat,
        r.category,
        r.likelihood ?? '',
        r.impact,
        score ?? '',
        riskBand(score).label,
        r.exposure,
        r.warningTime,
        r.keyIndicators,
        r.mitigations,
        r.evidence,
        r.sources,
        r.confidence,
        r.notes,
      ]
        .map(esc)
        .join(','),
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

export const _kmlInternal = { round };
