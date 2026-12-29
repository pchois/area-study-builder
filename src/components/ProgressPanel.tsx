import type { SourceStatus } from '../types';

const ICON: Record<SourceStatus['status'], string> = {
  pending: '○',
  running: '◔',
  ok: '✓',
  partial: '◐',
  error: '✕',
  skipped: '–',
};

interface Props {
  statuses: SourceStatus[];
  phase: string;
  running: boolean;
}

export function StatusSummary({ statuses }: { statuses: SourceStatus[] }) {
  const by = (s: SourceStatus['status']) => statuses.filter((x) => x.status === s).length;
  const parts = [
    by('ok') ? `${by('ok')} ok` : '',
    by('partial') ? `${by('partial')} partial` : '',
    by('skipped') ? `${by('skipped')} skipped` : '',
    by('error') ? `${by('error')} failed` : '',
  ].filter(Boolean);
  return <span>{parts.join(' · ') || 'no results'}</span>;
}

export function SourceLog({
  statuses,
  onRetry,
  retrying,
}: {
  statuses: SourceStatus[];
  onRetry?: (id: string) => void;
  retrying?: boolean;
}) {
  return (
    <ul className="src-list">
      {statuses.map((s) => (
        <li key={s.id} className={`src-row src-${s.status}`}>
          <span className="src-icon">{ICON[s.status]}</span>
          <span className="src-body">
            <span className="src-label">{s.label}</span>
            {s.message && <span className="src-msg">{s.message}</span>}
            {s.urls?.length ? (
              <span className="src-urls">
                {s.urls.slice(0, 2).map((u) => (
                  <span key={u} className="src-url">
                    {u.replace(/^https?:\/\//, '').split('/')[0]}
                  </span>
                ))}
              </span>
            ) : null}
          </span>
          {(s.status === 'error' || s.status === 'partial') && onRetry && (
            <button
              type="button"
              className="btn small src-retry"
              onClick={() => onRetry(s.id)}
              disabled={!!retrying}
              title="Run this source again"
            >
              {retrying ? '…' : 'Retry'}
            </button>
          )}
          {s.durationMs !== undefined && <span className="src-time">{(s.durationMs / 1000).toFixed(1)}s</span>}
        </li>
      ))}
    </ul>
  );
}

export default function ProgressPanel({ statuses, phase, running }: Props) {
  const done = statuses.filter((s) => ['ok', 'partial', 'skipped', 'error'].includes(s.status)).length;
  return (
    <div className="card progress-card">
      <div className="progress-head">
        <h2 style={{ margin: 0 }}>{running ? 'Building area study' : 'Run finished'}</h2>
        <span className="hint">
          {done}/{statuses.length} steps · {phase === 'geocode' ? 'resolving location' : phase === 'scoring' ? 'scoring threat matrix' : phase === 'done' ? 'done' : 'gathering data'}
        </span>
      </div>
      <div className="progress-bar" aria-hidden="true">
        <div className="progress-fill" style={{ width: `${Math.round((done / Math.max(1, statuses.length)) * 100)}%` }} />
      </div>
      <ul className="src-list">
        {statuses.map((s) => (
          <li key={s.id} className={`src-row src-${s.status}`}>
            <span className="src-icon">{ICON[s.status]}</span>
            <span className="src-body">
              <span className="src-label">{s.label}</span>
              {s.message && <span className="src-msg">{s.message}</span>}
            </span>
            {s.durationMs !== undefined && <span className="src-time">{(s.durationMs / 1000).toFixed(1)}s</span>}
          </li>
        ))}
      </ul>
      {running && <div className="hint">Sources run in parallel. OpenStreetMap and Census tract queries are usually the slowest.</div>}
    </div>
  );
}
