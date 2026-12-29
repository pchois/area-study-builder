import type { RouteWaypoint } from '../../types';

/**
 * Water-avoiding cross-country paths.
 *
 * The direct (no-roads) option must not send a walker or cyclist across a bay
 * or lake. OSM coastline data does not give us closed water polygons for bays,
 * so the water mask is derived from OpenTopoMap tiles (already used for the
 * topo sheet): their hydrography fill (#a3dde8) is uniform and CORS-enabled.
 * Tiles covering the origin→destination bbox are stitched into a canvas, cells
 * dominated by water are blocked (plus a shore-adjacency cost), and an A*
 * search finds the shortest land path around the water.
 */
const TILE = 256;
const MAX_TILES = 25;
const CELL_PX = 6;

const tileCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadTile(url: string): Promise<HTMLImageElement | null> {
  const cached = tileCache.get(url);
  if (cached) return cached;
  const p = new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  tileCache.set(url, p);
  return p;
}

const lonToWorldX = (lon: number, z: number) => ((lon + 180) / 360) * TILE * 2 ** z;
const latToWorldY = (lat: number, z: number) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z;
};
const worldXToLon = (x: number, z: number) => (x / (TILE * 2 ** z)) * 360 - 180;
const worldYToLat = (y: number, z: number) => {
  const n = Math.PI - (2 * Math.PI * y) / (TILE * 2 ** z);
  return (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
};

export interface LatLonPt {
  lat: number;
  lon: number;
}

export interface WaterAwarePath {
  /** [lon, lat] polyline */
  geometry: [number, number][];
  distanceMi: number;
  straightMi: number;
  detoured: boolean;
}

function haversineMi(a: [number, number], b: [number, number]): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function polylineLengthMi(coords: [number, number][]): number {
  let d = 0;
  for (let i = 1; i < coords.length; i++) d += haversineMi(coords[i - 1], coords[i]);
  return d;
}

interface TilePlan {
  z: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  cols: number;
  rows: number;
}

function planAt(z: number, bbox: [number, number, number, number]): TilePlan {
  const xMin = Math.floor(lonToWorldX(bbox[0], z) / TILE);
  const xMax = Math.floor(lonToWorldX(bbox[2], z) / TILE);
  const yMin = Math.floor(latToWorldY(bbox[3], z) / TILE);
  const yMax = Math.floor(latToWorldY(bbox[1], z) / TILE);
  return { z, xMin, xMax, yMin, yMax, cols: xMax - xMin + 1, rows: yMax - yMin + 1 };
}

function planTiles(bbox: [number, number, number, number]): TilePlan {
  let best = planAt(8, bbox);
  for (let z = 9; z <= 15; z++) {
    const plan = planAt(z, bbox);
    if (plan.cols * plan.rows <= MAX_TILES) best = plan;
    else break;
  }
  return best;
}

/** Simple binary min-heap over (priority, index). */
class MinHeap {
  private f: number[] = [];
  private v: number[] = [];

  get size(): number {
    return this.v.length;
  }

  push(f: number, v: number): void {
    this.f.push(f);
    this.v.push(v);
    let i = this.v.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.f[p] <= this.f[i]) break;
      [this.f[p], this.f[i]] = [this.f[i], this.f[p]];
      [this.v[p], this.v[i]] = [this.v[i], this.v[p]];
      i = p;
    }
  }

  pop(): [number, number] {
    const f0 = this.f[0];
    const v0 = this.v[0];
    const lastF = this.f.pop()!;
    const lastV = this.v.pop()!;
    if (this.v.length) {
      this.f[0] = lastF;
      this.v[0] = lastV;
      let i = 0;
      const n = this.v.length;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < n && this.f[l] < this.f[m]) m = l;
        if (r < n && this.f[r] < this.f[m]) m = r;
        if (m === i) break;
        [this.f[m], this.f[i]] = [this.f[i], this.f[m]];
        [this.v[m], this.v[i]] = [this.v[i], this.v[m]];
        i = m;
      }
    }
    return [f0, v0];
  }
}

function chaikin(coords: [number, number][]): [number, number][] {
  if (coords.length < 3) return coords;
  const out: [number, number][] = [coords[0]];
  for (let i = 1; i < coords.length - 1; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const c = coords[i + 1];
    out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
    out.push([b[0] * 0.75 + c[0] * 0.25, b[1] * 0.75 + c[1] * 0.25]);
  }
  out.push(coords[coords.length - 1]);
  return out;
}

/** Ramer–Douglas–Peucker simplification on [lon, lat] points. */
function simplify(coords: [number, number][], eps: number): [number, number][] {
  if (coords.length < 3) return coords;
  const keep = new Uint8Array(coords.length);
  keep[0] = 1;
  keep[coords.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, coords.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    const [ax, ay] = coords[s];
    const [bx, by] = coords[e];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const [px, py] = coords[i];
      let d: number;
      if (len2 > 0) {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      } else {
        d = Math.hypot(px - ax, py - ay);
      }
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > eps && idx > 0) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}

/**
 * Find a cross-country path from `origin` to `target` that avoids large water
 * bodies. Returns null when the water mask cannot be built or no land path is
 * found (caller falls back to the straight line).
 *
 * A detour around a bay can need much more room than the direct corridor, so
 * the search box is retried with a wider padding before giving up.
 */
export async function buildWaterAwarePath(origin: LatLonPt, target: LatLonPt): Promise<WaterAwarePath | null> {
  const straightMi = haversineMi([origin.lon, origin.lat], [target.lon, target.lat]);
  if (!(straightMi > 0.05)) return null;
  const pads = [Math.max(2, straightMi * 0.2), Math.max(4.5, straightMi * 0.45), Math.max(8, Math.min(20, straightMi * 0.8))];
  for (const padMi of pads) {
    const path = await attemptPath(origin, target, straightMi, padMi);
    if (path) return path;
  }
  return null;
}

/** One A* attempt on the water mask for a padded bbox (± padMi). */
async function attemptPath(
  origin: LatLonPt,
  target: LatLonPt,
  straightMi: number,
  padMi: number,
): Promise<WaterAwarePath | null> {
  // Padded bbox around the route (detours can swing outside the direct corridor).
  const latPad = padMi / 69;
  const midLat = (origin.lat + target.lat) / 2;
  const lonPad = padMi / (69 * Math.max(0.2, Math.cos((midLat * Math.PI) / 180)));
  const bbox: [number, number, number, number] = [
    Math.min(origin.lon, target.lon) - lonPad,
    Math.min(origin.lat, target.lat) - latPad,
    Math.max(origin.lon, target.lon) + lonPad,
    Math.max(origin.lat, target.lat) + latPad,
  ];

  const plan = planTiles(bbox);
  const W = plan.cols * TILE;
  const H = plan.rows * TILE;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = '#f2efe9';
  ctx.fillRect(0, 0, W, H);

  let loaded = 0;
  const jobs: Promise<void>[] = [];
  for (let x = plan.xMin; x <= plan.xMax; x++) {
    for (let y = plan.yMin; y <= plan.yMax; y++) {
      jobs.push(
        loadTile(`https://a.tile.opentopomap.org/${plan.z}/${x}/${y}.png`).then((img) => {
          if (img) {
            ctx.drawImage(img, (x - plan.xMin) * TILE, (y - plan.yMin) * TILE, TILE, TILE);
            loaded++;
          }
        }),
      );
    }
  }
  await Promise.all(jobs);
  if (loaded === 0) return null;

  let pixels: Uint8ClampedArray;
  try {
    pixels = ctx.getImageData(0, 0, W, H).data;
  } catch {
    return null;
  }

  // ── Water mask grid ──
  const gw = Math.floor(W / CELL_PX);
  const gh = Math.floor(H / CELL_PX);
  if (gw < 4 || gh < 4) return null;
  const water = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let wc = 0;
      let total = 0;
      for (let py = gy * CELL_PX; py < (gy + 1) * CELL_PX; py += 2) {
        for (let px = gx * CELL_PX; px < (gx + 1) * CELL_PX; px += 2) {
          const i = (py * W + px) * 4;
          const r = pixels[i];
          const g = pixels[i + 1];
          const b = pixels[i + 2];
          total++;
          // OpenTopoMap hydrography fill is #a3dde8 (blue-dominant, light).
          if (b >= 200 && g >= 190 && r <= 185 && b - r >= 40) wc++;
        }
      }
      water[gy * gw + gx] = wc / total >= 0.5 ? 1 : 0;
    }
  }

  // Shore-adjacency flag (discourages walking along the waterline).
  const nearWater = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      if (water[gy * gw + gx]) continue;
      let adj = 0;
      for (let dy = -1; dy <= 1 && !adj; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          if (water[ny * gw + nx]) {
            adj = 1;
            break;
          }
        }
      }
      if (adj) nearWater[gy * gw + gx] = 1;
    }
  }

  const cellToWorld = (gx: number, gy: number): [number, number] => [
    plan.xMin * TILE + (gx + 0.5) * CELL_PX,
    plan.yMin * TILE + (gy + 0.5) * CELL_PX,
  ];
  const cellOf = (lon: number, lat: number): [number, number] => {
    const wx = lonToWorldX(lon, plan.z) - plan.xMin * TILE;
    const wy = latToWorldY(lat, plan.z) - plan.yMin * TILE;
    return [Math.max(0, Math.min(gw - 1, Math.floor(wx / CELL_PX))), Math.max(0, Math.min(gh - 1, Math.floor(wy / CELL_PX)))];
  };

  const nearestLand = (gx: number, gy: number): [number, number] | null => {
    if (!water[gy * gw + gx]) return [gx, gy];
    for (let r = 1; r <= 10; r++) {
      let best: [number, number] | null = null;
      let bestD = Infinity;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const nx = gx + dx;
          const ny = gy + dy;
          if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
          if (water[ny * gw + nx]) continue;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            best = [nx, ny];
          }
        }
      }
      if (best) return best;
    }
    return null;
  };

  const [sx0, sy0] = cellOf(origin.lon, origin.lat);
  const [ex0, ey0] = cellOf(target.lon, target.lat);
  const start = nearestLand(sx0, sy0);
  const end = nearestLand(ex0, ey0);
  if (!start || !end) return null;

  // ── A* over the grid ──
  const N = gw * gh;
  const gScore = new Float32Array(N).fill(Infinity);
  const came = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const startIdx = start[1] * gw + start[0];
  const endIdx = end[1] * gw + end[0];
  const heuristic = (i: number): number => {
    const x = i % gw;
    const y = (i - x) / gw;
    const dx = Math.abs(x - end[0]);
    const dy = Math.abs(y - end[1]);
    return Math.max(dx, dy) + 0.4142 * Math.min(dx, dy);
  };
  const heap = new MinHeap();
  gScore[startIdx] = 0;
  heap.push(heuristic(startIdx), startIdx);
  let found = false;
  while (heap.size) {
    const [, cur] = heap.pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === endIdx) {
      found = true;
      break;
    }
    const cx = cur % gw;
    const cy = (cur - cx) / gw;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const ni = ny * gw + nx;
        if (closed[ni] || water[ni]) continue;
        // No diagonal corner-cutting across water.
        if (dx && dy && (water[cy * gw + nx] || water[ny * gw + cx])) continue;
        const stepCost = (dx && dy ? 1.4142 : 1) * (nearWater[ni] ? 1.8 : 1);
        const tentative = gScore[cur] + stepCost;
        if (tentative < gScore[ni]) {
          gScore[ni] = tentative;
          came[ni] = cur;
          heap.push(tentative + heuristic(ni), ni);
        }
      }
    }
  }
  if (!found) return null;

  // Reconstruct cells → lon/lat
  const cells: number[] = [];
  for (let i = endIdx; i !== -1; i = came[i]) {
    cells.push(i);
    if (i === startIdx) break;
  }
  cells.reverse();
  const pts: [number, number][] = [[origin.lon, origin.lat]];
  for (let k = 0; k < cells.length; k++) {
    const idx = cells[k];
    const gx = idx % gw;
    const gy = (idx - gx) / gw;
    if (k === 0 || k === cells.length - 1) continue; // replaced by exact endpoints
    const [wx, wy] = cellToWorld(gx, gy);
    pts.push([worldXToLon(wx, plan.z), worldYToLat(wy, plan.z)]);
  }
  pts.push([target.lon, target.lat]);

  const smooth = simplify(chaikin(pts), (360 / 2 ** plan.z) * (CELL_PX / TILE) * 0.45);
  const distanceMi = polylineLengthMi(smooth);
  return {
    geometry: smooth,
    distanceMi,
    straightMi,
    detoured: distanceMi > straightMi * 1.005,
  };
}

/** Compass waypoints every ~1 mi (2 mi on routes > 40 mi) along a path. */
export function waypointsAlongPath(coords: [number, number][]): RouteWaypoint[] {
  if (coords.length < 2) return [];
  const cum: number[] = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineMi(coords[i - 1], coords[i]));
  const total = cum[cum.length - 1];
  if (total <= 0.05) return [];
  const stepMi = total > 40 ? 2 : 1;
  const at = (dist: number): [number, number] => {
    let i = 1;
    while (i < cum.length - 1 && cum[i] < dist) i++;
    const seg = cum[i] - cum[i - 1];
    const t = seg > 0 ? Math.max(0, Math.min(1, (dist - cum[i - 1]) / seg)) : 0;
    const a = coords[i - 1];
    const b = coords[i];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const bearingAt = (dist: number): number => {
    const p = at(dist);
    const q = at(Math.min(total, dist + 0.25));
    const dl = ((q[0] - p[0]) * Math.PI) / 180;
    const p1 = (p[1] * Math.PI) / 180;
    const p2 = (q[1] * Math.PI) / 180;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  };
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const out: RouteWaypoint[] = [];
  const n = Math.max(1, Math.ceil(total / stepMi));
  for (let i = 0; i < n; i++) {
    const d0 = Math.min(total, i * stepMi);
    const p = at(d0);
    const brg = bearingAt(d0);
    out.push({
      distMi: Math.round(d0 * 10) / 10,
      bearingDeg: Math.round(brg),
      heading: dirs[Math.round(((brg % 360) + 360) % 360 / 22.5) % 16],
      lat: Number(p[1].toFixed(5)),
      lon: Number(p[0].toFixed(5)),
    });
  }
  return out;
}
