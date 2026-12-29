import type { RouteDestination, Study, TravelMode } from '../../types';
import { escapeXml, slugify, dateStamp } from '../util';
import { MODE_LABELS } from './engine';

/** KML line colours (aabbggrr) per travel mode. */
const MODE_KML_COLOR: Record<TravelMode, string> = {
  car: 'ff4f8ef7',
  motorcycle: 'ff2ec4f5',
  bicycle: 'ff5ed37a',
  foot: 'ff4fd1ff',
};

const MODE_HEX: Record<TravelMode, string> = {
  car: '#7db1ff',
  motorcycle: '#f5c42e',
  bicycle: '#7ad35e',
  foot: '#ffd14f',
};

/** KML document with every computed alternative as a LineString, one style per mode. */
export function buildRoutesKml(study: Study, dest: RouteDestination): string {
  const modes: TravelMode[] = ['car', 'motorcycle', 'bicycle', 'foot'];
  const styles: string[] = [];
  for (const m of modes) {
    styles.push(
      `    <Style id="mode-${m}"><LineStyle><color>${MODE_KML_COLOR[m]}</color><width>4</width></LineStyle></Style>`,
      `    <Style id="mode-${m}-case"><LineStyle><color>ff10141b</color><width>7</width></LineStyle></Style>`,
    );
  }

  const placemarks: string[] = [];
  for (const m of modes) {
    const res = (dest.results || []).find((r) => r.mode === m && r.ok);
    if (!res) continue;
    for (const alt of res.alternatives) {
      const coords = alt.geometry.map(([lon, lat]) => `${lon.toFixed(6)},${lat.toFixed(6)},0`).join(' ');
      const directTag = alt.engine === 'direct' ? ' (direct)' : '';
      const desc = [
        `Mode: ${MODE_LABELS[m]} — option ${alt.label}${directTag}`,
        alt.engine === 'direct' ? 'Cross-country line (no roads; bends around large water bodies) — compass bearings in the turn list; fences, cliffs and private land are not avoided.' : null,
        `Distance: ${alt.distanceMi} mi · ETA ${alt.durationMin} min · score ${alt.score}/100`,
        alt.elevationGainFt != null ? `Elevation gain ${alt.elevationGainFt} ft${alt.maxGradePct != null ? `, max grade ${alt.maxGradePct}%` : ''}${alt.terrainLabel ? ` (${alt.terrainLabel})` : ''}` : null,
        alt.highwaySharePct != null ? `Highway exposure: ${alt.highwaySharePct}%` : null,
        alt.hazards?.length ? `Hazards: ${alt.hazards.map((h) => h.label).join('; ')}` : null,
        'Planned route — not live traffic guidance.',
      ]
        .filter(Boolean)
        .join('\n');
      placemarks.push(
        `    <Placemark><name>${escapeXml(`${MODE_LABELS[m]} ${alt.label}${directTag} — ${alt.distanceMi} mi · ${alt.durationMin} min`)}</name><description>${escapeXml(desc)}</description><styleUrl>#mode-${m}-case</styleUrl><LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString></Placemark>`,
        `    <Placemark><name> </name><styleUrl>#mode-${m}</styleUrl><LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString></Placemark>`,
      );
    }
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(`${study.name} — routes to ${dest.label}`)}</name>
    <description>${escapeXml(`Evacuation routes to ${dest.label} from ${study.location.displayName || study.name}.`)}</description>
${styles.join('\n')}
    <Placemark><name>${escapeXml(`Start — ${study.name}`)}</name><Point><coordinates>${study.location.lon.toFixed(6)},${study.location.lat.toFixed(6)},0</coordinates></Point></Placemark>
    <Placemark><name>${escapeXml(`Destination — ${dest.label}`)}</name><Point><coordinates>${dest.lon.toFixed(6)},${dest.lat.toFixed(6)},0</coordinates></Point></Placemark>
${placemarks.join('\n')}
  </Document>
</kml>
`;
}

export function routesKmlFilename(study: Study, dest: RouteDestination): string {
  return `${slugify(study.name)}-route-${slugify(dest.label)}-${dateStamp()}.kml`;
}

export { MODE_HEX as ROUTE_MODE_HEX };
