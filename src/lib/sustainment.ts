import type { Layer } from '../types';
import { round } from './util';

/**
 * Walkable-distance breakdown and retail stock-duration heuristics derived from
 * the OpenStreetMap facility scan. The "buffer days" figures are deliberately
 * simple planning heuristics, not inventory data.
 */
const KEY_CATEGORIES = ['hospital', 'clinic', 'pharmacy', 'supermarket', 'fuel', 'hardware', 'fire', 'police'] as const;
const BANDS = [1, 2, 5] as const;

// Heuristic assumptions (documented in the UI and facts).
const SUPERMARKET_TRADE_AREA = 25000; // people served by one supermarket at normal demand
const SUPERMARKET_DAYS_OF_STOCK = 2.5; // typical days of normal demand held in-store
const FUEL_STATION_VEHICLE_CAPACITY = 2000; // vehicles per station per 3-day turnover
const FUEL_STATION_DAYS_OF_STOCK = 3;

export function deriveSustainment(facts: Record<string, any>, layers: Layer[]) {
  const osm = facts.osm;
  const bandCounts: Record<string, Record<string, number>> | undefined = osm?.bandCounts;
  if (!bandCounts) {
    return { available: false, message: 'OpenStreetMap ring counts unavailable.' };
  }

  const rings: any[] = Array.isArray(facts.population?.rings) ? facts.population.rings : [];
  const totalPop = typeof facts.population?.totalPopOuterRing === 'number' ? facts.population.totalPopOuterRing : null;
  // Local demand for facilities within 5 mi is better approximated by the ring
  // closest to 15 mi (a rough trade area) than by the whole outer ring.
  const localRing = rings.length
    ? rings.reduce((best, r) => (Math.abs((r?.radiusMi ?? 0) - 15) < Math.abs((best?.radiusMi ?? 0) - 15) ? r : best))
    : null;
  const pop = typeof localRing?.pop === 'number' && localRing.pop > 0 ? localRing.pop : totalPop;
  const popRadiusMi = localRing?.radiusMi ?? null;

  const counts: Record<string, { '1': number; '2': number; '5': number }> = {};
  for (const cat of KEY_CATEGORIES) {
    counts[cat] = {
      '1': bandCounts['1']?.[cat] ?? 0,
      '2': bandCounts['2']?.[cat] ?? 0,
      '5': bandCounts['5']?.[cat] ?? 0,
    };
  }

  const walkableCategories = KEY_CATEGORIES.filter((cat) => counts[cat]['1'] > 0);
  const walkableCoveragePct = Math.round((walkableCategories.length / KEY_CATEGORIES.length) * 100);

  const supermarkets1 = counts.supermarket['1'];
  const supermarkets2 = counts.supermarket['2'];
  const supermarkets5 = counts.supermarket['5'];
  const fuel5 = counts.fuel['5'];

  let peoplePerSupermarket5: number | null = null;
  let foodBufferDays: number | null = null;
  let fuelBufferDays: number | null = null;
  if (pop !== null && pop > 0) {
    peoplePerSupermarket5 = supermarkets5 > 0 ? Math.round(pop / supermarkets5) : null;
    foodBufferDays =
      supermarkets5 > 0
        ? round(Math.min(60, (SUPERMARKET_DAYS_OF_STOCK * supermarkets5 * SUPERMARKET_TRADE_AREA) / pop), 1)
        : 0;
    const vehicles = Math.max(1, pop * 0.45);
    fuelBufferDays =
      fuel5 > 0
        ? round(Math.min(60, (FUEL_STATION_DAYS_OF_STOCK * fuel5 * FUEL_STATION_VEHICLE_CAPACITY) / vehicles), 1)
        : 0;
  }

  // Hospital beds from the OSM hospital layer (beds tag, when present).
  let hospitalBeds = 0;
  let hospitalsWithBedData = 0;
  const hospLayer = layers.find((l) => l.id === 'osm-hospital');
  if (hospLayer) {
    for (const f of hospLayer.features) {
      const beds = Number((f.properties as any)?.beds);
      if (Number.isFinite(beds) && beds > 0) {
        hospitalBeds += beds;
        hospitalsWithBedData += 1;
      }
    }
  }
  const bedsPer1000 = pop !== null && pop > 0 && hospitalBeds > 0 ? round((hospitalBeds / pop) * 1000, 1) : null;

  const factsOut = {
    available: true,
    bandsMi: [...BANDS],
    counts,
    walkableCategories,
    walkableCoveragePct,
    supermarketsWithin1Mi: supermarkets1,
    supermarketsWithin2Mi: supermarkets2,
    supermarketsWithin5Mi: supermarkets5,
    fuelWithin5Mi: fuel5,
    peoplePerSupermarket5Mi: peoplePerSupermarket5,
    foodBufferDays,
    fuelBufferDays,
    hospitalBeds: hospitalBeds || null,
    hospitalsWithBedData,
    bedsPer1000,
    waterWorks: osm?.counts?.water ?? null,
    heuristics: {
      supermarketTradeArea: SUPERMARKET_TRADE_AREA,
      supermarketDaysOfStock: SUPERMARKET_DAYS_OF_STOCK,
      fuelStationVehicleCapacity: FUEL_STATION_VEHICLE_CAPACITY,
      fuelStationDaysOfStock: FUEL_STATION_DAYS_OF_STOCK,
      vehiclesPerCapita: 0.45,
    },
    note:
      'Retail buffer days are heuristics: days of normal local demand covered by stores inside 5 mi, assuming each supermarket holds ~2.5 days of stock for ~25,000 people and each fuel station turns over ~2,000 vehicles every 3 days. They are not inventory measurements. Demand uses the population of the ring closest to 15 mi' +
      (popRadiusMi != null ? ` (${popRadiusMi}-mile ring, ${pop ? Math.round(pop).toLocaleString('en-US') : '—'} residents)` : '') +
      '. Walkable = within 1 straight-line mile.',
  };

  return factsOut;
}
