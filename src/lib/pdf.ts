import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { Study, ThreatRow } from '../types';
import { riskBand, riskScore } from './scoring';
import { fmtMi, fmtNum } from './util';

type RGB = [number, number, number];

const W = 215.9; // letter width (mm)
const H = 279.4; // letter height (mm)
const M = 16; // page side margin
const CW = W - 2 * M;
const TOP = 28;
const BOTTOM = 22;

const INK: RGB = [15, 27, 36];
const INK_SOFT: RGB = [24, 41, 54];
const TEXT: RGB = [31, 41, 51];
const MUTED: RGB = [98, 110, 122];
const RULE: RGB = [213, 221, 228];
const WASH: RGB = [243, 246, 249];
const WHITE: RGB = [255, 255, 255];
const ACCENT: RGB = [214, 112, 48];
const TEAL: RGB = [32, 124, 116];

const BAND_RGB: Record<string, RGB> = {
  'band-critical': [179, 38, 30],
  'band-high': [193, 84, 14],
  'band-moderate': [154, 117, 10],
  'band-low': [42, 121, 54],
  'band-none': [107, 114, 128],
};

const CHAR_MAP: Record<string, string> = {
  '\u2265': '>=',
  '\u2264': '<=',
  '\u2192': '->',
  '\u2190': '<-',
  '\u2212': '-',
  '\u2014': '-',
  '\u2013': '-',
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2026': '...',
  '\u2022': '-',
  '\u2713': 'v',
  '\u2717': 'x',
  '\u26a0': '!',
};

/** jsPDF core fonts are WinAnsi/Latin-1: map or drop anything outside that range. */
function san(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u2014\u2013\u2018\u2019\u201c\u201d\u2026\u2022\u2713\u2717\u26a0\u2265\u2264\u2192\u2190\u2212]/g, (c) => CHAR_MAP[c] ?? '')
    .replace(/[^\x00-\xff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function dateLong(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });
  } catch {
    return iso;
  }
}

function dateShort(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return iso;
  }
}

function pct(value: unknown): string {
  return value === null || value === undefined || Number.isNaN(Number(value)) ? '—' : `${value}%`;
}

export function buildStudyPdf(study: Study): jsPDF {
  const doc = new jsPDF({ unit: 'mm', format: 'letter', compress: true });
  const f: Record<string, any> = study.facts || {};
  const loc = study.location;
  const resilience = f.resilience;
  const chapters: { num: string; title: string; dek: string; page: number }[] = [];
  const chapterPages = new Set<number>();
  let y = TOP;

  // ───────────────────────────── primitives ─────────────────────────────

  const setText = (c: RGB) => doc.setTextColor(c[0], c[1], c[2]);
  const setFill = (c: RGB) => doc.setFillColor(c[0], c[1], c[2]);
  const setDraw = (c: RGB) => doc.setDrawColor(c[0], c[1], c[2]);

  const newPage = () => {
    doc.addPage();
    y = TOP;
  };

  const ensure = (need: number) => {
    if (y + need > H - BOTTOM) newPage();
  };

  const para = (
    text: string,
    o: { size?: number; color?: RGB; bold?: boolean; italic?: boolean; gap?: number; x?: number; width?: number } = {},
  ) => {
    const size = o.size ?? 9.2;
    const x = o.x ?? M;
    const width = o.width ?? CW - (x - M);
    doc.setFont('helvetica', o.bold ? 'bold' : o.italic ? 'italic' : 'normal');
    doc.setFontSize(size);
    setText(o.color ?? TEXT);
    const lines: string[] = doc.splitTextToSize(san(text), width);
    const lh = size * 0.3528 * 1.34;
    for (const ln of lines) {
      ensure(lh);
      doc.text(ln, x, y);
      y += lh;
    }
    y += o.gap ?? 2.4;
  };

  const bullets = (items: string[], o: { size?: number; gap?: number } = {}) => {
    const size = o.size ?? 8.8;
    const lh = size * 0.3528 * 1.34;
    for (const item of items) {
      ensure(lh * 2);
      setFill(ACCENT);
      doc.circle(M + 1.4, y - 1.1, 0.55, 'F');
      para(item, { size, x: M + 4.5, width: CW - 4.5, gap: 0.8 });
    }
    y += o.gap ?? 2.5;
  };

  const h2 = (title: string) => {
    ensure(18);
    y += 2;
    setFill(ACCENT);
    doc.rect(M, y - 3.4, 1.9, 4.4, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    setText(INK);
    doc.text(san(title).toUpperCase(), M + 5, y, { charSpace: 0.4 });
    y += 2.6;
    setDraw(RULE);
    doc.setLineWidth(0.22);
    doc.line(M, y, M + CW, y);
    y += 5.2;
  };

  const note = (text: string) => {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.2);
    setText(MUTED);
    const lines: string[] = doc.splitTextToSize(san(text), CW);
    const lh = 7.2 * 0.3528 * 1.32;
    for (const ln of lines) {
      ensure(lh);
      doc.text(ln, M, y);
      y += lh;
    }
    y += 3;
  };

  const callout = (title: string, body: string, accent: RGB = ACCENT) => {
    const size = 8.9;
    const innerW = CW - 10;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(size);
    const lines: string[] = body ? doc.splitTextToSize(san(body), innerW) : [];
    const lh = size * 0.3528 * 1.32;
    const th = title ? 5.2 : 0;
    const hgt = 4.8 + th + lines.length * lh + 2.6;
    ensure(hgt + 4);
    setFill(WASH);
    doc.roundedRect(M, y, CW, hgt, 1.4, 1.4, 'F');
    setFill(accent);
    doc.rect(M, y, 1.4, hgt, 'F');
    let ty = y + 5.2;
    if (title) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.8);
      setText(accent);
      doc.text(san(title).toUpperCase(), M + 4.6, ty, { charSpace: 0.5 });
      ty += 4.6;
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(size);
    setText(TEXT);
    for (const ln of lines) {
      doc.text(ln, M + 4.6, ty);
      ty += lh;
    }
    y += hgt + 4.2;
  };

  const tiles = (items: { label: string; value: string }[], cols = 4) => {
    if (!items.length) return;
    const gap = 3;
    const tw = (CW - gap * (cols - 1)) / cols;
    const th = 16.5;
    const rows = Math.ceil(items.length / cols);
    ensure(rows * th + (rows - 1) * gap + 4);
    items.forEach((it, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const bx = M + c * (tw + gap);
      const by = y + r * (th + gap);
      setFill(WHITE);
      setDraw(RULE);
      doc.setLineWidth(0.18);
      doc.roundedRect(bx, by, tw, th, 1.1, 1.1, 'FD');
      setFill(ACCENT);
      doc.rect(bx, by, tw, 0.65, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.6);
      setText(MUTED);
      doc.text(san(it.label).toUpperCase(), bx + 2.4, by + 5, { maxWidth: tw - 4.8, charSpace: 0.15 });
      let fs = 11.5;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(fs);
      const val = san(it.value);
      while (doc.getTextWidth(val) > tw - 4.8 && fs > 6.8) {
        fs -= 0.4;
        doc.setFontSize(fs);
      }
      setText(INK);
      doc.text(val, bx + 2.4, by + 12.2, { maxWidth: tw - 4.4 });
    });
    y += rows * th + (rows - 1) * gap + 5;
  };

  const kvGrid = (items: [string, string][], cols = 2) => {
    if (!items.length) return;
    const gap = 4;
    const cw = (CW - gap * (cols - 1)) / cols;
    const valSize = 8.4;
    const valLh = valSize * 0.3528 * 1.3;
    for (let i = 0; i < items.length; i += cols) {
      const row = items.slice(i, i + cols);
      // measure row height
      let rowH = 0;
      const cells = row.map(([k, v]) => {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(valSize);
        const lines: string[] = doc.splitTextToSize(san(v || '—'), cw - 1);
        rowH = Math.max(rowH, 3.6 + lines.length * valLh);
        return { k, lines };
      });
      ensure(rowH + 2.5);
      cells.forEach((cell, ci) => {
        const bx = M + ci * (cw + gap);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(6.1);
        setText(MUTED);
        doc.text(san(cell.k).toUpperCase(), bx, y, { charSpace: 0.25 });
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(valSize);
        setText(TEXT);
        let ly = y + 4;
        for (const ln of cell.lines) {
          doc.text(ln, bx, ly);
          ly += valLh;
        }
      });
      y += rowH + 2.2;
    }
    y += 1.5;
  };

  const table = (
    head: string[],
    body: (string | number | null | undefined)[][],
    opts: {
      fontSize?: number;
      columnStyles?: Record<number, any>;
      align?: Record<number, 'left' | 'right' | 'center'>;
      bandColumn?: number;
      bandRow?: (row: any[]) => string | null;
      keepWith?: number;
    } = {},
  ) => {
    if (!body.length) return;
    ensure(opts.keepWith ?? 26);
    autoTable(doc, {
      head: [head.map(san)],
      body: body.map((r) => r.map((c) => san(c ?? '—'))),
      startY: y,
      margin: { left: M, right: M, top: TOP, bottom: BOTTOM },
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: opts.fontSize ?? 7.8,
        cellPadding: 1.5,
        overflow: 'linebreak',
        valign: 'middle',
        textColor: TEXT,
        lineColor: RULE,
        lineWidth: 0.12,
      },
      headStyles: {
        fontStyle: 'bold',
        fontSize: (opts.fontSize ?? 7.8) - 0.9,
        fillColor: INK,
        textColor: WHITE,
        lineColor: INK,
        lineWidth: 0.1,
        cellPadding: 1.7,
      },
      alternateRowStyles: { fillColor: WASH },
      columnStyles: opts.columnStyles || {},
      didParseCell: (data: any) => {
        if (data.section === 'body' && opts.align) {
          const a = opts.align[data.column.index];
          if (a) data.cell.styles.halign = a;
        }
        if (data.section === 'body' && opts.bandColumn !== undefined && data.column.index === opts.bandColumn && opts.bandRow) {
          const raw = body[data.row.index];
          const band = raw ? opts.bandRow(raw) : null;
          if (band && BAND_RGB[band]) {
            data.cell.styles.textColor = BAND_RGB[band];
            data.cell.styles.fontStyle = 'bold';
          }
        }
      },
    });
    y = (doc as any).lastAutoTable.finalY + 5;
  };

  const chapter = (num: string, title: string, dek: string) => {
    doc.addPage();
    const pno = doc.getNumberOfPages();
    chapters.push({ num, title, dek, page: pno });
    chapterPages.add(pno);
    const bh = 44;
    setFill(INK);
    doc.rect(0, 0, W, bh, 'F');
    // decorative contour ellipses bleeding off the right edge
    setDraw([30, 49, 63]);
    doc.setLineWidth(0.3);
    for (let i = 0; i < 5; i++) {
      doc.ellipse(W - 4, 2, 26 + i * 11, 12 + i * 7, 'S');
    }
    setFill(ACCENT);
    doc.rect(M, 10.5, 12, 1.1, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    setText([168, 184, 197]);
    doc.text('AREA STUDY BUILDER', M, 17.5, { charSpace: 1.1 });
    doc.setFont('helvetica', 'normal');
    doc.text('AREA STUDY REPORT', W - M, 17.5, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(30);
    setText(ACCENT);
    doc.text(num, M, 36);
    const fs = title.length > 30 ? 15.5 : title.length > 22 ? 18 : 20;
    doc.setFontSize(fs);
    setText(WHITE);
    doc.text(san(title).toUpperCase(), M + 23, 30.5, { charSpace: 0.3, maxWidth: CW - 23 });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    setText([182, 196, 208]);
    const dekLine = doc.splitTextToSize(san(dek), CW - 24)[0] || '';
    doc.text(dekLine, M + 23, 37.2);
    y = bh + 11;
  };

  // ───────────────────────────── derived data ─────────────────────────────

  const matrix = study.matrix || [];
  const scoredRows = matrix.filter((r) => r.likelihood !== null).sort((a, b) => (riskScore(b) ?? 0) - (riskScore(a) ?? 0));
  const bandCounts: Record<string, number> = { 'band-critical': 0, 'band-high': 0, 'band-moderate': 0, 'band-low': 0, 'band-none': 0 };
  for (const r of matrix) {
    const b = riskBand(riskScore(r)).className;
    bandCounts[b] = (bandCounts[b] || 0) + 1;
  }
  const overall: number | null = resilience?.available ? resilience.overall : null;
  const bandLabel: string = resilience?.available ? resilience.band : 'Insufficient data';
  const dims: any[] = Array.isArray(resilience?.dimensions) ? resilience.dimensions : [];
  const scoredDims = dims.filter((d) => d.score !== null && d.score !== undefined);
  const strongest = [...scoredDims].sort((a, b) => b.score - a.score)[0] || null;
  const weakest = [...scoredDims].sort((a, b) => a.score - b.score)[0] || null;
  const nri = f.nri?.available ? f.nri : null;
  const flood = f.flood || null;
  const pressure = f.pressure || null;
  const tactical = f.tactical?.available ? f.tactical : null;
  const tacA = tactical?.assessment || null;
  const sustain = f.sustainment?.available ? f.sustainment : null;
  const pop = f.population || null;
  const outerPop = pop?.rings?.find((r: any) => r.radiusMi === study.outerMi) || pop?.rings?.[pop.rings.length - 1] || null;
  const topThreat = scoredRows[0] || null;
  const placeCity = loc.city || loc.address?.city || loc.address?.town || '';
  const placeState = loc.state || loc.address?.state || '';
  const placeTitle = [placeCity, placeState].filter(Boolean).join(', ') || loc.displayName;
  const ringTxt = study.ringsMi.join(' / ');

  const recommendation =
    overall === null
      ? 'Insufficient data to grade overall preparedness — review the data gaps before relying on this location.'
      : overall >= 75
        ? 'Strong preparedness fundamentals. Maintain stocks, re-run the study annually, and review site-specific risks on the ground.'
        : overall >= 60
          ? 'Workable as a primary location with deliberate preparation. Close the weakest dimensions below and keep at least two weeks of supplies.'
          : overall >= 45
            ? 'Viable only with significant preparation. Address the lowest-scoring dimensions before depending on this location.'
            : 'High dependence on outside systems. Treat this location with caution and build self-sufficiency (water, food, power, medical) first.';

  const missionBrief = (() => {
    const parts: string[] = [];
    if (overall !== null) {
      parts.push(
        `${[loc.county, loc.stateCode].filter(Boolean).join(', ') || placeTitle} scores ${overall}/100 (${bandLabel}) on the six-dimension preparedness index.`,
      );
    } else {
      parts.push(`Preparedness could not be scored for ${placeTitle} because too few underlying facts were available.`);
    }
    if (topThreat) {
      const top3 = scoredRows.slice(0, 3).map((r) => `${r.threat.split(' (')[0]} (${riskScore(r)})`).join(', ');
      parts.push(`The highest-scoring threats are ${top3}.`);
    }
    if (flood?.available) {
      const zone = flood.zoneLabel || (flood.zonesAtAddress?.length ? flood.zonesAtAddress.join(', ') : 'not mapped at the address');
      const share = flood.sfhaSharePct != null ? ` About ${flood.sfhaSharePct}% of the ${flood.sfhaShareRadiusMi ?? 1}-mile ring is mapped Special Flood Hazard Area.` : '';
      parts.push(`FEMA flood zone at the address: ${zone}.${share}`);
    }
    if (nri?.overall?.rating) parts.push(`FEMA's National Risk Index rates county-level risk ${nri.overall.rating}.`);
    if (pressure?.available) {
      parts.push(
        `Population pressure is ${String(pressure.band).toLowerCase()} (${pressure.pressureIndex}/100), concentrated from the ${pressure.highestSector?.sector || '—'} sector.`,
      );
    }
    if (strongest && weakest) {
      parts.push(`The strongest dimension is ${strongest.label} (${strongest.score}); the weakest is ${weakest.label} (${weakest.score}).`);
    }
    return parts.join(' ');
  })();

  // ───────────────────────────── cover page ─────────────────────────────

  const drawCover = () => {
    setFill(INK);
    doc.rect(0, 0, W, H, 'F');

    // topographic decoration (right side)
    setDraw([25, 42, 55]);
    doc.setLineWidth(0.35);
    for (let i = 0; i < 18; i++) {
      doc.ellipse(W * 0.92, H * 0.3, 10 + i * 10.5 + (i % 3) * 3.5, 7 + i * 6.8 + ((i + 1) % 3) * 2.6, 'S');
    }
    setDraw([22, 37, 49]);
    doc.setLineWidth(0.2);
    for (let i = 0; i < 14; i++) {
      doc.ellipse(W * 0.08, H * 0.92, 14 + i * 12, 9 + i * 7, 'S');
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    setText([160, 178, 192]);
    doc.text('AREA STUDY BUILDER', M, 16, { charSpace: 1.2 });
    doc.setFont('helvetica', 'normal');
    doc.text('AREA STUDY REPORT', W - M, 16, { align: 'right' });
    setDraw([46, 66, 82]);
    doc.setLineWidth(0.22);
    doc.line(M, 20, W - M, 20);

    // eyebrow
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.6);
    setText(ACCENT);
    const studyCode = `AREA STUDY · ${dateShort(study.createdAt).toUpperCase()} · ${study.id.slice(-6).toUpperCase()}`;
    doc.text(san(studyCode), M, 42, { charSpace: 0.9 });

    // title, shrunk to fit up to two lines
    let titleSize = 34;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(titleSize);
    while (doc.getTextWidth(san(placeTitle)) > CW && titleSize > 18) {
      titleSize -= 2;
      doc.setFontSize(titleSize);
    }
    const titleLines: string[] = doc.splitTextToSize(san(placeTitle), CW);
    setText(WHITE);
    let ty = 58;
    for (const ln of titleLines.slice(0, 2)) {
      doc.text(ln, M, ty);
      ty += titleSize * 0.3528 * 1.12;
    }
    ty += 2;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10.4);
    setText([204, 216, 226]);
    doc.text(san(study.name), M, ty, { maxWidth: CW });
    ty += 6;
    doc.setFontSize(8.2);
    setText([150, 168, 182]);
    const coords = `${Math.abs(loc.lat).toFixed(5)}°${loc.lat >= 0 ? 'N' : 'S'} ${Math.abs(loc.lon).toFixed(5)}°${loc.lon >= 0 ? 'E' : 'W'}`;
    const meta = san(`${loc.displayName} · ${coords} · ${[loc.county, loc.stateCode].filter(Boolean).join(', ')}`);
    doc.text(meta, M, ty, { maxWidth: CW });
    ty += 5.4;
    doc.setFontSize(7.8);
    setText([128, 148, 163]);
    doc.text(
      san(`GENERATED ${dateLong(study.createdAt).toUpperCase()} · RINGS ${ringTxt} MI · ${loc.approximate ? 'APPROXIMATE LOCATION' : 'EXACT ADDRESS MATCH'}`),
      M,
      ty,
      { charSpace: 0.2, maxWidth: CW },
    );

    // score block
    const sy = 136;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(46);
    setText(WHITE);
    const scoreTxt = overall !== null ? String(overall) : '--';
    doc.text(scoreTxt, M, sy);
    const sw = doc.getTextWidth(scoreTxt);
    doc.setFontSize(13);
    setText(ACCENT);
    doc.text('/100', M + sw + 2.5, sy);
    doc.setFontSize(8.6);
    doc.text(`${bandLabel.toUpperCase()} OVERALL RESILIENCE`, M, sy + 7.5, { charSpace: 0.7 });
    // bar
    const barW = 86;
    setFill([38, 57, 72]);
    doc.roundedRect(M, sy + 11, barW, 2.4, 1.2, 1.2, 'F');
    if (overall !== null && overall > 0) {
      setFill(ACCENT);
      doc.roundedRect(M, sy + 11, Math.max(2.4, (barW * Math.min(100, overall)) / 100), 2.4, 1.2, 1.2, 'F');
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    setText([128, 148, 163]);
    doc.text(san(`THREATS SCORED ${scoredRows.length} OF ${matrix.length} · ${study.layers.length} MAP LAYERS · ${study.sources.length} DATA SOURCES`), M, sy + 19, {
      charSpace: 0.3,
    });

    // right mini-stats (2 x 2)
    const mx0 = W * 0.55;
    const mw = W - M - mx0;
    const mini: { k: string; v: string }[] = [
      { k: 'FEMA NRI RISK', v: nri?.overall?.rating ? String(nri.overall.rating) : '—' },
      { k: 'CRITICAL + HIGH RISKS', v: String((bandCounts['band-critical'] || 0) + (bandCounts['band-high'] || 0)) },
      { k: 'HIGHEST THREAT', v: topThreat ? `${topThreat.threat.split(' (')[0]} (${riskScore(topThreat)})` : '—' },
      { k: 'POPULATION IN RING', v: outerPop ? fmtNum(outerPop.pop) : '—' },
    ];
    mini.forEach((mIt, i) => {
      const r = Math.floor(i / 2);
      const c = i % 2;
      const bx = mx0 + c * (mw / 2 + 2);
      const by = 103 + r * 21;
      setFill([22, 39, 52]);
      doc.roundedRect(bx, by, mw / 2 - 2, 18, 1.1, 1.1, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.2);
      setText([126, 148, 164]);
      doc.text(mIt.k, bx + 2.4, by + 4.6, { charSpace: 0.25, maxWidth: mw / 2 - 6 });
      let vs = 8.6;
      doc.setFontSize(vs);
      while (doc.getTextWidth(san(mIt.v)) > mw / 2 - 7 && vs > 6) {
        vs -= 0.4;
        doc.setFontSize(vs);
      }
      setText(WHITE);
      doc.text(san(mIt.v), bx + 2.4, by + 12.4, { maxWidth: mw / 2 - 6 });
    });

    // site diagram panel
    drawSitePanel(M, 156, CW, 84);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.4);
    setText([150, 168, 182]);
    doc.text('SITE DIAGRAM · STUDY RINGS, APPROACH ROUTES AND ELEVATION SAMPLES', M, 245.4, { charSpace: 0.4 });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.4);
    setText([112, 132, 147]);
    const disc = doc.splitTextToSize(san(study.disclaimer), CW);
    doc.text(disc.slice(0, 3), M, 251.2);

    setDraw([44, 64, 80]);
    doc.setLineWidth(0.2);
    doc.line(M, 263, W - M, 263);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    setText([160, 178, 192]);
    doc.text('FOR PREPAREDNESS USE ONLY · NOT OFFICIAL EMERGENCY GUIDANCE', M, 269, { charSpace: 0.6 });
    doc.setFont('helvetica', 'normal');
    doc.text(san(studyFileBase(study)), W - M, 269, { align: 'right' });
  };

  const drawSitePanel = (px: number, py: number, pw: number, ph: number) => {
    setFill([18, 33, 44]);
    setDraw([46, 68, 84]);
    doc.setLineWidth(0.25);
    doc.roundedRect(px, py, pw, ph, 1.6, 1.6, 'FD');

    const cx = px + pw / 2;
    const cy = py + ph / 2 + 0.5;
    const outer = study.outerMi || Math.max(...study.ringsMi);
    const R = Math.min(pw, ph) / 2 - 10;
    const s = R / outer; // mm per mile

    // faint grid
    setDraw([27, 45, 58]);
    doc.setLineWidth(0.14);
    for (let gx = px + 8; gx < px + pw - 3; gx += 8) doc.line(gx, py + 2, gx, py + ph - 2);
    for (let gy = py + 8; gy < py + ph - 3; gy += 8) doc.line(px + 2, gy, px + pw - 2, gy);

    // study rings
    const rings = [...study.ringsMi].sort((a, b) => a - b);
    rings.forEach((r) => {
      const rr = s * r;
      if (rr < 0.5) return;
      setDraw([76, 106, 126]);
      doc.setLineWidth(r === outer ? 0.4 : 0.22);
      doc.setLineDashPattern(r === outer ? [] : [1.3, 1.1], 0);
      doc.circle(cx, cy, rr, 'S');
      doc.setLineDashPattern([], 0);
      if (rr >= 12) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(5.1);
        setText([118, 148, 168]);
        doc.text(`${r} mi`, cx + rr * 0.7071 + 0.8, cy - rr * 0.7071 - 0.4);
      }
    });

    const lat0 = loc.lat;
    const lon0 = loc.lon;
    const miLat = 69.05;
    const miLon = 69.172 * Math.cos((lat0 * Math.PI) / 180);
    const inPanel = (X: number, Y: number, pad = 4) => X > px + pad && X < px + pw - pad && Y > py + pad + 3 && Y < py + ph - pad;

    // elevation samples
    const samples: any[] = Array.isArray(f.terrain?.samples) ? f.terrain.samples : [];
    samples.forEach((sm: any) => {
      if (typeof sm.lat !== 'number' || typeof sm.lon !== 'number') return;
      const X = cx + (sm.lon - lon0) * miLon * s;
      const Y = cy - (sm.lat - lat0) * miLat * s;
      if (!inPanel(X, Y, 3)) return;
      setFill(TEAL);
      doc.circle(X, Y, 0.9, 'F');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5.1);
      setText([134, 190, 180]);
      const dx = X - cx;
      const dy = Y - cy;
      let lx = X + 1.5;
      let ly = Y - 1.1;
      let align: 'left' | 'right' | 'center' = 'left';
      if (Math.abs(dx) < 2 && Math.abs(dy) >= 2) {
        lx = X;
        ly = dy < 0 ? Y - 1.6 : Y + 2.8;
        align = 'center';
      } else if (dx < 0) {
        lx = X - 1.5;
        ly = dy < 0 ? Y - 1.1 : Y + 2.3;
        align = 'right';
      } else if (dy > 0) {
        ly = Y + 2.3;
      }
      doc.text(`${Math.round(sm.elevationFt ?? 0)} ft`, lx, ly, { align });
    });

    // approach routes (major roads as rays)
    const routes: any[] = Array.isArray(f.tactical?.routes) ? f.tactical.routes : [];
    const labelFractions = [0.86, 0.7, 0.54, 0.38];
    const labelled = new Set<string>();
    routes.slice(0, 8).forEach((r: any, idx: number) => {
      if (typeof r.bearingDeg !== 'number') return;
      const rad = ((r.bearingDeg - 90) * Math.PI) / 180;
      const ux = Math.cos(rad);
      const uy = Math.sin(rad);
      const ex = cx + ux * R;
      const ey = cy + uy * R;
      setDraw([156, 108, 66]);
      doc.setLineWidth(idx === 0 ? 0.5 : 0.3);
      doc.line(cx, cy, ex, ey);
      const nm = san(r.ref || r.name || '').slice(0, 13);
      if (!nm || labelled.has(nm) || labelled.size >= labelFractions.length) return;
      const frac = labelFractions[labelled.size];
      labelled.add(nm);
      const tx = cx + ux * R * frac;
      const ty = cy + uy * R * frac;
      // offset perpendicular to the ray so the label does not sit on the line
      const px2 = -uy * 1.8;
      const py2 = ux * 1.8;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(4.9);
      setText([190, 156, 120]);
      const lx = Math.min(Math.max(tx + px2, px + 8), px + pw - 8);
      const ly = Math.min(Math.max(ty + py2, py + 10), py + ph - 8);
      doc.text(nm, lx, ly, { align: ux >= 0 ? 'left' : 'right' });
    });

    // center marker
    setDraw([226, 234, 241]);
    doc.setLineWidth(0.28);
    doc.line(cx - 3, cy, cx + 3, cy);
    doc.line(cx, cy - 3, cx, cy + 3);
    setFill(ACCENT);
    doc.circle(cx, cy, 1.35, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.3);
    setText(ACCENT);
    doc.text('SITE', cx + 2.6, cy + 2.3, { charSpace: 0.4 });

    // panel header + compass + scale
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.7);
    setText([132, 154, 170]);
    doc.text(`SITE DIAGRAM · RINGS ${rings.join('/')} MI · APPROACH ROUTES · ELEVATION`, px + 5, py + 6, { charSpace: 0.45 });

    const nx = px + pw - 9;
    const ny = py + 8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    setText([200, 214, 224]);
    doc.text('N', nx, ny + 2.6, { align: 'center' });
    setDraw([200, 214, 224]);
    doc.setLineWidth(0.35);
    doc.line(nx, ny + 4, nx, ny + 11);
    setFill([200, 214, 224]);
    doc.triangle(nx - 1.1, ny + 5.6, nx + 1.1, ny + 5.6, nx, ny + 3.6, 'F');

    const barMi = outer >= 30 ? 10 : outer >= 15 ? 5 : outer >= 5 ? 2 : 1;
    const barLen = barMi * s;
    const bx = px + 6;
    const by = py + ph - 6;
    setDraw([190, 205, 216]);
    doc.setLineWidth(0.45);
    doc.line(bx, by, bx + barLen, by);
    doc.setLineWidth(0.3);
    doc.line(bx, by - 1.3, bx, by + 1.3);
    doc.line(bx + barLen, by - 1.3, bx + barLen, by + 1.3);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.3);
    setText([150, 170, 186]);
    doc.text(`${barMi} mi`, bx + barLen + 2, by + 1.2);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.1);
    doc.text(san(`CENTER ${lat0.toFixed(5)}, ${lon0.toFixed(5)}`), px + pw - 5, py + ph - 3, { align: 'right' });
  };

  const studyFileBase = (s: Study): string =>
    `${(s.name || 'area-study')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 70) || 'area-study'}-${dateShort(s.createdAt).replace(/[^a-zA-Z0-9]+/g, '').toLowerCase()}`;

  drawCover();

  // ───────────────────────────── contents (page 2) ─────────────────────────────
  doc.addPage();
  const contentsPage = doc.getNumberOfPages();
  chapterPages.add(contentsPage);

  // ───────────────────────────── chapter 01 ─────────────────────────────
  chapter('01', 'Executive overview', 'The bottom line up front: verdict, preparedness profile, and the risks that define this area.');
  callout('MISSION BRIEF', missionBrief);
  tiles(
    [
      { label: 'Overall resilience', value: overall !== null ? `${overall}/100` : '—' },
      { label: 'Rating', value: bandLabel },
      { label: 'FEMA NRI (county)', value: nri?.overall?.rating ? String(nri.overall.rating) : '—' },
      { label: 'Threats scored', value: `${scoredRows.length} of ${matrix.length}` },
    ],
    4,
  );

  h2('Verdict');
  tiles(
    [
      { label: 'Critical risks', value: String(bandCounts['band-critical'] || 0) },
      { label: 'High risks', value: String(bandCounts['band-high'] || 0) },
      { label: 'Moderate risks', value: String(bandCounts['band-moderate'] || 0) },
      { label: 'Low / not scored', value: `${bandCounts['band-low'] || 0} / ${bandCounts['band-none'] || 0}` },
    ],
    4,
  );
  kvGrid(
    [
      ['Strongest dimension', strongest ? `${strongest.label} — ${strongest.score}/100` : '—'],
      ['Weakest dimension', weakest ? `${weakest.label} — ${weakest.score}/100` : '—'],
      ['Recommendation', recommendation],
      ['Highest-scoring threat', topThreat ? `${topThreat.threat} — ${riskScore(topThreat)} (${riskBand(riskScore(topThreat)).label})` : '—'],
      ['Threat level (FEMA NRI)', f.verdict?.available ? `${f.verdict.score}/100 — ${f.verdict.band}` : '—'],
      ['Primary hazard concern', f.verdict?.available && f.verdict.primaryConcerns?.[0] ? `${f.verdict.primaryConcerns[0].hazard} — ${f.verdict.primaryConcerns[0].rating}` : '—'],
    ],
    2,
  );

  if (f.analyst?.available) {
    const an = f.analyst;
    h2('Analyst recommendation');
    kvGrid(
      [
        ['Recommendation', `${an.recommendation}${an.score !== null && an.score !== undefined ? ` — planning score ${an.score}/100` : ''}`],
        ['Stockpile depth', an.stockpile?.grade || '—'],
        ['Strongest reason', an.strongestReason],
        ['Largest planning weakness', an.largestWeakness],
        ['Regional standing (FEMA NRI)', an.percentile || '—'],
      ],
      1,
    );
    para(an.recommendationNote, { size: 8.2, color: MUTED });
  }

  if (dims.length) {
    h2('Preparedness profile (six weighted dimensions)');
    ensure(18 + dims.length * 8.4);
    // header row
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.2);
    setText(MUTED);
    doc.text('DIMENSION', M, y, { charSpace: 0.3 });
    doc.text('WEIGHT', M + 74, y, { charSpace: 0.3 });
    doc.text('SCORE', M + 93, y, { charSpace: 0.3 });
    doc.text('0', M + 108, y);
    doc.text('100', M + 152, y, { align: 'right' });
    y += 3.2;
    setDraw(RULE);
    doc.setLineWidth(0.2);
    doc.line(M, y, M + CW, y);
    y += 3.4;
    dims.forEach((d: any) => {
      ensure(8.6);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.4);
      setText(TEXT);
      doc.text(san(d.label), M, y + 1.2);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      setText(MUTED);
      doc.text(`${Math.round((d.weight || 0) * 100)}%`, M + 74, y + 1.2);
      doc.setFont('helvetica', 'bold');
      setText(INK);
      doc.text(d.score !== null && d.score !== undefined ? String(d.score) : '—', M + 93, y + 1.2);
      // bar
      const bx = M + 108;
      const bw = 46;
      setFill([228, 233, 238]);
      doc.roundedRect(bx, y - 1.4, bw, 3.2, 1.4, 1.4, 'F');
      if (d.score !== null && d.score !== undefined) {
        const sc = Math.max(0, Math.min(100, Number(d.score)));
        setFill(sc >= 75 ? TEAL : sc >= 50 ? [122, 142, 88] : ACCENT);
        doc.roundedRect(bx, y - 1.4, Math.max(1.6, (bw * sc) / 100), 3.2, 1.4, 1.4, 'F');
      }
      y += 8.2;
      setDraw([232, 237, 241]);
      doc.setLineWidth(0.14);
      doc.line(M, y - 3, M + CW, y - 3);
    });
    y += 2;
    note(resilience?.method || '');
  }

  // advantages / vulnerabilities from scored factors
  const factors: any[] = scoredDims.flatMap((d: any) => (d.factors || []).map((x: any) => ({ ...x, dim: d.label })));
  const advantages = [...factors].filter((x) => x.points >= 80).sort((a, b) => b.points - a.points).slice(0, 5);
  const vulnerabilities = [...factors].filter((x) => x.points <= 60).sort((a, b) => a.points - b.points).slice(0, 5);
  if (advantages.length || vulnerabilities.length) {
    h2('Biggest advantages and vulnerabilities');
    if (advantages.length) {
      para('Strengths (factors scoring 80+)', { size: 8.6, bold: true, color: TEAL, gap: 1.4 });
      bullets(advantages.map((x) => `${x.label}: ${x.value} (${x.points}/100) — ${x.dim}`));
    }
    if (vulnerabilities.length) {
      para('Weak points (factors scoring 60 or less)', { size: 8.6, bold: true, color: ACCENT, gap: 1.4 });
      bullets(vulnerabilities.map((x) => `${x.label}: ${x.value} (${x.points}/100) — ${x.dim}`));
    }
  }

  h2('Area snapshot');
  tiles(
    [
      { label: `Population, ${study.outerMi}-mi ring`, value: outerPop ? fmtNum(outerPop.pop) : '—' },
      { label: 'Median household income', value: outerPop?.medianIncome ? `$${fmtNum(outerPop.medianIncome)}` : '—' },
      { label: 'Flood zone at address', value: flood?.zoneLabel || (flood?.available ? 'Not mapped' : '—') },
      { label: `SFHA share, ${flood?.sfhaShareRadiusMi ?? 1}-mi ring`, value: pct(flood?.sfhaSharePct) },
      { label: 'Nearest hospital', value: f.osm?.nearestMi?.hospital != null ? fmtMi(f.osm.nearestMi.hospital) : '—' },
      { label: 'Population pressure', value: pressure?.available ? `${pressure.pressureIndex}/100 (${pressure.band})` : '—' },
      { label: 'Tactical terrain', value: tacA ? `${tacA.score}/100 (${tacA.rating})` : '—' },
      { label: 'Generated', value: dateShort(study.createdAt) },
    ],
    4,
  );

  // ───────────────────────────── chapter 02 ─────────────────────────────
  chapter('02', 'Survival infrastructure', 'Resource centres, utilities, communications and strategic assets within reach of the study centre.');
  const osm = f.osm || null;
  const FAC: [string, string][] = [
    ['hospital', 'Hospital'],
    ['clinic', 'Clinic / doctor'],
    ['pharmacy', 'Pharmacy'],
    ['fire', 'Fire station'],
    ['police', 'Police station'],
    ['supermarket', 'Supermarket / grocery'],
    ['convenience', 'Convenience store'],
    ['fuel', 'Fuel station'],
    ['hardware', 'Hardware / DIY'],
    ['school', 'School / college'],
    ['water', 'Water works / treatment'],
    ['substation', 'Electrical substation'],
    ['powerplant', 'Power plant'],
    ['commtower', 'Communications tower'],
    ['airport', 'Airport / airfield'],
    ['rail', 'Rail station'],
    ['dam', 'Dam (OSM)'],
    ['farm', 'Farms & food production'],
    ['wastewater', 'Wastewater plant'],
  ];
  if (osm) {
    h2('Resource and facility access (OpenStreetMap)');
    table(
      ['Category', 'Nearest', 'Within 1 mi', 'Within 2 mi', 'Within 5 mi', `Total in ${study.outerMi} mi`],
      FAC.map(([key, label]) => [
        label,
        osm.nearestName?.[key] && osm.nearestMi?.[key] != null
          ? `${osm.nearestName[key]} — ${fmtMi(osm.nearestMi[key])}`
          : osm.nearestMi?.[key] != null
            ? fmtMi(osm.nearestMi[key])
            : '—',
        fmtNum(osm.bandCounts?.['1']?.[key] ?? 0),
        fmtNum(osm.bandCounts?.['2']?.[key] ?? 0),
        fmtNum(osm.bandCounts?.['5']?.[key] ?? 0),
        fmtNum(osm.counts?.[key] ?? 0),
      ]),
      { fontSize: 7.3, columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } } },
    );
    if (osm.airports) {
      const a = osm.airports;
      note(
        `Airfields in range: ${a.total} — ${a.commercialCount} regional / ${a.smallCount} small strips${a.nearestCommercial ? `; nearest regional ${a.nearestCommercial.name} (${fmtMi(a.nearestCommercial.distanceMi)})` : ''}${a.nearestSmall ? `; nearest strip ${a.nearestSmall.name} (${fmtMi(a.nearestSmall.distanceMi)})` : ''}.`,
      );
    }
    note(`Straight-line distances and counts within the ${study.outerMi}-mile outer ring. OSM coverage varies by area — verify critical facilities locally.`);
  } else {
    para('OpenStreetMap facility scan was not available for this run.');
  }

  if (sustain) {
    h2('Walkable access and stock estimates');
    tiles(
      [
        { label: 'Walkable coverage (1 mi)', value: `${sustain.walkableCoveragePct}%` },
        { label: 'Supermarkets within 5 mi', value: fmtNum(sustain.supermarketsWithin5Mi) },
        { label: 'Retail food buffer (heuristic)', value: sustain.foodBufferDays != null ? `~${sustain.foodBufferDays} day(s)` : '—' },
        { label: 'Fuel buffer (heuristic)', value: sustain.fuelBufferDays != null ? `~${sustain.fuelBufferDays} day(s)` : '—' },
        { label: 'Hospital beds (OSM tags)', value: sustain.hospitalBeds ? fmtNum(sustain.hospitalBeds) : '—' },
        { label: 'Beds per 1,000 residents', value: sustain.bedsPer1000 != null ? String(sustain.bedsPer1000) : '—' },
        { label: 'Residents per supermarket', value: sustain.peoplePerSupermarket5Mi ? fmtNum(sustain.peoplePerSupermarket5Mi) : '—' },
        { label: 'Water works in ring', value: fmtNum(sustain.waterWorks) },
      ],
      4,
    );
    const cats: [string, string][] = [
      ['hospital', 'Hospital'],
      ['clinic', 'Clinic / doctor'],
      ['pharmacy', 'Pharmacy'],
      ['supermarket', 'Supermarket'],
      ['fuel', 'Fuel station'],
      ['hardware', 'Hardware'],
      ['fire', 'Fire station'],
      ['police', 'Police station'],
    ];
    table(
      ['Category', 'Within 1 mi', 'Within 2 mi', 'Within 5 mi'],
      cats.map(([key, label]) => [
        label,
        fmtNum(sustain.counts?.[key]?.['1'] ?? 0),
        fmtNum(sustain.counts?.[key]?.['2'] ?? 0),
        fmtNum(sustain.counts?.[key]?.['5'] ?? 0),
      ]),
      { columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } } },
    );
    note(sustain.note || '');
  }

  const assets = f.assets;
  if (assets) {
    const ham = assets.ham?.available ? assets.ham : null;
    const mil = assets.military?.available ? assets.military : null;
    h2('Communications and strategic assets');
    tiles(
      [
        { label: 'Amateur repeaters', value: ham ? fmtNum(ham.totalCount) : '—' },
        { label: 'Nearest repeater', value: ham?.nearestMi != null ? `${ham.nearestCallsign || '—'} · ${fmtMi(ham.nearestMi)}` : '—' },
        { label: 'Military installations', value: mil ? fmtNum(mil.totalCount) : '—' },
        { label: 'Nearest installation', value: mil?.nearestMi != null ? fmtMi(mil.nearestMi) : '—' },
      ],
      4,
    );
    if (ham?.repeaters?.length) {
      para(`Amateur radio repeaters (nearest ${Math.min(10, ham.repeaters.length)} of ${fmtNum(ham.totalCount)})`, {
        size: 8.4,
        bold: true,
        gap: 1.6,
      });
      table(
        ['Callsign', 'Frequency', 'Offset', 'Band', 'Mode', 'Tone', 'Use', 'Distance', 'Bearing', 'City'],
        ham.repeaters.slice(0, 10).map((r: any) => [
          r.callsign,
          r.frequencyMhz != null ? `${r.frequencyMhz} MHz` : '—',
          r.offsetKhz != null ? `${r.offsetKhz > 0 ? '+' : ''}${Math.round((r.offsetKhz / 1000) * 1000) / 1000} MHz${r.offsetKhz === 0 ? ' (simplex)' : ''}` : '—',
          r.band || '—',
          r.mode || '—',
          r.tone || '—',
          r.operational === true ? 'OPEN' : r.operational === false ? 'CLOSED' : '—',
          fmtMi(r.distanceMi),
          r.bearing || '—',
          r.city || '—',
        ]),
        { fontSize: 6.8, columnStyles: { 7: { halign: 'right' } } },
      );
      const bandSummary = Object.entries(ham.bands || {})
        .map(([b, n]) => `${b}: ${n}`)
        .join(' · ');
      if (bandSummary) note(`Repeaters within ${ham.radiusMi} mi by band — ${bandSummary}. Operational status is self-reported (${ham.source || 'Hearham open repeater list'}).`);
    }
    if (mil?.sites?.length) {
      para(`Military installations (${fmtNum(mil.totalCount)} within ${mil.radiusMi} mi)`, { size: 8.4, bold: true, gap: 1.6 });
      table(
        ['Installation', 'Operator', 'Distance', 'Bearing'],
        mil.sites.slice(0, 10).map((s: any) => [s.name, s.operator || '—', fmtMi(s.distanceMi), s.bearing || '—']),
        { fontSize: 7.6, columnStyles: { 2: { halign: 'right' } } },
      );
      note('Military installations from HIFLD MIRTA (US only).');
    }
  }

  const gmrs = f.gmrs?.available ? f.gmrs : null;
  if (gmrs) {
    h2('GMRS repeaters (myGMRS public directory)');
    tiles(
      [
        { label: 'GMRS repeaters in ring', value: fmtNum(gmrs.totalCount) },
        { label: 'Online', value: fmtNum(gmrs.onlineCount) },
        { label: 'Open systems', value: fmtNum(gmrs.openCount) },
        { label: 'Nearest', value: gmrs.nearestMi != null ? `${gmrs.nearestName || '—'} · ${fmtMi(gmrs.nearestMi)}` : '—' },
      ],
      4,
    );
    if (gmrs.repeaters?.length) {
      table(
        ['Name', 'Town', 'Type', 'Status', 'Travel tone', 'Updated', 'Coverage', 'Distance', 'Bearing'],
        gmrs.repeaters.slice(0, 10).map((r: any) => [
          r.name,
          [r.location, r.state].filter(Boolean).join(', ') || '—',
          r.type || '—',
          r.status || '—',
          r.travel || '—',
          r.modified ? String(r.modified).slice(0, 10) : '—',
          r.radiusMi != null && r.radiusMi > 0 ? `${fmtNum(r.radiusMi)} mi` : '—',
          fmtMi(r.distanceMi),
          r.bearing || '—',
        ]),
        { fontSize: 6.9, columnStyles: { 6: { halign: 'right' }, 7: { halign: 'right' } } },
      );
      if (gmrs.totalCount > 10) {
        note(`Showing the nearest 10 of ${fmtNum(gmrs.totalCount)}; the full list is available in the app (CSV download).`);
      }
    }
    note(`Source: ${gmrs.source || 'myGMRS.com'}${gmrs.generated ? ` — snapshot dated ${gmrs.generated}` : ''}. ${gmrs.note || ''}`);
  }

  // ───────────────────────────── chapter 03 ─────────────────────────────
  chapter('03', 'Threat assessment', 'Nineteen hazards scored on likelihood x impact, with the evidence and hazard datasets behind each score.');
  if (f.verdict?.available) {
    const v = f.verdict;
    h2('Threat level and priority actions (FEMA NRI)');
    tiles(
      [
        { label: 'Threat level', value: `${v.score}/100 — ${v.band}` },
        { label: 'FEMA NRI overall', value: v.nriOverall || '—' },
        {
          label: 'Primary concern',
          value: v.primaryConcerns?.[0] ? `${v.primaryConcerns[0].hazard} — ${v.primaryConcerns[0].rating}` : '—',
        },
        {
          label: 'Lowest-rated hazard',
          value: v.lowestConcerns?.[0] ? `${v.lowestConcerns[0].hazard} — ${v.lowestConcerns[0].rating}` : '—',
        },
      ],
      4,
    );
    para(v.summary, { size: 8.6 });
    if (v.prepareFirst?.length) {
      para('Prepare for these first', { size: 8.6, bold: true, gap: 1.4 });
      bullets(v.prepareFirst.map((a: any) => `${a.hazard}: ${a.action}`));
    }
    note(v.method);
  }
  h2('Threat matrix summary');
  table(
    ['#', 'Threat', 'Category', 'L', 'I', 'Score', 'Band', 'Confidence'],
    matrix.map((r, i) => [
      String(i + 1),
      r.threat,
      r.category,
      r.likelihood !== null ? String(r.likelihood) : '—',
      String(r.impact),
      riskScore(r) !== null ? String(riskScore(r)) : '—',
      riskBand(riskScore(r)).label,
      r.confidence,
    ]),
    {
      fontSize: 7.6,
      align: { 3: 'center', 4: 'center', 5: 'center' },
      bandColumn: 6,
      bandRow: (raw) => {
        const score = raw[5] === '—' ? null : Number(raw[5]);
        return riskBand(Number.isNaN(score) ? null : score).className;
      },
      columnStyles: { 0: { cellWidth: 7, halign: 'center' }, 3: { cellWidth: 8 }, 4: { cellWidth: 8 }, 5: { cellWidth: 13 }, 6: { cellWidth: 22, fontStyle: 'bold' }, 7: { cellWidth: 20 } },
    },
  );
  note('Likelihood 1-5 x Impact 1-5 = Risk score (max 25). Bands: Critical 20+, High 12+, Moderate 6+, Low under 6. Values reflect any edits made before export.');

  h2('Threat detail');
  scoredRows.forEach((r) => {
    const score = riskScore(r);
    const band = riskBand(score);
    const rgb = BAND_RGB[band.className] || MUTED;
    ensure(40);
    // threat header
    setFill(rgb);
    doc.rect(M, y - 3.4, 1.6, 4.8, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.6);
    setText(INK);
    doc.text(san(r.threat), M + 4, y, { maxWidth: CW - 48 });
    doc.setFontSize(7.8);
    setText(rgb);
    doc.text(san(`${score ?? '—'} · ${band.label.toUpperCase()}`), M + CW, y, { align: 'right' });
    y += 5;
    const rows: [string, string][] = [
      ['Exposure / vulnerability', r.exposure],
      ['Warning time', r.warningTime],
      ['Key indicators', r.keyIndicators],
      ['Evidence', r.evidence],
      ['Mitigations', r.mitigations],
    ];
    if (r.notes) rows.push(['Notes', r.notes]);
    rows.forEach(([k, v]) => {
      if (!v) return;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6);
      setText(MUTED);
      ensure(6.5);
      doc.text(san(k).toUpperCase(), M + 4, y, { charSpace: 0.25 });
      y += 3.2;
      para(v, { size: 8.2, x: M + 4, width: CW - 4, gap: 1.6, color: TEXT });
    });
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(6.9);
    setText(MUTED);
    ensure(5);
    doc.text(san(`Sources: ${r.sources || '—'} · Confidence: ${r.confidence}`), M + 4, y, { maxWidth: CW - 4 });
    y += 6;
    setDraw(RULE);
    doc.setLineWidth(0.15);
    doc.line(M, y - 2.6, M + CW, y - 2.6);
  });

  // hazard datasets
  h2('Hazard and environmental datasets');

  if (flood?.available) {
    para('Flood hazard (FEMA NFHL)', { size: 8.8, bold: true, gap: 1.6 });
    tiles(
      [
        { label: 'Zone at address', value: flood.zoneLabel || (flood.zonesAtAddress?.length ? flood.zonesAtAddress.join(', ') : 'Not mapped') },
        { label: 'SFHA at address', value: flood.sfhaAtAddress ? 'Yes' : 'No' },
        { label: `SFHA share · ${flood.sfhaShareRadiusMi ?? '—'} mi`, value: pct(flood.sfhaSharePct) },
        { label: 'Base flood elevation', value: flood.baseFloodElevationFt ? `${fmtNum(flood.baseFloodElevationFt)} ft` : '—' },
      ],
      4,
    );
    kvGrid(
      [
        ['SFHA polygons found', `${fmtNum(flood.sfhaPolygonsFound)} (within ${flood.layerRadiusMi} mi)`],
        ['Subtype / detail', flood.subtype || flood.zone || '—'],
      ],
      2,
    );
    note('FEMA National Flood Hazard Layer via Esri. Unmapped areas and pluvial (urban drainage) ponding are not represented.');
  }

  if (f.seismic?.design || f.seismic?.history) {
    const sd = f.seismic.design;
    const sh = f.seismic.history;
    para('Seismic hazard (USGS)', { size: 8.8, bold: true, gap: 1.6 });
    if (sd) {
      tiles(
        [
          { label: 'PGA_M', value: `${sd.pgam ?? '—'} g` },
          { label: 'S_S', value: `${sd.ss ?? '—'} g` },
          { label: 'S_1', value: `${sd.s1 ?? '—'} g` },
          { label: 'Seismic design category', value: sd.sdc ?? '—' },
        ],
        4,
      );
    }
    if (sh) {
      kvGrid(
        [
          [`M${sh.minMagnitude ?? 3}+ earthquakes, last ${sh.windowYears ?? 50} yrs`, `${fmtNum(sh.count)} within ${sh.radiusMi} mi`],
          ['Largest recorded', sh.maxMagnitude ? `M${sh.maxMagnitude}` : '—'],
          ['Most recent', sh.recent?.[0] ? `M${sh.recent[0].mag} — ${sh.recent[0].place}` : '—'],
          ['Design reference', sd?.reference || '—'],
        ],
        2,
      );
    }
    note('USGS design maps (ASCE 7-22, Risk Category III, Site Class D assumed) and the USGS earthquake catalog.');
  }

  if (nri) {
    para('FEMA National Risk Index (county)', { size: 8.8, bold: true, gap: 1.6 });
    tiles(
      [
        { label: 'Overall rating', value: String(nri.overall?.rating ?? '—') },
        { label: 'NRI score', value: nri.overall?.score != null ? fmtNum(nri.overall.score, 1) : '—' },
        { label: 'County', value: nri.countyFips ? `${loc.county || nri.countyFips}` : '—' },
        { label: 'Source', value: 'FEMA NRI' },
      ],
      4,
    );
    const hz = Object.entries(nri.hazards || {}).filter(([, v]) => v && v !== 'Not Applicable' && v !== 'Insufficient Data' && v !== 'No Rating');
    if (hz.length) {
      const half = Math.ceil(hz.length / 2);
      const rows: string[][] = [];
      for (let i = 0; i < half; i++) {
        rows.push([String(hz[i]?.[0] ?? ''), String(hz[i]?.[1] ?? ''), String(hz[i + half]?.[0] ?? ''), String(hz[i + half]?.[1] ?? '')]);
      }
      table(['Hazard', 'Risk rating', 'Hazard', 'Risk rating'], rows, { fontSize: 7.4 });
    }
    note('County-level risk ratings combining expected annual loss, social vulnerability and community resilience. Ratings of "Not Applicable" / "Insufficient Data" are hidden.');
  }

  if (f.epa?.available) {
    para('Chemical and industrial facilities (EPA ECHO)', { size: 8.8, bold: true, gap: 1.6 });
    tiles(
      [
        { label: 'Total facilities', value: fmtNum(f.epa.totalCount) },
        { label: 'TRI reporters', value: fmtNum(f.epa.triCount) },
        { label: 'RMP facilities', value: fmtNum(f.epa.rmpCount) },
        { label: 'Nearest facility', value: f.epa.nearestMi != null ? fmtMi(f.epa.nearestMi) : '—' },
      ],
      4,
    );
    if (f.epa.nearestName) kvGrid([['Nearest facility', f.epa.nearestName], ['Search radius', `${f.epa.radiusMi} mi`]], 2);
    if (f.epa.facilities?.length) {
      table(
        ['Facility', 'Address', 'Distance', 'Programs'],
        f.epa.facilities.slice(0, 10).map((x: any) => [
          x.name,
          [x.address, x.city, x.state].filter(Boolean).join(', ') || '—',
          fmtMi(x.distanceMi),
          (x.programs || []).join(', ') || '—',
        ]),
        { fontSize: 7.3, columnStyles: { 2: { halign: 'right', cellWidth: 18 } } },
      );
    }
    note(`EPA ECHO facility search within ${f.epa.radiusMi} mi. TRI = Toxics Release Inventory; RMP = Risk Management Plan.`);
  }

  if (f.dams?.available) {
    para('Dam inventory (USACE National Inventory of Dams)', { size: 8.8, bold: true, gap: 1.6 });
    tiles(
      [
        { label: 'Total dams', value: fmtNum(f.dams.totalCount) },
        { label: 'High hazard', value: fmtNum(f.dams.highCount) },
        { label: 'Significant hazard', value: fmtNum(f.dams.significantCount) },
        { label: 'Low hazard', value: fmtNum(f.dams.lowCount) },
      ],
      4,
    );
    kvGrid(
      [
        ['Nearest dam', f.dams.nearestName ? `${f.dams.nearestName} (${f.dams.nearestHazard || '?'} hazard) — ${f.dams.nearestMi != null ? fmtMi(f.dams.nearestMi) : '—'}` : '—'],
        ['Search radius', `${f.dams.radiusMi} mi`],
        [
          'EAP on record (high-hazard)',
          f.dams.eapCompliancePct != null
            ? `${f.dams.eapCompliancePct}%${f.dams.missingEapCount != null ? ` · ${f.dams.missingEapCount} missing` : ''} of ${f.dams.eapHighHazardCount ?? '—'}`
            : '—',
        ],
        ['Average dam age', f.dams.avgAgeYears != null ? `${f.dams.avgAgeYears} yrs` : '—'],
        [
          'Primary purposes',
          f.dams.primaryPurposes?.length ? f.dams.primaryPurposes.map((p: any) => `${p.purpose} (${p.count})`).join(' · ') : '—',
        ],
      ],
      2,
    );
    if (f.dams.dams?.length) {
      table(
        ['Dam', 'Distance', 'Hazard class', 'Height (ft)', 'Year', 'Condition'],
        f.dams.dams.slice(0, 10).map((d: any) => [
          d.name,
          fmtMi(d.distanceMi),
          d.hazardClass || '—',
          d.height != null ? fmtNum(d.height) : '—',
          d.yearCompleted ?? '—',
          d.conditionAssessment || '—',
        ]),
        {
          fontSize: 7.3,
          columnStyles: { 1: { halign: 'right' }, 2: { halign: 'center' }, 3: { halign: 'right' }, 4: { halign: 'center' } },
        },
      );
    }
    note('USACE NID. Hazard classification reflects consequences of failure, not current dam condition.');
  }

  if (f.fema?.available) {
    para(`FEMA disaster declarations since ${f.fema.sinceYear ?? 2005}`, { size: 8.8, bold: true, gap: 1.6 });
    tiles(
      [
        { label: 'Declared events', value: fmtNum(f.fema.totalEvents) },
        { label: 'Hurricane / coastal', value: fmtNum(f.fema.counts?.hurricane ?? 0) },
        { label: 'Severe storm', value: fmtNum(f.fema.counts?.severeStorm ?? 0) },
        { label: 'Flood', value: fmtNum(f.fema.counts?.flood ?? 0) },
        { label: 'Winter / ice', value: fmtNum(f.fema.counts?.winter ?? 0) },
        { label: 'Fire', value: fmtNum(f.fema.counts?.fire ?? 0) },
        { label: 'Tornado', value: fmtNum(f.fema.counts?.tornado ?? 0) },
        { label: 'Records collapsed', value: fmtNum(f.fema.totalRecords ?? 0) },
      ],
      4,
    );
    if (f.fema.recent?.length) {
      table(
        ['Declared', 'Title', 'Type', 'Begin', 'End'],
        f.fema.recent.slice(0, 10).map((r: any) => [r.declared || '—', r.title || '—', r.type || '—', r.began || '—', r.ended || '—']),
        { fontSize: 7.3, columnStyles: { 2: { cellWidth: 26 } } },
      );
    }
    note('OpenFEMA county records grouped into unique declared events; duplicate emergency/major-disaster records are collapsed, and minor events below damage thresholds are undercounted.');
  }

  if (f.environment?.available) {
    const env = f.environment;
    para('Air quality, radon and tick-borne risk', { size: 8.8, bold: true, gap: 1.6 });
    tiles(
      [
        { label: 'Current US AQI', value: env.air?.usAqi != null ? `${env.air.usAqi}${env.air.category ? ` — ${env.air.category}` : ''}` : '—' },
        { label: 'PM2.5', value: env.air?.pm25 != null ? `${env.air.pm25} ug/m3` : '—' },
        { label: 'Ozone', value: env.air?.ozone != null ? `${env.air.ozone} ug/m3` : '—' },
        { label: `Tick-borne (${env.lyme?.year ?? '—'})`, value: env.lyme ? `${env.lyme.level} — ${env.lyme.ratePer100k}/100k in ${env.lyme.state}` : '—' },
      ],
      4,
    );
    kvGrid(
      [
        ['EPA radon zone', env.radon ? `Zone ${env.radon.zone} — ${env.radon.label}` : '—'],
        ['Air snapshot', env.air?.observedAt || '—'],
        ['PM10 / NO2 / SO2 / CO', [env.air?.pm10, env.air?.no2, env.air?.so2, env.air?.co].map((v) => (v != null ? String(v) : '—')).join(' / ')],
        ['Radon county', env.radon?.county || loc.county || '—'],
      ],
      2,
    );
    note('AQI is a snapshot at run time (Open-Meteo). Radon zone is the EPA county map (county potential, not a home test — test every home). Lyme incidence is a state-level proxy, not a local risk model.');
  }

  const alerts: any[] = Array.isArray(f.alerts) ? f.alerts : [];
  const fires: any[] = f.fires?.fires || [];
  para('Active alerts and wildfires at run time', { size: 8.8, bold: true, gap: 1.6 });
  if (alerts.length) {
    table(
      ['Event', 'Severity', 'Onset', 'Ends', 'Headline'],
      alerts.slice(0, 10).map((a: any) => [a.event || '—', a.severity || '—', a.onset ? dateShort(a.onset) : '—', a.ends ? dateShort(a.ends) : '—', a.headline || '—']),
      { fontSize: 7.3 },
    );
  } else {
    para('NWS alerts: none active at run time.', { size: 8.4, gap: 1.4 });
  }
  if (fires.length) {
    table(
      ['Wildfire', 'Acres', 'Contained', 'Distance'],
      fires.slice(0, 10).map((x: any) => [
        x.name || '—',
        x.acres != null ? fmtNum(x.acres) : '—',
        x.percentContained != null ? `${x.percentContained}%` : '—',
        x.distanceMi != null ? fmtMi(x.distanceMi) : '—',
      ]),
      { fontSize: 7.3 },
    );
  } else {
    para(`Wildfires: none active within ${f.fires?.radiusMi ?? 60} mi at run time (NIFC WFIGS).`, { size: 8.4, gap: 1.4 });
  }

  // ───────────────────────────── chapter 04 ─────────────────────────────
  chapter('04', 'Collapse scenarios', 'Population pressure model, movement corridors and derived disruption scenarios for this location.');
  if (pressure) {
    h2('Golden Horde population pressure model');
    if (pressure.available) {
      tiles(
        [
          { label: 'Pressure index', value: `${pressure.pressureIndex}/100` },
          { label: 'Band', value: String(pressure.band) },
          { label: `Settlements >= 5k in ${pressure.radiusMi} mi`, value: fmtNum(pressure.centersCount) },
          { label: 'Population in model radius', value: fmtNum(pressure.totalPopulationInRadius) },
          { label: 'Nearest major centre', value: pressure.nearestMajor ? `${pressure.nearestMajor.name} · ${fmtMi(pressure.nearestMajor.distanceMi)} ${pressure.nearestMajor.bearing}` : '—' },
          { label: 'Est. arrival at 30 mph', value: pressure.nearestMajor ? `~${pressure.nearestMajor.etaHours} h` : '—' },
          { label: 'Highest pressure from', value: pressure.highestSector ? `${pressure.highestSector.sector} (${pressure.highestSector.sharePct}%)` : '—' },
          { label: 'Quietest approach', value: pressure.quietestApproach ? `${pressure.quietestApproach.sector} (${pressure.quietestApproach.sharePct}%)` : '—' },
          { label: 'Within 2-hour drive', value: pressure.populationWithin2HourDrive != null ? fmtNum(pressure.populationWithin2HourDrive) : '—' },
          { label: `Within ${pressure.radiusMi} mi`, value: pressure.populationWithinRadiusMi != null ? fmtNum(pressure.populationWithinRadiusMi) : '—' },
        ],
        4,
      );
      kvGrid(
        [
          ['Population within 25 mi', fmtNum(pressure.populationWithin25Mi)],
          ['Within 50 mi', fmtNum(pressure.populationWithin50Mi)],
          ['Within 100 mi', fmtNum(pressure.populationWithin100Mi)],
          ['Nearest centre', pressure.nearestCenter ? `${pressure.nearestCenter.name} (${fmtNum(pressure.nearestCenter.population)}) · ${fmtMi(pressure.nearestCenter.distanceMi)} ${pressure.nearestCenter.bearing}` : '—'],
        ],
        2,
      );
      if (pressure.topCenters?.length) {
        para('Largest contributing population centres', { size: 8.6, bold: true, gap: 1.6 });
        table(
          ['Source metro', 'Population', 'Distance', 'Bearing', 'Pressure share', 'ETA @ 30 mph'],
          pressure.topCenters.slice(0, 12).map((c: any) => [
            c.name,
            fmtNum(c.population),
            fmtMi(c.distanceMi),
            c.bearing || '—',
            `${c.pressureSharePct}%`,
            `~${c.etaHours} h`,
          ]),
          { fontSize: 7.5, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'center' }, 4: { halign: 'right' }, 5: { halign: 'right' } } },
        );
      }
      if (pressure.corridors?.length) {
        para('Modelled exodus corridors (scenario estimate)', { size: 8.6, bold: true, gap: 1.6 });
        table(
          ['Source metro', 'Cluster pop', 'Heading', 'Approach from', 'Est. flow (20%)', 'Tier', 'ETA'],
          pressure.corridors.map((c: any) => [
            c.source,
            fmtNum(c.clusterPopulation),
            c.heading,
            `${c.bearingFromSite} · ${fmtMi(c.distanceMi)}`,
            fmtNum(c.estFlow),
            c.tier,
            `~${c.etaHours} h`,
          ]),
          { fontSize: 7.4, columnStyles: { 1: { halign: 'right' }, 4: { halign: 'right' }, 6: { halign: 'right' } } },
        );
      }
      if (pressure.sectors?.length) {
        para('Population by approach sector', { size: 8.6, bold: true, gap: 1.6 });
        table(
          ['Sector', 'Centres', 'Population', 'Share of pressure'],
          pressure.sectors.map((s: any) => [s.sector, fmtNum(s.centers), fmtNum(s.population), `${s.sharePct}%`]),
          { fontSize: 7.5, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } } },
        );
      }
      note(pressure.method || '');
    } else {
      para('Population pressure model was not available for this location.');
    }
  }

  h2('Derived disruption scenarios');
  const scenarios: string[] = [];
  if (pressure?.available) {
    const sev = Number(pressure.pressureIndex) >= 70;
    scenarios.push(
      `${sev ? 'High' : 'Moderate'} inward-movement scenario: roughly ${fmtNum(pressure.totalPopulationInRadius)} people live inside the ${pressure.radiusMi}-mile model radius, with inflow concentrated from the ${pressure.highestSector?.sector || '—'} (${pressure.highestSector?.sharePct ?? '—'}% of modelled pressure). The quietest approach is the ${pressure.quietestApproach?.sector || '—'} sector.`,
    );
    if (pressure.nearestMajor) {
      scenarios.push(
        `Nearest major population centre: ${pressure.nearestMajor.name} (${fmtNum(pressure.nearestMajor.population)} residents) ${fmtMi(pressure.nearestMajor.distanceMi)} to the ${pressure.nearestMajor.bearing}, about ${pressure.nearestMajor.etaHours} h away at 30 mph.`,
      );
    }
  }
  if (sustain) {
    if (sustain.foodBufferDays != null) {
      scenarios.push(
        sustain.foodBufferDays < 3
          ? `Retail food buffer is only about ${sustain.foodBufferDays} day(s) at normal demand (${fmtNum(sustain.supermarketsWithin5Mi)} supermarkets within 5 mi). Stores would empty quickly; household stock is the real buffer.`
          : `Retail food buffer is about ${sustain.foodBufferDays} day(s) at normal demand across ${fmtNum(sustain.supermarketsWithin5Mi)} supermarkets within 5 mi.`,
      );
    }
    if (sustain.fuelBufferDays != null) {
      scenarios.push(
        sustain.fuelBufferDays < 2
          ? `Fuel buffer is about ${sustain.fuelBufferDays} day(s) at normal demand (${fmtNum(sustain.fuelWithin5Mi)} stations within 5 mi) — plan for queues and rationing during a regional outage.`
          : `Fuel buffer is about ${sustain.fuelBufferDays} day(s) at normal demand (${fmtNum(sustain.fuelWithin5Mi)} stations within 5 mi).`,
      );
    }
    scenarios.push(
      `Water and utilities: ${sustain.waterWorks != null ? fmtNum(sustain.waterWorks) : '—'} water/treatment works and ${fmtNum(osm?.counts?.substation ?? 0)} electrical substations in the ring. Extended grid outage is the scenario most likely to cascade into water and fuel failures.`,
    );
  }
  if (tacA) {
    scenarios.push(
      `Security/egress scenario: tactical terrain scores ${tacA.score}/100 (${tacA.rating}); ${tactical.roadCount ?? 0} major roads approach from ${tacA.approachQuadrants?.length ?? 0} quadrant(s) and ${fmtNum(tactical.bridgeCount ?? 0)} bridge crossings are mapped. Chokepoints at bridges and river crossings will constrain both evacuation and inbound movement.`,
    );
  }
  if (topThreat) {
    scenarios.push(
      `Dominant hazard scenario: ${topThreat.threat} scores ${riskScore(topThreat)} (${riskBand(riskScore(topThreat)).label}), driven by ${topThreat.exposure} Warning time is ${String(topThreat.warningTime).replace(/\.$/, '')}.`,
    );
  }
  if (scenarios.length) bullets(scenarios);
  else para('No scenario inputs were available for this run.');

  // ───────────────────────────── chapter 05 ─────────────────────────────
  if (f.fallout) {
    const fo = f.fallout;
    h2('Nuclear fallout exposure (qualitative)');
    if (fo.plant) {
      kvGrid(
        [
          ['Nearest plant', `${fo.plant.name} — ${fo.plant.distanceMi} mi to the ${fo.plant.direction}${Number.isFinite(fo.plant.bearingDeg) ? ` (${fo.plant.bearingDeg}°)` : ''}`],
          ['Prevailing wind', fo.wind ? `from ${fo.wind.prevailingFromLabel} (${fo.wind.prevailingFromDeg}°)${fo.wind.winterFromLabel || fo.wind.summerFromLabel ? ` · winter ${fo.wind.winterFromLabel ?? '—'} / summer ${fo.wind.summerFromLabel ?? '—'}` : ''}` : '—'],
          ['Wind geometry', fo.risk || '—'],
          ['Distance band', fo.zone || '—'],
        ],
        1,
      );
    }
    para(fo.relationText, { size: 8.2 });
    bullets(fo.guidance);
    para(fo.method, { size: 6.8, color: MUTED });
  }

  chapter('05', 'Climate and food production', 'The growing window, sun, water and weather that decide whether this ground can help sustain you.');
  const c = f.climate;
  if (c) {
    h2(`Climate summary (${c.period || '10-year'}, Open-Meteo)`);
    tiles(
      [
        { label: 'Avg annual high', value: `${c.avgAnnualHighF ?? '—'}°F` },
        { label: 'Avg annual low', value: `${c.avgAnnualLowF ?? '—'}°F` },
        { label: 'Mean temperature', value: `${c.meanTempF ?? '—'}°F` },
        { label: 'Avg annual precip', value: `${c.avgAnnualPrecipIn ?? '—'} in` },
        { label: 'Days >= 95°F', value: `${c.hotDays95PerYear ?? '—'} / yr` },
        { label: 'Days <= 32°F', value: `${c.freezeDays32PerYear ?? '—'} / yr` },
        { label: 'Days <= 10°F', value: `${c.hardFreezeDays10PerYear ?? '—'} / yr` },
        { label: 'Heavy precip days (>= 1 in)', value: `${c.heavyPrecipDays1inPerYear ?? '—'} / yr` },
        { label: 'Mean max wind gust', value: `${c.meanAnnualMaxGustMph ?? '—'} mph` },
        { label: 'Max gust in period', value: `${c.maxGustMph ?? '—'} mph` },
        { label: 'Precip days', value: `${c.precipDaysPerYear ?? '—'} / yr` },
        { label: 'NWS office', value: f.nws?.officeId ? `${f.nws.officeId}${f.nws.city ? ` (${f.nws.city}, ${f.nws.state})` : ''}` : '—' },
      ],
      4,
    );
    note(`${c.source || 'Open-Meteo ERA5 archive'}. Period ${c.period || '—'} (${c.years ?? '—'} years), model elevation ${c.modelElevationM ?? '—'} m.`);
    if (c.frost) {
      para('Growing season and temperature extremes', { size: 8.8, bold: true, gap: 1.6 });
      tiles(
        [
          { label: 'Last spring frost (median)', value: c.frost.lastSpring?.label || '—' },
          { label: 'First fall frost (median)', value: c.frost.firstFall?.label || '—' },
          { label: 'Growing days', value: c.frost.growingDays != null ? `${c.frost.growingDays} days` : '—' },
          { label: 'Years analysed', value: String(c.frost.yearsUsed ?? '—') },
          { label: 'Avg annual snowfall', value: c.snowfallAnnualIn != null ? `${c.snowfallAnnualIn} in` : '—' },
          { label: 'Record high (period)', value: c.recordHighF != null ? `${c.recordHighF}°F` : '—' },
          { label: 'Record low (period)', value: c.recordLowF != null ? `${c.recordLowF}°F` : '—' },
        ],
        4,
      );
      if (c.monthlyNormals?.length) {
        table(
          ['Month', 'Avg low (°F)', 'Avg high (°F)'],
          c.monthlyNormals.map((m: any) => [m.month, m.avgLowF != null ? String(m.avgLowF) : '—', m.avgHighF != null ? String(m.avgHighF) : '—']),
          { fontSize: 7.6, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } } },
        );
      }
      note(c.frost.method || '');
    }
  } else {
    para('Climate summary was not available for this location.');
  }

  const sol = f.solar?.available ? f.solar : null;
  if (sol) {
    h2('Solar potential and growing climate (NASA POWER)');
    tiles(
      [
        { label: 'Annual avg irradiance', value: sol.annualIrradiance != null ? `${fmtNum(sol.annualIrradiance, 1)} ${sol.unit}` : '—' },
        { label: 'Peak sun hours', value: sol.peakSunHours != null ? `${fmtNum(sol.peakSunHours, 1)} h/day` : '—' },
        { label: 'Optimal panel tilt', value: sol.optimalTiltDeg != null ? `~${sol.optimalTiltDeg}°` : '—' },
        { label: 'Est. USDA hardiness zone', value: sol.hardinessZone ? `Zone ${sol.hardinessZone}` : '—' },
        { label: 'Clear-sky irradiance', value: sol.annualClearSky != null ? `${fmtNum(sol.annualClearSky, 1)} ${sol.unit}` : '—' },
        { label: 'Avg annual extreme min', value: sol.annualMinTempF != null ? `${fmtNum(sol.annualMinTempF, 1)}°F` : '—' },
        { label: 'Freeze days (<= 32°F)', value: c ? `${c.freezeDays32PerYear} / yr` : '—' },
        { label: 'Winter tilt adjustment', value: sol.winterTiltDeg != null ? `~${sol.winterTiltDeg}°` : '—' },
        { label: 'December peak sun hours', value: sol.decemberPeakSunHours != null ? `${fmtNum(sol.decemberPeakSunHours, 1)} h/day` : '—' },
        { label: '400 W panel, December (est.)', value: sol.panel400DecWh != null ? `~${fmtNum(sol.panel400DecWh)} Wh/day` : '—' },
        { label: 'Source', value: sol.source ? 'NASA POWER' : '—' },
      ],
      4,
    );
    if (sol.daylight?.length) {
      table(
        ['Seasonal daylight (calculated)', 'Hours'],
        sol.daylight.map((d: any) => [d.label, d.text || `${fmtNum(d.hours, 1)} h`]),
        { fontSize: 7.6, columnStyles: { 1: { halign: 'right' } } },
      );
    }
    if (sol.monthly?.length) {
      table(
        ['Month', 'All-sky (kWh/m2/day)', 'Clear-sky (kWh/m2/day)'],
        sol.monthly.map((m: any) => [m.month, m.allsky != null ? fmtNum(m.allsky, 2) : '—', m.clearsky != null ? fmtNum(m.clearsky, 2) : '—']),
        { fontSize: 7.6, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } } },
      );
    }
    note(`${sol.source || 'NASA POWER climatology'}. Peak sun hours approx. equals annual average irradiance. Hardiness zone is estimated from monthly minimum temperature data.`);
  }

  // ───────────────────────────── chapter 06 ─────────────────────────────
  chapter('06', 'Community and demographics', 'Who lives here, how they live, and what that means for mutual aid and recovery capacity.');
  if (pop?.rings?.length) {
    h2(`Population and housing (${pop.acsRelease || 'US Census / ACS'})`);
    para(
      `Approximately ${fmtNum(pop.totalPopOuterRing)} residents live inside the ${study.outerMi}-mile outer ring (${fmtNum(pop.tractsInOuterRing)} census tracts included by centroid; approximate).`,
      { size: 8.8 },
    );
    table(
      ['Ring', 'Population', 'Density / sq mi', 'Median HH income', 'Median age', 'Owner-occupied', 'Transit commute', 'Households'],
      pop.rings.map((r: any) => [
        `${r.radiusMi} mi`,
        fmtNum(r.pop),
        fmtNum(r.densitySqMi, 1),
        r.medianIncome ? `$${fmtNum(r.medianIncome)}` : '—',
        r.medianAge ?? '—',
        r.ownerPct != null ? `${r.ownerPct}%` : '—',
        r.transitPct != null ? `${r.transitPct}%` : '—',
        r.households != null ? fmtNum(r.households) : '—',
      ]),
      {
        fontSize: 7.6,
        columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' } },
      },
    );

    const comm = pop.community || outerPop;
    if (comm) {
      h2(`Community and housing profile (${comm.radiusMi ?? study.outerMi}-mile ring)`);
      tiles(
        [
          { label: 'Households', value: fmtNum(comm.households) },
          { label: 'Under 18', value: pct(comm.pctUnder18) },
          { label: 'Age 65+', value: pct(comm.pct65Plus) },
          { label: 'Family households', value: pct(comm.familyHouseholdPct) },
          { label: 'Married couples', value: pct(comm.marriedCouplePct) },
          { label: 'Living alone', value: pct(comm.livingAlonePct) },
          { label: 'HS diploma or higher', value: pct(comm.hsPlusPct) },
          { label: "Bachelor's or higher", value: pct(comm.bachelorPlusPct) },
          { label: 'Labor-force participation', value: pct(comm.laborForcePct) },
          { label: 'Unemployment', value: pct(comm.unemploymentPct) },
          { label: 'Median home value', value: comm.medianHomeValue ? `$${fmtNum(comm.medianHomeValue)}` : '—' },
          { label: 'Median gross rent', value: comm.medianGrossRent ? `$${fmtNum(comm.medianGrossRent)}/mo` : '—' },
          { label: 'Foreign-born', value: pct(comm.foreignBornPct) },
          { label: 'Poverty rate', value: pct(comm.povertyPct) },
          { label: 'Vacancy rate', value: pct(comm.vacancyPct) },
          { label: 'Median property tax', value: comm.medianPropertyTax ? `$${fmtNum(comm.medianPropertyTax)}/yr` : '—' },
        ],
        4,
      );
      note(
        `ACS 5-year estimates aggregated over whole census tracts whose centroid falls in the ${comm.radiusMi ?? study.outerMi}-mile ring (tables B01001, B11001, B11003, B15003, B23025, B28002, B25077, B25064, B05002, B17001, B25002, B25103). Approximate.`,
      );
      if (comm.householdMix) {
        para('Household mix (% of households)', { size: 8.6, bold: true, gap: 1.4 });
        table(
          ['Household type', 'Share'],
          [
            ['Couples with kids', pct(comm.householdMix.couplesWithKidsPct)],
            ['Couples, no kids at home', pct(comm.householdMix.couplesNoKidsPct)],
            ['Single parents', pct(comm.householdMix.singleParentsPct)],
            ['Living alone', pct(comm.householdMix.livingAlonePct)],
            ['Other households', pct(comm.householdMix.otherPct)],
          ],
          { fontSize: 7.8, columnStyles: { 1: { halign: 'right' } } },
        );
      }
      if (comm.ageBrackets?.length) {
        para('Age distribution (% of residents)', { size: 8.6, bold: true, gap: 1.4 });
        table(
          ['Age bracket', ...comm.ageBrackets.map((b: any) => b.label)],
          [['Share', ...comm.ageBrackets.map((b: any) => pct(b.pct))]],
          { fontSize: 7.4, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' }, 6: { halign: 'right' }, 7: { halign: 'right' }, 8: { halign: 'right' }, 9: { halign: 'right' } } },
        );
      }
      if (comm.broadbandPct != null) {
        note(`Households with a broadband subscription: ${pct(comm.broadbandPct)} (ACS B28002).`);
      }
    }

    if (pop.countyProfile?.industries?.length) {
      h2(`Employment by industry — ${pop.countyProfile.name || 'county'}`);
      table(
        ['Industry', 'Workers', 'Share'],
        pop.countyProfile.industries.map((x: any) => [x.label, fmtNum(x.count), pct(x.pct)]),
        { fontSize: 7.6, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } } },
      );
      note(`${pop.countyProfile.source || 'Census ACS C24030'}. County-level; workers ${fmtNum(pop.countyProfile.totalWorkers)}.`);
    }
  } else {
    para('Census population data was not available for this location.');
  }

  // ───────────────────────────── chapter 07 ─────────────────────────────
  if (f.elections?.available || f.migration?.available || f.crime?.available || f.ruca?.available) {
    h2('County context: elections, crime, migration and rural-urban class');
    if (f.elections?.available) {
      table(
        ['Year', 'Total votes', 'GOP', 'DEM', 'Other', 'Margin'],
        f.elections.years.map((y: any) => [
          y.year,
          fmtNum(y.totalVotes),
          `${Number(y.gopPct).toFixed(1)}%`,
          `${Number(y.demPct).toFixed(1)}%`,
          `${Number(y.otherPct).toFixed(1)}%`,
          `${y.marginGopPct >= 0 ? 'R' : 'D'} +${Math.abs(y.marginGopPct).toFixed(1)}`,
        ]),
        { fontSize: 7.6, columnStyles: { 0: { cellWidth: 16 }, 1: { cellWidth: 26 } } },
      );
    }
    if (f.crime?.available) {
      const cr = f.crime;
      table(
        ['Crime rate per 100,000 (' + cr.year + ')', 'County', 'US', 'County as % of US'],
        [
          ['Violent', cr.violentPer100k, cr.national?.violentPer100k ?? '—', cr.vsNationalViolent != null ? `${cr.vsNationalViolent}%` : '—'],
          ['Property', cr.propertyPer100k, cr.national?.propertyPer100k ?? '—', cr.vsNationalProperty != null ? `${cr.vsNationalProperty}%` : '—'],
        ],
        { fontSize: 7.6, columnStyles: { 0: { cellWidth: 44 }, 1: { cellWidth: 20 }, 2: { cellWidth: 20 }, 3: { cellWidth: 26 } } },
      );
      kvGrid(
        [
          ['5-year totals (' + cr.window + ')', `${cr.violent5y.toLocaleString('en-US')} violent / ${cr.property5y.toLocaleString('en-US')} property`],
          ['Reporting coverage', `${cr.coveragePct}% of residents · ${cr.agencies} reporting agency(ies)`],
        ],
        1,
      );
    }
    const kvC: [string, string][] = [];
    if (f.migration?.available) {
      const mg = f.migration;
      kvC.push([
        `Net migration (IRS SOI ${mg.taxYear})`,
        `${mg.netPeople >= 0 ? '+' : ''}${mg.netPeople.toLocaleString('en-US')} people (in ${mg.inflowPeople.toLocaleString('en-US')} / out ${mg.outflowPeople.toLocaleString('en-US')})`,
      ]);
      kvC.push(['Foreign in / out', `${mg.inflowForeignPeople.toLocaleString('en-US')} / ${mg.outflowForeignPeople.toLocaleString('en-US')}`]);
    }
    if (f.ruca?.available) kvC.push([`USDA RUCA (ZIP ${f.ruca.zip})`, `${f.ruca.label} — ${f.ruca.bucket}`]);
    if (kvC.length) kvGrid(kvC, 1);
    para(
      'Elections: compiled county presidential returns 2020 & 2024 (tonmcg/US_County_Level_Election_Results_08-24) — indicative, descriptive only. Crime: FBI Crime Data Explorer reported offenses 2025 (Zenodo 23772522 compilation, CC-BY-4.0); reported offenses only, coverage varies. Migration: IRS SOI county-to-county 2022→2023, tax-filing households only. RUCA: USDA ERS 2020 ZIP-level commuting-area codes.',
      { size: 6.8, color: MUTED },
    );
  }

  if (f.countyCompare?.available) {
    const cc = f.countyCompare;
    const colsOf = (r: any) => [
      r.medianIncome != null ? `$${fmtNum(r.medianIncome)}` : '—',
      r.medianHomeValue != null ? `$${fmtNum(r.medianHomeValue)}` : '—',
      r.propertyTaxRatePct != null ? `${r.propertyTaxRatePct}%` : '—',
      r.ownerPct != null ? `${r.ownerPct}%` : '—',
      r.bachelorPlusPct != null ? `${r.bachelorPlusPct}%` : '—',
      r.povertyPct != null ? `${r.povertyPct}%` : '—',
      r.vacancyPct != null ? `${r.vacancyPct}%` : '—',
    ];
    const nriOf = (r: any) => (r?.nriScore != null ? `${r.nriScore}${r.nriRating ? ` ${r.nriRating}` : ''}` : '—');
    const body: any[][] = [
      [`${cc.county.name} (this county)`, nriOf(cc.county), ...colsOf(cc.county)],
      ...(cc.neighbours || []).map((n: any) => [`${n.name} (${n.distanceMi} mi)`, nriOf(n), ...colsOf(n)]),
    ];
    if (cc.state) body.push([`${cc.state.name} (state)`, '—', ...colsOf(cc.state)]);
    if (cc.national) body.push(['United States', '—', ...colsOf(cc.national)]);
    h2('County comparison (Census ACS)');
    table(['Area', 'NRI risk', 'Median income', 'Home value', 'Tax rate', 'Owner-occ.', "Bachelor's+", 'Poverty', 'Vacancy'], body, {
      fontSize: 6.6,
      columnStyles: { 0: { cellWidth: 40 }, 1: { cellWidth: 24 } },
    });
    if (cc.nriRank) {
      para(
        `Regional resilience rank (FEMA NRI): ${cc.nriRank.rank} of ${cc.nriRank.of} lowest risk — lowest ${cc.nriRank.lowest.name} (${cc.nriRank.lowest.score}), highest ${cc.nriRank.highest.name} (${cc.nriRank.highest.score}).`,
        { size: 7.6 },
      );
    }
    para(cc.note, { size: 6.8, color: MUTED });
  }

  chapter('07', 'Tactical terrain', 'Elevation, relief, approach routes, water barriers and the defensibility of this ground.');
  const t = f.terrain;
  if (t) {
    h2('Terrain and elevation (USGS 3DEP)');
    tiles(
      [
        { label: 'Center elevation', value: `${fmtNum(t.centerElevationFt)} ft` },
        { label: 'Sampled relief', value: `${fmtNum(t.reliefFt)} ft` },
        { label: 'Range', value: `${fmtNum(t.minFt)} - ${fmtNum(t.maxFt)} ft` },
        { label: 'Samples taken', value: String(t.samples?.length ?? '—') },
      ],
      4,
    );
    if (t.samples?.length) {
      table(
        ['Sample point', 'Latitude', 'Longitude', 'Elevation (ft)'],
        t.samples.map((s: any) => [s.label, Number(s.lat).toFixed(5), Number(s.lon).toFixed(5), fmtNum(s.elevationFt)]),
        { fontSize: 7.5, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } } },
      );
    }
    note('Sampled at the center and 8 compass points on the mid and outer rings (USGS 3DEP). Relief is a sample, not a full DEM analysis.');
  }

  if (tactical) {
    h2('Tactical terrain assessment');
    tiles(
      [
        { label: 'Defensibility score', value: tacA ? `${tacA.score}/100 (${tacA.rating})` : '—' },
        {
          label: 'High ground',
          value: tacA?.highGround
            ? tacA.highGround.direction === 'Center'
              ? 'At study center'
              : `${tacA.highGround.direction} · +${fmtNum(tacA.highGround.reliefAboveCenterFt)} ft`
            : '—',
        },
        { label: 'Approach routes', value: `${tactical.roadCount ?? 0} roads, ${tacA?.approachQuadrants?.length ?? 0} quadrants` },
        { label: 'Bridge crossings', value: fmtNum(tactical.bridgeCount ?? 0) },
        { label: 'Named rivers / canals', value: fmtNum(tactical.riverCount ?? 0) },
        { label: 'Road segments analysed', value: fmtNum(tactical.roadSegments ?? 0) },
        { label: 'Nearest bridge', value: tactical.nearestBridge ? `${tactical.nearestBridge.name || 'Bridge'} · ${fmtMi(tactical.nearestBridge.distanceMi)} ${tactical.nearestBridge.bearing || ''}` : '—' },
        { label: 'Search radius', value: `${tactical.radiusMi} mi` },
      ],
      4,
    );
    if (tacA?.subscores?.length) {
      para('Sub-assessments', { size: 8.6, bold: true, gap: 1.4 });
      table(
        ['Dimension', 'Score', 'Confidence', 'Priority', 'Summary'],
        tacA.subscores.map((s: any) => [s.label, s.score != null ? `${s.score}/100` : '—', s.confidence, s.priority, s.summary]),
        { fontSize: 7.2 },
      );
      const imps: string[] = [];
      for (const s of tacA.subscores) {
        if (!s.implications?.length) continue;
        imps.push(`${s.label}: ${s.implications.join(' ')}`);
      }
      if (imps.length) bullets(imps);
    }
    if (tacA?.considerations?.length) {
      para('Considerations', { size: 8.6, bold: true, gap: 1.4 });
      bullets(tacA.considerations);
    }
    if (tacA?.method) note(tacA.method);

    if (tactical.quadrants) {
      para('Major approach roads by quadrant', { size: 8.6, bold: true, gap: 1.4 });
      table(
        ['Quadrant', 'N', 'E', 'S', 'W'],
        [['Major road routes', fmtNum(tactical.quadrants.N ?? 0), fmtNum(tactical.quadrants.E ?? 0), fmtNum(tactical.quadrants.S ?? 0), fmtNum(tactical.quadrants.W ?? 0)]],
        { fontSize: 7.6, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } } },
      );
    }
    if (tactical.routes?.length) {
      para('Approach routes (nearest first)', { size: 8.6, bold: true, gap: 1.4 });
      table(
        ['Road', 'Ref', 'Class', 'Distance', 'Bearing', 'Segments'],
        tactical.routes.slice(0, 15).map((r: any) => [
          r.name || '—',
          r.ref || '—',
          r.roadClass || '—',
          fmtMi(r.distanceMi),
          r.bearing || '—',
          fmtNum(r.segments ?? 0),
        ]),
        { fontSize: 7.4, columnStyles: { 3: { halign: 'right' }, 4: { halign: 'center' }, 5: { halign: 'right' } } },
      );
    }
    if (tactical.rivers?.length) {
      para('Water corridors (nearest first)', { size: 8.6, bold: true, gap: 1.4 });
      table(
        ['River / canal', 'Distance', 'Bearing'],
        tactical.rivers.slice(0, 12).map((r: any) => [r.name || '—', fmtMi(r.distanceMi), r.bearing || '—']),
        { fontSize: 7.4, columnStyles: { 1: { halign: 'right' }, 2: { halign: 'center' } } },
      );
    }
    note('OpenStreetMap (Overpass). Terrain and routes are sampled/modelled from public data — verify line-of-sight, cover and seasonality on the ground.');
  } else {
    para('Tactical terrain scan was not available for this run.');
  }

  // ───────────────────────────── appendix ─────────────────────────────
  if (f.analyst?.available) {
    const an = f.analyst;
    chapter('08', 'Analyst assessment', 'The bottom line: recommendation, what drives it, the scenario fit and the first moves that change the outcome.');
    tiles(
      [
        { label: 'Recommendation', value: an.recommendation },
        { label: 'Planning score', value: an.score !== null && an.score !== undefined ? `${an.score}/100` : '—' },
        { label: 'Stockpile depth', value: an.stockpile?.grade || '—' },
        { label: 'NRI percentile', value: an.percentile ? an.percentile.split(' ')[0] : '—' },
      ],
      4,
    );
    para(an.recommendationNote, { size: 8.4, color: MUTED });
    kvGrid(
      [
        ['Strongest reason', an.strongestReason],
        ['Largest planning weakness', an.largestWeakness],
      ],
      1,
    );
    if (an.percentile) para(an.percentile, { size: 8, color: MUTED });

    h2('First three actions');
    bullets(an.firstActions.map((a: any, i: number) => `${i + 1}. ${a.action} Why: ${a.reason}`));

    h2('Scenario fit');
    table(
      ['Scenario', 'Fit', 'Score'],
      an.bestFor.map((b: any) => [b.name, b.fit, b.score !== null && b.score !== undefined ? `${b.score}/100` : '—']),
      { fontSize: 7.6, columnStyles: { 0: { cellWidth: 86 }, 1: { cellWidth: 22 }, 2: { cellWidth: 20 } } },
    );

    h2('Scout archetype fit');
    bullets(an.archetypes.map((x: any) => `${x.fit ? 'Fits' : 'Does not fit'} — ${x.name}: ${x.note}`));

    h2('System character and cascading failure risk');
    table(
      ['System', 'Rating', 'Basis'],
      an.characters.map((c: any) => [c.label, c.rating, c.note]),
      { fontSize: 7.2, columnStyles: { 0: { cellWidth: 24 }, 1: { cellWidth: 20 } } },
    );
    para(an.cascade, { size: 8.2 });
    h2('Supply chain and stockpile depth');
    para(an.stockpile?.note || '—', { size: 8.2 });
    para(an.method, { size: 6.8, color: MUTED });
  }

  chapter('A', 'Reference appendix', 'Data sources, run log, map layers, data gaps, methodology and disclaimer.');
  h2('A1 · Data sources and run log');
  table(
    ['Source', 'Component', 'Status', 'Features', 'Time (ms)', 'Result'],
    study.sources.map((s: any) => [
      s.label,
      s.component,
      String(s.status).toUpperCase(),
      s.count != null ? fmtNum(s.count) : '—',
      s.durationMs != null ? fmtNum(s.durationMs) : '—',
      s.message || '—',
    ]),
    { fontSize: 7.1, columnStyles: { 2: { cellWidth: 16 }, 3: { cellWidth: 16, halign: 'right' }, 4: { cellWidth: 18, halign: 'right' } } },
  );

  h2('A2 · Map layers');
  para(`The Google Earth KMZ export contains ${study.layers.length} layers built from the run. Feature counts are after display caps.`, { size: 8.6 });
  table(
    ['Layer', 'Component', 'Features shown', 'Total returned'],
    study.layers.map((l: any) => [
      l.label,
      l.component,
      `${fmtNum(l.shown)}${l.truncatedForStorage ? ' (reduced for storage)' : ''}`,
      fmtNum(l.total),
    ]),
    { fontSize: 7.4, columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' } } },
  );

  h2('A3 · Data gaps and caveats');
  if (study.gaps?.length) bullets(study.gaps, { size: 8.4 });
  else para('No data gaps were recorded for this run.', { size: 8.6 });

  h2('A4 · Methodology');
  para(
    `Study centre resolved via ${loc.resolvedBy} (${loc.matchedAddress || loc.displayName}). Coordinates ${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}; study rings ${ringTxt} miles; outer ring ${study.outerMi} miles.${loc.approximate ? ' Location is approximate: ' + (loc.geocodeNote || 'exact address not matched') + '.' : ''}`,
    { size: 8.6 },
  );
  if (resilience?.method) para(`Preparedness score: ${resilience.method}`, { size: 8.6 });
  if (pressure?.method) para(`Population pressure: ${pressure.method}`, { size: 8.6 });
  if (tacA?.method) para(`Tactical terrain: ${tacA.method}`, { size: 8.6 });
  para('Threat matrix: each row is scored 1-5 for likelihood and 1-5 for impact from the retrieved facts; risk = likelihood x impact. Edits made before export are preserved in this report.', {
    size: 8.6,
  });

  if (f.utilities?.available) {
    const u = f.utilities;
    const tx = u.transmission;
    const cl = tx?.classes || {};
    h2('A5 · Grid & water utilities inventory');
    kvGrid(
      [
        ['Transmission line segments', tx?.total != null ? `${tx.total}${tx.capped ? '+' : ''}` : '—'],
        ['Highest voltage', tx?.highestKv ? `${tx.highestKv} kV${tx.highestOwner ? ` — ${tx.highestOwner}` : ''}` : '—'],
        ['≥138 kV segments', tx ? String((cl.ehv || 0) + (cl.hvt || 0)) : '—'],
        ['Wastewater facilities (EPA)', u.wastewater?.count != null ? String(u.wastewater.count) : '—'],
        ['Water works / treatment (OSM)', f.osm?.counts?.water != null ? String(f.osm.counts.water) : '—'],
        ['Wastewater plants (OSM)', f.osm?.counts?.wastewater != null ? String(f.osm.counts.wastewater) : '—'],
        ['Community water systems (EPA)', u.water?.systems != null ? String(u.water.systems) : '—'],
        ['Population served by those systems (system-wide)', u.water?.populationServed != null ? u.water.populationServed.toLocaleString('en-US') : '—'],
        ['Service connections (system-wide)', u.water?.connections != null ? u.water.connections.toLocaleString('en-US') : '—'],
        ['Electrical substations (OSM)', f.osm?.counts?.substation != null ? String(f.osm.counts.substation) : '—'],
        [
          'Substations ≥138 kV (OSM voltage tags)',
          f.osm?.substationKv
            ? `${(f.osm.substationKv.ehv || 0) + (f.osm.substationKv.hvt || 0)}${f.osm.substationKv.highestKv ? ` — highest ${f.osm.substationKv.highestKv} kV` : ''}`
            : '—',
        ],
        [
          'Substations 69–137 / <69 / untagged',
          f.osm?.substationKv ? `${f.osm.substationKv.sub || 0} / ${f.osm.substationKv.dist || 0} / ${f.osm.substationKv.unknown || 0}` : '—',
        ],
      ],
      2,
    );
    if (u.water?.top?.length) {
      para(`Largest systems intersecting the ring: ${u.water.top.map((x: any) => `${x.name} (${x.population.toLocaleString('en-US')})`).join('; ')}.`, { size: 7.4, color: MUTED });
    }
    if (tx) {
      table(
        ['Voltage class', 'Segments (HIFLD)'],
        [
          ['Extra-high voltage (≥345 kV)', cl.ehv ?? '—'],
          ['High-voltage transmission (138–344 kV)', cl.hvt ?? '—'],
          ['Sub-transmission (69–137 kV)', cl.sub ?? '—'],
          ['Distribution (<69 kV)', cl.dist ?? '—'],
          ['Voltage unknown', cl.unknown ?? '—'],
        ],
        { fontSize: 7.6, columnStyles: { 0: { cellWidth: 90 } } },
      );
    }
    para(u.note, { size: 7.2, color: MUTED });
  }

  if (f.legal?.available) {
    const lg = f.legal;
    h2(`A6 · Legal & regulatory quick reference (${lg.stateCode})`);
    kvGrid(
      [
        ['State income tax on wages', lg.incomeTaxNone ? 'None' : 'Levied'],
        ['State estate / inheritance tax', lg.estateOrInheritanceTax == null ? '—' : lg.estateOrInheritanceTax ? 'Applies' : 'None'],
        ['Permitless concealed carry (late 2026)', lg.permitlessCarry ? 'Yes — eligible residents' : 'No — permit required'],
        ['Right-to-work state', lg.rightToWork == null ? '—' : lg.rightToWork ? 'Yes' : 'No'],
        ['Effective property-tax rate (county)', lg.propertyTaxRatePct != null ? `${lg.propertyTaxRatePct}%` : '—'],
      ],
      1,
    );
    if (lg.freedom) {
      h2(`Freedom Index (derived): ${lg.freedom.score}/100 — ${lg.freedom.band}`);
      table(
        ['Category', 'Points', 'Factors'],
        lg.freedom.categories.map((c: any) => [c.label, `${c.points}/${c.max}`, c.factors.map((f: any) => `${f.label} (${f.points}/${f.max})`).join('; ')]),
        { fontSize: 7.2, columnStyles: { 0: { cellWidth: 36 }, 1: { cellWidth: 18 } } },
      );
      para(`Works in your favour: ${lg.freedom.worksFor.join(' · ') || '—'}`, { size: 8 });
      para(`Plan around: ${lg.freedom.planAround.join(' · ') || '—'}`, { size: 8 });
      para(`National baseline: ${lg.freedom.nationalBaseline}/100 — ${lg.freedom.nationalBasis}`, { size: 7.6, color: MUTED });
      para(lg.freedom.note, { size: 7, color: MUTED });
    }
    if (lg.compatibility?.length) {
      h2('Freedom compatibility — could this stop your plan?');
      table(
        ['Plan', 'Verdict', 'What usually decides it'],
        lg.compatibility.map((c: any) => [c.activity, c.verdict, c.note]),
        { fontSize: 7.2, columnStyles: { 0: { cellWidth: 40 }, 1: { cellWidth: 26 } } },
      );
    }
    for (const tp of lg.topics) {
      ensure(24);
      para(tp.title, { size: 9, bold: true, gap: 1 });
      if (tp.stateFact) para(tp.stateFact, { size: 8.2, color: MUTED, gap: 1 });
      bullets([...tp.checklist.map((x: string) => `Check: ${x}`), ...tp.commonMistakes.map((x: string) => `Avoid: ${x}`)], { size: 7.8 });
      para(`Verify with: ${tp.whereToVerify}${tp.links?.length ? ` — ${tp.links.map((l: any) => l.label + ': ' + l.url).join(' · ')}` : ''}`, { size: 7.2, color: MUTED });
    }
    para(lg.method, { size: 6.8, color: MUTED });
  }

  h2('A7 · Disclaimer');
  callout('IMPORTANT', study.disclaimer, ACCENT);

  // ───────────────────────────── contents page render ─────────────────────────────
  doc.setPage(contentsPage);
  y = TOP + 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  setText(ACCENT);
  doc.text('AREA STUDY REPORT', M, y, { charSpace: 1 });
  y += 11;
  doc.setFontSize(26);
  setText(INK);
  doc.text('CONTENTS', M, y, { charSpace: 1.5 });
  y += 4;
  setDraw(INK);
  doc.setLineWidth(0.5);
  doc.line(M, y, M + 26, y);
  y += 10;
  chapters.forEach((ch) => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    setText(ACCENT);
    doc.text(ch.num === 'A' ? 'A' : ch.num, M, y);
    doc.setFontSize(11);
    setText(INK);
    doc.text(san(ch.title), M + 12, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    setText(MUTED);
    doc.text(san(ch.dek), M + 12, y + 4.4, { maxWidth: CW - 26 });
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    setText(INK);
    doc.text(String(ch.page), W - M, y, { align: 'right' });
    y += 12.2;
    setDraw(RULE);
    doc.setLineWidth(0.18);
    doc.line(M, y - 3.6, W - M, y - 3.6);
  });
  y += 3;
  h2('At a glance');
  tiles(
    [
      { label: 'Overall resilience', value: overall !== null ? `${overall}/100` : '—' },
      { label: 'Rating', value: bandLabel },
      { label: 'FEMA NRI', value: nri?.overall?.rating ? String(nri.overall.rating) : '—' },
      { label: 'Highest threat', value: topThreat ? `${topThreat.threat.split(' (')[0]} (${riskScore(topThreat)})` : '—' },
      { label: 'Flood zone at address', value: flood?.zoneLabel || (flood?.available ? 'Not mapped' : '—') },
      { label: 'Population pressure', value: pressure?.available ? `${pressure.pressureIndex}/100` : '—' },
      { label: 'Nearest hospital', value: f.osm?.nearestMi?.hospital != null ? fmtMi(f.osm.nearestMi.hospital) : '—' },
      { label: 'Tactical terrain', value: tacA ? `${tacA.score}/100` : '—' },
    ],
    4,
  );
  callout(
    'HOW TO READ THIS REPORT',
    'Chapters 01-07 follow the study workflow: the executive verdict, the infrastructure and resources around the site, the full threat assessment, collapse scenarios, climate and food production, community profile and tactical terrain. The reference appendix lists every data source, map layer and caveat. All figures come from free, public datasets and are a planning starting point — verify critical items locally.',
  );

  // ───────────────────────────── header + footer pass ─────────────────────────────
  const total = doc.getNumberOfPages();
  for (let p = 2; p <= total; p++) {
    doc.setPage(p);
    if (!chapterPages.has(p)) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.4);
      setText(MUTED);
      doc.text('AREA STUDY BUILDER', M, 13, { charSpace: 0.8 });
      doc.setFont('helvetica', 'normal');
      doc.text(san(study.name).slice(0, 72), W - M, 13, { align: 'right' });
      setDraw(RULE);
      doc.setLineWidth(0.2);
      doc.line(M, 16, W - M, 16);
    }
    setDraw(RULE);
    doc.setLineWidth(0.2);
    doc.line(M, H - 13, W - M, H - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    setText(MUTED);
    doc.text('FOR PREPAREDNESS USE ONLY · NOT OFFICIAL EMERGENCY GUIDANCE', M, H - 8.4, { charSpace: 0.25 });
    doc.text(`Page ${p} of ${total}`, W - M, H - 8.4, { align: 'right' });
  }

  return doc;
}

export async function buildPdfBlob(study: Study): Promise<Blob> {
  const pdf = buildStudyPdf(study);
  return pdf.output('blob');
}

/** Suggested download filename for the PDF export. */
export function pdfFileName(study: Study): string {
  const base =
    (study.name || 'area-study')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 70) || 'area-study';
  const d = new Date(study.createdAt || Date.now());
  const p = (n: number) => String(n).padStart(2, '0');
  return `${base}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-area-study.pdf`;
}
