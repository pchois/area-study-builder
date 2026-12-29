import type { RouteAlternative, RouteDestination, Study, TravelMode } from '../../types';
import { escapeXml, slugify, dateStamp } from '../util';
import { MODE_LABELS } from './engine';

/**
 * GPX 1.1 route file for a destination. One <trk> per mode/alternative,
 * named so phone apps (OsmAnd, Organic Maps, Gaia, Locus, Garmin) and
 * GPS units list them clearly. This is the primary "use it on a phone" format.
 */
export function buildGpx(study: Study, dest: RouteDestination): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    '<gpx version="1.1" creator="Area Study Builder" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
  );
  lines.push('  <metadata>');
  lines.push(`    <name>${escapeXml(`${study.name} — routes to ${dest.label}`)}</name>`);
  lines.push(
    `    <desc>${escapeXml(
      `Evacuation routes planned from ${study.location.displayName || study.name} to ${dest.label}. Planned ${dest.computedAt || new Date().toISOString()}. Not live traffic guidance — verify road conditions.`,
    )}</desc>`,
  );
  lines.push(`    <time>${new Date().toISOString()}</time>`);
  lines.push('  </metadata>');

  // Waypoints: start and destination
  lines.push(`  <wpt lat="${study.location.lat.toFixed(6)}" lon="${study.location.lon.toFixed(6)}">`);
  lines.push(`    <name>${escapeXml(`Start — ${study.name}`)}</name>`);
  lines.push('  </wpt>');
  lines.push(`  <wpt lat="${dest.lat.toFixed(6)}" lon="${dest.lon.toFixed(6)}">`);
  lines.push(`    <name>${escapeXml(`Destination — ${dest.label}`)}</name>`);
  lines.push('  </wpt>');

  const modes: TravelMode[] = ['car', 'motorcycle', 'bicycle', 'foot'];

  // Compass waypoints for cross-country (direct) alternatives (one set, shared by the modes).
  const seenWp = new Set<number>();
  for (const mode of modes) {
    const res = (dest.results || []).find((r) => r.mode === mode && r.ok);
    for (const alt of res?.alternatives || []) {
      if (alt.engine !== 'direct' || !alt.waypoints?.length) continue;
      for (const wp of alt.waypoints) {
        if (seenWp.has(wp.distMi)) continue;
        seenWp.add(wp.distMi);
        lines.push(`  <wpt lat="${wp.lat.toFixed(6)}" lon="${wp.lon.toFixed(6)}">`);
        lines.push(`    <name>${escapeXml(`WP ${wp.distMi.toFixed(1)} mi — ${String(wp.bearingDeg).padStart(3, '0')}° ${wp.heading}`)}</name>`);
        lines.push('  </wpt>');
      }
    }
  }

  for (const mode of modes) {
    const res = (dest.results || []).find((r) => r.mode === mode && r.ok);
    if (!res) continue;
    for (const alt of res.alternatives) {
      lines.push(renderTrack(alt, mode));
    }
  }

  lines.push('</gpx>');
  return lines.join('\n');
}

function renderTrack(alt: RouteAlternative, mode: TravelMode): string {
  const directTag = alt.engine === 'direct' ? ' (direct)' : '';
  const title = `${MODE_LABELS[mode]} ${alt.label}${directTag} — ${alt.distanceMi} mi · ${alt.durationMin} min · score ${alt.score}`;
  const notes: string[] = [];
  notes.push(`Travel mode: ${MODE_LABELS[mode]}`);
  if (alt.engine === 'direct') {
    notes.push('Cross-country line (no roads; bends around large water bodies) — compass bearings to the next waypoint every mile; fences, cliffs and private land are not avoided.');
  }
  notes.push(`Distance: ${alt.distanceMi} mi, estimated time ${alt.durationMin} min`);
  if (alt.elevationGainFt != null) notes.push(`Elevation gain ${alt.elevationGainFt} ft${alt.maxGradePct != null ? `, max grade ${alt.maxGradePct}%` : ''}`);
  if (alt.highwaySharePct != null) notes.push(`Highway exposure: ${alt.highwaySharePct}%`);
  if (alt.hazards?.length) notes.push(`Hazards: ${alt.hazards.map((h) => h.label).join('; ')}`);
  notes.push('Planned route — check current conditions before travelling.');

  const out: string[] = [];
  out.push('  <trk>');
  out.push(`    <name>${escapeXml(title)}</name>`);
  out.push(`    <desc>${escapeXml(notes.join('\n'))}</desc>`);
  out.push(`    <type>${escapeXml(mode)}</type>`);
  out.push('    <trkseg>');
  for (const [lon, lat] of alt.geometry) {
    out.push(`      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}" />`);
  }
  out.push('    </trkseg>');
  out.push('  </trk>');
  return out.join('\n');
}

export function gpxFilename(study: Study, dest: RouteDestination): string {
  return `${slugify(study.name)}-route-${slugify(dest.label)}-${dateStamp()}.gpx`;
}
