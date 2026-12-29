import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { RouteDestination, Study, TravelMode } from '../../types';
import { MODE_LABELS } from './engine';

type RGB = [number, number, number];
const W = 215.9;
const H = 279.4;
const M = 14;
const CW = W - 2 * M;
const INK: RGB = [15, 27, 36];
const TEXT: RGB = [31, 41, 51];
const MUTED: RGB = [98, 110, 122];
const RULE: RGB = [213, 221, 228];
const WASH: RGB = [243, 246, 249];
const WHITE: RGB = [255, 255, 255];
const ACCENT: RGB = [214, 112, 48];

/** Printable route cards (one section per destination) as a jsPDF document. */
export function buildRoutesPdf(study: Study, destinations: RouteDestination[]): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'letter', compress: true });
  const list = destinations.filter((d) => (d.results || []).some((r) => r.ok));
  if (!list.length) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.text('No computed routes to export.', M, 30);
    return doc;
  }

  let first = true;
  for (const dest of list) {
    if (!first) doc.addPage();
    first = false;

    let y = 18;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...ACCENT);
    doc.text('EVACUATION ROUTE CARD', M, y);
    doc.setFontSize(16);
    doc.setTextColor(...INK);
    y += 8;
    doc.text(`Routes to ${dest.label}`, M, y);
    y += 6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...MUTED);
    const sub = [dest.address, `${dest.lat.toFixed(5)}, ${dest.lon.toFixed(5)}`, `From ${study.name} (${study.location.lat.toFixed(4)}, ${study.location.lon.toFixed(4)})`]
      .filter(Boolean)
      .join('  ·  ');
    y = wrapText(doc, sub, M, y, CW, 4) + 2;
    doc.setFontSize(7.5);
    doc.text(`Computed ${dest.computedAt ? new Date(dest.computedAt).toLocaleString() : new Date().toLocaleString()}  ·  ${study.ringsMi.map((r) => `${r} mi`).join(' / ')} study rings  ·  Avoid highways: ${study.routes?.options?.avoidHighways ? 'on' : 'off'}`, M, y);
    y += 5;

    const modes: TravelMode[] = ['car', 'motorcycle', 'bicycle', 'foot'];

    // ── Comparison table ──
    const rows: string[][] = [];
    for (const mode of modes) {
      const res = (dest.results || []).find((r) => r.mode === mode && r.ok);
      if (!res) continue;
      for (const a of res.alternatives) {
        rows.push([
          MODE_LABELS[mode],
          `${a.label}${a.engine === 'direct' ? ' · direct' : ''}`,
          `${a.distanceMi} mi`,
          `${a.durationMin} min`,
          a.elevationGainFt != null ? `${a.elevationGainFt} ft` : '—',
          a.maxGradePct != null ? `${a.maxGradePct}%` : '—',
          a.terrainLabel || '—',
          a.highwaySharePct != null ? `${a.highwaySharePct}%` : a.hasHighway === true ? 'yes' : a.hasHighway === false ? 'no' : '—',
          `${a.hazardCount}`,
          `${a.score}`,
        ]);
      }
    }
    if (rows.length) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(...INK);
      doc.text('Route options', M, y);
      y += 3;
      autoTable(doc, {
        head: [['Mode', 'Option', 'Distance', 'ETA', 'Elev gain', 'Max grade', 'Terrain', 'Highways', 'Hazards', 'Score']],
        body: rows,
        startY: y,
        margin: { left: M, right: M, top: 14, bottom: 16 },
        theme: 'grid',
        styles: { font: 'helvetica', fontSize: 7.3, cellPadding: 1.4, overflow: 'linebreak', textColor: TEXT, lineColor: RULE, lineWidth: 0.1 },
        headStyles: { fontStyle: 'bold', fontSize: 7, fillColor: INK, textColor: WHITE, lineColor: INK, lineWidth: 0.1, cellPadding: 1.6 },
        alternateRowStyles: { fillColor: WASH },
        columnStyles: { 0: { fontStyle: 'bold' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 8: { halign: 'right' }, 9: { halign: 'right', fontStyle: 'bold' } },
      });
      y = (doc as any).lastAutoTable.finalY + 6;
    }

    // ── Failed modes note ──
    for (const mode of modes) {
      const res = (dest.results || []).find((r) => r.mode === mode && !r.ok);
      if (!res) continue;
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.5);
      doc.setTextColor(...MUTED);
      doc.text(`${MODE_LABELS[mode]}: no route — ${res.error || 'unavailable'}`, M, y);
      y += 4;
    }

    // ── Turn-by-turn for the best option of each mode ──
    for (const mode of modes) {
      const res = (dest.results || []).find((r) => r.mode === mode && r.ok);
      const best = res?.alternatives.find((a) => a.label === 'A') || res?.alternatives[0];
      if (!best) continue;
      if (y > H - 55) {
        doc.addPage();
        y = 20;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(...INK);
      doc.text(`${MODE_LABELS[mode]} — option ${best.label}${best.engine === 'direct' ? ' (direct, no roads)' : ''} (${best.distanceMi} mi · ${best.durationMin} min · score ${best.score})`, M, y);
      y += 2;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.4);
      doc.setTextColor(...MUTED);
      if (best.engine === 'direct') {
        y = wrapText(
          doc,
          'Cross-country line (no roads; bends around large water bodies) — compass bearings to the next waypoint. Fences, cliffs and private land are not avoided; use it with a topographic map.',
          M,
          y + 3,
          CW,
          3.6,
        ) + 1;
      }
      const meta = [
        best.highwaySharePct != null ? `Highway exposure ${best.highwaySharePct}%` : null,
        best.elevationGainFt != null ? `Elevation +${best.elevationGainFt} ft / -${best.elevationLossFt ?? 0} ft` : null,
        best.maxGradePct != null ? `Max grade ${best.maxGradePct}%` : null,
        best.terrainLabel ? best.terrainLabel : null,
      ]
        .filter(Boolean)
        .join('  ·  ');
      if (meta) y = wrapText(doc, meta, M, y + 3, CW, 3.6) + 1;

      if (best.hazards?.length) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.6);
        doc.setTextColor(...ACCENT);
        doc.text('Hazards along the route:', M, y + 3);
        y += 7;
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(...TEXT);
        doc.setFontSize(7.6);
        for (const h of best.hazards.slice(0, 5)) {
          y = wrapText(doc, `• ${h.label}`, M + 2, y, CW - 2, 3.6);
        }
        y += 1;
      }

      if (best.steps?.length) {
        const srows = best.steps.map((s, i) => [String(i + 1), s.instruction, s.distanceMi ? `${s.distanceMi} mi` : '—', s.durationMin ? `${s.durationMin} min` : '—']);
        autoTable(doc, {
          head: [['#', 'Instruction', 'Distance', 'Time']],
          body: srows,
          startY: y,
          margin: { left: M, right: M, top: 14, bottom: 16 },
          theme: 'striped',
          styles: { font: 'helvetica', fontSize: 7.2, cellPadding: 1.2, overflow: 'linebreak', textColor: TEXT },
          headStyles: { fontStyle: 'bold', fontSize: 6.9, fillColor: [40, 56, 70] as RGB, textColor: WHITE },
          columnStyles: { 0: { cellWidth: 7, halign: 'right' }, 2: { cellWidth: 16, halign: 'right' }, 3: { cellWidth: 16, halign: 'right' } },
        });
        y = (doc as any).lastAutoTable.finalY + 7;
      }
    }

    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    y = Math.min(H - 22, y);
    wrapText(
      doc,
      'Planned routes use OpenStreetMap data and public routing services (FOSSGIS Valhalla / OSRM) with elevation from Valhalla height. ETAs are estimates without live traffic, road closures or checkpoints. Hazards are evaluated only from the datasets in this study and only inside the study ring. Confirm conditions locally before travelling.',
      M,
      y,
      CW,
      3.4,
    );
  }

  // Footers
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...RULE);
    doc.setLineWidth(0.2);
    doc.line(M, H - 14, W - M, H - 14);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.6);
    doc.setTextColor(...MUTED);
    doc.text(`${study.name} — route cards`, M, H - 10);
    doc.text(`Page ${p} of ${pages}`, W - M, H - 10, { align: 'right' });
    doc.text('FOR PREPAREDNESS PLANNING ONLY — NOT OFFICIAL EVACUATION GUIDANCE', W / 2, H - 6, { align: 'center' });
  }
  return doc;
}

export function routesPdfFilename(study: Study): string {
  const d = new Date();
  const stamp = `${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${d.getFullYear()}`;
  return `${study.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')}-routes-${stamp}.pdf`;
}

/** Wrap text on a max-width (mm), returns the new y after the last line. */
function wrapText(doc: jsPDF, text: string, x: number, y: number, maxWidth: number, lineHeight: number): number {
  const lines = doc.splitTextToSize(text, maxWidth) as string[];
  for (const line of lines) {
    if (y > H - 20) {
      doc.addPage();
      y = 18;
    }
    doc.text(line, x, y);
    y += lineHeight;
  }
  return y;
}
