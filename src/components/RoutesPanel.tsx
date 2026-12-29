import { useEffect, useState } from 'react';
import type {
  RouteAlternative,
  RouteDestination,
  RouteOverlay,
  RoutesOptions,
  RoutesState,
  Study,
  TravelMode,
} from '../types';
import { geocode, geocodePlace, parseLatLon } from '../lib/geocode';
import {
  DEFAULT_ROUTE_OPTIONS,
  MODE_LABELS,
  bestRouteOf,
  computeDestinationRoutes,
  straightLineMi,
} from '../lib/routes/engine';
import { buildGpx, gpxFilename } from '../lib/routes/gpx';
import { buildRoutesKml, routesKmlFilename } from '../lib/routes/kmlRoutes';
import { destinationBbox, usgsTopoSheets, type UsgsSheet } from '../lib/routes/usgsTopo';
import { dateStamp, downloadBlob, slugify } from '../lib/util';

export type { RouteOverlay };

interface Props {
  study: Study;
  onChange: (updater: (prev: RoutesState) => RoutesState) => void;
  onPreview: (routes: RouteOverlay[]) => void;
}

const DEST_COLORS = ['#ff6b5e', '#7db1ff', '#5ed37a', '#e6c84f', '#c39bff', '#f58ad6'];
const MODES: TravelMode[] = ['car', 'motorcycle', 'bicycle', 'foot'];

function parseDestinationInput(text: string): {
  label: string;
  coords?: { lat: number; lon: number };
  place?: string;
  parts?: { street1: string; city: string; state: string; zip?: string };
} {
  const raw = text.trim();
  if (!raw) throw new Error('Enter a destination first.');
  const ll = parseLatLon(raw);
  if (ll) return { label: `${ll.lat.toFixed(4)}, ${ll.lon.toFixed(4)}`, coords: ll };
  const segs = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segs.length === 1) {
    throw new Error('Use "Street, City, ST ZIP" (or "City, ST"), or "lat, lon".');
  }
  const last = segs[segs.length - 1];
  const zipMatch = last.match(/\b(\d{5})(?:-\d{4})?\b/);
  const zip = zipMatch?.[1];
  const state = last.replace(/\b\d{5}(?:-\d{4})?\b/, '').trim();
  if (!state) throw new Error('Include the state, e.g. "Tampa, FL 33616".');
  if (segs.length === 2) {
    const city = segs[0];
    return { label: city, place: raw, parts: { street1: city, city, state, zip } };
  }
  const street1 = segs[0];
  const city = segs.slice(1, -1).join(', ');
  return { label: `${street1}, ${city}`, parts: { street1, city, state, zip } };
}

export default function RoutesPanel({ study, onChange, onPreview }: Props) {
  const routes: RoutesState = study.routes ?? { options: DEFAULT_ROUTE_OPTIONS, destinations: [] };
  const options: RoutesOptions = routes.options ?? DEFAULT_ROUTE_OPTIONS;

  const [destInput, setDestInput] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [active, setActive] = useState<Record<string, string>>({});
  const [zipBusy, setZipBusy] = useState(false);
  const [topoBusy, setTopoBusy] = useState<Record<string, boolean>>({});
  const [usgs, setUsgs] = useState<Record<string, { loading?: boolean; error?: string; sheets?: UsgsSheet[] }>>({});

  const update = (fn: (prev: RoutesState) => RoutesState) => onChange(fn);

  // Keep the map overlay in sync with the selected alternative per destination.
  useEffect(() => {
    const list: RouteOverlay[] = [];
    routes.destinations.forEach((dest, i) => {
      let found: { mode: TravelMode; alt: RouteAlternative } | null = null;
      const key = active[dest.id];
      if (key) {
        const [mode, altId] = key.split('|');
        const r = (dest.results || []).find((x) => x.mode === mode && x.ok);
        const a = r?.alternatives.find((x) => x.id === altId);
        if (r && a) found = { mode: mode as TravelMode, alt: a };
      }
      if (!found) found = bestRouteOf(dest);
      if (found) {
        list.push({
          id: `${dest.id}|${found.mode}|${found.alt.id}`,
          color: DEST_COLORS[i % DEST_COLORS.length],
          label: `${dest.label} — ${MODE_LABELS[found.mode]} ${found.alt.label}`,
          coords: found.alt.geometry,
        });
      }
    });
    onPreview(list);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routes.destinations, active]);

  const addDestination = async () => {
    setAddError(null);
    try {
      const parsed = parseDestinationInput(destInput);
      setAdding(true);
      let lat: number;
      let lon: number;
      let address: string;
      if (parsed.coords) {
        lat = parsed.coords.lat;
        lon = parsed.coords.lon;
        const loc = await geocode({ mode: 'coords', lat, lon }).catch(() => null);
        address = loc?.displayName || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
      } else {
        let loc = parsed.place ? await geocodePlace(parsed.place).catch(() => null) : null;
        if (!loc) loc = await geocode({ mode: 'address', parts: parsed.parts! });
        lat = loc.lat;
        lon = loc.lon;
        address = loc.displayName;
      }
      const dest: RouteDestination = {
        id: `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        label: parsed.label,
        address,
        lat,
        lon,
      };
      update((prev) => ({
        ...prev,
        destinations: [...(prev.destinations || []), dest],
      }));
      setDestInput('');
    } catch (err: any) {
      setAddError(String(err?.message || err));
    } finally {
      setAdding(false);
    }
  };

  const removeDestination = (id: string) => {
    update((prev) => ({ ...prev, destinations: prev.destinations.filter((d) => d.id !== id) }));
  };

  const computeDest = async (destId: string) => {
    const dest = routes.destinations.find((d) => d.id === destId);
    if (!dest) return;
    setBusy((p) => ({ ...p, [destId]: true }));
    setErrors((p) => {
      const n = { ...p };
      delete n[destId];
      return n;
    });
    try {
      const results = await computeDestinationRoutes(study, dest, options);
      const computedAt = new Date().toISOString();
      // If every mode failed, surface the first error at destination level too.
      if (results.every((r) => !r.ok)) {
        setErrors((p) => ({ ...p, [destId]: results[0]?.error || 'Routing failed for every mode.' }));
      }
      update((prev) => ({
        ...prev,
        destinations: prev.destinations.map((d) => (d.id === destId ? { ...d, results, computedAt } : d)),
      }));
    } catch (err: any) {
      setErrors((p) => ({ ...p, [destId]: String(err?.message || err) }));
    } finally {
      setBusy((p) => ({ ...p, [destId]: false }));
    }
  };

  const anyBusy = Object.values(busy).some(Boolean);
  const computeAll = async () => {
    for (const d of routes.destinations) {
      // eslint-disable-next-line no-await-in-loop
      await computeDest(d.id);
    }
  };

  const hasAnyComputed = routes.destinations.some((d) => (d.results || []).some((r) => r.ok));

  const downloadGpx = (dest: RouteDestination) => {
    downloadBlob(gpxFilename(study, dest), new Blob([buildGpx(study, dest)], { type: 'application/gpx+xml' }));
  };
  const downloadKml = (dest: RouteDestination) => {
    downloadBlob(routesKmlFilename(study, dest), new Blob([buildRoutesKml(study, dest)], { type: 'application/vnd.google-earth.kml+xml' }));
  };
  const downloadPdf = async (dest: RouteDestination) => {
    const { buildRoutesPdf } = await import('../lib/routes/pdfRoutes');
    const doc = buildRoutesPdf(study, [dest]);
    doc.save(`${slugify(study.name)}-route-${slugify(dest.label)}-${dateStamp()}.pdf`);
  };
  const downloadTopo = async (dest: RouteDestination, mode: TravelMode, alt: RouteAlternative) => {
    setTopoBusy((p) => ({ ...p, [dest.id]: true }));
    try {
      const { buildTopoSheetPdf, topoSheetFilename } = await import('../lib/routes/topoSheet');
      const doc = await buildTopoSheetPdf(study, dest, mode, alt);
      doc.save(topoSheetFilename(study, dest));
    } catch (err: any) {
      setErrors((p) => ({ ...p, [dest.id]: `Topo sheet failed: ${String(err?.message || err)}` }));
    } finally {
      setTopoBusy((p) => ({ ...p, [dest.id]: false }));
    }
  };

  const loadUsgs = async (dest: RouteDestination) => {
    setUsgs((p) => ({ ...p, [dest.id]: { loading: true } }));
    try {
      const bbox = destinationBbox(study, dest);
      if (!bbox) {
        setUsgs((p) => ({ ...p, [dest.id]: { error: 'Plan a route first.' } }));
        return;
      }
      const sheets = await usgsTopoSheets(bbox);
      setUsgs((p) => ({ ...p, [dest.id]: { sheets } }));
    } catch (err: any) {
      setUsgs((p) => ({ ...p, [dest.id]: { error: String(err?.message || err) } }));
    }
  };

  const downloadAll = async () => {
    setZipBusy(true);
    try {
      const { buildRoutesZip, routesZipFilename } = await import('../lib/routes/zipRoutes');
      const blob = await buildRoutesZip(study);
      downloadBlob(routesZipFilename(study), blob);
    } finally {
      setZipBusy(false);
    }
  };

  return (
    <div className="card fact-card wide">
      <h2>Travel &amp; evacuation routes</h2>
      <div className="hint">
        Plan routes from the study centre to one or more destinations. Motorway/trunk roads are avoided when possible; each destination gets
        alternatives per travel mode, rated on distance, elevation, highway exposure and the hazards in this study. Routes are saved with the study
        and downloaded separately — GPX for phone navigation, a PDF route card to print, KML for Google Earth.
      </div>

      {/* Add destination */}
      <div className="subblock" style={{ marginTop: 10 }}>
        <b>Add a destination</b>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
          <input
            type="text"
            value={destInput}
            onChange={(e) => setDestInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void addDestination();
              }
            }}
            placeholder='Street, City, ST ZIP — or "City, ST" — or lat, lon'
            style={{ flex: '1 1 320px' }}
          />
          <button type="button" className="btn small" onClick={() => void addDestination()} disabled={adding}>
            {adding ? 'Locating…' : 'Add destination'}
          </button>
        </div>
        {addError && (
          <div className="hint" style={{ color: '#ff9d8a' }}>
            {addError}
          </div>
        )}
      </div>

      {/* Options */}
      <div className="subblock" style={{ marginTop: 10 }}>
        <b>Options</b>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', marginTop: 6 }}>
          {MODES.map((m) => (
            <label key={m} className="layer-toggle" style={{ margin: 0 }}>
              <input
                type="checkbox"
                checked={options.modes.includes(m)}
                onChange={(e) => {
                  const modes = e.target.checked ? [...options.modes, m] : options.modes.filter((x) => x !== m);
                  if (!modes.length) return;
                  update((prev) => ({ ...prev, options: { ...(prev.options || DEFAULT_ROUTE_OPTIONS), modes: MODES.filter((x) => modes.includes(x)) } }));
                }}
              />
              <span className="layer-name">{MODE_LABELS[m]}</span>
            </label>
          ))}
          <label className="layer-toggle" style={{ margin: 0 }}>
            <input
              type="checkbox"
              checked={options.avoidHighways}
              onChange={(e) => update((prev) => ({ ...prev, options: { ...(prev.options || DEFAULT_ROUTE_OPTIONS), avoidHighways: e.target.checked } }))}
            />
            <span className="layer-name">Avoid highways (recommended)</span>
          </label>
          <label className="layer-toggle" style={{ margin: 0 }} title="Straight-line compass route with no roads — for motorcycle, bicycle and on foot">
            <input
              type="checkbox"
              checked={options.offRoad !== false}
              onChange={(e) => update((prev) => ({ ...prev, options: { ...(prev.options || DEFAULT_ROUTE_OPTIONS), offRoad: e.target.checked } }))}
            />
            <span className="layer-name">Cross-country (no roads) option — motorcycle, bicycle &amp; foot</span>
          </label>
          <label className="hint" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', margin: 0 }}>
            Alternatives
            <select
              value={options.alternatives}
              onChange={(e) =>
                update((prev) => ({ ...prev, options: { ...(prev.options || DEFAULT_ROUTE_OPTIONS), alternatives: Number(e.target.value) } }))
              }
            >
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <span className="hint">Changes apply when you compute.</span>
        </div>
      </div>

      {routes.destinations.length === 0 && (
        <div className="hint" style={{ marginTop: 8 }}>
          No destinations yet — add a relative's home, a friend outside the ring, a shelter, or any rally point.
        </div>
      )}

      {routes.destinations.map((dest, i) => {
        const color = DEST_COLORS[i % DEST_COLORS.length];
        const isBusy = !!busy[dest.id];
        const err = errors[dest.id];
        const lineMi = straightLineMi(study, dest);
        const outside = lineMi > study.outerMi;
        const best = bestRouteOf(dest);
        const activeKey = active[dest.id] || (best ? `${best.mode}|${best.alt.id}` : '');
        let selected: { mode: TravelMode; alt: RouteAlternative } | null = null;
        if (activeKey) {
          const [mode, altId] = activeKey.split('|');
          const r = (dest.results || []).find((x) => x.mode === mode && x.ok);
          const a = r?.alternatives.find((x) => x.id === altId);
          if (r && a) selected = { mode: mode as TravelMode, alt: a };
        }
        if (!selected) selected = best;
        const hasAny = (dest.results || []).some((r) => r.ok);

        return (
          <div key={dest.id} style={{ borderTop: '1px solid #24303d', marginTop: 12, paddingTop: 10 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ width: 12, height: 12, borderRadius: '50%', background: color, display: 'inline-block', flex: 'none' }} />
              <b>{dest.label}</b>
              <span className="hint">
                {dest.address} · {lineMi} mi straight-line{outside ? ` · beyond the ${study.outerMi} mi study ring (hazards not evaluated there)` : ''}
              </span>
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                <button type="button" className="btn small" onClick={() => void computeDest(dest.id)} disabled={isBusy}>
                  {isBusy ? 'Planning…' : hasAny ? 'Recompute' : 'Plan routes'}
                </button>
                <button type="button" className="btn small" onClick={() => removeDestination(dest.id)} disabled={isBusy}>
                  Remove
                </button>
              </span>
            </div>
            {err && (
              <div className="hint" style={{ color: '#ff9d8a' }}>
                {err}
              </div>
            )}
            {dest.computedAt && <div className="hint">Computed {new Date(dest.computedAt).toLocaleString()}</div>}

            {hasAny && (
              <>
                <div className="table-scroll" style={{ marginTop: 6 }}>
                  <table className="mini-table">
                    <thead>
                      <tr>
                        <th>Mode</th>
                        <th>Alt</th>
                        <th>Distance</th>
                        <th>ETA</th>
                        <th>Elev gain</th>
                        <th>Max grade</th>
                        <th>Terrain</th>
                        <th>Highways</th>
                        <th>Hazards</th>
                        <th>Score</th>
                      </tr>
                    </thead>
                    <tbody>
                      {MODES.map((mode) => {
                        const r = (dest.results || []).find((x) => x.mode === mode);
                        if (!r) return null;
                        if (!r.ok) {
                          return (
                            <tr key={mode}>
                              <td>{MODE_LABELS[mode]}</td>
                              <td colSpan={9} className="hint">
                                No route — {r.error}
                              </td>
                            </tr>
                          );
                        }
                        return r.alternatives.map((alt) => {
                          const key = `${mode}|${alt.id}`;
                          const isSel = key === activeKey;
                          return (
                            <tr
                              key={key}
                              onClick={() => setActive((a) => ({ ...a, [dest.id]: key }))}
                              style={{ cursor: 'pointer', background: isSel ? 'rgba(255,255,255,0.07)' : undefined }}
                              title="Click to show this route on the map"
                            >
                              <td>{MODE_LABELS[mode]}</td>
                              <td>
                                <b>{alt.label}</b>
                                {alt.engine === 'direct' ? <span className="hint"> · direct</span> : null}
                              </td>
                              <td>{alt.distanceMi} mi</td>
                              <td>{alt.durationMin} min</td>
                              <td>{alt.elevationGainFt != null ? `+${alt.elevationGainFt} ft` : '—'}</td>
                              <td>{alt.maxGradePct != null ? `${alt.maxGradePct}%` : '—'}</td>
                              <td>{alt.terrainLabel || '—'}</td>
                              <td>
                                {alt.highwaySharePct != null
                                  ? `${alt.highwaySharePct}%`
                                  : alt.hasHighway === true
                                    ? 'yes'
                                    : alt.hasHighway === false
                                      ? 'no'
                                      : '—'}
                              </td>
                              <td>{alt.hazardCount}</td>
                              <td>
                                <b>{alt.score}</b>
                              </td>
                            </tr>
                          );
                        });
                      })}
                    </tbody>
                  </table>
                </div>

                {selected && (
                  <div className="subblock" style={{ marginTop: 8 }}>
                    <b>
                      {MODE_LABELS[selected.mode]} — option {selected.alt.label}
                      {selected.alt.engine === 'direct' ? ' (direct, no roads)' : ''}: {selected.alt.distanceMi} mi · {selected.alt.durationMin} min ·{' '}
                      {selected.alt.engine === 'valhalla'
                        ? 'Valhalla'
                        : selected.alt.engine === 'direct'
                          ? 'cross-country (no roads)'
                          : 'OSRM'}{' '}
                      · score {selected.alt.score}/100
                    </b>
                    {selected.alt.engine === 'direct' && (
                      <div className="hint" style={{ color: '#ffcf8a' }}>
                        Cross-country line (no roads) — bends around large water bodies; compass bearings to the next waypoint every mile. Fences, cliffs and
                        private land are not avoided; use it with the topo sheet.
                      </div>
                    )}
                    {selected.alt.directNote && (
                      <div className="hint" style={{ color: '#8fd3ff' }}>
                        {selected.alt.directNote}
                      </div>
                    )}
                    {selected.alt.scoreReasons.length > 0 && (
                      <div className="hint">Why this score: {selected.alt.scoreReasons.join(' · ')}</div>
                    )}
                    {selected.alt.hazards.length > 0 ? (
                      <div className="hint" style={{ color: '#ffcf8a' }}>
                        Hazards along the route: {selected.alt.hazards.map((h) => h.label).join(' · ')}
                      </div>
                    ) : (
                      <div className="hint">No study hazards flagged along this route.</div>
                    )}
                    {selected.alt.engine === 'direct' && selected.alt.waypoints?.length ? (
                      <details style={{ marginTop: 4 }}>
                        <summary>Compass waypoints ({selected.alt.waypoints.length})</summary>
                        <div className="table-scroll" style={{ marginTop: 4 }}>
                          <table className="mini-table">
                            <thead>
                              <tr>
                                <th>#</th>
                                <th>At</th>
                                <th>Heading</th>
                                <th>Latitude</th>
                                <th>Longitude</th>
                              </tr>
                            </thead>
                            <tbody>
                              {selected.alt.waypoints.map((wp, k) => (
                                <tr key={k}>
                                  <td>{k + 1}</td>
                                  <td>{wp.distMi.toFixed(1)} mi</td>
                                  <td>
                                    {String(wp.bearingDeg).padStart(3, '0')}° {wp.heading}
                                  </td>
                                  <td>{wp.lat.toFixed(4)}</td>
                                  <td>{wp.lon.toFixed(4)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    ) : (
                      selected.alt.steps.length > 0 && (
                        <details style={{ marginTop: 4 }}>
                          <summary>Turn-by-turn ({selected.alt.steps.length} steps)</summary>
                          <ol className="hint" style={{ marginTop: 4, paddingLeft: 22 }}>
                            {selected.alt.steps.map((s, k) => (
                              <li key={k}>
                                {s.instruction} {s.distanceMi ? `— ${s.distanceMi} mi` : ''}
                              </li>
                            ))}
                          </ol>
                        </details>
                      )
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  <button type="button" className="btn small" onClick={() => downloadGpx(dest)} title="GPX for OsmAnd, Organic Maps, Gaia, GPS units">
                    Download GPX (phone)
                  </button>
                  <button type="button" className="btn small" onClick={() => downloadKml(dest)} title="KML for Google Earth / My Maps">
                    Download KML
                  </button>
                  <button type="button" className="btn small" onClick={() => void downloadPdf(dest)} title="Printable route card">
                    Download route card (PDF)
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    disabled={!selected || !!topoBusy[dest.id]}
                    onClick={() => selected && void downloadTopo(dest, selected.mode, selected.alt)}
                    title="Printable topographic map (OpenTopoMap contours) with the selected route, elevation profile and compass waypoints"
                  >
                    {topoBusy[dest.id] ? 'Building topo sheet…' : 'Topo sheet (PDF)'}
                  </button>
                </div>

                <div style={{ marginTop: 8 }}>
                  {!usgs[dest.id] && (
                    <button type="button" className="btn small" onClick={() => void loadUsgs(dest)} title="USGS US Topo 7.5-minute GeoPDF quads covering this route">
                      Find USGS topo sheets
                    </button>
                  )}
                  {usgs[dest.id]?.loading && <span className="hint"> Searching USGS US Topo sheets…</span>}
                  {usgs[dest.id]?.error && <span className="hint" style={{ color: '#ff9d8a' }}> {usgs[dest.id].error}</span>}
                  {usgs[dest.id]?.sheets && (
                    <details>
                      <summary>
                        USGS US Topo sheets covering this route ({usgs[dest.id].sheets!.length})
                      </summary>
                      {usgs[dest.id].sheets!.length === 0 && (
                        <div className="hint">No US Topo sheets found for this area (USGS covers the US only).</div>
                      )}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 10, marginTop: 8 }}>
                        {usgs[dest.id].sheets!.map((s) => (
                          <div key={s.title} style={{ border: '1px solid #24303d', borderRadius: 8, padding: 8 }}>
                            {s.thumb && (
                              <img
                                src={s.thumb}
                                alt=""
                                loading="lazy"
                                style={{ width: '100%', borderRadius: 4, display: 'block', marginBottom: 6 }}
                              />
                            )}
                            <div style={{ fontWeight: 600, fontSize: 13 }}>{s.title}</div>
                            <div className="hint">
                              {s.date} · {s.sizeMb} MB GeoPDF
                            </div>
                            <a href={s.url} target="_blank" rel="noreferrer noopener">
                              Download GeoPDF ↗
                            </a>
                          </div>
                        ))}
                      </div>
                      <div className="hint" style={{ marginTop: 6 }}>
                        Public-domain USGS 7.5-minute quads (Geospatial PDF, ~30–60 MB each). Open them offline in Avenza Maps or any PDF reader; they
                        match the topo sheet above.
                      </div>
                    </details>
                  )}
                </div>
              </>
            )}
          </div>
        );
      })}

      {routes.destinations.length > 0 && (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12, alignItems: 'center' }}>
          <button type="button" className="btn small" onClick={() => void computeAll()} disabled={anyBusy}>
            Plan all destinations
          </button>
          {hasAnyComputed && (
            <button type="button" className="btn small" onClick={() => void downloadAll()} disabled={zipBusy}>
              {zipBusy ? 'Building…' : 'Download all routes (.zip)'}
            </button>
          )}
          <span className="hint">GPX opens in OsmAnd / Organic Maps / Gaia / GPS units; the PDFs print; KML opens in Google Earth.</span>
        </div>
      )}

      <div className="hint" style={{ marginTop: 8 }}>
        Sources: FOSSGIS Valhalla &amp; OSRM public routing (OpenStreetMap), Valhalla height (elevation; Open-Meteo as fallback), OpenTopoMap tiles (CC-BY-SA) for the topo sheet,
        USGS TNM for quad sheets, and this study's hazard layers. The cross-country “direct” option bends around large water bodies, but is not a trail — it does not avoid
        water, fences, cliffs or private land. ETAs are estimates without live traffic, closures or checkpoints — verify conditions before travelling.
      </div>
    </div>
  );
}
