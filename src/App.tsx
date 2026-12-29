import { useCallback, useMemo, useState } from 'react';
import type { SourceStatus, Study, ThreatRow } from './types';
import StudyForm, { type RunPayload } from './components/StudyForm';
import LibraryList from './components/LibraryList';
import ProgressPanel, { SourceLog, StatusSummary } from './components/ProgressPanel';
import MapView from './components/MapView';
import ThreatMatrix from './components/ThreatMatrix';
import FactsGrid from './components/FactsGrid';
import { runStudy } from './lib/runStudy';
import { buildKmzBlob, buildMatrixCsv, studyFileBase } from './lib/kml';
import { downloadBlob } from './lib/util';
import { deleteStudy, loadLibrary, saveStudy, type SavedStudy } from './lib/storage';
import { riskBand, riskScore } from './lib/scoring';

function EmptyState() {
  return (
    <div className="empty">
      <div className="card hero">
        <h2>Turn an address into a preparedness area study</h2>
        <p>
          Enter an address or GPS coordinates and a study name. The app pulls free public data for the rings around it, scores a threat matrix, and gives
          you two deliverables that work offline.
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
            <div className="hero-icon">🗂️</div>
            <b>Named study library</b>
            <span>Every run is saved in this browser under its study name, so you can reopen, compare, re-export or delete it later.</span>
          </div>
        </div>
        <p className="hint">
          No paid APIs or keys: OpenStreetMap · US Census / Census Reporter · FEMA (NFHL, OpenFEMA, NRI) · USGS · National Weather Service · Open-Meteo · NIFC
          WFIGS · NASA POWER · EPA (TRI/RMP, radon) · USACE NID · CDC · Wikidata · Hearham · HIFLD. Full coverage is US-centric; other countries use the global fallback layers.
        </p>
      </div>
      <div className="card">
        <h2>How a run works</h2>
        <ol className="steps">
          <li><b>Resolve</b> the address or coordinates to a point with county/state context.</li>
          <li><b>Gather</b> 12 free datasets in parallel inside your largest ring (1–30 mi).</li>
          <li><b>Score</b> 19 threat rows from the retrieved facts, plus a derived preparedness score, population-pressure model and tactical terrain assessment.</li>
          <li><b>Export</b> the KMZ for Google Earth and the threat-matrix CSV, or keep the study in the library.</li>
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

  const handleRun = useCallback(async (payload: RunPayload) => {
    const name = payload.name || `Area Study — ${payload.inputLabel.replace(/\s+/g, ' ').slice(0, 52)}`;
    setRunning(true);
    setError(null);
    setSaveMsg(null);
    setStudy(null);
    setStatuses([]);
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
        <span className="tag">Preparedness area studies from free public data · Google Earth KMZ + threat-matrix CSV</span>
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
            FRS (TRI/RMP) &amp; radon zones · USACE NID · CDC · Wikidata · Hearham · HIFLD. No API keys, no paid services.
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

                {saveMsg && <div className="notice">{saveMsg}</div>}
              </div>

              <details className="card sources-details">
                <summary>
                  <b>Data sources &amp; run log</b> — <span className="muted">{<StatusSummary statuses={study.sources} />}</span>
                  <span className="summary-hint">click to expand</span>
                </summary>
                <div className="sources-body">
                  <SourceLog statuses={study.sources} />
                </div>
              </details>

              <MapView key={study.id} study={study} />

              <FactsGrid study={study} />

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
