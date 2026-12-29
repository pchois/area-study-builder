import type { Layer, LayerFeature, SourceResult, StudyContext } from '../../types';
import { COMPONENTS } from '../components';
import { fetchJson, pad2, round } from '../util';

/**
 * Weather & climate:
 *  - NWS API (api.weather.gov): forecast office and active watches/warnings/advisories
 *  - Open-Meteo ERA5 archive: 10-year climate summary (free, no key, global)
 */
const NWS_POINTS = 'https://api.weather.gov/points';
const NWS_ALERTS = 'https://api.weather.gov/alerts/active';
const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';

function mean(arr: (number | null)[]): number | null {
  const v = arr.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  if (!v.length) return null;
  return v.reduce((a, b) => a + b, 0) / v.length;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Day-of-year (1-based, non-leap) → short date label like "Apr 6". */
function doyLabel(doy: number): string {
  const d = new Date(Date.UTC(2001, 0, 1 + Math.round(doy)));
  return `${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function dayOfYear(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  const start = Date.UTC(y, 0, 1);
  const cur = Date.UTC(y, m - 1, d);
  return Math.round((cur - start) / 86400000) + 1;
}

export async function runWeather(ctx: StudyContext): Promise<SourceResult> {
  const { location, isUS } = ctx;
  const urls = [NWS_POINTS, NWS_ALERTS, ARCHIVE_URL];
  const gaps: string[] = [];
  const layers: Layer[] = [];
  const facts: Record<string, any> = {};
  let nwsOk = false;
  let alertsOk = false;
  let climateOk = false;

  // 1) Active NWS alerts + forecast office (US only).
  if (isUS) {
    try {
      const pt = await fetchJson<any>(`${NWS_POINTS}/${location.lat.toFixed(4)},${location.lon.toFixed(4)}`, { timeoutMs: 25000 });
      const props = pt?.properties || {};
      facts.nws = {
        forecastOffice: props.forecastOffice || null,
        officeId: props.gridId || props.cwa || null,
        city: props.relativeLocation?.properties?.city || null,
        state: props.relativeLocation?.properties?.state || null,
        timeZone: props.timeZone || null,
        radarStation: props.radarStation || null,
        forecastUrl: props.forecast || null,
      };
      nwsOk = true;
    } catch (err: any) {
      gaps.push(`NWS point metadata lookup failed (${err?.message || err}).`);
    }

    try {
      const al = await fetchJson<any>(
        `${NWS_ALERTS}?point=${location.lat.toFixed(4)},${location.lon.toFixed(4)}`,
        { timeoutMs: 25000 },
      );
      const feats: any[] = Array.isArray(al?.features) ? al.features : [];
      alertsOk = true;
      facts.alerts = feats.map((f) => ({
        event: f.properties?.event || 'Alert',
        severity: f.properties?.severity || null,
        urgency: f.properties?.urgency || null,
        certainty: f.properties?.certainty || null,
        headline: f.properties?.headline || f.properties?.event || '',
        area: f.properties?.areaDesc || '',
        onset: f.properties?.onset || f.properties?.effective || null,
        ends: f.properties?.ends || f.properties?.expires || null,
        sender: f.properties?.senderName || null,
      }));

      const alertFeatures: LayerFeature[] = [];
      for (const f of feats) {
        const g = f.geometry;
        if (!g) continue;
        const geom = g.type === 'GeometryCollection' ? g.geometries?.find((x: any) => x.type === 'Polygon' || x.type === 'MultiPolygon') : g;
        if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) continue;
        alertFeatures.push({
          type: 'Feature',
          geometry: geom,
          properties: {
            kind: 'NWS alert',
            name: f.properties?.event || 'Alert',
            severity: f.properties?.severity || undefined,
            urgency: f.properties?.urgency || undefined,
            headline: f.properties?.headline || undefined,
            ends: f.properties?.ends || f.properties?.expires || undefined,
          },
        });
      }
      if (alertFeatures.length) {
        layers.push({
          id: 'nws-alerts',
          label: 'Active NWS watches / warnings / advisories',
          component: 'hazards',
          color: '#ff5a36',
          icon: 'danger',
          features: alertFeatures,
          total: alertFeatures.length,
          shown: alertFeatures.length,
          geometryKind: 'polygon',
          description: 'Active National Weather Service alert polygons covering or near the study area.',
        });
      }
    } catch (err: any) {
      gaps.push(`NWS active alerts lookup failed (${err?.message || err}).`);
    }
  } else {
    gaps.push('NWS alerts and forecast-office data are US-only; only the global climate summary was retrieved.');
  }

  // 2) Global climate summary — Open-Meteo archive, last 10 full calendar years.
  try {
    const now = new Date();
    const startYear = now.getFullYear() - 10;
    const endYear = now.getFullYear() - 1;
    const qs = new URLSearchParams({
      latitude: String(location.lat),
      longitude: String(location.lon),
      start_date: `${startYear}-01-01`,
      end_date: `${endYear}-12-31`,
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum,wind_gusts_10m_max,snowfall_sum,wind_direction_10m_dominant',
      timezone: 'auto',
      temperature_unit: 'fahrenheit',
      precipitation_unit: 'inch',
      wind_speed_unit: 'mph',
    });
    const d = await fetchJson<any>(`${ARCHIVE_URL}?${qs}`, { timeoutMs: 45000 });
    const daily = d?.daily || {};
    const dates: string[] = daily.time || [];
    const tmax: (number | null)[] = daily.temperature_2m_max || [];
    const tmin: (number | null)[] = daily.temperature_2m_min || [];
    const precip: (number | null)[] = daily.precipitation_sum || [];
    const gust: (number | null)[] = daily.wind_gusts_10m_max || [];
    const snow: (number | null)[] = daily.snowfall_sum || [];
    const windDir: (number | null)[] = daily.wind_direction_10m_dominant || [];
    const years = Math.max(1, endYear - startYear + 1);

    const avgHigh = mean(tmax);
    const avgLow = mean(tmin);
    const meanTemp = avgHigh !== null && avgLow !== null ? (avgHigh + avgLow) / 2 : null;
    const precipVals = precip.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
    const annualPrecip = precipVals.length ? precipVals.reduce((a, b) => a + b, 0) / years : null;
    const gustVals = gust.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));

    const hotDays = tmax.filter((x) => typeof x === 'number' && x >= 95).length / years;
    const freezeDays = tmin.filter((x) => typeof x === 'number' && x <= 32).length / years;
    const hardFreezeDays = tmin.filter((x) => typeof x === 'number' && x <= 10).length / years;
    const heavyPrecipDays = precipVals.filter((x) => x >= 1).length / years;
    const lowPrecipDays = precipVals.filter((x) => x >= 0.01).length / years;

    // Prevailing wind (direction the wind blows FROM, degrees clockwise from north):
    // circular mean over all days, plus winter (Dec–Feb) and summer (Jun–Aug).
    const DIRS8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const dirLabel = (deg: number) => DIRS8[Math.round(deg / 45) % 8];
    const circMean = (degs: number[]): number | null => {
      if (!degs.length) return null;
      let sx = 0;
      let sy = 0;
      for (const deg of degs) {
        const r = (deg * Math.PI) / 180;
        sx += Math.sin(r);
        sy += Math.cos(r);
      }
      const a = (Math.atan2(sx, sy) * 180) / Math.PI;
      return Math.round((a + 360) % 360);
    };
    const allWind: number[] = [];
    const winterWind: number[] = [];
    const summerWind: number[] = [];
    for (let i = 0; i < dates.length; i++) {
      const v = windDir[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const m = Number(String(dates[i]).slice(5, 7));
      allWind.push(v);
      if (m === 12 || m === 1 || m === 2) winterWind.push(v);
      if (m >= 6 && m <= 8) summerWind.push(v);
    }
    const prevDeg = circMean(allWind);
    const winterDeg = circMean(winterWind);
    const summerDeg = circMean(summerWind);
    const wind = prevDeg === null
      ? null
      : {
          prevailingFromDeg: prevDeg,
          prevailingFromLabel: dirLabel(prevDeg),
          winterFromDeg: winterDeg,
          winterFromLabel: winterDeg !== null ? dirLabel(winterDeg) : null,
          summerFromDeg: summerDeg,
          summerFromLabel: summerDeg !== null ? dirLabel(summerDeg) : null,
          daysUsed: allWind.length,
          note: 'Direction the wind blows FROM (0° = north, 90° = east), circular mean of daily dominant wind direction over the archive period.',
        };

    // Monthly normals (average daily high/low by calendar month across the period).
    const monthHighs: number[][] = Array.from({ length: 12 }, () => []);
    const monthLows: number[][] = Array.from({ length: 12 }, () => []);
    for (let i = 0; i < dates.length; i++) {
      const m = Number(String(dates[i]).slice(5, 7));
      if (!(m >= 1 && m <= 12)) continue;
      if (typeof tmax[i] === 'number' && Number.isFinite(tmax[i] as number)) monthHighs[m - 1].push(tmax[i] as number);
      if (typeof tmin[i] === 'number' && Number.isFinite(tmin[i] as number)) monthLows[m - 1].push(tmin[i] as number);
    }
    const monthlyNormals = MONTH_SHORT.map((label, i) => ({
      month: label,
      avgHighF: monthHighs[i].length ? round(mean(monthHighs[i]) as number, 1) : null,
      avgLowF: monthLows[i].length ? round(mean(monthLows[i]) as number, 1) : null,
    }));

    // All-time records within the period.
    const tmaxVals = tmax.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
    const tminVals = tmin.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
    const recordHighF = tmaxVals.length ? round(Math.max(...tmaxVals), 1) : null;
    const recordLowF = tminVals.length ? round(Math.min(...tminVals), 1) : null;

    // Annual snowfall (inches; Open-Meteo returns snowfall in the precipitation unit).
    const snowVals = snow.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
    const snowfallAnnualIn = snowVals.length ? round(snowVals.reduce((a, b) => a + b, 0) / years, 1) : null;

    // Growing season: median last spring frost (tmin ≤ 32°F before Jul 1) and
    // first fall frost (after Jul 1) across the years in the archive.
    const byYear = new Map<string, { doy: number; t: number }[]>();
    for (let i = 0; i < dates.length; i++) {
      const v = tmin[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const y = String(dates[i]).slice(0, 4);
      const arr = byYear.get(y) || [];
      arr.push({ doy: dayOfYear(dates[i]), t: v });
      byYear.set(y, arr);
    }
    const lastSpringDoys: number[] = [];
    const firstFallDoys: number[] = [];
    const growingDayCounts: number[] = [];
    byYear.forEach((arr) => {
      const spring = arr.filter((x) => x.doy <= 181 && x.t <= 32).sort((a, b) => a.doy - b.doy);
      const fall = arr.filter((x) => x.doy > 181 && x.t <= 32).sort((a, b) => a.doy - b.doy);
      const lastSpring = spring.length ? spring[spring.length - 1].doy : null;
      const firstFall = fall.length ? fall[0].doy : null;
      if (lastSpring !== null) lastSpringDoys.push(lastSpring);
      if (firstFall !== null) firstFallDoys.push(firstFall);
      if (lastSpring !== null && firstFall !== null && firstFall > lastSpring) growingDayCounts.push(firstFall - lastSpring);
    });
    const lastSpringMedian = median(lastSpringDoys);
    const firstFallMedian = median(firstFallDoys);
    const growingDaysMedian = median(growingDayCounts);
    const frost = {
      lastSpring: lastSpringMedian !== null ? { doy: Math.round(lastSpringMedian), label: doyLabel(lastSpringMedian) } : null,
      firstFall: firstFallMedian !== null ? { doy: Math.round(firstFallMedian), label: doyLabel(firstFallMedian) } : null,
      growingDays: growingDaysMedian !== null ? Math.round(growingDaysMedian) : null,
      yearsUsed: growingDayCounts.length,
      method:
        'Median last spring frost (≤32°F before Jul 1) and first fall frost (≤32°F after Jul 1) across the archive years; growing days is the median interval between them. Station-free gridded reanalysis, not a local station record.',
    };

    if (tmax.length && tmin.length) {
      climateOk = true;
      facts.climate = {
        period: `${startYear}–${endYear}`,
        years,
        avgAnnualHighF: avgHigh !== null ? round(avgHigh, 1) : null,
        avgAnnualLowF: avgLow !== null ? round(avgLow, 1) : null,
        meanTempF: meanTemp !== null ? round(meanTemp, 1) : null,
        avgAnnualPrecipIn: annualPrecip !== null ? round(annualPrecip, 1) : null,
        hotDays95PerYear: round(hotDays, 1),
        freezeDays32PerYear: round(freezeDays, 1),
        hardFreezeDays10PerYear: round(hardFreezeDays, 1),
        heavyPrecipDays1inPerYear: round(heavyPrecipDays, 1),
        precipDaysPerYear: round(lowPrecipDays, 0),
        meanAnnualMaxGustMph: gustVals.length ? round(gustVals.reduce((a, b) => a + b, 0) / gustVals.length, 1) : null,
        maxGustMph: gustVals.length ? round(Math.max(...gustVals), 1) : null,
        snowfallAnnualIn,
        recordHighF,
        recordLowF,
        monthlyNormals,
        frost,
        wind,
        source: 'Open-Meteo ERA5 archive (daily reanalysis)',
      };
    }
    if (d?.elevation !== undefined) {
      facts.climate = { ...(facts.climate || {}), modelElevationM: d.elevation };
    }
  } catch (err: any) {
    gaps.push(`Open-Meteo climate archive lookup failed (${err?.message || err}).`);
  }

  if (!climateOk && !nwsOk && !alertsOk) {
    return { status: 'error', message: 'Weather and climate services were unavailable.', gaps, urls };
  }
  if (!climateOk) gaps.push('10-year climate summary could not be computed; heat/cold scores fall back to declaration history.');

  const summary: string[] = [];
  if (facts.nws) summary.push(`NWS office ${facts.nws.officeId || '?'}`);
  if (alertsOk) summary.push(`${facts.alerts?.length ?? 0} active alert(s)`);
  if (climateOk) {
    const c = facts.climate;
    summary.push(`10-yr avg high ${c.avgAnnualHighF}°F / low ${c.avgAnnualLowF}°F, ${c.avgAnnualPrecipIn} in/yr, ${c.hotDays95PerYear} days ≥95°F, ${c.freezeDays32PerYear} days ≤32°F`);
  }

  return {
    status: climateOk && (nwsOk || !isUS) ? 'ok' : 'partial',
    message: summary.join('; ') + '.',
    layers,
    facts,
    gaps,
    urls,
    count: facts.alerts?.length,
  };
}
