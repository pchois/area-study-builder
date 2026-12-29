import type { SourceResult, StudyContext } from '../../types';
import { fetchJson, round } from '../util';
import { radonZoneFor } from '../data/radonZones';
import { lymeRiskLevel } from '../data/lymeRates';

/**
 * Environmental health: current air quality (Open-Meteo Air Quality API, free,
 * no key, global), EPA county radon zone (embedded table), and state Lyme
 * disease incidence as a tick-borne disease proxy (embedded CDC table).
 */
const AQ_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';

const RADON_LABELS: Record<1 | 2 | 3, string> = {
  1: 'Zone 1 — highest potential (average indoor radon may exceed 4 pCi/L)',
  2: 'Zone 2 — moderate potential (average indoor radon may be 2–4 pCi/L)',
  3: 'Zone 3 — low potential (average indoor radon may be below 2 pCi/L)',
};

function aqiCategory(aqi: number | null): string | null {
  if (aqi === null) return null;
  if (aqi <= 50) return 'Good';
  if (aqi <= 100) return 'Moderate';
  if (aqi <= 150) return 'Unhealthy for sensitive groups';
  if (aqi <= 200) return 'Unhealthy';
  if (aqi <= 300) return 'Very unhealthy';
  return 'Hazardous';
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export async function runEnvHealth(ctx: StudyContext): Promise<SourceResult> {
  const { location, isUS } = ctx;
  const urls = [AQ_URL];
  const gaps: string[] = [];

  // 1) Current air quality (global).
  let air: any = null;
  try {
    const params = new URLSearchParams({
      latitude: String(location.lat),
      longitude: String(location.lon),
      current: 'us_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,sulphur_dioxide,carbon_monoxide',
      timezone: 'auto',
    });
    const data = await fetchJson<any>(`${AQ_URL}?${params}`, { timeoutMs: 30000 });
    const cur = data?.current;
    if (cur) {
      const aqi = num(cur.us_aqi);
      air = {
        usAqi: aqi,
        category: aqiCategory(aqi),
        pm25: num(cur.pm2_5),
        pm10: num(cur.pm10),
        ozone: num(cur.ozone),
        no2: num(cur.nitrogen_dioxide),
        so2: num(cur.sulphur_dioxide),
        co: num(cur.carbon_monoxide),
        observedAt: cur.time || null,
      };
    }
  } catch (err: any) {
    gaps.push(`Current air quality (Open-Meteo): ${err?.message || err}`);
  }

  // 2) EPA radon zone (US only, county-level embedded table).
  let radon: any = null;
  if (isUS) {
    const zone = radonZoneFor(location.stateCode, location.county);
    if (zone) {
      radon = { zone, label: RADON_LABELS[zone], county: location.county || null };
    } else {
      gaps.push(
        `Radon zone: county "${location.county || 'unknown'}" was not matched in the EPA radon zone table — check the EPA Map of Radon Zones for this county.`,
      );
    }
  } else {
    gaps.push('Radon zone: EPA county table covers the United States only.');
  }

  // 3) Lyme disease incidence (state-level proxy for tick-borne disease, US only).
  let lyme: any = null;
  if (isUS) {
    const r = lymeRiskLevel(location.stateCode);
    if (r.level !== 'Unknown') {
      lyme = { state: location.stateCode || null, ratePer100k: r.rate, level: r.level, year: 2023 };
    } else {
      gaps.push('Tick-borne disease proxy: state not found in the CDC Lyme incidence table.');
    }
  }

  const available = Boolean(air || radon || lyme);
  if (!available) {
    return {
      status: 'error',
      message: 'Air quality, radon and tick-borne data were all unavailable.',
      gaps,
      urls,
    };
  }

  const facts = {
    environment: {
      available: true,
      air,
      radon,
      lyme,
      source: 'Open-Meteo Air Quality API; US EPA Map of Radon Zones; CDC Lyme disease incidence 2023',
    },
  };

  const parts: string[] = [];
  if (air?.usAqi != null) parts.push(`AQI ${air.usAqi} (${air.category})`);
  if (radon) parts.push(`radon Zone ${radon.zone}`);
  if (lyme) parts.push(`Lyme ${round(lyme.ratePer100k, 1)}/100k (${lyme.level})`);

  return {
    status: gaps.length && parts.length < 2 ? 'partial' : gaps.length ? 'partial' : 'ok',
    message: parts.join(' · ') || 'Environmental health data retrieved.',
    facts,
    gaps,
    urls,
    count: 1,
  };
}
