import type { SourceResult, StudyContext } from '../../types';
import { fetchJson } from '../util';

/**
 * FEMA disaster declaration history for the county (OpenFEMA API, free, no key).
 * OpenFEMA filter: state + county FIPS + declarations since 2005.
 */
const OPENFEMA_URL = 'https://www.fema.gov/api/open/v2/DisasterDeclarationsSummaries';
const SINCE_YEAR = 2005;
const SINCE_ISO = `${SINCE_YEAR}-01-01T00:00:00.000Z`;

const STORM_RE = /severe storm|thunderstorm|hail|wind/i;
const WINTER_RE = /winter|snow|ice|freez|blizzard/i;
const FLOOD_RE = /flood/i;
const HURRICANE_RE = /hurricane|typhoon|tropical|coastal storm/i;

export async function runFema(ctx: StudyContext): Promise<SourceResult> {
  const { location, isUS } = ctx;
  const urls = [OPENFEMA_URL];
  if (!isUS) {
    return {
      status: 'skipped',
      message: 'FEMA disaster declarations cover the United States only.',
      gaps: ['Disaster declaration history: not available for this location (OpenFEMA is US-only). Use the national disaster agency records.'],
      urls,
    };
  }
  if (!location.countyFips || !location.stateCode) {
    return {
      status: 'skipped',
      message: 'County FIPS code could not be determined, so FEMA history was skipped.',
      gaps: ['Disaster declaration history skipped: county FIPS lookup failed.'],
      urls,
    };
  }

  const county3 = location.countyFips.slice(2);
  const stateCode = location.stateCode;
  const baseFilter = `state eq '${stateCode}' and declarationDate ge '${SINCE_ISO}'`;
  const gaps: string[] = [];
  const allRows: any[] = [];
  let notes: string[] = [];

  const runQuery = async (filter: string, top = 2000) => {
    const qs = new URLSearchParams({
      $top: String(top),
      $filter: filter,
      $orderby: 'declarationDate desc',
      $select:
        'disasterNumber,declarationTitle,declarationType,incidentType,designatedArea,fipsCountyCode,state,declarationDate,incidentBeginDate,incidentEndDate,ihProgramDeclared,iaProgramDeclared,paProgramDeclared,region',
    });
    const d = await fetchJson<any>(`${OPENFEMA_URL}?${qs}`, { timeoutMs: 45000 });
    return Array.isArray(d?.DisasterDeclarationsSummaries) ? d.DisasterDeclarationsSummaries : [];
  };

  try {
    const byFips = await runQuery(`${baseFilter} and fipsCountyCode eq '${county3}'`);
    allRows.push(...byFips);
    notes.push(`county FIPS ${location.countyFips}`);
  } catch (err: any) {
    gaps.push(`FEMA OpenFEMA lookup failed (${err?.message || err}).`);
    return { status: 'error', message: 'FEMA disaster history was unavailable.', gaps, urls };
  }

  // Fallback: match by designatedArea text when FIPS matching yields nothing or in addition for county-name rows.
  if (!allRows.length && location.county) {
    try {
      const rows = await runQuery(baseFilter);
      const needle = location.county.toLowerCase().replace(/\s+(county|parish|borough)$/i, '').trim();
      const matched = rows.filter((r: any) => String(r.designatedArea || '').toLowerCase().includes(needle));
      allRows.push(...matched);
      notes.push('matched by county name in designatedArea');
    } catch (err: any) {
      gaps.push(`FEMA county-name fallback query failed (${err?.message || err}).`);
    }
  }

  // Dedupe by disasterNumber + designatedArea.
  const seen = new Set<string>();
  const deduped = allRows.filter((r) => {
    const k = `${r.disasterNumber}|${r.designatedArea}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // FEMA often issues both an Emergency Declaration and a Major Disaster
  // Declaration for the same incident. Collapse those records into one
  // "declared event" so scores count events, not paperwork.
  const eventMap = new Map<string, any>();
  for (const r of deduped) {
    const k = `${r.incidentType || 'Other'}|${String(r.incidentBeginDate || '').slice(0, 10)}|${String(r.declarationTitle || '').trim().toLowerCase()}`;
    if (!eventMap.has(k)) eventMap.set(k, r);
  }
  const events = Array.from(eventMap.values());

  const byType: Record<string, number> = {};
  for (const r of events) {
    const t = r.incidentType || 'Other';
    byType[t] = (byType[t] || 0) + 1;
  }
  const countMatching = (re: RegExp) => Object.entries(byType).reduce((sum, [t, n]) => (re.test(t) ? sum + n : sum), 0);

  const sortedTypes = Object.entries(byType).sort((a, b) => b[1] - a[1]);
  const recent = events.slice(0, 8).map((r) => ({
    disasterNumber: r.disasterNumber,
    title: r.declarationTitle,
    type: r.incidentType,
    area: r.designatedArea,
    declared: r.declarationDate ? String(r.declarationDate).slice(0, 10) : null,
    began: r.incidentBeginDate ? String(r.incidentBeginDate).slice(0, 10) : null,
    ended: r.incidentEndDate ? String(r.incidentEndDate).slice(0, 10) : null,
    individualAssistance: !!r.iaProgramDeclared,
    publicAssistance: !!r.paProgramDeclared,
    region: r.region,
  }));

  const facts = {
    fema: {
      available: true,
      county: location.county || null,
      stateCode,
      countyFips: location.countyFips,
      sinceYear: SINCE_YEAR,
      totalEvents: events.length,
      totalRecords: deduped.length,
      byType,
      topTypes: sortedTypes.slice(0, 6).map(([t, n]) => ({ type: t, count: n })),
      counts: {
        flood: countMatching(FLOOD_RE),
        severeStorm: countMatching(STORM_RE),
        winter: countMatching(WINTER_RE),
        hurricane: countMatching(HURRICANE_RE),
        fire: byType['Fire'] || 0,
        tornado: byType['Tornado'] || 0,
        earthquake: byType['Earthquake'] || 0,
      },
      recent,
      matchNotes: notes,
      method: 'Counts are unique declared events (incident type + start date + title), collapsing duplicate emergency/major-disaster records.',
    },
  };

  const top = sortedTypes.slice(0, 3).map(([t, n]) => `${t} (${n})`).join(', ');
  return {
    status: 'ok',
    message: `${events.length} declared event(s) (${deduped.length} FEMA record${deduped.length === 1 ? '' : 's'}) for ${location.county || 'this county'} since ${SINCE_YEAR}${top ? ` — top: ${top}` : ''}.`,
    facts,
    gaps,
    urls,
    count: events.length,
  };
}
