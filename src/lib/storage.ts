import type { Study, StudyLocation } from '../types';
import { nowIso } from './util';

/**
 * Saved-study library in localStorage. Full studies are stored when they fit;
 * if the quota is exceeded we keep a reduced copy (fewer map features per layer)
 * so the threat matrix, facts and exports still work.
 */
const KEY = 'area-study-builder.library.v1';

export interface SavedStudy {
  id: string;
  name: string;
  address: string;
  lat: number;
  lon: number;
  createdAt: string;
  savedAt: string;
  reduced?: boolean;
  study: Study;
}

export function loadLibrary(): SavedStudy[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Migrate older saved studies: the census-tract point layer is no longer part
    // of the map data, so drop it on load.
    return (parsed.filter((s) => s && s.study && s.study.location) as SavedStudy[]).map((s) => ({
      ...s,
      study: {
        ...s.study,
        layers: (s.study.layers || []).filter((l) => l && l.id !== 'census-tracts'),
      },
    }));
  } catch {
    return [];
  }
}

function writeAll(list: SavedStudy[]): void {
  localStorage.setItem(KEY, JSON.stringify(list));
}

function toSaved(study: Study, reduced = false): SavedStudy {
  return {
    id: study.id,
    name: study.name,
    address: study.location.displayName,
    lat: study.location.lat,
    lon: study.location.lon,
    createdAt: study.createdAt,
    savedAt: nowIso(),
    reduced,
    study,
  };
}

function reduceStudy(study: Study, maxFeatures: number): Study {
  return {
    ...study,
    layers: study.layers.map((l) => {
      if (l.features.length <= maxFeatures) return l;
      return { ...l, features: l.features.slice(0, maxFeatures), truncatedForStorage: true };
    }),
  };
}

export function saveStudy(study: Study): { ok: boolean; reduced: boolean; error?: string } {
  const list = loadLibrary();
  const upsert = (saved: SavedStudy) => {
    const i = list.findIndex((s) => s.id === saved.id);
    if (i >= 0) list[i] = saved;
    else list.unshift(saved);
    writeAll(list);
  };

  // Attempt full save.
  try {
    upsert(toSaved(study, false));
    return { ok: true, reduced: false };
  } catch {
    // fall through to reduced save
  }

  for (const cap of [100, 40, 10]) {
    try {
      const reducedStudy = reduceStudy(study, cap);
      upsert(toSaved(reducedStudy, true));
      return { ok: true, reduced: true };
    } catch {
      // try smaller next
    }
  }
  return { ok: false, reduced: true, error: 'Browser storage is full. Delete older saved studies, or export this study to a file instead.' };
}

export function deleteStudy(id: string): void {
  const list = loadLibrary().filter((s) => s.id !== id);
  writeAll(list);
}

export function renameSavedStudy(id: string, name: string): void {
  const list = loadLibrary();
  const item = list.find((s) => s.id === id);
  if (!item) return;
  item.name = name;
  item.study = { ...item.study, name };
  writeAll(list);
}

export function clearLibrary(): void {
  localStorage.removeItem(KEY);
}

export type { StudyLocation };
