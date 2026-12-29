import { useCallback, useMemo, useState } from 'react';
import type { RouteOverlay, RoutesState, SourceStatus, Study, ThreatRow } from './types';
import StudyForm, { type RunPayload } from './components/StudyForm';
import LibraryList from './components/LibraryList';
import ProgressPanel, { SourceLog, StatusSummary } from './components/ProgressPanel';
import MapView from './components/MapView';
import ThreatMatrix from './components/ThreatMatrix';
import FactsGrid from './components/FactsGrid';
import RoutesPanel from './components/RoutesPanel';
import { runStudy, retrySources, failedSourceIds } from './lib/runStudy';
import { DEFAULT_ROUTE_OPTIONS } from './lib/routes/engine';
import { buildKmzBlob, buildMatrixCsv, studyFileBase } from './lib/kml';
import { downloadBlob } from './lib/util';
import { deleteStudy, loadLibrary, saveStudy, type SavedStudy } from './lib/storage';
import { riskBand, riskScore } from './lib/scoring';

function HamRadioIcon() {
  return (
    <svg className="hero-icon hero-icon-svg" width="46" height="38" viewBox="0 0 52 44" fill="none" aria-hidden="true">
      {/* whip antenna */}
      <path d="M10 14V4.2" stroke="#9fb6d4" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="10" cy="3.2" r="1.7" fill="#9fb6d4" />
      {/* transceiver body */}
      <rect x="4" y="14" width="30" height="20" rx="3" fill="#16202c" stroke="#9fb6d4" strokeWidth="1.5" />
      {/* frequency display */}
      <rect x="7.5" y="17.5" width="16" height="8.5" rx="1.2" fill="#3aa0c9" />
      <text x="15.5" y="23.8" textAnchor="middle" fontFamily="ui-monospace, Menlo, Consolas, monospace" fontSize="4.4" fill="#07131b">145.520</text>
      {/* knobs */}
      <circle cx="28.5" cy="19.5" r="2.3" fill="#0f1722" stroke="#9fb6d4" strokeWidth="1.2" />
      <circle cx="28.5" cy="26.5" r="2.3" fill="#0f1722" stroke="#9fb6d4" strokeWidth="1.2" />
      <path d="M28.5 17.4V19.5M28.5 24.4V26.5" stroke="#9fb6d4" strokeWidth="1" />
      {/* speaker grille */}
      <path d="M8.5 30.7H20" stroke="#5c7694" strokeWidth="1" strokeLinecap="round" />
      {/* hand mic + coiled cord */}
      <rect x="37" y="22" width="8" height="15" rx="2.4" fill="#16202c" stroke="#9fb6d4" strokeWidth="1.5" />
      <path d="M39 25.6H43M39 27.9H43M39 30.2H43" stroke="#5c7694" strokeWidth="1" strokeLinecap="round" />
      <path d="M34 29c-1 4 2 5.6 3 6" stroke="#9fb6d4" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

function EmptyState() {
  return (
    <div className="empty">
      <div className="card hero">
        <h2>Turn an address into a preparedness area study</h2>
        <p>
          Enter an address or GPS coordinates and a study name. The app pulls free public data for the rings around it, scores a threat matrix, and
          gives you deliverables that work offline.
        </p>
        <div className="hero-grid">
          <div className="hero-item">
            <div className="hero-icon">🌍</div>
            <b>Google Earth map (.kmz)</b>
            <span>
              Folders for terrain, hazards, infrastructure, emergency services and resources — with study rings, a study-center placemark, and clean
              plain-text details on every placemark.
            </span>
          </div>
          <div className="hero-item">
            <div className="hero-icon">📊</div>
            <b>Threat matrix (.csv)</b>
            <span>
              19 hazards scored on likelihood × impact with exposure, warning time, indicators, mitigations, evidence, sources and confidence. Editable here
              before export.
            </span>
          </div>
          <div className="hero-item">
            <div className="hero-icon">📄</div>
            <b>PDF report</b>
            <span>
              A print-ready, multi-chapter area study generated in the browser: executive overview, survival infrastructure, threat assessment, collapse
              scenarios, climate &amp; food, community, tactical terrain and appendix.
            </span>
          </div>
          <div className="hero-item">
            <HamRadioIcon />
            <b>Repeater lists (.csv)</b>
            <span>
              Amateur (Hearham) and GMRS (myGMRS) repeaters within your ring — call sign or name, frequency, tone, use/status, distance and bearing — plus the HIFLD transmission-grid and EPA wastewater inventory — each
              paginated in the app with its own CSV download.
            </span>
          </div>
          <div className="hero-item">
            <div className="hero-icon">🧾</div>
            <b>Study data (.json)</b>
            <span>
              The complete study — facts, map layers, sources and the threat matrix — as a single JSON file for backup, sharing or reuse.
            </span>
          </div>
          <div className="hero-item">
            <div className="hero-icon">🗂️</div>
            <b>Named study library</b>
            <span>Every run is saved in this browser under its study name, so you can reopen, compare, re-export or delete it later.</span>
          </div>
        </div>
        <p className="hint">
          No paid APIs or keys: OpenStreetMap · US Census / Census Reporter · FEMA (NFHL, OpenFEMA, NRI) · USGS · National Weather Service · Open-Meteo · NIFC
          WFIGS · NASA POWER · EPA (TRI/RMP, radon) · USACE NID · CDC · Wikidata · Hearham · myGMRS · HIFLD. Full coverage is US-centric; other countries use the global fallback layers.
        </p>
      </div>
      <div className="card">
        <h2>How a run works</h2>
        <ol className="steps">
          <li><b>Resolve</b> the address or coordinates to a point with county/state context.</li>
          <li><b>Gather</b> 19 free datasets in parallel inside your largest ring (1–30 mi).</li>
          <li><b>Score</b> 19 threat rows from the retrieved facts, plus a derived preparedness score, threat verdict, population-pressure corridors, growing-season calendar and tactical terrain sub-assessments.</li>
          <li><b>Export</b> the KMZ for Google Earth, the threat-matrix CSV, the PDF report, the JSON, or either repeater list as CSV — or keep the study in the library.</li>
        </ol>
        <p className="hint">Expect 15–40 seconds per run. A run only depends on public endpoints being reachable; failed sources are listed instead of silently skipped.</p>
      </div>
    </div>
  );
}

export default function App() {
  const [library, setLibrary] = useState<SavedStudy[]>(() => loadLibrary());
  const [study, setStudy] = useState<Study | null>(null);
  const [statuses, setStatuses] = useState<SourceStatus[]>([]);
  const [phase, setPhase] = useState<'idle' | 'geocode' | 'sources' | 'scoring' | 'done'>('idle');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busyExport, setBusyExport] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryMsg, setRetryMsg] = useState<string | null>(null);
  const [routeOverlay, setRouteOverlay] = useState<RouteOverlay[]>([]);

  const handleRun = useCallback(async (payload: RunPayload) => {
    const name = payload.name || `Area Study — ${payload.inputLabel.replace(/\s+/g, ' ').slice(0, 52)}`;
    setRunning(true);
    setError(null);
    setSaveMsg(null);
    setRetryMsg(null);
    setStudy(null);
    setStatuses([]);
    setRouteOverlay([]);
    setPhase('geocode');
    try {
      const result = await runStudy({
        name,
        geocodeInput: payload.geocode,
        ringsMi: payload.ringsMi,
        onProgress: (s, p) => {
          setStatuses(s);
          setPhase(p);
        },
      });
      setStudy(result);
      setStatuses(result.sources);
      setPhase('done');
      setDirty(false);
      const saved = saveStudy(result);
      setLibrary(loadLibrary());
      if (saved.ok) {
        setSaveMsg(
          saved.reduced
            ? 'Saved to the library as a reduced copy (browser storage limit reached). Export the KMZ for the full layer data.'
            : `Saved to the library as “${result.name}”.`,
        );
      } else {
        setSaveMsg(saved.error || 'Study could not be saved to the library — export the KMZ/CSV to keep it.');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      setError(err?.message || String(err));
      setPhase('idle');
    } finally {
      setRunning(false);
    }
  }, []);

  const handleMatrixChange = useCallback((next: ThreatRow[]) => {
    setStudy((s) => (s ? { ...s, matrix: next } : s));
    setDirty(true);
    setSaveMsg(null);
  }, []);

  const handleRoutesChange = useCallback((updater: (prev: RoutesState) => RoutesState) => {
    setStudy((s) => {
      if (!s) return s;
      const prev = s.routes ?? { options: DEFAULT_ROUTE_OPTIONS, destinations: [] };
      return { ...s, routes: updater(prev) };
    });
    setDirty(true);
    setSaveMsg(null);
  }, []);

  const handleRetry = useCallback(
    async (ids?: string[]) => {
      const current = study;
      if (!current || retrying) return;
      setRetrying(true);
      setError(null);
      setRetryMsg(null);
      setSaveMsg(null);
      try {
        const updated = await retrySources(current, {
          ids,
          onProgress: (st) => {
            setStatuses(st);
            setStudy((prev) => (prev && prev.id === current.id ? { ...prev, sources: st } : prev));
          },
        });
        setStudy(updated);
        setStatuses(updated.sources);
        setDirty(false);
        const saved = saveStudy(updated);
        setLibrary(loadLibrary());
        const remaining = failedSourceIds(updated).length;
        setRetryMsg(
          remaining === 0
            ? 'Retry complete — all data sources succeeded.'
            : `Retry complete — ${remaining} source(s) still failed or incomplete.`,
        );
        if (!saved.ok) setSaveMsg(saved.error || 'Retried study could not be saved to the library — export it to keep it.');
      } catch (err: any) {
        setError(`Retry failed: ${err?.message || err}`);
      } finally {
        setRetrying(false);
      }
    },
    [study, retrying],
  );

  const handleSave = useCallback(() => {
    if (!study) return;
    const saved = saveStudy(study);
    setLibrary(loadLibrary());
    setDirty(false);
    if (saved.ok) setSaveMsg(saved.reduced ? 'Saved as a reduced copy (storage limit). Export the KMZ for full data.' : 'Changes saved to the library.');
    else setSaveMsg(saved.error || 'Could not save to the library.');
  }, [study]);

  const handleLoad = useCallback((item: SavedStudy) => {
    setStudy(item.study);
    setStatuses(item.study.sources || []);
    setRouteOverlay([]);
    setPhase('done');
    setDirty(false);
    setError(null);
    setSaveMsg(item.reduced ? 'Opened a reduced saved copy — feature lists in map layers may be shorter than the original run.' : null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleDelete = useCallback(
    (item: SavedStudy) => {
      if (!window.confirm(`Delete saved study “${item.name}”? This cannot be undone.`)) return;
      deleteStudy(item.id);
      setLibrary(loadLibrary());
      if (study?.id === item.id) {
        // The displayed study was deleted: clear the whole results panel so no
        // stale study data stays on screen. The entry form on the left is kept.
        setStudy(null);
        setStatuses([]);
        setPhase('idle');
        setSaveMsg(null);
        setError(null);
        setDirty(false);
        setBusyExport(null);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [study],
  );

  const exportKmz = useCallback(async (s: Study) => {
    const key = `${s.id}:kmz`;
    try {
      setBusyExport(key);
      setError(null);
      const blob = await buildKmzBlob(s);
      downloadBlob(`${studyFileBase(s)}-area-study.kmz`, blob);
    } catch (err: any) {
      setError(`KMZ export failed: ${err?.message || err}`);
    } finally {
      setBusyExport(null);
    }
  }, []);

  const exportCsv = useCallback((s: Study) => {
    try {
      const csv = buildMatrixCsv(s);
      downloadBlob(`${studyFileBase(s)}-threat-matrix.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    } catch (err: any) {
      setError(`CSV export failed: ${err?.message || err}`);
    }
  }, []);

  const exportPdf = useCallback(async (s: Study) => {
    const key = `${s.id}:pdf`;
    try {
      setBusyExport(key);
      setError(null);
      const { buildPdfBlob, pdfFileName } = await import('./lib/pdf');
      const blob = await buildPdfBlob(s);
      downloadBlob(pdfFileName(s), blob);
    } catch (err: any) {
      setError(`PDF export failed: ${err?.message || err}`);
    } finally {
      setBusyExport(null);
    }
  }, []);

  const exportJson = useCallback((s: Study) => {
    try {
      downloadBlob(`${studyFileBase(s)}-area-study.json`, new Blob([JSON.stringify(s, null, 2)], { type: 'application/json' }));
    } catch (err: any) {
      setError(`JSON export failed: ${err?.message || err}`);
    }
  }, []);

  const bandCounts = useMemo(() => {
    const counts: Record<string, number> = { 'band-critical': 0, 'band-high': 0, 'band-moderate': 0, 'band-low': 0, 'band-none': 0 };
    if (!study) return counts;
    for (const r of study.matrix) {
      const band = riskBand(riskScore(r)).className;
      counts[band] = (counts[band] || 0) + 1;
    }
    return counts;
  }, [study]);

  const scoredRows = study ? study.matrix.filter((r) => r.likelihood !== null).length : 0;

  return (
    <div className="app">
      <header className="topbar">
        <h1>Area Study Builder</h1>
        <span className="tag">Preparedness area studies from free public data · Google Earth KMZ · threat-matrix CSV · PDF report · JSON · HAM &amp; GMRS repeater CSVs</span>
      </header>

      <div className="layout">
        <aside className="sidebar">
          <StudyForm onRun={handleRun} running={running} />
          <LibraryList
            items={library}
            currentId={study?.id ?? null}
            onLoad={handleLoad}
            onDelete={handleDelete}
            onExportKmz={exportKmz}
            onExportCsv={exportCsv}
            onExportPdf={exportPdf}
            busyExportId={busyExport}
          />
          <div className="hint tiny">
            Sources: OpenStreetMap · US Census / Census Reporter · FEMA NFHL, OpenFEMA &amp; NRI · USGS · NWS · Open-Meteo · NIFC WFIGS · NASA POWER · EPA
            FRS (TRI/RMP) &amp; radon zones · USACE NID · CDC · Wikidata · Hearham · myGMRS · HIFLD transmission grid · EPA ICIS-NPDES · USDA RUCA &amp; IRS SOI (bundled snapshots). No API keys, no paid services.
          </div>
        </aside>

        <main className="content">
          {error && (
            <div className="error-box big" role="alert">
              {error}
            </div>
          )}

          {running && <ProgressPanel statuses={statuses} phase={phase} running={running} />}

          {!running && study && (
            <>
              <div className="card study-card">
                <div className="study-head">
                  <div className="study-titles">
                    <div className="eyebrow">Area study</div>
                    <h2 className="study-title">{study.name}</h2>
                    <div className="study-sub">{study.location.displayName}</div>
                    <div className="study-meta">
                      {study.location.lat.toFixed(5)}, {study.location.lon.toFixed(5)} · rings {study.ringsMi.join(' / ')} mi · generated{' '}
                      {new Date(study.createdAt).toLocaleString()}
                      {study.location.approximate ? ' · approximate location' : ''}
                    </div>
                  </div>
                  <div className="export-row">
                    <button type="button" className="btn primary" onClick={() => exportKmz(study)} disabled={busyExport === `${study.id}:kmz`}>
                      {busyExport === `${study.id}:kmz` ? 'Preparing KMZ…' : 'Export KMZ (Google Earth)'}
                    </button>
                    <button type="button" className="btn" onClick={() => exportCsv(study)}>
                      Export threat-matrix CSV
                    </button>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => exportPdf(study)}
                      disabled={busyExport === `${study.id}:pdf`}
                      title="Full area study report (cover, chapters, threat detail, sources and data gaps)"
                    >
                      {busyExport === `${study.id}:pdf` ? 'Preparing PDF…' : 'Export PDF report'}
                    </button>
                    <button type="button" className="btn" onClick={() => exportJson(study)}>
                      Export JSON
                    </button>
                    <button type="button" className={`btn ${dirty ? 'primary' : ''}`} onClick={handleSave} disabled={!dirty}>
                      {dirty ? 'Save changes' : 'Saved ✓'}
                    </button>
                  </div>
                </div>

                <div className="band-chips">
                  <span className="band band-critical">Critical: {bandCounts['band-critical']}</span>
                  <span className="band band-high">High: {bandCounts['band-high']}</span>
                  <span className="band band-moderate">Moderate: {bandCounts['band-moderate']}</span>
                  <span className="band band-low">Low: {bandCounts['band-low']}</span>
                  <span className="band band-none">Not scored: {bandCounts['band-none']}</span>
                  <span className="muted small">
                    {scoredRows} of {study.matrix.length} threats scored · {study.layers.length} map layers
                  </span>
                  {study.facts?.resilience?.available && (
                    <span className="tag">
                      Preparedness: {study.facts.resilience.overall}/100 ({study.facts.resilience.band})
                    </span>
                  )}
                </div>

                {study.sources.some((s) => s.status === 'error' || s.status === 'partial') && (
                  <div className="notice retry-notice">
                    <span>
                      {study.sources.filter((s) => s.status === 'error' || s.status === 'partial').length} data source(s) failed or incomplete:{' '}
                      {study.sources
                        .filter((s) => s.status === 'error' || s.status === 'partial')
                        .map((s) => s.label.split(' (')[0])
                        .join(', ')}
                      .
                    </span>
                    <button type="button" className="btn small" onClick={() => handleRetry()} disabled={retrying || running}>
                      {retrying ? 'Retrying…' : 'Retry failed sources'}
                    </button>
                  </div>
                )}

                {retryMsg && <div className="notice">{retryMsg}</div>}

                {saveMsg && <div className="notice">{saveMsg}</div>}
              </div>

              <details className="card sources-details">
                <summary>
                  <b>Data sources &amp; run log</b> — <span className="muted">{<StatusSummary statuses={study.sources} />}</span>
                  <span className="summary-hint">click to expand</span>
                </summary>
                <div className="sources-body">
                  <SourceLog statuses={study.sources} onRetry={(id) => handleRetry([id])} retrying={retrying} />
                </div>
              </details>

              <MapView key={`map-${study.id}`} study={study} routeOverlay={routeOverlay} />

              <RoutesPanel key={`routes-${study.id}`} study={study} onChange={handleRoutesChange} onPreview={setRouteOverlay} />

              <FactsGrid key={`facts-${study.id}`} study={study} />

              <ThreatMatrix matrix={study.matrix} onChange={handleMatrixChange} />

              {study.gaps.length > 0 && (
                <div className="card">
                  <h2>Data gaps &amp; caveats</h2>
                  <ul className="gap-list">
                    {study.gaps.map((g, i) => (
                      <li key={i}>{g}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="disclaimer">{study.disclaimer}</div>
            </>
          )}

          {!running && !study && <EmptyState />}
        </main>
      </div>
    </div>
  );
}
