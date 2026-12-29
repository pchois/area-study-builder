import type { SourceResult, StudyContext } from '../../types';
import { fetchJson, round } from '../util';

/**
 * NASA POWER — solar irradiance climatology and temperature extremes.
 * Free, no key. Global coverage.
 *
 * Note: with community=AG the shortwave parameters come back in MJ/m²/day and
 * the month keys are JAN…DEC (plus ANN for the annual mean). Convert MJ → kWh
 * by dividing by 3.6 so the reported value is true peak-sun-hours.
 */
const POWER_URL = 'https://power.larc.nasa.gov/api/temporal/climatology/point';

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** USDA hardiness zone from average annual extreme minimum °F (5°F half-zones from −60°F). */
function hardinessZone(minF: number): string {
  if (minF < -60) return '0a';
  const idx = Math.floor((minF + 60) / 5); // 0 = 1a, 1 = 1b, 2 = 2a, …
  const zoneNum = Math.floor(idx / 2) + 1;
  return `${zoneNum}${idx % 2 === 0 ? 'a' : 'b'}`;
}

function cToF(c: number): number {
  return c * 9 / 5 + 32;
}

/** Approximate daylight hours for a latitude (°) and day-of-year. */
function dayLengthHours(latDeg: number, doy: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const decl = rad(23.44) * Math.sin(rad((360 / 365) * (284 + doy)));
  const lat = rad(latDeg);
  let cosH = -Math.tan(lat) * Math.tan(decl);
  cosH = Math.max(-1, Math.min(1, cosH));
  const hourAngle = Math.acos(cosH); // radians
  return (24 / Math.PI) * hourAngle;
}

function pick(obj: Record<string, any>, keys: string[]): number | null {
  if (!obj) return null;
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > -900) return v;
  }
  return null;
}

export async function runSolar(ctx: StudyContext): Promise<SourceResult> {
  const { location } = ctx;
  const urls = [POWER_URL];

  try {
    const params = new URLSearchParams({
      parameters: 'ALLSKY_SFC_SW_DWN,CLRSKY_SFC_SW_DWN,T2M_MIN',
      community: 'AG',
      longitude: String(round(location.lon, 4)),
      latitude: String(round(location.lat, 4)),
      format: 'JSON',
    });

    const data = await fetchJson<any>(`${POWER_URL}?${params}`, { timeoutMs: 30000 });

    const props = data?.properties?.parameter || data?.parameters || {};
    const allsky = props.ALLSKY_SFC_SW_DWN || {};
    const clrsky = props.CLRSKY_SFC_SW_DWN || {};
    const t2mMin = props.T2M_MIN || {};

    // NASA reports the units it used; AG-community shortwave is MJ/m²/day.
    const units: string = String(data?.parameters?.ALLSKY_SFC_SW_DWN?.units || data?.header?.units || '');
    const isMJ = /MJ/i.test(units);
    const toKwh = (v: number | null): number | null =>
      v === null ? null : round(isMJ ? v / 3.6 : v, 2);

    const monthKeys = (m: number): string[] => [MONTH_NAMES[m - 1].toUpperCase(), String(m).padStart(2, '0'), String(m)];

    const annualIrradiance = toKwh(pick(allsky, ['ANN', 'ANN_AVG', '13']));
    const annualClearSky = toKwh(pick(clrsky, ['ANN', 'ANN_AVG', '13']));

    if (annualIrradiance === null && annualClearSky === null) {
      return {
        status: 'partial',
        message: 'NASA POWER returned data but no annual irradiance.',
        gaps: ['Solar irradiance data was incomplete.'],
        urls,
      };
    }

    // Monthly irradiance (keys are JAN…DEC in the climatology response).
    const monthly: { month: string; allsky: number | null; clearsky: number | null }[] = [];
    for (let m = 1; m <= 12; m++) {
      const keys = monthKeys(m);
      monthly.push({
        month: MONTH_NAMES[m - 1],
        allsky: toKwh(pick(allsky, keys)),
        clearsky: toKwh(pick(clrsky, keys)),
      });
    }

    // Peak sun hours = annual average irradiance in kWh/m²/day.
    const peakSunHours = annualIrradiance !== null ? round(annualIrradiance, 1) : null;

    // Optimal tilt ≈ latitude angle. Winter tilt adds 15° (common rule of thumb).
    const optimalTiltDeg = round(Math.abs(location.lat), 0);
    const winterTiltDeg = round(Math.min(90, Math.abs(location.lat) + 15), 0);

    // Seasonal daylight (calculated from latitude) and December panel yield.
    const daylight = [
      { label: 'Winter solstice (~Dec 21)', doy: 355 },
      { label: 'Spring equinox (~Mar 20)', doy: 79 },
      { label: 'Summer solstice (~Jun 21)', doy: 172 },
      { label: 'Fall equinox (~Sep 22)', doy: 265 },
    ].map((x) => {
      const h = dayLengthHours(location.lat, x.doy);
      return { label: x.label, hours: round(h, 1), text: `${Math.floor(h)}h ${Math.round((h % 1) * 60)}m` };
    });
    const decemberPeakSunHours = monthly[11]?.allsky ?? null;
    const panel400DecWh = decemberPeakSunHours !== null ? Math.round(400 * decemberPeakSunHours * 0.8) : null;

    // Hardiness zone from the coldest monthly minimum temperature (°C).
    const monthlyMinC: number[] = [];
    for (let m = 1; m <= 12; m++) {
      const v = pick(t2mMin, monthKeys(m));
      if (v !== null) monthlyMinC.push(v);
    }
    const annualMinC = monthlyMinC.length ? Math.min(...monthlyMinC) : null;
    const annualMinF = annualMinC !== null ? round(cToF(annualMinC), 1) : null;
    const zone = annualMinF !== null ? hardinessZone(annualMinF) : null;

    const facts = {
      solar: {
        available: true,
        annualIrradiance,
        annualClearSky,
        peakSunHours,
        optimalTiltDeg,
        winterTiltDeg,
        decemberPeakSunHours,
        panel400DecWh,
        daylight,
        monthly,
        annualMinTempF: annualMinF,
        hardinessZone: zone,
        unit: 'kWh/m²/day',
        originalUnits: units || null,
        source: 'NASA POWER climatology (2001–2025)',
      },
    };

    return {
      status: 'ok',
      message: `Annual avg solar ${annualIrradiance !== null ? `${annualIrradiance} kWh/m²/day` : '—'}, peak sun hours ${peakSunHours ?? '—'} h, optimal tilt ~${optimalTiltDeg}°${zone ? `, est. USDA zone ${zone}` : ''}.`,
      facts,
      urls,
      count: monthly.length,
    };
  } catch (err: any) {
    const msg = `NASA POWER lookup failed (${err?.message || err}).`;
    return { status: 'error', message: msg, gaps: [msg], urls };
  }
}
