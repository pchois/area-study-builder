import { useMemo, useState } from 'react';
import type { SavedStudy } from '../lib/storage';
import { riskBand, riskScore } from '../lib/scoring';

interface Props {
  items: SavedStudy[];
  currentId: string | null;
  onLoad: (item: SavedStudy) => void;
  onDelete: (item: SavedStudy) => void;
  onExportKmz: (study: SavedStudy['study']) => void;
  onExportCsv: (study: SavedStudy['study']) => void;
  onExportPdf?: (study: SavedStudy['study']) => void;
  busyExportId?: string | null;
}

function topThreats(item: SavedStudy): string {
  const top = [...item.study.matrix]
    .filter((r) => r.likelihood !== null)
    .sort((a, b) => (riskScore(b) ?? 0) - (riskScore(a) ?? 0))
    .slice(0, 2);
  if (!top.length) return '';
  return top.map((r) => `${r.threat.split(' (')[0]} ${riskScore(r)}`).join(' · ');
}

function worstBand(item: SavedStudy): string {
  const scores = item.study.matrix.map(riskScore).filter((s): s is number => s !== null);
  if (!scores.length) return 'band-none';
  return riskBand(Math.max(...scores)).className;
}

function fmtDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return iso;
  }
}

export default function LibraryList({ items, currentId, onLoad, onDelete, onExportKmz, onExportCsv, onExportPdf, busyExportId }: Props) {
  const [q, setQ] = useState('');

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (i) =>
        i.name.toLowerCase().includes(needle) ||
        i.address.toLowerCase().includes(needle) ||
        i.study.matrix.some((m) => m.threat.toLowerCase().includes(needle)),
    );
  }, [items, q]);

  return (
    <div className="card">
      <h2>Saved studies ({items.length})</h2>
      {items.length > 0 && (
        <input
          type="text"
          className="search"
          placeholder="Search name, address or threat…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
      )}
      {!items.length && <div className="hint">No saved studies yet. Run one and it will be saved here automatically, labeled with the study name.</div>}
      {items.length > 0 && !filtered.length && <div className="hint">No saved study matches “{q}”.</div>}

      <ul className="lib-list">
        {filtered.map((item) => (
          <li key={item.id} className={`lib-item ${item.id === currentId ? 'current' : ''}`}>
            <button type="button" className="lib-open" onClick={() => onLoad(item)} title="Open this study">
              <span className={`lib-dot ${worstBand(item)}`} aria-hidden="true" />
              <span className="lib-text">
                <span className="lib-name">{item.name}</span>
                <span className="lib-addr">{item.address}</span>
                <span className="lib-meta">
                  {fmtDate(item.createdAt)} · {item.lat.toFixed(4)}, {item.lon.toFixed(4)}
                  {item.reduced ? ' · reduced copy' : ''}
                </span>
                {topThreats(item) && <span className="lib-top">Top: {topThreats(item)}</span>}
              </span>
            </button>
            <div className="lib-actions">
              <button type="button" className="btn small" onClick={() => onExportKmz(item.study)} disabled={busyExportId === item.id + ':kmz'}>
                {busyExportId === item.id + ':kmz' ? 'Preparing…' : 'KMZ'}
              </button>
              <button type="button" className="btn small" onClick={() => onExportCsv(item.study)}>
                CSV
              </button>
              {onExportPdf && (
                <button type="button" className="btn small" onClick={() => onExportPdf(item.study)} disabled={busyExportId === item.id + ':pdf'}>
                  {busyExportId === item.id + ':pdf' ? '…' : 'PDF'}
                </button>
              )}
              <button type="button" className="btn small danger" onClick={() => onDelete(item)}>
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
