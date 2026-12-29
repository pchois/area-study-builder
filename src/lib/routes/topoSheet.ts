import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { RouteAlternative, RouteDestination, Study, TravelMode } from '../../types';
import { MODE_LABELS } from './engine';
import { ROUTE_MODE_HEX } from './kmlRoutes';
import { dateStamp, slugify } from '../util';

/**
 * Topographic route sheet: OpenTopoMap tiles (contours + hillshade, CC-BY-SA,
 * CORS-enabled) stitched into a printable PDF with the route overlay, scale
 * bar, elevation profile and compass-waypoint (or turn) table.
 */
const TILE = 256;
const TILES_PER_SHEET = 36;

type RGB = [number, number, number];
const M = 12;
const W = 215.9;
const H = 279.4;
const CW = W - 2 * M;
const INK: RGB = [15, 27, 36];
const TEXT: RGB = [31, 41, 51];
const MUTED: RGB = [98, 110, 122];
const RULE: RGB = [213, 221, 228];
const WHITE: RGB = [255, 255, 255];
const ACCENT: RGB = [214, 112, 48];

const tileCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadTile(url: string): Promise<HTMLImageElement | null> {
  const cached = tileCache.get(url);
  if (cached) return cached;
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  tileCache.set(url, p);
  return p;
}

const lonToWorldX = (lon: number, z: number) => ((lon + 180) / 360) * TILE * 2 ** z;
const latToWorldY = (lat: number, z: number) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z;
};

interface TilePlan {
  z: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  cols: number;
  rows: number;
}

function planAt(z: number, bbox: [number, number, number, number]): TilePlan {
  const xMin = Math.floor(lonToWorldX(bbox[0], z) / TILE);
  const xMax = Math.floor(lonToWorldX(bbox[2], z) / TILE);
  const yMin = Math.floor(latToWorldY(bbox[3], z) / TILE);
  const yMax = Math.floor(latToWorldY(bbox[1], z) / TILE);
  return { z, xMin, xMax, yMin, yMax, cols: xMax - xMin + 1, rows: yMax - yMin + 1 };
}

function planTiles(bbox: [number, number, number, number]): TilePlan {
  // Highest zoom whose tile grid still fits on one sheet.
  let best = planAt(8, bbox);
  for (let z = 9; z <= 15; z++) {
    const plan = planAt(z, bbox);
    if (plan.cols * plan.rows <= TILES_PER_SHEET) best = plan;
    else break;
  }
  return best;
}

function bboxOfGeometry(geometry: [number, number][]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of geometry) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const padX = Math.max(0.008, (maxX - minX) * 0.06);
  const padY = Math.max(0.008, (maxY - minY) * 0.06);
  return [minX - padX, minY - padY, maxX + padX, maxY + padY];
}

interface TopoImage {
  dataUrl: string;
  z: number;
  width: number;
  height: number;
  centerLat: number;
}

async function renderTopoImage(bbox: [number, number, number, number], alt: RouteAlternative, color: string): Promise<TopoImage> {
  const plan = planTiles(bbox);
  const canvas = document.createElement('canvas');
  canvas.width = plan.cols * TILE;
  canvas.height = plan.rows * TILE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not available');
  ctx.fillStyle = '#eceee2';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const jobs: Promise<void>[] = [];
  for (let x = plan.xMin; x <= plan.xMax; x++) {
    for (let y = plan.yMin; y <= plan.yMax; y++) {
      const url = `https://a.tile.opentopomap.org/${plan.z}/${x}/${y}.png`;
      jobs.push(
        loadTile(url).then((img) => {
          if (img) ctx.drawImage(img, (x - plan.xMin) * TILE, (y - plan.yMin) * TILE, TILE, TILE);
        }),
      );
    }
  }
  await Promise.all(jobs);

  const toPx = (c: [number, number]): [number, number] => [
    lonToWorldX(c[0], plan.z) - plan.xMin * TILE,
    latToWorldY(c[1], plan.z) - plan.yMin * TILE,
  ];

  // Route line: dark casing + mode colour, sized relative to the canvas so it stays
  // legible when the image is scaled onto the page.
  const pts = alt.geometry.map(toPx);
  const lw = Math.max(6, canvas.width * 0.0075);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const stroke = () => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  };
  ctx.strokeStyle = '#0b0f14';
  ctx.lineWidth = lw * 1.7;
  stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  stroke();

  // Waypoint dots (direct routes) + start/end markers.
  if (alt.waypoints?.length) {
    const r = Math.max(4, canvas.width * 0.0022);
    for (const wp of alt.waypoints) {
      const [x, y] = toPx([wp.lon, wp.lat]);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = Math.max(2, r * 0.4);
      ctx.strokeStyle = '#0b0f14';
      ctx.stroke();
    }
  }
  if (pts.length) {
    const rr = Math.max(7, canvas.width * 0.0042);
    const drawEnd = (p: [number, number], fill: string) => {
      ctx.beginPath();
      ctx.arc(p[0], p[1], rr, 0, Math.PI * 2);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.lineWidth = Math.max(2.5, rr * 0.35);
      ctx.strokeStyle = '#0b0f14';
      ctx.stroke();
    };
    drawEnd(pts[0], '#5ed37a');
    drawEnd(pts[pts.length - 1], '#ff6b5e');
  }

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.86),
    z: plan.z,
    width: canvas.width,
    height: canvas.height,
    centerLat: (bbox[1] + bbox[3]) / 2,
  };
}

function drawElevationProfile(doc: jsPDF, profile: number[], x: number, y: number, w: number, h: number, gain: number | null, loss: number | null, maxGrade: number | null) {
  const min = Math.min(...profile);
  const max = Math.max(...profile);
  const span = Math.max(1, max - min);
  doc.setFillColor(243, 246, 249);
  doc.rect(x, y, w, h, 'F');
  doc.setDrawColor(...RULE);
  doc.setLineWidth(0.2);
  doc.rect(x, y, w, h, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(...INK);
  doc.text('Elevation profile', x + 2, y - 1.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...MUTED);
  const meta = [
    `${min}–${max} ft`,
    gain != null ? `+${gain} ft` : null,
    loss != null ? `-${loss} ft` : null,
    maxGrade != null ? `max grade ${maxGrade}%` : null,
  ]
    .filter(Boolean)
    .join('  ·  ');
  doc.text(meta, x + w, y - 1.5, { align: 'right' });

  doc.setDrawColor(...ACCENT);
  doc.setLineWidth(0.45);
  let px0 = x + 3;
  const py0 = y + 3 + (h - 6) * (1 - (profile[0] - min) / span);
  for (let i = 1; i < profile.length; i++) {
    const px = x + 3 + ((w - 6) * i) / Math.max(1, profile.length - 1);
    const py = y + 3 + (h - 6) * (1 - (profile[i] - min) / span);
    doc.line(px0, py0, px, py);
    px0 = px;
  }
}

export async function buildTopoSheetPdf(
  study: Study,
  dest: RouteDestination,
  mode: TravelMode,
  alt: RouteAlternative,
): Promise<jsPDF> {
  const doc = new jsPDF({ unit: 'mm', format: 'letter', compress: true });
  const bbox = bboxOfGeometry(alt.geometry);
  const img = await renderTopoImage(bbox, alt, ROUTE_MODE_HEX[mode]);

  let y = 15;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(...ACCENT);
  doc.text('TOPOGRAPHIC ROUTE SHEET', M, y);
  y += 6;
  doc.setFontSize(15);
  doc.setTextColor(...INK);
  doc.text(`Routes to ${dest.label}`, M, y);
  y += 5.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...MUTED);
  const directTag = alt.engine === 'direct' ? ' (direct, no roads)' : '';
  const sub = `${MODE_LABELS[mode]} — option ${alt.label}${directTag}  ·  ${alt.distanceMi} mi  ·  ${alt.durationMin} min  ·  score ${alt.score}/100  ·  from ${study.name}`;
  doc.text(sub, M, y);
  y += 4;
  if (alt.engine === 'direct') {
    doc.setFont('helvetica', 'italic');
    doc.setTextColor(...ACCENT);
    doc.text('Cross-country line (no roads; bends around large water bodies) — compass bearings in the waypoint table. Fences, cliffs and private land are not avoided.', M, y);
    y += 3.5;
  }

  // Map image fitted into the page width, max 122 mm tall (keeps the sheet to one page).
  let mapW = CW;
  let mapH = mapW * (img.height / img.width);
  if (mapH > 110) {
    mapH = 110;
    mapW = mapH * (img.width / img.height);
  }
  const mapX = M + (CW - mapW) / 2;
  doc.setDrawColor(...INK);
  doc.setLineWidth(0.4);
  doc.rect(mapX, y, mapW, mapH, 'S');
  doc.addImage(img.dataUrl, 'JPEG', mapX, y, mapW, mapH);

  // Scale bar (in PDF mm) + north arrow + attribution.
  const mpp = (156543.03392 * Math.cos((img.centerLat * Math.PI) / 180)) / 2 ** img.z; // metres / tile pixel
  const mmPerPx = mapW / img.width;
  const candidatesMi = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 200];
  let barMi = candidatesMi[0];
  for (const mi of candidatesMi) {
    const barMm = ((mi * 1609.344) / mpp) * mmPerPx;
    if (barMm <= 32 && barMm >= 9) barMi = mi;
  }
  const barWmm = Math.min(40, ((barMi * 1609.344) / mpp) * mmPerPx);
  const sbX = mapX + 4;
  const sbY = y + mapH - 4.5;
  doc.setFillColor(255, 255, 255);
  doc.rect(sbX - 2, sbY - 4.5, Math.max(barWmm + 14, 38), 7.5, 'F');
  doc.setDrawColor(...INK);
  doc.setLineWidth(0.5);
  doc.line(sbX, sbY, sbX + barWmm, sbY);
  doc.line(sbX, sbY - 1.2, sbX, sbY + 1.2);
  doc.line(sbX + barWmm, sbY - 1.2, sbX + barWmm, sbY + 1.2);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  doc.setTextColor(...INK);
  doc.text(barMi >= 1 ? `${barMi} mi` : `${barMi} mi`, sbX + barWmm + 2, sbY + 0.6);

  // North arrow (top-right of the map).
  const nx = mapX + mapW - 6;
  const ny = y + 4;
  doc.setFillColor(255, 255, 255);
  doc.rect(nx - 4, ny - 1, 8, 14, 'F');
  doc.setFillColor(...INK);
  doc.triangle(nx, ny, nx - 2.4, ny + 7, nx + 2.4, ny + 7, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  doc.text('N', nx, ny + 11.5, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.5);
  doc.setTextColor(...MUTED);
  doc.text('Map data © OpenStreetMap contributors, SRTM  |  cartography © OpenTopoMap (CC-BY-SA)  |  route planned by Area Study Builder', mapX, y + mapH + 2.6);
  y += mapH + 6;

  // Elevation profile
  if (alt.elevationProfileFt && alt.elevationProfileFt.length >= 2) {
    const ph = 18;
    drawElevationProfile(doc, alt.elevationProfileFt, M, y + 2, CW, ph, alt.elevationGainFt ?? null, alt.elevationLossFt ?? null, alt.maxGradePct ?? null);
    y += ph + 8;
  }

  // Waypoint / turn table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'normal');
  if (alt.engine === 'direct' && alt.waypoints?.length) {
    doc.setFont('helvetica', 'bold');
    doc.text('Compass waypoints (distance from origin, bearing to next waypoint)', M, y);
    y += 2;
    const rows = alt.waypoints.slice(0, 12).map((wp, i) => [
      String(i + 1),
      `${wp.distMi.toFixed(1)} mi`,
      `${String(wp.bearingDeg).padStart(3, '0')}° ${wp.heading}`,
      `${wp.lat.toFixed(4)}, ${wp.lon.toFixed(4)}`,
    ]);
    autoTable(doc, {
      head: [['#', 'At', 'Heading', 'Waypoint (lat, lon)']],
      body: rows,
      startY: y,
      margin: { left: M, right: M, top: 12, bottom: 14 },
      theme: 'striped',
      styles: { font: 'helvetica', fontSize: 7.2, cellPadding: 1.2, textColor: TEXT },
      headStyles: { fontStyle: 'bold', fontSize: 6.9, fillColor: INK, textColor: WHITE },
      columnStyles: { 0: { cellWidth: 9, halign: 'right' }, 1: { cellWidth: 20, halign: 'right' }, 2: { cellWidth: 32, fontStyle: 'bold' } },
    });
    y = (doc as any).lastAutoTable.finalY + 4;
    if (alt.waypoints.length > 12) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(6.5);
      doc.setTextColor(...MUTED);
      doc.text(`Showing 12 of ${alt.waypoints.length} waypoints — the GPX file and the in-app table contain all of them.`, M, y);
      y += 4;
    }
  } else if (alt.steps?.length) {
    doc.setFont('helvetica', 'bold');
    doc.text('Key directions', M, y);
    y += 2;
    const steps = alt.steps.slice(0, 12);
    autoTable(doc, {
      head: [['#', 'Instruction', 'Distance', 'Time']],
      body: steps.map((s, i) => [String(i + 1), s.instruction, s.distanceMi ? `${s.distanceMi} mi` : '—', s.durationMin ? `${s.durationMin} min` : '—']),
      startY: y,
      margin: { left: M, right: M, top: 12, bottom: 14 },
      theme: 'striped',
      styles: { font: 'helvetica', fontSize: 7.2, cellPadding: 1.2, overflow: 'linebreak', textColor: TEXT },
      headStyles: { fontStyle: 'bold', fontSize: 6.9, fillColor: INK, textColor: WHITE },
      columnStyles: { 0: { cellWidth: 8, halign: 'right' }, 2: { cellWidth: 18, halign: 'right' }, 3: { cellWidth: 18, halign: 'right' } },
    });
    y = (doc as any).lastAutoTable.finalY + 4;
    if (alt.steps.length > steps.length) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(6.5);
      doc.setTextColor(...MUTED);
      doc.text(`Showing ${steps.length} of ${alt.steps.length} steps — the full list is in the route card PDF and GPX.`, M, y);
      y += 4;
    }
  }

  if (alt.hazards?.length) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(...ACCENT);
    doc.text('Hazards along the route:', M, y);
    y += 4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(...TEXT);
    for (const h of alt.hazards.slice(0, 3)) {
      if (y > H - 22) break;
      doc.text(`• ${h.label}`, M + 1, y);
      y += 3.6;
    }
  }

  // Footer with page numbers.
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...RULE);
    doc.setLineWidth(0.2);
    doc.line(M, H - 12, W - M, H - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    doc.setTextColor(...MUTED);
    doc.text(`${study.name} — topo route sheet — not official navigation guidance; verify field conditions.`, M, H - 8.5);
    doc.text(`Page ${p} of ${pages}`, W - M, H - 8.5, { align: 'right' });
  }
  return doc;
}

export function topoSheetFilename(study: Study, dest: RouteDestination): string {
  return `${slugify(study.name)}-topo-${slugify(dest.label)}-${dateStamp()}.pdf`;
}
