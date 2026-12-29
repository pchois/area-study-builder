import type { RouteDestination, Study } from '../../types';

/**
 * USGS US Topo 7.5-minute GeoPDF quads covering a route, via the public
 * TNM Access API (no key, CORS enabled, public domain). Each item links to a
 * georeferenced PDF (~30–60 MB) that opens offline in Avenza Maps or any PDF
 * reader; thumbnails come from prd-tnm.s3.amazonaws.com.
 */
export interface UsgsSheet {
  title: string;
  date: string;
  sizeMb: number;
  url: string;
  thumb?: string;
}

/** bbox = [minLon, minLat, maxLon, maxLat] of the destination's route geometry (incl. the origin). */
export function destinationBbox(study: Study, dest: RouteDestination): [number, number, number, number] | null {
  let minX = study.location.lon;
  let minY = study.location.lat;
  let maxX = study.location.lon;
  let maxY = study.location.lat;
  let any = false;
  for (const r of dest.results || []) {
    if (!r.ok) continue;
    for (const a of r.alternatives) {
      for (const [x, y] of a.geometry) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        any = true;
      }
    }
  }
  if (!any) {
    minX = Math.min(minX, dest.lon);
    maxX = Math.max(maxX, dest.lon);
    minY = Math.min(minY, dest.lat);
    maxY = Math.max(maxY, dest.lat);
  }
  const padX = Math.max(0.02, (maxX - minX) * 0.05);
  const padY = Math.max(0.02, (maxY - minY) * 0.05);
  return [minX - padX, minY - padY, maxX + padX, maxY + padY];
}

export async function usgsTopoSheets(bbox: [number, number, number, number]): Promise<UsgsSheet[]> {
  const [w, s, e, n] = bbox;
  const params = new URLSearchParams({
    datasets: 'US Topo Current',
    bbox: `${w.toFixed(4)},${s.toFixed(4)},${e.toFixed(4)},${n.toFixed(4)}`,
    max: '40',
  });
  const res = await fetch(`https://tnmaccess.nationalmap.gov/api/v1/products?${params.toString()}`);
  if (!res.ok) throw new Error(`USGS TNM API HTTP ${res.status}`);
  const data = await res.json();
  const items: any[] = Array.isArray(data?.items) ? data.items : [];
  const byTitle = new Map<string, UsgsSheet>();
  for (const it of items) {
    const url = String(it?.downloadURL || '');
    if (!url) continue;
    const title = String(it?.title || 'US Topo map');
    const sheet: UsgsSheet = {
      title,
      date: String(it?.publicationDate || '').slice(0, 10),
      sizeMb: Math.round((Number(it?.sizeInBytes || 0) / 1048576) * 10) / 10,
      url,
      thumb: it?.previewGraphicURL ? String(it.previewGraphicURL) : undefined,
    };
    const prev = byTitle.get(title);
    // Prefer the georeferenced PDF when a quad appears in several formats.
    if (!prev || url.toLowerCase().endsWith('.pdf')) byTitle.set(title, sheet);
  }
  return [...byTitle.values()].sort((a, b) => a.title.localeCompare(b.title));
}
