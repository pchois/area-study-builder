import type { ComponentId } from '../types';

export interface ComponentMeta {
  id: ComponentId;
  label: string;
  color: string;
  order: number;
}

export const COMPONENTS: Record<ComponentId, ComponentMeta> = {
  overview: { id: 'overview', label: 'Overview', color: '#e8e8e8', order: 0 },
  terrain: { id: 'terrain', label: 'Terrain & Water', color: '#b08d57', order: 1 },
  hazards: { id: 'hazards', label: 'Hazards', color: '#e4572e', order: 2 },
  infrastructure: { id: 'infrastructure', label: 'Infrastructure & Utilities', color: '#4c8bf5', order: 3 },
  population: { id: 'population', label: 'Population', color: '#a569bd', order: 4 },
  governance: { id: 'governance', label: 'Emergency Services & Governance', color: '#f2b134', order: 5 },
  resources: { id: 'resources', label: 'Sustainment & Resources', color: '#2fa84f', order: 6 },
};

export const COMPONENT_LIST: ComponentMeta[] = Object.values(COMPONENTS).sort((a, b) => a.order - b.order);

/** Convert #rrggbb to KML aabbggrr. */
export function hexToKml(hex: string, alpha = 'ff'): string {
  const h = hex.replace('#', '');
  const r = h.slice(0, 2);
  const g = h.slice(2, 4);
  const b = h.slice(4, 6);
  return `${alpha}${b}${g}${r}`.toLowerCase();
}

/** Shade a hex color (percent -100..100). */
export function shade(hex: string, percent: number): string {
  const h = hex.replace('#', '');
  const num = parseInt(h, 16);
  const amt = Math.round(2.55 * percent);
  const r = Math.min(255, Math.max(0, (num >> 16) + amt));
  const g = Math.min(255, Math.max(0, ((num >> 8) & 0x00ff) + amt));
  const b = Math.min(255, Math.max(0, (num & 0x0000ff) + amt));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}
