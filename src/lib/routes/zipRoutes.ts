import JSZip from 'jszip';
import type { Study } from '../../types';
import { slugify, dateStamp } from '../util';
import { buildGpx } from './gpx';
import { buildRoutesKml } from './kmlRoutes';
import { buildRoutesPdf, routesPdfFilename } from './pdfRoutes';
import { buildTopoSheetPdf } from './topoSheet';
import { bestRouteOf } from './engine';

const README = `AREA STUDY BUILDER — EVACUATION ROUTES

Contents
  routes/<study>-route-<destination>.gpx   One GPX track per travel mode and option
                                           (road routes plus the cross-country "direct" option),
                                           with compass waypoints for the direct line.
  routes/<study>-route-<destination>.kml   Same routes for Google Earth / My Maps.
  routes/topo-*.pdf                        Topographic route sheet (OpenTopoMap contours + route,
                                           elevation profile, waypoint/turn table) for the best route.
  <study>-routes-<date>.pdf                Printable route cards with turn-by-turn directions.

Using the GPX on a phone (offline-capable)
  • OsmAnd (Android, free): open the .gpx file -> it appears under "My Places > Tracks";
    tap a track and choose Navigate to get turn-by-turn voice guidance offline (download the
    region map first: Menu > Download maps).
  • Organic Maps (iOS/Android, free): open the .gpx -> saved under Bookmarks; download the
    region for offline use.
  • Gaia GPS, Locus Map, Komoot, Garmin Connect / GPS units also import GPX 1.1 tracks.
  • Each track is named like "Car A — 14.7 mi · 24 min · score 78" so you can pick the
    alternative you want.

Using the KML
  • Google Earth (desktop/mobile) or Google My Maps (my.maps) -> Import / Add layer.

Printing
  • Open the PDF: one route card per destination with the options table, hazards and
    turn-by-turn directions for the best option of each travel mode.

Reminder
  Planned routes are estimates from OpenStreetMap data without live traffic, road closures
  or checkpoints. Check current conditions before you travel.
`;

export async function buildRoutesZip(study: Study): Promise<Blob> {
  const zip = new JSZip();
  const folder = zip.folder('routes')!;
  const stamp = dateStamp();
  for (const dest of study.routes?.destinations || []) {
    const hasRoutes = (dest.results || []).some((r) => r.ok);
    if (!hasRoutes) continue;
    const base = `${slugify(study.name)}-route-${slugify(dest.label)}-${stamp}`;
    folder.file(`${base}.gpx`, buildGpx(study, dest));
    folder.file(`${base}.kml`, buildRoutesKml(study, dest));
    const best = bestRouteOf(dest);
    if (best) {
      try {
        const topo = await buildTopoSheetPdf(study, dest, best.mode, best.alt);
        folder.file(`topo-${base}.pdf`, topo.output('blob'));
      } catch {
        /* topo tiles unavailable — the rest of the bundle still exports */
      }
    }
  }
  const pdf = buildRoutesPdf(study, study.routes?.destinations || []);
  zip.file(routesPdfFilename(study), pdf.output('blob'));
  zip.file('README.txt', README);
  return zip.generateAsync({ type: 'blob' });
}

export function routesZipFilename(study: Study): string {
  return `${slugify(study.name)}-routes-${dateStamp()}.zip`;
}
