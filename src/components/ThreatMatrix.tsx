import { Fragment, useState } from 'react';
import type { ThreatRow } from '../types';
import { resetRow, riskBand, riskScore } from '../lib/scoring';

interface Props {
  matrix: ThreatRow[];
  onChange: (next: ThreatRow[]) => void;
}

const NUMS = [1, 2, 3, 4, 5];

export default function ThreatMatrix({ matrix, onChange }: Props) {
  const [open, setOpen] = useState<Set<string>>(new Set());

  const toggle = (id: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const update = (id: string, patch: Partial<ThreatRow>) => {
    onChange(matrix.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const expandAll = () => setOpen(new Set(open.size === matrix.length ? [] : matrix.map((r) => r.id)));

  return (
    <div className="card">
      <div className="matrix-head">
        <div>
          <h2 style={{ margin: 0 }}>Threat matrix</h2>
          <div className="hint">
            Likelihood 1–5 × Impact 1–5 = Risk score (max 25). Click a threat name for evidence, indicators and mitigations. Likelihood, impact, mitigations and notes are editable — edit, then “Save changes” to keep them in the library.
          </div>
        </div>
        <button type="button" className="btn small" onClick={expandAll}>
          {open.size === matrix.length && matrix.length > 0 ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      <div className="matrix-wrap">
        <table className="matrix">
          <thead>
            <tr>
              <th>Threat</th>
              <th style={{ width: 96 }}>Likelihood</th>
              <th style={{ width: 84 }}>Impact</th>
              <th style={{ width: 138 }}>Risk score</th>
              <th style={{ width: 92 }}>Confidence</th>
              <th style={{ width: 78 }} />
            </tr>
          </thead>
          <tbody>
            {matrix.map((r) => {
              const score = riskScore(r);
              const band = riskBand(score);
              const isOpen = open.has(r.id);
              return (
                <Fragment key={r.id}>
                  <tr className={isOpen ? 'open' : ''}>
                    <td>
                      <button type="button" className="link-btn" onClick={() => toggle(r.id)} aria-expanded={isOpen}>
                        {r.threat}
                      </button>
                      <div className="muted small">{r.category}</div>
                    </td>
                    <td>
                      <select
                        className="cell-select"
                        value={r.likelihood ?? ''}
                        onChange={(e) => update(r.id, { likelihood: e.target.value === '' ? null : Number(e.target.value) })}
                        aria-label={`Likelihood for ${r.threat}`}
                      >
                        <option value="">—</option>
                        {NUMS.map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <select
                        className="cell-select"
                        value={r.impact}
                        onChange={(e) => update(r.id, { impact: Number(e.target.value) })}
                        aria-label={`Impact for ${r.threat}`}
                      >
                        {NUMS.map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <span className={`band ${band.className}`}>
                        {score ?? '—'} · {band.label}
                      </span>
                    </td>
                    <td>
                      <span className={`conf conf-${r.confidence.toLowerCase()}`}>{r.confidence}</span>
                    </td>
                    <td>
                      <button type="button" className="btn small" onClick={() => toggle(r.id)}>
                        {isOpen ? 'Hide' : 'Details'}
                      </button>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr className="matrix-detail">
                      <td colSpan={6}>
                        <div className="detail-grid">
                          <div>
                            <b>Exposure / vulnerability</b>
                            <p>{r.exposure}</p>
                          </div>
                          <div>
                            <b>Warning time</b>
                            <p>{r.warningTime}</p>
                          </div>
                          <div>
                            <b>Key indicators</b>
                            <p>{r.keyIndicators}</p>
                          </div>
                          <div>
                            <b>Evidence</b>
                            <p>{r.evidence}</p>
                          </div>
                          <div>
                            <b>Sources</b>
                            <p>{r.sources}</p>
                          </div>
                        </div>
                        <div className="detail-edit">
                          <label className="field">
                            <span className="lbl">Mitigations (editable)</span>
                            <textarea rows={3} value={r.mitigations} onChange={(e) => update(r.id, { mitigations: e.target.value })} />
                          </label>
                          <label className="field">
                            <span className="lbl">Notes (editable)</span>
                            <textarea rows={2} value={r.notes} onChange={(e) => update(r.id, { notes: e.target.value })} />
                          </label>
                          <button type="button" className="btn small" onClick={() => onChange(matrix.map((x) => (x.id === r.id ? resetRow(r) : x)))}>
                            Reset row to generated values
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
