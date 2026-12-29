import type {
  RouteAlternative,
  RouteDestination,
  RouteModeResult,
  RoutesOptions,
  Study,
  TravelMode,
} from '../../types';
import { valhallaRoute, type RawRoute } from './valhalla';
import { osrmAlternatives } from './osrm';
import { elevationForRoute } from './elevation';
import { analyzeRouteHazards } from './hazards';
import { fetchMotorwaySegments, highwaySharePct } from './highway';
import { scoreAlternative } from './score';
import { directDurationMin, directGeometry, directSteps } from './direct';
import { buildWaterAwarePath, polylineLengthMi, waypointsAlongPath } from './water';

export const MODE_LABELS: Record<TravelMode, string> = {
  car: 'Car',
  motorcycle: 'Motorcycle',
  bicycle: 'Bicycle',
  foot: 'On foot',
};

export const DEFAULT_ROUTE_OPTIONS: RoutesOptions = {
  modes: ['car', 'motorcycle', 'bicycle', 'foot'],
  avoidHighways: true,
  alternatives: 3,
  offRoad: true,
};

function isDuplicate(a: RawRoute, b: RawRoute): boolean {
  const dd = Math.abs(a.distanceMi - b.distanceMi) / Math.max(0.1, b.distanceMi);
  const dt = Math.abs(a.durationMin - b.durationMin) / Math.max(0.1, b.durationMin);
  return dd < 0.05 && dt < 0.08;
}

/**
 * Plan routes from the study centre to one destination for every selected mode.
 * Primary route per mode comes from Valhalla (avoid-highways aware, turn-by-turn);
 * alternatives come from OSRM. Every alternative is then enriched with elevation,
 * hazards from the study layers, highway exposure and a suitability score.
 */
export async function computeDestinationRoutes(
  study: Study,
  dest: RouteDestination,
  options: RoutesOptions,
): Promise<RouteModeResult[]> {
  const origin = { lat: study.location.lat, lon: study.location.lon };
  const target = { lat: dest.lat, lon: dest.lon };
  const modes: TravelMode[] = options.modes?.length ? options.modes : ['car'];
  const maxAlts = Math.max(1, Math.min(3, options.alternatives || 3));

  // 0) Cross-country (no-roads) path, computed once and shared by motorcycle, bicycle and foot:
  //    it bends around large water bodies when the straight line would cross them.
  let direct: { geometry: [number, number][]; distanceMi: number; detourMi: number; note?: string } | null = null;
  if (options.offRoad !== false && modes.some((m) => m !== 'car')) {
    let path: Awaited<ReturnType<typeof buildWaterAwarePath>> = null;
    try {
      path = await buildWaterAwarePath(origin, target);
    } catch {
      path = null;
    }
    if (path) {
      direct = {
        geometry: path.geometry,
        distanceMi: path.distanceMi,
        detourMi: Math.max(0, path.distanceMi - path.straightMi),
      };
    } else {
      const g = directGeometry(origin, target);
      direct = {
        geometry: g,
        distanceMi: polylineLengthMi(g),
        detourMi: 0,
        note: 'Water check unavailable — the straight line may cross water',
      };
    }
  }

  // 1) Raw routes per mode (parallel).
  type Bucket = { mode: TravelMode; raw: RawRoute[]; error?: string };
  const buckets: Bucket[] = await Promise.all(
    modes.map(async (mode) => {
      const [vh, osrm] = await Promise.allSettled([
        valhallaRoute(origin, target, mode, options.avoidHighways),
        osrmAlternatives(origin, target, mode, maxAlts),
      ]);
      const raw: RawRoute[] = [];
      if (vh.status === 'fulfilled') raw.push(vh.value);
      if (osrm.status === 'fulfilled') raw.push(...osrm.value);
      const deduped: RawRoute[] = [];
      for (const r of raw) {
        if (deduped.some((d) => isDuplicate(d, r))) continue;
        deduped.push(r);
      }
      const out = deduped.slice(0, maxAlts);
      // Cross-country (no roads) option for motorcycle, bicycle and foot.
      if (direct && mode !== 'car' && options.offRoad !== false) {
        out.push({
          engine: 'direct',
          distanceMi: direct.distanceMi,
          durationMin: 0,
          geometry: direct.geometry,
          steps: [],
          hasHighway: null,
        });
      }
      if (!out.length) {
        const err =
          vh.status === 'rejected'
            ? String((vh.reason as any)?.message || vh.reason || 'Valhalla failed')
            : osrm.status === 'rejected'
              ? String((osrm.reason as any)?.message || osrm.reason || 'OSRM failed')
              : 'No route found';
        return { mode, raw: [], error: err };
      }
      return { mode, raw: out };
    }),
  );

  // 2) Highway geometry for the union bbox of all routes (best effort, one fetch).
  const allCoords: [number, number][] = buckets.flatMap((b) => b.raw.flatMap((r) => r.geometry));
  let segments: Awaited<ReturnType<typeof fetchMotorwaySegments>> = null;
  if (allCoords.length) {
    try {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of allCoords) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      segments = await fetchMotorwaySegments([minX - 0.02, minY - 0.02, maxX + 0.02, maxY + 0.02]);
    } catch {
      segments = null;
    }
  }

  // 3) Enrich + score per mode.
  const results: RouteModeResult[] = [];
  for (const b of buckets) {
    if (b.error) {
      results.push({ mode: b.mode, ok: false, error: b.error, alternatives: [] });
      continue;
    }
    const alts: RouteAlternative[] = await Promise.all(
      b.raw.map(async (r, i) => {
        const isDirect = r.engine === 'direct';
        const [elev, haz] = await Promise.all([
          elevationForRoute(r.geometry).catch(() => null),
          Promise.resolve(analyzeRouteHazards(study, r.geometry)),
        ]);
        const share = !isDirect && segments ? highwaySharePct(r.geometry, segments) : null;
        const wps = isDirect ? waypointsAlongPath(r.geometry) : undefined;
        const durationMin = isDirect ? directDurationMin(b.mode, r.distanceMi, elev?.gainFt ?? 0) : Math.max(1, Math.round(r.durationMin));
        const steps = isDirect ? directSteps(wps || [], r.distanceMi, durationMin) : r.steps;
        const directNote =
          isDirect && direct
            ? direct.detourMi > 0.1
              ? `Routed around large water (+${direct.detourMi.toFixed(1)} mi vs the straight line)`
              : direct.note
            : undefined;
        return {
          id: `${b.mode}-${i}`,
          label: '',
          engine: r.engine,
          distanceMi: Math.round(r.distanceMi * 10) / 10,
          durationMin,
          geometry: r.geometry,
          steps,
          waypoints: wps,
          directNote,
          hasHighway: isDirect ? null : r.hasHighway ?? null,
          highwaySharePct: share,
          elevationGainFt: elev ? elev.gainFt : null,
          elevationLossFt: elev ? elev.lossFt : null,
          maxGradePct: elev ? elev.maxGradePct : null,
          terrainLabel: elev ? elev.terrainLabel : null,
          elevationProfileFt: elev ? elev.profileFt : null,
          hazards: haz.hazards,
          hazardCount: haz.hazards.length,
          score: 0,
          scoreReasons: [],
        } as RouteAlternative;
      }),
    );

    const bestD = Math.min(...alts.map((a) => a.distanceMi));
    const bestT = Math.min(...alts.map((a) => a.durationMin));
    for (const a of alts) {
      const { score, reasons } = scoreAlternative(a, {
        mode: b.mode,
        bestDistanceMi: bestD,
        bestDurationMin: bestT,
        avoidHighways: options.avoidHighways,
      });
      a.score = score;
      a.scoreReasons = a.directNote ? [a.directNote, ...reasons] : reasons;
    }
    alts.sort((x, y) => y.score - x.score || x.distanceMi - y.distanceMi);
    alts.forEach((a, idx) => {
      a.label = String.fromCharCode(65 + idx);
    });
    results.push({ mode: b.mode, ok: true, alternatives: alts });
  }
  return results;
}

/** Straight-line distance (miles) from the study centre to a destination. */
export function straightLineMi(study: Study, dest: { lat: number; lon: number }): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const lat1 = study.location.lat;
  const lon1 = study.location.lon;
  const dLat = toRad(dest.lat - lat1);
  const dLon = toRad(dest.lon - lon1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(dest.lat)) * Math.sin(dLon / 2) ** 2;
  const d = 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)));
  return Math.round(d * 10) / 10;
}

/** Best-scoring alternative across all modes for a destination (for the map preview default). */
export function bestRouteOf(dest: RouteDestination): { mode: TravelMode; alt: RouteAlternative } | null {
  let best: { mode: TravelMode; alt: RouteAlternative } | null = null;
  for (const r of dest.results || []) {
    if (!r.ok) continue;
    for (const a of r.alternatives) {
      if (!best || a.score > best.alt.score) best = { mode: r.mode, alt: a };
    }
  }
  return best;
}
