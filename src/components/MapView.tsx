import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import type { Layer, RouteOverlay, Study } from '../types';
import { COMPONENT_LIST } from '../lib/components';
import { escapeHtml } from '../lib/util';

interface Props {
  study: Study;
  routeOverlay?: RouteOverlay[];
}

const ALWAYS_ON = ['flood-sfha', 'active-fires', 'nws-alerts', 'earthquakes', 'elevation-samples'];

function defaultsFor(study: Study): Record<string, boolean> {
  const v: Record<string, boolean> = {};
  for (const l of study.layers) v[l.id] = l.shown <= 120 || ALWAYS_ON.includes(l.id);
  return v;
}

function circleLine(lon: number, lat: number, radiusMi: number): any {
  const pts: number[][] = [];
  const steps = 96;
  const dLat = radiusMi / 69.0;
  const dLon = radiusMi / (69.0 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return {
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: pts },
    properties: { label: `${radiusMi}-mile ring` },
  };
}

const LABELS: Record<string, string> = {
  category_label: 'Category',
  kind: 'Type',
  distance_mi: 'Distance (mi)',
  population: 'Population',
  median_household_income_usd: 'Median household income ($)',
  median_age: 'Median age',
  area_sq_mi: 'Area (sq mi)',
  density_per_sq_mi: 'Density (per sq mi)',
  owner_occupied_pct: 'Owner-occupied (%)',
  elevation_ft: 'Elevation (ft)',
  acres: 'Acres',
  percent_contained: 'Percent contained',
  discovered_utc: 'Discovered (UTC)',
  magnitude: 'Magnitude',
  depth_km: 'Depth (km)',
  time_utc: 'Time (UTC)',
  zone: 'Flood zone',
  subtype: 'Zone subtype',
  high_risk: 'High risk (SFHA)',
  severity: 'Severity',
  urgency: 'Urgency',
  headline: 'Headline',
  ends: 'Ends',
  phone: 'Phone',
  website: 'Website',
  operator: 'Operator',
  address: 'Address',
  opening_hours: 'Hours',
  osm: 'OSM ID',
  geoid: 'Census GEOID',
};

function fmtVal(v: any): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString() : String(Math.round(v * 100) / 100);
  return String(v);
}

function popupHtml(props: Record<string, any>): string {
  const title = props.name || props.kind || props.category_label || 'Feature';
  const rows = Object.entries(props)
    .filter(([k, v]) => !['name', 'osm', 'geoid'].includes(k) && v !== null && v !== undefined && v !== '')
    .slice(0, 12)
    .map(([k, v]) => `<tr><td class="pk">${escapeHtml(LABELS[k] || k.replace(/_/g, ' '))}</td><td>${escapeHtml(fmtVal(v))}</td></tr>`)
    .join('');
  return `<div class="popup"><div class="popup-title">${escapeHtml(title)}</div><table>${rows}</table></div>`;
}

export default function MapView({ study, routeOverlay }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const clickIdsRef = useRef<string[]>([]);
  const fittedRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [visible, setVisible] = useState<Record<string, boolean>>(() => defaultsFor(study));

  const { lat, lon } = study.location;
  // Census-tract points are not part of the map data (kept only as study facts).
  const layers = useMemo(() => study.layers.filter((l) => l.id !== 'census-tracts'), [study.layers]);
  const overlayKey = useMemo(() => (routeOverlay || []).map((r) => r.id).join('|'), [routeOverlay]);

  // Create the map once per study (parent remounts via key={study.id}).
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;
    // MapLibre 5's map.remove() calls container.remove(), deleting the node it was given.
    // Hand it a private child div so React keeps ownership of its own DOM and can unmount
    // the card cleanly when another study is opened.
    const inner = document.createElement('div');
    inner.className = 'maplibregl-host';
    inner.style.width = '100%';
    inner.style.height = '100%';
    host.appendChild(inner);
    const map = new maplibregl.Map({
      container: inner,
      style: {
        version: 8,
        sources: {
          osm: {
            type: 'raster',
            tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
            tileSize: 256,
            attribution: '© OpenStreetMap contributors',
          },
        },
        layers: [{ id: 'basemap', type: 'raster', source: 'osm' }],
      },
      center: [lon, lat],
      zoom: 10,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

    map.on('load', () => setReady(true));
    map.on('click', (e) => {
      const ids = clickIdsRef.current;
      if (!ids.length) return;
      const feats = map.queryRenderedFeatures(e.point, { layers: ids });
      if (!feats.length) return;
      const p = (feats[0].properties || {}) as Record<string, any>;
      new maplibregl.Popup({ maxWidth: '300px', offset: 8 }).setLngLat(e.lngLat).setHTML(popupHtml(p)).addTo(map);
    });
    map.on('mousemove', (e) => {
      const ids = clickIdsRef.current;
      const hit = ids.length > 0 && map.queryRenderedFeatures(e.point, { layers: ids }).length > 0;
      map.getCanvas().style.cursor = hit ? 'pointer' : '';
    });

    mapRef.current = map;
    return () => {
      map.remove();
      inner.remove();
      mapRef.current = null;
      fittedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [study.id]);

  // Sync layers whenever the map is ready or visibility changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;

    const style = map.getStyle();
    if (style?.layers) {
      for (const l of style.layers) {
        if (l.id.startsWith('as-')) {
          try {
            map.removeLayer(l.id);
          } catch {
            /* already gone */
          }
        }
      }
    }
    if (style?.sources) {
      for (const id of Object.keys(style.sources)) {
        if (id.startsWith('as-src-')) {
          try {
            map.removeSource(id);
          } catch {
            /* already gone */
          }
        }
      }
    }

    // Center + rings (always shown)
    map.addSource('as-src-rings', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: study.ringsMi.map((r) => circleLine(lon, lat, r)),
      },
    });
    map.addLayer({
      id: 'as-ring',
      type: 'line',
      source: 'as-src-rings',
      paint: { 'line-color': '#ff0000', 'line-opacity': 1, 'line-width': 4 },
    });
    map.addSource('as-src-center', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [lon, lat] },
            properties: {
              name: study.name,
              address: study.location.displayName,
              lat: Number(lat.toFixed(5)),
              lon: Number(lon.toFixed(5)),
            },
          },
        ],
      },
    });
    map.addLayer({
      id: 'as-center',
      type: 'circle',
      source: 'as-src-center',
      paint: {
        'circle-radius': 7,
        'circle-color': '#ffd166',
        'circle-stroke-color': '#10141b',
        'circle-stroke-width': 2,
      },
    });

    const clickIds: string[] = ['as-center'];

    for (const layer of layers) {
      if (!visible[layer.id] || !layer.features.length) continue;
      const srcId = `as-src-${layer.id}`;
      map.addSource(srcId, {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: layer.features },
      });
      if (layer.geometryKind === 'polygon') {
        const fillId = `as-fill-${layer.id}`;
        const lineId = `as-line-${layer.id}`;
        map.addLayer({
          id: fillId,
          type: 'fill',
          source: srcId,
          paint: { 'fill-color': layer.color, 'fill-opacity': layer.id === 'flood-sfha' ? 0.3 : 0.16 },
        });
        map.addLayer({
          id: lineId,
          type: 'line',
          source: srcId,
          paint: { 'line-color': layer.color, 'line-width': 1.3, 'line-opacity': 0.85 },
        });
        clickIds.push(fillId);
      } else {
        const cid = `as-pt-${layer.id}`;
        map.addLayer({
          id: cid,
          type: 'circle',
          source: srcId,
          paint: {
            'circle-radius': layer.id === 'osm-school' ? 4 : 5,
            'circle-color': layer.color,
            'circle-opacity': 0.9,
            'circle-stroke-color': '#0c1017',
            'circle-stroke-width': 1,
          },
        });
        clickIds.push(cid);
      }
    }

    // Planned travel / evacuation routes (drawn above the study layers).
    if (routeOverlay && routeOverlay.length) {
      map.addSource('as-src-route-overlay', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: routeOverlay.map((r) => ({
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: r.coords },
            properties: { name: r.label, color: r.color },
          })),
        } as any,
      });
      map.addLayer({
        id: 'as-route-case',
        type: 'line',
        source: 'as-src-route-overlay',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#0b0f14', 'line-width': 8, 'line-opacity': 0.8 },
      });
      map.addLayer({
        id: 'as-route-line',
        type: 'line',
        source: 'as-src-route-overlay',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'] as any, 'line-width': 4.5, 'line-opacity': 0.95 },
      });
      map.addSource('as-src-route-ends', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: routeOverlay.flatMap((r) => [
            { type: 'Feature', geometry: { type: 'Point', coordinates: r.coords[0] }, properties: { color: r.color } },
            { type: 'Feature', geometry: { type: 'Point', coordinates: r.coords[r.coords.length - 1] }, properties: { color: r.color } },
          ]),
        } as any,
      });
      map.addLayer({
        id: 'as-route-ends',
        type: 'circle',
        source: 'as-src-route-ends',
        paint: {
          'circle-radius': 5,
          'circle-color': ['get', 'color'] as any,
          'circle-stroke-color': '#0b0f14',
          'circle-stroke-width': 1.6,
        },
      });
      clickIds.push('as-route-line');
    }

    clickIdsRef.current = clickIds;

    if (!fittedRef.current) {
      fittedRef.current = true;
      const dLat = study.outerMi / 69.0;
      const dLon = study.outerMi / (69.0 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
      map.fitBounds(
        [
          [lon - dLon * 1.08, lat - dLat * 1.08],
          [lon + dLon * 1.08, lat + dLat * 1.08],
        ],
        { padding: 24, duration: 0, maxZoom: 12 },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [study, visible, ready, lat, lon, overlayKey]);

  // Fit the map to the selected routes whenever the selection changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !routeOverlay || !routeOverlay.length) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const r of routeOverlay) {
      for (const [x, y] of r.coords) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return;
    map.fitBounds(
      [
        [minX, minY],
        [maxX, maxY],
      ],
      { padding: 40, duration: 350, maxZoom: 12 },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlayKey, ready]);

  const setAll = (value: boolean) => {
    const next: Record<string, boolean> = {};
    for (const l of layers) next[l.id] = value;
    setVisible(next);
  };

  const groups = useMemo(
    () =>
      COMPONENT_LIST.filter((c) => c.id !== 'overview')
        .map((c) => ({ comp: c, items: layers.filter((l) => l.component === c.id) }))
        .filter((g) => g.items.length > 0),
    [layers],
  );

  const shownCount = layers.filter((l) => visible[l.id]).length;

  return (
    <div className="card map-card">
      <div className="map-head">
        <h2 style={{ margin: 0 }}>Study map</h2>
        <span className="hint">
          Preview only — the KMZ export is the full Google Earth deliverable. {shownCount}/{layers.length} layers visible.
        </span>
      </div>
      <div ref={containerRef} className="map-canvas" />

      <div className="layer-head">
        <b>Map layers</b>
        <div className="layer-head-actions">
          <button type="button" className="btn small" onClick={() => setAll(true)}>
            All on
          </button>
          <button type="button" className="btn small" onClick={() => setAll(false)}>
            All off
          </button>
        </div>
      </div>
      <div className="layer-groups">
        {groups.map(({ comp, items }) => (
          <div key={comp.id} className="layer-group">
            <div className="layer-group-title">
              <span className="layer-dot" style={{ background: comp.color }} />
              {comp.label}
            </div>
            {items.map((l: Layer) => (
              <label key={l.id} className="layer-toggle">
                <input
                  type="checkbox"
                  checked={!!visible[l.id]}
                  onChange={(e) => setVisible((prev) => ({ ...prev, [l.id]: e.target.checked }))}
                />
                <span className="layer-name">{l.label}</span>
                <span className="layer-count">
                  {l.shown}
                  {l.total > l.shown ? `/${l.total}` : ''}
                </span>
              </label>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
