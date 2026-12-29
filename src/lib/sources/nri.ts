import type { SourceResult, StudyContext } from '../../types';
import { fetchJson } from '../util';

/**
 * FEMA National Risk Index (NRI) — county-level natural-hazard risk ratings.
 * Served as an ArcGIS Online feature layer (free, no key, CORS-enabled).
 * US-only.
 */
const NRI_URL =
  'https://services.arcgis.com/XG15cJAlne2vxtgt/arcgis/rest/services/National_Risk_Index_Counties/FeatureServer/0/query';

/** Human-readable labels for the per-hazard rating columns. */
const HAZARD_COLS: [string, string][] = [
  ['AVLN_RISKR', 'Avalanche'],
  ['CFLD_RISKR', 'Coastal flooding'],
  ['CWAV_RISKR', 'Cold wave'],
  ['DRGT_RISKR', 'Drought'],
  ['ERQK_RISKR', 'Earthquake'],
  ['HAIL_RISKR', 'Hail'],
  ['HWAV_RISKR', 'Heat wave'],
  ['HRCN_RISKR', 'Hurricane'],
  ['ISTM_RISKR', 'Ice storm'],
  ['IFLD_RISKR', 'Riverine flooding'],
  ['LNDS_RISKR', 'Landslide'],
  ['LTNG_RISKR', 'Lightning'],
  ['SWND_RISKR', 'Strong wind'],
  ['TRND_RISKR', 'Tornado'],
  ['TSUN_RISKR', 'Tsunami'],
  ['VLCN_RISKR', 'Volcanic activity'],
  ['WFIR_RISKR', 'Wildfire'],
  ['WNTW_RISKR', 'Winter weather'],
];

const OUT_FIELDS = ['STCOFIPS', 'RISK_RATNG', 'RISK_SCORE', ...HAZARD_COLS.map(([col]) => col)].join(',');

export async function runNri(ctx: StudyContext): Promise<SourceResult> {
  const { location, isUS } = ctx;
  const urls = [NRI_URL];

  if (!isUS) {
    return {
      status: 'skipped',
      message: 'FEMA NRI covers the United States only.',
      gaps: ['NRI risk index: not available (US-only).'],
      urls,
    };
  }

  if (!location.countyFips) {
    return {
      status: 'skipped',
      message: 'County FIPS code could not be determined — NRI lookup skipped.',
      gaps: ['NRI risk index skipped: county FIPS unknown.'],
      urls,
    };
  }

  try {
    const fips5 = location.countyFips.padStart(5, '0');
    const params = new URLSearchParams({
      where: `STCOFIPS='${fips5}'`,
      outFields: OUT_FIELDS,
      returnGeometry: 'false',
      f: 'json',
    });

    const data = await fetchJson<any>(`${NRI_URL}?${params}`, { timeoutMs: 40000 });
    if (data?.error) throw new Error(data.error.message || 'NRI service error');

    const features: any[] = data?.features || [];
    if (!features.length) {
      return {
        status: 'partial',
        message: `No NRI record found for county FIPS ${fips5}.`,
        gaps: [`NRI: no data returned for FIPS ${fips5}.`],
        urls,
      };
    }

    const attr = features[0].attributes || {};
    const overall = {
      rating: attr.RISK_RATNG ?? null,
      score: typeof attr.RISK_SCORE === 'number' ? Math.round(attr.RISK_SCORE * 10) / 10 : null,
    };

    const hazards: Record<string, string | null> = {};
    for (const [col, label] of HAZARD_COLS) {
      hazards[label] = attr[col] ?? null;
    }

    const facts = {
      nri: {
        available: true,
        countyFips: fips5,
        overall,
        hazards,
        source: 'FEMA National Risk Index (county feature service)',
      },
    };

    const rated = Object.entries(hazards)
      .filter(([, v]) => v && v !== 'Not Applicable' && v !== 'Insufficient Data')
      .sort();
    const highRisk = rated.filter(([, v]) => v === 'Very High' || v === 'Relatively High');
    const summary = highRisk.length
      ? `Elevated: ${highRisk.map(([h, r]) => `${h} (${r})`).join(', ')}`
      : `${rated.length} hazard(s) rated; none above Relatively Moderate`;

    return {
      status: 'ok',
      message: `NRI overall: ${overall.rating ?? '—'} (score ${overall.score ?? '—'}). ${summary}.`,
      facts,
      urls,
      count: rated.length,
    };
  } catch (err: any) {
    const msg = `NRI lookup failed (${err?.message || err}).`;
    return { status: 'error', message: msg, gaps: [msg], urls };
  }
}
