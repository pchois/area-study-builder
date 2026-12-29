import { useState, type ReactNode } from 'react';
import type { Study } from '../types';
import { csvCell, downloadBlob, fmtMi, fmtNum, slugify } from '../lib/util';

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
    </div>
  );
}

const FACILITY_LABELS: [string, string][] = [
  ['hospital', 'Hospital'],
  ['fire', 'Fire station'],
  ['police', 'Police station'],
  ['clinic', 'Clinic / doctor'],
  ['pharmacy', 'Pharmacy'],
  ['supermarket', 'Supermarket'],
  ['fuel', 'Fuel station'],
  ['hardware', 'Hardware / DIY'],
  ['farm', 'Farms & food production'],
  ['water', 'Water works'],
  ['wastewater', 'Wastewater plant'],
];

function Unavailable({ what }: { what: string }) {
  return <div className="hint">{what} not available for this location.</div>;
}

/** CSV export of the amateur-repeater list (nearest first). */
function repeaterCsv(repeaters: any[]): string {
  const header = ['Callsign', 'Frequency (MHz)', 'Offset (MHz)', 'Band', 'Mode', 'Tone', 'Use', 'Distance (mi)', 'Bearing', 'City', 'Latitude', 'Longitude'];
  const rows = repeaters.map((r) =>
    [
      r.callsign,
      r.frequencyMhz ?? '',
      r.offsetKhz != null ? Number(r.offsetKhz) / 1000 : '',
      r.band ?? '',
      r.mode ?? '',
      r.tone ?? '',
      r.operational === true ? 'OPEN' : r.operational === false ? 'CLOSED' : '',
      r.distanceMi ?? '',
      r.bearing ?? '',
      r.city ?? '',
      r.lat ?? '',
      r.lon ?? '',
    ]
      .map(csvCell)
      .join(','),
  );
  return [header.join(','), ...rows].join('\n');
}

const REPEATERS_PER_PAGE = 10;

/** Short date label from an ISO timestamp ("2026-02-22T00:00:00.000Z" → "2026-02-22"). */
function fmtUpdated(v: unknown): string {
  if (!v) return '—';
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
}

/** Transmit offset from kHz → "+5 MHz" / "−0.6 MHz" / "0 (simplex)". */
function fmtOffset(khz: unknown): string {
  const n = typeof khz === 'number' ? khz : Number(khz);
  if (khz === null || khz === undefined || !Number.isFinite(n)) return '—';
  const mhz = n / 1000;
  if (mhz === 0) return '0 (simplex)';
  const abs = Math.abs(mhz);
  const s = abs % 1 === 0 ? abs.toFixed(0) : String(Math.round(abs * 1000) / 1000);
  return `${mhz > 0 ? '+' : '−'}${s} MHz`;
}

/** CSV export of the GMRS repeater snapshot (nearest first). */
function gmrsCsv(repeaters: any[]): string {
  const header = ['Name', 'Town', 'State', 'Type', 'Status', 'ORI', 'Travel tone', 'Distance (mi)', 'Bearing', 'Coverage radius (mi)', 'HAAT (ft)', 'Latitude', 'Longitude', 'Last modified', 'myGMRS ID'];
  const rows = repeaters.map((r) =>
    [
      r.name,
      r.location ?? '',
      r.state ?? '',
      r.type ?? '',
      r.status ?? '',
      r.ori ?? '',
      r.travel ?? '',
      r.distanceMi ?? '',
      r.bearing ?? '',
      r.radiusMi ?? '',
      r.haatFt ?? '',
      r.lat ?? '',
      r.lon ?? '',
      r.modified ?? '',
      r.id ?? '',
    ]
      .map(csvCell)
      .join(','),
  );
  return [header.join(','), ...rows].join('\n');
}

export default function FactsGrid({ study }: { study: Study }) {
  const [repeaterPage, setRepeaterPage] = useState(0);
  const [gmrsPage, setGmrsPage] = useState(0);
  const f = study.facts || {};
  const t = f.terrain;
  const fl = f.flood;
  const sd = f.seismic?.design;
  const sh = f.seismic?.history;
  const c = f.climate;
  const pop = f.population;
  const fe = f.fema?.available ? f.fema : null;
  const osm = f.osm;
  const alerts: any[] = Array.isArray(f.alerts) ? f.alerts : [];
  const fires: any[] = f.fires?.fires || [];
  const nws = f.nws;

  const populationStats = pop?.rings?.find((r: any) => r.radiusMi === study.outerMi) || null;

  return (
    <div className="facts-grid">
      {/* Preparedness / resilience score (derived) */}
      {(() => {
        const r = f.resilience;
        if (!r) return null;
        return (
          <div className="card fact-card wide">
            <h2>Preparedness score (derived)</h2>
            {r.available ? (
              <>
                <div className="stats-row">
                  <Stat label="Overall resilience" value={`${r.overall}/100`} />
                  <Stat label="Rating" value={r.band} />
                </div>
                <div className="table-scroll">
                  <table className="mini-table">
                    <thead>
                      <tr>
                        <th>Dimension</th>
                        <th>Weight</th>
                        <th>Score</th>
                        <th>Factors (0–100)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.dimensions.map((d: any) => (
                        <tr key={d.id}>
                          <td>{d.label}</td>
                          <td>{Math.round(d.weight * 100)}%</td>
                          <td>{d.score ?? '—'}</td>
                          <td>{d.factors?.length ? d.factors.map((x: any) => `${x.label}: ${x.value} (${x.points})`).join('; ') : 'no data'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="hint">{r.method}</div>
              </>
            ) : (
              <Unavailable what="Preparedness score (insufficient data)" />
            )}
          </div>
        );
      })()}

      {/* Threat verdict (derived from FEMA NRI) */}
      {(() => {
        const v = f.verdict;
        if (!v) return null;
        return (
          <div className="card fact-card wide">
            <h2>Threat level &amp; priority actions</h2>
            {v.available ? (
              <>
                <div className="stats-row">
                  <Stat label="Threat level" value={`${v.score}/100 (${v.band})`} />
                  <Stat label="FEMA NRI overall" value={v.nriOverall || '—'} />
                  <Stat
                    label="Primary concern"
                    value={v.primaryConcerns?.[0] ? `${v.primaryConcerns[0].hazard} — ${v.primaryConcerns[0].rating}` : '—'}
                  />
                </div>
                <div className="hint" style={{ marginBottom: 6 }}>
                  {v.summary}
                </div>
                {v.prepareFirst?.length > 0 && (
                  <div className="subblock">
                    <b>Prepare for these first</b>
                    <ul className="recent-list">
                      {v.prepareFirst.map((a: any, i: number) => (
                        <li key={i}>
                          <b>{a.hazard}:</b> {a.action}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="table-scroll">
                  <table className="mini-table">
                    <thead>
                      <tr>
                        <th>Highest-rated hazards (FEMA NRI)</th>
                        <th>Rating</th>
                      </tr>
                    </thead>
                    <tbody>
                      {v.primaryConcerns.map((h: any, i: number) => (
                        <tr key={i}>
                          <td>{h.hazard}</td>
                          <td>{h.rating}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="hint">{v.method}</div>
              </>
            ) : (
              <Unavailable what="Threat verdict" />
            )}
          </div>
        );
      })()}


      {/* Analyst assessment (derived) */}
      {(() => {
        const a = f.analyst;
        if (!a) return null;
        return (
          <div className="card fact-card wide">
            <h2>Analyst assessment (derived)</h2>
            <div className="stats-row">
              <Stat label="Recommendation" value={a.recommendation} />
              <Stat label="Planning score" value={a.score != null ? `${a.score}/100` : '—'} />
              <Stat label="Stockpile depth" value={a.stockpile?.grade || '—'} />
            </div>
            <div className="hint" style={{ marginBottom: 6 }}>{a.recommendationNote}</div>
            {a.percentile && (
              <div className="subblock">
                <b>Regional standing</b>
                <div className="hint">{a.percentile}</div>
              </div>
            )}
            <div className="subblock">
              <b>Strongest reason</b>
              <div className="hint">{a.strongestReason}</div>
              <b>Largest planning weakness</b>
              <div className="hint">{a.largestWeakness}</div>
            </div>
            <div className="subblock">
              <b>First three actions</b>
              <ul className="recent-list">
                {a.firstActions.map((x: any, i: number) => (
                  <li key={i}>
                    <b>{i + 1}.</b> {x.action} <span className="hint">({x.reason})</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="table-scroll">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Scenario fit</th>
                    <th>Fit</th>
                    <th>Score</th>
                  </tr>
                </thead>
                <tbody>
                  {a.bestFor.map((b: any) => (
                    <tr key={b.name}>
                      <td>{b.name}</td>
                      <td>{b.fit}</td>
                      <td>{b.score ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="subblock">
              <b>Scout archetype fit</b>
              <ul className="recent-list">
                {a.archetypes.map((x: any) => (
                  <li key={x.name}>
                    <b>{x.fit ? 'Fits' : 'Does not fit'} — {x.name}:</b> {x.note}
                  </li>
                ))}
              </ul>
            </div>
            <div className="subblock">
              <b>System character</b>
              <div className="table-scroll">
                <table className="mini-table">
                  <thead>
                    <tr>
                      <th>System</th>
                      <th>Rating</th>
                      <th>Basis</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.characters.map((cr: any) => (
                      <tr key={cr.key}>
                        <td>{cr.label}</td>
                        <td>{cr.rating}</td>
                        <td>{cr.note}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="subblock">
              <b>Cascading failure risk</b>
              <div className="hint">{a.cascade}</div>
            </div>
            <div className="hint">{a.method}</div>
          </div>
        );
      })()}

      {/* Terrain */}
      <div className="card fact-card">
        <h2>Terrain &amp; location</h2>
        {t ? (
          <>
            <div className="stats-row">
              <Stat label="Center elevation" value={`${fmtNum(t.centerElevationFt)} ft`} />
              <Stat label="Sampled relief" value={`${fmtNum(t.reliefFt)} ft`} />
              <Stat label="Range" value={`${fmtNum(t.minFt)}–${fmtNum(t.maxFt)} ft`} />
            </div>
            <div className="hint">
              Sampled at the center and 8 compass points on the mid and outer rings (USGS 3DEP). Relief is a sample, not a full DEM analysis.
            </div>
          </>
        ) : (
          <Unavailable what="Elevation" />
        )}
        <div className="kv-list">
          <div><span>Coordinates</span><b>{study.location.lat.toFixed(5)}, {study.location.lon.toFixed(5)}</b></div>
          <div><span>County / state</span><b>{[study.location.county, study.location.stateCode].filter(Boolean).join(', ') || '—'}</b></div>
          <div><span>County FIPS</span><b>{study.location.countyFips || '—'}</b></div>
          <div><span>Country</span><b>{study.location.country || '—'}</b></div>
          <div><span>Geocode</span><b>{study.location.resolvedBy}</b></div>
          {study.location.approximate && (
            <div><span>Location quality</span><b>Approximate — {study.location.geocodeNote || 'exact address not matched'}</b></div>
          )}
          {study.location.matchedAddress && (
            <div><span>Census match</span><b>{study.location.matchedAddress}</b></div>
          )}
        </div>
      </div>

      {/* Flood */}
      <div className="card fact-card">
        <h2>Flood hazard (FEMA)</h2>
        {fl && (fl.zonesAtAddress?.length || fl.sfhaSharePct !== null || fl.sfhaPolygonsFound > 0) ? (
          <>
            <div className="stats-row">
              <Stat label="Zone at address" value={fl.zoneLabel || 'Not mapped'} />
              <Stat label="SFHA at address" value={fl.sfhaAtAddress ? 'Yes' : 'No'} />
              <Stat
                label={`SFHA share · ${fl.sfhaShareRadiusMi ?? ''} mi`}
                value={fl.sfhaSharePct !== null && fl.sfhaSharePct !== undefined ? `${fl.sfhaSharePct}%` : '—'}
              />
            </div>
            <div className="kv-list">
              <div><span>Base flood elevation</span><b>{fl.baseFloodElevationFt ? `${fmtNum(fl.baseFloodElevationFt)} ft` : '—'}</b></div>
              <div><span>SFHA polygons queried</span><b>{fmtNum(fl.sfhaPolygonsFound)} (within {fl.layerRadiusMi} mi)</b></div>
            </div>
            <div className="hint">FEMA NFHL via Esri. Unmapped areas and pluvial ponding are not represented.</div>
          </>
        ) : (
          <Unavailable what="FEMA flood data" />
        )}
      </div>

      {/* Seismic */}
      <div className="card fact-card">
        <h2>Seismic hazard (USGS)</h2>
        {sd || sh ? (
          <>
            {sd ? (
              <div className="stats-row">
                <Stat label="PGA_M" value={`${sd.pgam ?? '—'} g`} />
                <Stat label="S_S" value={`${sd.ss ?? '—'} g`} />
                <Stat label="S_1" value={`${sd.s1 ?? '—'} g`} />
                <Stat label="Seismic design cat." value={sd.sdc ?? '—'} />
              </div>
            ) : (
              <div className="hint">USGS design maps are US-only; using catalog history only.</div>
            )}
            {sh ? (
              <div className="kv-list">
                <div><span>M≥3 quakes, last 50 yrs</span><b>{fmtNum(sh.count)} within {sh.radiusMi} mi</b></div>
                <div><span>Largest recorded</span><b>{sh.maxMagnitude ? `M${sh.maxMagnitude}` : '—'}</b></div>
                <div><span>Most recent</span><b>{sh.recent?.[0] ? `M${sh.recent[0].mag} — ${sh.recent[0].place}` : '—'}</b></div>
              </div>
            ) : (
              <div className="hint">Earthquake catalog unavailable.</div>
            )}
            <div className="hint">ASCE 7-22, Risk Category III, Site Class D (assumed).</div>
          </>
        ) : (
          <Unavailable what="USGS seismic data" />
        )}
      </div>

      {/* Climate */}
      <div className="card fact-card">
        <h2>Climate summary ({c?.period || '10-year'}, Open-Meteo)</h2>
        {c ? (
          <>
            <div className="stats-row">
              <Stat label="Avg annual high" value={`${c.avgAnnualHighF ?? '—'}°F`} />
              <Stat label="Avg annual low" value={`${c.avgAnnualLowF ?? '—'}°F`} />
              <Stat label="Avg annual precip" value={`${c.avgAnnualPrecipIn ?? '—'} in`} />
              <Stat label="Mean max wind gust" value={`${c.meanAnnualMaxGustMph ?? '—'} mph`} />
            </div>
            <div className="kv-list">
              <div><span>Days ≥95°F</span><b>{c.hotDays95PerYear} / yr</b></div>
              <div><span>Days ≤32°F / ≤10°F</span><b>{c.freezeDays32PerYear} / {c.hardFreezeDays10PerYear} per yr</b></div>
              <div><span>Days with ≥1 in precip</span><b>{c.heavyPrecipDays1inPerYear} / yr</b></div>
              <div><span>Max gust in period</span><b>{c.maxGustMph ?? '—'} mph</b></div>
              {c.snowfallAnnualIn != null && (
                <div><span>Avg annual snowfall</span><b>{c.snowfallAnnualIn} in</b></div>
              )}
              {c.recordHighF != null && (
                <div><span>Record high / low (period)</span><b>{c.recordHighF}°F / {c.recordLowF ?? '—'}°F</b></div>
              )}
            </div>
            {c.frost && (
              <div className="subblock" style={{ marginTop: 8 }}>
                <b>Growing season</b>
                <div className="stats-row">
                  <Stat label="Last spring frost (median)" value={c.frost.lastSpring?.label || '—'} />
                  <Stat label="First fall frost (median)" value={c.frost.firstFall?.label || '—'} />
                  <Stat label="Growing days" value={c.frost.growingDays != null ? `${c.frost.growingDays} days` : '—'} />
                </div>
              </div>
            )}
            {c.monthlyNormals?.length > 0 && (
              <div className="table-scroll" style={{ marginTop: 8 }}>
                <table className="mini-table">
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th>Avg low (°F)</th>
                      <th>Avg high (°F)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.monthlyNormals.map((m: any) => (
                      <tr key={m.month}>
                        <td>{m.month}</td>
                        <td>{m.avgLowF ?? '—'}</td>
                        <td>{m.avgHighF ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {nws && (
              <div className="hint">
                NWS office: {nws.officeId || '—'}{nws.city ? ` (${nws.city}, ${nws.state})` : ''}
              </div>
            )}
          </>
        ) : (
          <Unavailable what="Climate summary" />
        )}
      </div>

      {/* Population */}
      <div className="card fact-card wide">
        <h2>Population &amp; housing (US Census / ACS)</h2>
        {pop?.rings?.length ? (
          <>
            <div className="hint" style={{ marginBottom: 8 }}>
              {pop.acsRelease ? `${pop.acsRelease}. ` : ''}
              Approx. {fmtNum(pop.totalPopOuterRing)} residents inside the {study.outerMi}-mile outer ring (tract-centroid inclusion; approximate).
            </div>
            <div className="table-scroll">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Ring</th>
                    <th>Population</th>
                    <th>Density / sq mi</th>
                    <th>Median HH income</th>
                    <th>Median age</th>
                    <th>Owner-occupied</th>
                    <th>Public transit commute</th>
                  </tr>
                </thead>
                <tbody>
                  {pop.rings.map((r: any) => (
                    <tr key={r.radiusMi}>
                      <td>{r.radiusMi} mi</td>
                      <td>{fmtNum(r.pop)}</td>
                      <td>{fmtNum(r.densitySqMi, 1)}</td>
                      <td>{r.medianIncome ? `$${fmtNum(r.medianIncome)}` : '—'}</td>
                      <td>{r.medianAge ?? '—'}</td>
                      <td>{r.ownerPct !== null ? `${r.ownerPct}%` : '—'}</td>
                      <td>{r.transitPct !== null ? `${r.transitPct}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pop.community && (
              <div className="subblock" style={{ marginTop: 12 }}>
                <b>Community &amp; housing profile ({pop.community.radiusMi}-mile outer ring)</b>
                <div className="stats-row">
                  <Stat label="Households" value={fmtNum(pop.community.households)} />
                  <Stat label="Under 18" value={pop.community.pctUnder18 !== null ? `${pop.community.pctUnder18}%` : '—'} />
                  <Stat label="Age 65+" value={pop.community.pct65Plus !== null ? `${pop.community.pct65Plus}%` : '—'} />
                  <Stat label="Family households" value={pop.community.familyHouseholdPct !== null ? `${pop.community.familyHouseholdPct}%` : '—'} />
                  <Stat label="Living alone" value={pop.community.livingAlonePct !== null ? `${pop.community.livingAlonePct}%` : '—'} />
                  <Stat label="HS diploma or higher" value={pop.community.hsPlusPct !== null ? `${pop.community.hsPlusPct}%` : '—'} />
                  <Stat label="Bachelor's or higher" value={pop.community.bachelorPlusPct !== null ? `${pop.community.bachelorPlusPct}%` : '—'} />
                  <Stat label="Labor-force participation" value={pop.community.laborForcePct !== null ? `${pop.community.laborForcePct}%` : '—'} />
                  <Stat label="Unemployment" value={pop.community.unemploymentPct !== null ? `${pop.community.unemploymentPct}%` : '—'} />
                  <Stat label="Median home value" value={pop.community.medianHomeValue ? `$${fmtNum(pop.community.medianHomeValue)}` : '—'} />
                  <Stat label="Median gross rent" value={pop.community.medianGrossRent ? `$${fmtNum(pop.community.medianGrossRent)}/mo` : '—'} />
                  <Stat label="Foreign-born" value={pop.community.foreignBornPct != null ? `${pop.community.foreignBornPct}%` : '—'} />
                  <Stat label="Poverty rate" value={pop.community.povertyPct != null ? `${pop.community.povertyPct}%` : '—'} />
                  <Stat label="Vacancy rate" value={pop.community.vacancyPct != null ? `${pop.community.vacancyPct}%` : '—'} />
                  <Stat label="Median property tax" value={pop.community.medianPropertyTax ? `$${fmtNum(pop.community.medianPropertyTax)}/yr` : '—'} />
                </div>
                {pop.community.householdMix && (
                  <div className="subblock" style={{ marginTop: 10 }}>
                    <b>Household mix (% of households)</b>
                    <div className="table-scroll">
                      <table className="mini-table">
                        <thead>
                          <tr>
                            <th>Household type</th>
                            <th>Share</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr><td>Couples with kids</td><td>{pop.community.householdMix.couplesWithKidsPct != null ? `${pop.community.householdMix.couplesWithKidsPct}%` : '—'}</td></tr>
                          <tr><td>Couples, no kids at home</td><td>{pop.community.householdMix.couplesNoKidsPct != null ? `${pop.community.householdMix.couplesNoKidsPct}%` : '—'}</td></tr>
                          <tr><td>Single parents</td><td>{pop.community.householdMix.singleParentsPct != null ? `${pop.community.householdMix.singleParentsPct}%` : '—'}</td></tr>
                          <tr><td>Living alone</td><td>{pop.community.householdMix.livingAlonePct != null ? `${pop.community.householdMix.livingAlonePct}%` : '—'}</td></tr>
                          <tr><td>Other households</td><td>{pop.community.householdMix.otherPct != null ? `${pop.community.householdMix.otherPct}%` : '—'}</td></tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                {pop.community.ageBrackets?.length > 0 && (
                  <div className="subblock" style={{ marginTop: 10 }}>
                    <b>Age distribution (% of residents)</b>
                    <div className="table-scroll">
                      <table className="mini-table">
                        <thead>
                          <tr>
                            <th>Age bracket</th>
                            <th>Share</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pop.community.ageBrackets.map((b: any) => (
                            <tr key={b.label}>
                              <td>{b.label}</td>
                              <td>{b.pct != null ? `${b.pct}%` : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                {pop.community.broadbandPct != null && (
                  <div className="hint">Households with a broadband subscription: {pop.community.broadbandPct}% (ACS B28002).</div>
                )}
                <div className="hint">
                  ACS 5-year estimates aggregated over whole tracts whose centroid falls in the outer ring (tables B01001, B11001, B11003, B15003, B23025, B28002, B25077, B25064). Approximate.
                </div>
              </div>
            )}
            {pop.countyProfile?.industries?.length > 0 && (
              <div className="subblock" style={{ marginTop: 12 }}>
                <b>
                  Employment by industry — {pop.countyProfile.name || 'county'}
                  {pop.countyProfile.totalWorkers ? ` (${fmtNum(pop.countyProfile.totalWorkers)} workers)` : ''}
                </b>
                <div className="table-scroll">
                  <table className="mini-table">
                    <thead>
                      <tr>
                        <th>Industry</th>
                        <th>Share</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pop.countyProfile.industries.slice(0, 8).map((x: any) => (
                        <tr key={x.label}>
                          <td>{x.label}</td>
                          <td>{x.pct != null ? `${x.pct}%` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="hint">{pop.countyProfile.source}.</div>
              </div>
            )}
          </>
        ) : (
          <Unavailable what="Census population data" />
        )}
      </div>

      {/* County context snapshots: elections, migration, rural-urban code */}
      {(() => {
        const el = f.elections;
        const mg = f.migration;
        const cr = f.crime;
        const ru = f.ruca;
        if (!el?.available && !mg?.available && !cr?.available && !ru?.available) return null;
        return (
          <div className="card fact-card wide">
            <h2>County context (bundled snapshots)</h2>
            {el?.available && (
              <div className="subblock">
                <b>County presidential vote</b>
                <div className="table-scroll">
                  <table className="mini-table">
                    <thead>
                      <tr>
                        <th>Year</th>
                        <th>Total votes</th>
                        <th>GOP</th>
                        <th>DEM</th>
                        <th>Other</th>
                        <th>Margin</th>
                      </tr>
                    </thead>
                    <tbody>
                      {el.years.map((y: any) => (
                        <tr key={y.year}>
                          <td>{y.year}</td>
                          <td>{fmtNum(y.totalVotes)}</td>
                          <td>{Number(y.gopPct).toFixed(1)}%</td>
                          <td>{Number(y.demPct).toFixed(1)}%</td>
                          <td>{Number(y.otherPct).toFixed(1)}%</td>
                          <td>{y.marginGopPct >= 0 ? 'R' : 'D'} +{Math.abs(y.marginGopPct).toFixed(1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="hint">Compiled county returns (tonmcg/US_County_Level_Election_Results_08-24 snapshot, {el.generated || 'date n/a'}). Descriptive only — indicative, not canvass-certified.</div>
              </div>
            )}
            {cr?.available && (
              <div className="subblock">
                <b>Crime (FBI CDE {cr.year}, window {cr.window})</b>
                <div className="table-scroll">
                  <table className="mini-table">
                    <thead>
                      <tr>
                        <th>Rate per 100,000</th>
                        <th>County</th>
                        <th>US</th>
                        <th>County as % of US</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Violent</td>
                        <td>{cr.violentPer100k}</td>
                        <td>{cr.national?.violentPer100k ?? '—'}</td>
                        <td>{cr.vsNationalViolent != null ? `${cr.vsNationalViolent}%` : '—'}</td>
                      </tr>
                      <tr>
                        <td>Property</td>
                        <td>{cr.propertyPer100k}</td>
                        <td>{cr.national?.propertyPer100k ?? '—'}</td>
                        <td>{cr.vsNationalProperty != null ? `${cr.vsNationalProperty}%` : '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div className="kv-list">
                  <div><span>5-year totals ({cr.window})</span><b>{fmtNum(cr.violent5y)} violent / {fmtNum(cr.property5y)} property</b></div>
                  <div><span>Reporting coverage</span><b>{cr.coveragePct}% of residents · {cr.agencies} reporting agency(ies)</b></div>
                </div>
                <div className="hint">Reported offenses from agencies that reported to the FBI (CC-BY-4.0 compilation, Zenodo 23772522). Rates are per 100,000 residents covered; coverage and reporting practices vary by agency — county-level proxy only.</div>
              </div>
            )}
            {mg?.available && (
              <div className="subblock">
                <b>Net migration ({mg.taxYear}, IRS SOI)</b>
                <div className="kv-list">
                  <div><span>Inflow (people)</span><b>{fmtNum(mg.inflowPeople)}</b></div>
                  <div><span>Outflow (people)</span><b>{fmtNum(mg.outflowPeople)}</b></div>
                  <div><span>Net change</span><b>{mg.netPeople >= 0 ? '+' : ''}{fmtNum(mg.netPeople)}</b></div>
                  <div><span>Net domestic</span><b>{mg.netDomesticPeople >= 0 ? '+' : ''}{fmtNum(mg.netDomesticPeople)}</b></div>
                  <div><span>Foreign in / out</span><b>{fmtNum(mg.inflowForeignPeople)} / {fmtNum(mg.outflowForeignPeople)}</b></div>
                </div>
                <div className="hint">Tax-filing households only (IRS exemptions), tax year 2022→2023. Positive net = arrivals exceed departures.</div>
              </div>
            )}
            {ru?.available && (
              <div className="subblock">
                <b>USDA rural-urban commuting class</b>
                <div className="kv-list">
                  <div><span>ZIP {ru.zip}</span><b>{ru.label}</b></div>
                  <div><span>Bucket</span><b>{ru.bucket}</b></div>
                </div>
                <div className="hint">USDA ERS 2020 RUCA codes, ZIP level. 1–3 metro, 4–6 micropolitan, 7–9 small town, 10 rural.</div>
              </div>
            )}
          </div>
        );
      })()}

      {/* County comparison: county vs nearest counties, state, US */}
      {(() => {
        const cc = f.countyCompare;
        if (!cc?.available) return null;
        const cols = (r: any) => [
          r.medianIncome != null ? `$${fmtNum(r.medianIncome)}` : '—',
          r.medianHomeValue != null ? `$${fmtNum(r.medianHomeValue)}` : '—',
          r.propertyTaxRatePct != null ? `${r.propertyTaxRatePct}%` : '—',
          r.ownerPct != null ? `${r.ownerPct}%` : '—',
          r.bachelorPlusPct != null ? `${r.bachelorPlusPct}%` : '—',
          r.povertyPct != null ? `${r.povertyPct}%` : '—',
          r.vacancyPct != null ? `${r.vacancyPct}%` : '—',
        ];
        const rows: any[] = [cc.county, ...(cc.neighbours || [])];
        return (
          <div className="card fact-card wide">
            <h2>County comparison (Census ACS)</h2>
            <div className="table-scroll">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Area</th>
                    <th>NRI risk</th>
                    <th>Median income</th>
                    <th>Home value</th>
                    <th>Tax rate</th>
                    <th>Owner-occ.</th>
                    <th>Bachelor's+</th>
                    <th>Poverty</th>
                    <th>Vacancy</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r: any) => {
                    const c = cols(r);
                    return (
                      <tr key={r.fips}>
                        <td>
                          <b>{r.name}</b>
                          {r.thisCounty ? ' (this county)' : r.distanceMi ? ` · ${r.distanceMi} mi` : ''}
                        </td>
                        <td>{r.nriScore != null ? `${r.nriScore}${r.nriRating ? ` · ${r.nriRating}` : ''}` : '—'}</td>
                        <td>{c[0]}</td>
                        <td>{c[1]}</td>
                        <td>{c[2]}</td>
                        <td>{c[3]}</td>
                        <td>{c[4]}</td>
                        <td>{c[5]}</td>
                        <td>{c[6]}</td>
                      </tr>
                    );
                  })}
                  {cc.state && (
                    <tr>
                      <td>
                        <b>{cc.state.name}</b> (state)
                      </td>
                      <td>—</td>
                      {cols(cc.state).map((v: string, i: number) => (
                        <td key={i}>{v}</td>
                      ))}
                    </tr>
                  )}
                  {cc.national && (
                    <tr>
                      <td>
                        <b>United States</b>
                      </td>
                      <td>—</td>
                      {cols(cc.national).map((v: string, i: number) => (
                        <td key={i}>{v}</td>
                      ))}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {cc.nriRank && (
              <div className="hint" style={{ marginBottom: 4 }}>
                <b>Regional resilience rank (FEMA NRI):</b> {cc.nriRank.rank} of {cc.nriRank.of} lowest risk — lowest {cc.nriRank.lowest.name} ({cc.nriRank.lowest.score}), highest {cc.nriRank.highest.name} ({cc.nriRank.highest.score}). {cc.nriRank.note}
              </div>
            )}
            <div className="hint">{cc.note}</div>
          </div>
        );
      })()}

      {/* Legal & regulatory quick reference */}
      {(() => {
        const lg = f.legal;
        if (!lg?.available) return null;
        return (
          <div className="card fact-card wide">
            <h2>Legal &amp; regulatory quick reference ({lg.stateCode})</h2>
            <div className="kv-list">
              <div><span>State income tax on wages</span><b>{lg.incomeTaxNone ? 'None' : 'Levied'}</b></div>
              <div><span>Permitless concealed carry (late 2026)</span><b>{lg.permitlessCarry ? 'Yes — eligible residents' : 'No — permit required'}</b></div>
              <div><span>State estate / inheritance tax</span><b>{lg.estateOrInheritanceTax == null ? '—' : lg.estateOrInheritanceTax ? 'Applies' : 'None'}</b></div>
              <div><span>Right-to-work state</span><b>{lg.rightToWork == null ? '—' : lg.rightToWork ? 'Yes' : 'No'}</b></div>
              {lg.propertyTaxRatePct != null && (
                <div><span>Effective property-tax rate (county)</span><b>{lg.propertyTaxRatePct}%</b></div>
              )}
            </div>
            {lg.freedom && (
              <div className="subblock">
                <b>Freedom Index (derived): {lg.freedom.score}/100 — {lg.freedom.band}</b>
                <div className="table-scroll">
                  <table className="mini-table wrap-last">
                    <thead>
                      <tr>
                        <th>Category</th>
                        <th>Points</th>
                        <th>Factors</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lg.freedom.categories.map((c: any) => (
                        <tr key={c.id}>
                          <td>{c.label}</td>
                          <td>
                            {c.points}/{c.max}
                          </td>
                          <td>{c.factors.map((f: any) => `${f.label} (${f.points}/${f.max})`).join('; ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="hint"><b>Works in your favour:</b> {lg.freedom.worksFor.join(' · ') || '—'}</div>
                <div className="hint"><b>Plan around:</b> {lg.freedom.planAround.join(' · ') || '—'}</div>
                <div className="hint"><b>National baseline:</b> {lg.freedom.nationalBaseline}/100 — {lg.freedom.nationalBasis}</div>
                <div className="hint">{lg.freedom.note}</div>
              </div>
            )}
            {lg.compatibility?.length > 0 && (
              <div className="subblock">
                <b>Freedom compatibility — could this stop your plan?</b>
                <div className="table-scroll">
                  <table className="mini-table wrap-last">
                    <thead>
                      <tr>
                        <th>Plan</th>
                        <th>Verdict</th>
                        <th>What usually decides it</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lg.compatibility.map((c: any) => (
                        <tr key={c.activity}>
                          <td>{c.activity}</td>
                          <td>{c.verdict}</td>
                          <td>{c.note}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
            {lg.topics.map((tp: any) => (
              <div className="subblock" key={tp.id}>
                <b>{tp.title}</b>
                {tp.stateFact && <div className="hint" style={{ marginBottom: 4 }}>{tp.stateFact}</div>}
                <div className="hint"><b>Check:</b> {tp.checklist.join(' · ')}</div>
                <div className="hint"><b>Common mistakes:</b> {tp.commonMistakes.join(' · ')}</div>
                <div className="hint">
                  <b>Verify with:</b> {tp.whereToVerify}
                  {tp.links?.length > 0 && (
                    <>
                      {' '}
                      {tp.links.map((l: any, i: number) => (
                        <a key={i} href={l.url} target="_blank" rel="noreferrer">
                          {i > 0 ? ' · ' : ''}
                          {l.label}
                        </a>
                      ))}
                    </>
                  )}
                </div>
              </div>
            ))}
            <div className="hint">{lg.method}</div>
          </div>
        );
      })()}

      {/* Facilities */}
      <div className="card fact-card">
        <h2>Nearest key facilities (OpenStreetMap)</h2>
        {osm ? (
          <>
            <div className="table-scroll">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Nearest</th>
                    <th>Count</th>
                  </tr>
                </thead>
                <tbody>
                  {FACILITY_LABELS.map(([key, label]) => (
                    <tr key={key}>
                      <td>{label}</td>
                      <td>
                        {osm.nearestName?.[key] ? (
                          <>
                            {osm.nearestName[key]} — {fmtMi(osm.nearestMi?.[key])}
                          </>
                        ) : (
                          fmtMi(osm.nearestMi?.[key])
                        )}
                      </td>
                      <td>{fmtNum(osm.counts?.[key] ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {osm.airports && (
              <div className="kv-list">
                <div>
                  <span>Airfields in range</span>
                  <b>
                    {osm.airports.total} — {osm.airports.commercialCount} regional / {osm.airports.smallCount} small strips
                  </b>
                </div>
                {osm.airports.nearestCommercial && (
                  <div>
                    <span>Nearest regional airport</span>
                    <b>
                      {osm.airports.nearestCommercial.name} — {fmtMi(osm.airports.nearestCommercial.distanceMi)}
                    </b>
                  </div>
                )}
                {osm.airports.nearestSmall && (
                  <div>
                    <span>Nearest small strip</span>
                    <b>
                      {osm.airports.nearestSmall.name} — {fmtMi(osm.airports.nearestSmall.distanceMi)}
                    </b>
                  </div>
                )}
              </div>
            )}
            <div className="hint">
              Straight-line distances within the {study.outerMi}-mile ring. {populationStats ? '' : ''}OSM coverage varies — verify critical facilities yourself.
            </div>
            <div className="hint">
              How fast each resource type runs out if the trucks stop: groceries &amp; big box — stripped in 24–72 h; fuel — drains in days (pumps need grid power);
              medical &amp; pharmacy — care continues but becomes a crowd magnet; farms &amp; food production — renewable (worth more as a relationship built now);
              hardware &amp; farm supply — the restock-yourself category.
            </div>
          </>
        ) : (
          <Unavailable what="OpenStreetMap facility scan" />
        )}
      </div>

      {/* Disaster history */}
      <div className="card fact-card">
        <h2>FEMA disaster declarations since {fe?.sinceYear ?? 2005}</h2>
        {fe ? (
          <>
            <div className="stats-row">
              <Stat label="Declared events" value={fmtNum(fe.totalEvents)} />
              <Stat label="Flood" value={fmtNum(fe.counts?.flood ?? 0)} />
              <Stat label="Severe storm" value={fmtNum(fe.counts?.severeStorm ?? 0)} />
              <Stat label="Winter / ice" value={fmtNum(fe.counts?.winter ?? 0)} />
              <Stat label="Hurricane / coastal" value={fmtNum(fe.counts?.hurricane ?? 0)} />
              <Stat label="Fire" value={fmtNum(fe.counts?.fire ?? 0)} />
            </div>
            {fe.topTypes?.length > 0 && (
              <div className="chips" style={{ margin: '8px 0' }}>
                {fe.topTypes.map((t: any) => (
                  <span key={t.type} className="tag">
                    {t.type}: {t.count}
                  </span>
                ))}
              </div>
            )}
            {fe.recent?.length > 0 && (
              <ul className="recent-list">
                {fe.recent.slice(0, 5).map((r: any) => (
                  <li key={`${r.disasterNumber}-${r.declared}`}>
                    <span className="recent-date">{r.declared}</span> {r.title} <span className="muted">({r.type})</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="hint">OpenFEMA county records grouped into unique declared events ({fmtNum(fe.totalRecords ?? 0)} records; duplicate emergency/major-disaster records collapsed). Damage thresholds mean minor events are undercounted.</div>
          </>
        ) : (
          <Unavailable what="FEMA disaster history" />
        )}
      </div>

      {/* Active alerts & fires */}
      <div className="card fact-card">
        <h2>Active alerts &amp; wildfires</h2>
        <div className="subblock">
          <b>NWS alerts ({alerts.length})</b>
          {alerts.length ? (
            <ul className="recent-list">
              {alerts.slice(0, 6).map((a, i) => (
                <li key={i}>
                  <b>{a.event}</b>
                  {a.severity ? ` — ${a.severity}` : ''}
                  {a.ends ? ` (ends ${new Date(a.ends).toLocaleString()})` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <div className="hint">No active watches, warnings or advisories at run time.</div>
          )}
        </div>
        <div className="subblock">
          <b>
            Active wildfires ({f?.fires?.count ?? 0} within {f?.fires?.radiusMi ?? '—'} mi)
          </b>
          {fires.length ? (
            <ul className="recent-list">
              {fires.slice(0, 5).map((x, i) => (
                <li key={i}>
                  <b>{x.name}</b> — {x.acres !== null && x.acres !== undefined ? `${fmtNum(x.acres)} acres` : 'size n/a'}
                  {x.percentContained !== null && x.percentContained !== undefined ? `, ${x.percentContained}% contained` : ''}
                  {x.distanceMi !== null && x.distanceMi !== undefined ? `, ${fmtMi(x.distanceMi)}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <div className="hint">No active WFIGS incidents in the query radius at run time, or the feed was unavailable.</div>
          )}
        </div>
      </div>

      {/* NRI Risk Profile */}
      {(() => {
        const nri = f.nri?.available ? f.nri : null;
        return (
          <div className="card fact-card">
            <h2>FEMA National Risk Index</h2>
            {nri ? (
              <>
                <div className="stats-row">
                  <Stat label="Overall rating" value={nri.overall?.rating ?? '—'} />
                  <Stat label="NRI score" value={nri.overall?.score != null ? fmtNum(nri.overall.score, 1) : '—'} />
                </div>
                {nri.hazards && (
                  <div className="table-scroll">
                    <table className="mini-table">
                      <thead>
                        <tr>
                          <th>Hazard</th>
                          <th>Risk rating</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(nri.hazards as Record<string, string | null>)
                          .filter(([, v]) => v && v !== 'Not Applicable' && v !== 'Insufficient Data')
                          .map(([hazard, rating]) => (
                            <tr key={hazard}>
                              <td>{hazard}</td>
                              <td>{rating}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="hint">County-level risk ratings from FEMA NRI. Ratings combine expected annual loss, social vulnerability, and community resilience.</div>
              </>
            ) : (
              <Unavailable what="FEMA NRI data" />
            )}
          </div>
        );
      })()}

      {/* Chemical Facilities (EPA ECHO) */}
      {(() => {
        const epa = f.epa?.available ? f.epa : null;
        const epaFacilities: any[] = epa?.facilities || [];
        return (
          <div className="card fact-card">
            <h2>Chemical &amp; industrial facilities (EPA)</h2>
            {epa ? (
              <>
                <div className="stats-row">
                  <Stat label="Total facilities" value={fmtNum(epa.totalCount)} />
                  <Stat label="TRI reporters" value={fmtNum(epa.triCount)} />
                  <Stat label="RMP facilities" value={fmtNum(epa.rmpCount)} />
                  <Stat label="Nearest" value={epa.nearestMi != null ? fmtMi(epa.nearestMi) : '—'} />
                </div>
                {epa.nearestName && (
                  <div className="kv-list">
                    <div><span>Nearest facility</span><b>{epa.nearestName}</b></div>
                  </div>
                )}
                {epaFacilities.length > 0 && (
                  <div className="table-scroll">
                    <table className="mini-table">
                      <thead>
                        <tr>
                          <th>Facility</th>
                          <th>Distance</th>
                          <th>Programs</th>
                        </tr>
                      </thead>
                      <tbody>
                        {epaFacilities.slice(0, 5).map((fac: any, i: number) => (
                          <tr key={i}>
                            <td>{fac.name}</td>
                            <td>{fmtMi(fac.distanceMi)}</td>
                            <td>{fac.programs?.join(', ') || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="hint">EPA ECHO facility search within {epa.radiusMi} mi. TRI = Toxics Release Inventory; RMP = Risk Management Plan.</div>
              </>
            ) : (
              <Unavailable what="EPA facility data" />
            )}
          </div>
        );
      })()}

      {/* Dam Inventory (USACE NID) */}
      {(() => {
        const dams = f.dams?.available ? f.dams : null;
        const damList: any[] = dams?.dams || [];
        return (
          <div className="card fact-card">
            <h2>Dam inventory (USACE NID)</h2>
            {dams ? (
              <>
                <div className="stats-row">
                  <Stat label="Total dams" value={fmtNum(dams.totalCount)} />
                  <Stat label="High hazard" value={fmtNum(dams.highCount)} />
                  <Stat label="Significant" value={fmtNum(dams.significantCount)} />
                  <Stat label="Low hazard" value={fmtNum(dams.lowCount)} />
                </div>
                {(dams.eapCompliancePct != null || dams.avgAgeYears != null || dams.primaryPurposes?.length > 0) && (
                  <div className="kv-list">
                    {dams.eapCompliancePct != null && (
                      <div>
                        <span>EAP on record (high-hazard)</span>
                        <b>
                          {dams.eapCompliancePct}%{dams.missingEapCount != null ? ` · ${dams.missingEapCount} missing` : ''} of {dams.eapHighHazardCount}
                        </b>
                      </div>
                    )}
                    {dams.avgAgeYears != null && (
                      <div>
                        <span>Average dam age</span>
                        <b>{dams.avgAgeYears} yrs</b>
                      </div>
                    )}
                    {dams.primaryPurposes?.length > 0 && (
                      <div>
                        <span>Primary purposes</span>
                        <b>{dams.primaryPurposes.map((p: any) => `${p.purpose} (${p.count})`).join(' · ')}</b>
                      </div>
                    )}
                  </div>
                )}
                {dams.nearestName && (
                  <div className="kv-list">
                    <div><span>Nearest dam</span><b>{dams.nearestName} ({dams.nearestHazard || '?'} hazard) — {dams.nearestMi != null ? fmtMi(dams.nearestMi) : '—'}</b></div>
                  </div>
                )}
                {damList.length > 0 && (
                  <div className="table-scroll">
                    <table className="mini-table">
                      <thead>
                        <tr>
                          <th>Dam</th>
                          <th>Distance</th>
                          <th>Hazard class</th>
                          <th>Height (ft)</th>
                          <th>Year</th>
                        </tr>
                      </thead>
                      <tbody>
                        {damList.slice(0, 5).map((d: any, i: number) => (
                          <tr key={i}>
                            <td>{d.name}</td>
                            <td>{fmtMi(d.distanceMi)}</td>
                            <td>{d.hazardClass || '—'}</td>
                            <td>{d.height != null ? fmtNum(d.height) : '—'}</td>
                            <td>{d.yearCompleted ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="hint">USACE NID within {dams.radiusMi} mi. Hazard classification reflects downstream consequences, not dam condition.</div>
              </>
            ) : (
              <Unavailable what="Dam inventory data" />
            )}
          </div>
        );
      })()}


      {/* Grid & water utilities inventory */}
      {(() => {
        const u = f.utilities;
        if (!u?.available) return null;
        const tx = u.transmission;
        const classes = tx?.classes || {};
        return (
          <div className="card fact-card wide">
            <h2>Electric grid &amp; water utilities inventory</h2>
            {tx ? (
              <>
                <div className="stats-row">
                  <Stat label="Transmission segments" value={tx.total != null ? fmtNum(tx.total) : '—'} />
                  <Stat label="Highest voltage" value={tx.highestKv ? `${tx.highestKv} kV` : '—'} />
                  <Stat label="≥138 kV segments" value={fmtNum((classes.ehv || 0) + (classes.hvt || 0))} />
                  <Stat label="Unknown voltage" value={fmtNum(tx.unknownVoltage || 0)} />
                </div>
                {tx.highestOwner && <div className="hint" style={{ marginBottom: 4 }}>Highest-voltage owner: {tx.highestOwner}</div>}
                {tx.topOwners?.length > 0 && (
                  <div className="hint" style={{ marginBottom: 6 }}>
                    Most lines: {tx.topOwners.map((o: any) => `${o.name} (${o.count})`).join('; ')}
                  </div>
                )}
              </>
            ) : (
              <Unavailable what="Transmission line inventory" />
            )}
            <div className="kv-list">
              <div><span>Extra-high voltage (≥345 kV)</span><b>{classes.ehv ?? '—'}</b></div>
              <div><span>High-voltage transmission (138–344 kV)</span><b>{classes.hvt ?? '—'}</b></div>
              <div><span>Sub-transmission (69–137 kV)</span><b>{classes.sub ?? '—'}</b></div>
              <div><span>Distribution (&lt;69 kV)</span><b>{classes.dist ?? '—'}</b></div>
              {f.osm?.substationKv && (
                <>
                  <div><span>Substations ≥138 kV (OSM voltage tags)</span><b>{(f.osm.substationKv.ehv || 0) + (f.osm.substationKv.hvt || 0)}{f.osm.substationKv.highestKv ? ` — highest ${f.osm.substationKv.highestKv} kV` : ''}</b></div>
                  <div><span>Substations 69–137 kV / &lt;69 kV / untagged</span><b>{f.osm.substationKv.sub || 0} / {f.osm.substationKv.dist || 0} / {f.osm.substationKv.unknown || 0}</b></div>
                </>
              )}
              {u.wastewater?.count != null && (
                <div><span>EPA wastewater treatment facilities</span><b>{fmtNum(u.wastewater.count)}</b></div>
              )}
              {u.water?.systems != null && (
                <>
                  <div><span>Community water systems (EPA, intersecting ring)</span><b>{fmtNum(u.water.systems)}</b></div>
                  <div><span>Population served by those systems (system-wide)</span><b>{u.water.populationServed != null ? fmtNum(u.water.populationServed) : '—'}</b></div>
                  <div><span>Service connections (system-wide)</span><b>{u.water.connections != null ? fmtNum(u.water.connections) : '—'}</b></div>
                </>
              )}
              <div><span>Water works / treatment (OSM)</span><b>{f.osm?.counts?.water ?? '—'}</b></div>
              <div><span>Wastewater treatment plants (OSM)</span><b>{f.osm?.counts?.wastewater ?? '—'}</b></div>
              <div><span>Electrical substations (OSM)</span><b>{f.osm?.counts?.substation ?? '—'}</b></div>
            </div>
            <div className="hint">{u.note}</div>
          </div>
        );
      })()}

      {/* Nuclear fallout exposure (qualitative wind check) */}
      {(() => {
        const fo = f.fallout;
        if (!fo) return null;
        return (
          <div className="card fact-card wide">
            <h2>Nuclear fallout exposure (qualitative)</h2>
            {fo.plant ? (
              <>
                <div className="stats-row">
                  <Stat label="Nearest plant" value={fo.plant.name} />
                  <Stat label="Distance" value={`${fo.plant.distanceMi} mi`} />
                  <Stat label="Direction" value={fo.plant.bearingDeg != null ? `${fo.plant.direction} (${fo.plant.bearingDeg}°)` : '—'} />
                  <Stat label="Prevailing wind from" value={fo.wind ? `${fo.wind.prevailingFromLabel} (${fo.wind.prevailingFromDeg}°)` : '—'} />
                  <Stat label="Wind geometry" value={fo.risk || '—'} />
                </div>
                <div className="hint" style={{ marginBottom: 6 }}>{fo.relationText}</div>
              </>
            ) : (
              <div className="hint" style={{ marginBottom: 6 }}>{fo.relationText}</div>
            )}
            <ul className="recent-list">
              {fo.guidance.map((g: string, i: number) => (
                <li key={i}>{g}</li>
              ))}
            </ul>
            <div className="hint">{fo.method}</div>
          </div>
        );
      })()}

      {/* Solar & Growing Climate (NASA POWER) */}
      {(() => {
        const sol = f.solar?.available ? f.solar : null;
        return (
          <div className="card fact-card">
            <h2>Solar potential &amp; growing climate</h2>
            {sol ? (
              <>
                <div className="stats-row">
                  <Stat label="Annual avg irradiance" value={sol.annualIrradiance != null ? `${fmtNum(sol.annualIrradiance, 1)} ${sol.unit}` : '—'} />
                  <Stat label="Peak sun hours" value={sol.peakSunHours != null ? `${fmtNum(sol.peakSunHours, 1)} h/day` : '—'} />
                  <Stat label="Optimal tilt" value={sol.optimalTiltDeg != null ? `~${sol.optimalTiltDeg}°` : '—'} />
                </div>
                <div className="kv-list">
                  <div><span>Clear-sky irradiance</span><b>{sol.annualClearSky != null ? `${fmtNum(sol.annualClearSky, 1)} ${sol.unit}` : '—'}</b></div>
                  {sol.winterTiltDeg != null && (
                    <div><span>Winter tilt adjustment</span><b>{sol.optimalTiltDeg != null ? `${sol.optimalTiltDeg}° → ` : ''}{sol.winterTiltDeg}°</b></div>
                  )}
                  {sol.decemberPeakSunHours != null && (
                    <div><span>December peak sun hours</span><b>{fmtNum(sol.decemberPeakSunHours, 1)} h/day</b></div>
                  )}
                  {sol.panel400DecWh != null && (
                    <div><span>400 W panel, December (est.)</span><b>≈{fmtNum(sol.panel400DecWh)} Wh/day (0.8 derate)</b></div>
                  )}
                  {sol.hardinessZone && (
                    <div><span>Est. USDA hardiness zone</span><b>Zone {sol.hardinessZone}</b></div>
                  )}
                  {sol.annualMinTempF != null && (
                    <div><span>Avg annual extreme min</span><b>{fmtNum(sol.annualMinTempF, 1)}°F</b></div>
                  )}
                </div>
                {sol.daylight?.length > 0 && (
                  <div className="table-scroll" style={{ marginTop: 8 }}>
                    <table className="mini-table">
                      <thead>
                        <tr>
                          <th>Seasonal daylight (calculated)</th>
                          <th>Hours</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sol.daylight.map((d: any) => (
                          <tr key={d.label}>
                            <td>{d.label}</td>
                            <td>{d.text}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {sol.monthly?.length > 0 && (
                  <div className="table-scroll">
                    <table className="mini-table">
                      <thead>
                        <tr>
                          <th>Month</th>
                          <th>All-sky (kWh/m²/d)</th>
                          <th>Clear-sky</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sol.monthly.map((m: any) => (
                          <tr key={m.month}>
                            <td>{m.month}</td>
                            <td>{m.allsky != null ? fmtNum(m.allsky, 1) : '—'}</td>
                            <td>{m.clearsky != null ? fmtNum(m.clearsky, 1) : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="hint">NASA POWER climatology. Peak sun hours ≈ annual avg irradiance. Hardiness zone estimated from monthly minimum temperature data.</div>
              </>
            ) : (
              <Unavailable what="Solar / growing climate data" />
              )}
              </div>
              );
              })()}

              {/* Air quality, radon & tick-borne risk */}
              {(() => {
              const env = f.environment?.available ? f.environment : null;
              return (
              <div className="card fact-card">
              <h2>Air quality, radon &amp; tick-borne risk</h2>
              {env ? (
              <>
              <div className="stats-row">
                <Stat label="Current US AQI" value={env.air?.usAqi != null ? `${env.air.usAqi}${env.air.category ? ` — ${env.air.category}` : ''}` : '—'} />
                <Stat label="PM2.5" value={env.air?.pm25 != null ? `${env.air.pm25} µg/m³` : '—'} />
                <Stat label="Ozone" value={env.air?.ozone != null ? `${env.air.ozone} µg/m³` : '—'} />
              </div>
              <div className="kv-list">
                <div>
                  <span>EPA radon zone</span>
                  <b>{env.radon ? `Zone ${env.radon.zone} — ${env.radon.label.split('—')[1]?.trim()}` : '—'}</b>
                </div>
                <div>
                  <span>Tick-borne proxy (Lyme, {env.lyme?.year ?? 2023})</span>
                  <b>{env.lyme ? `${env.lyme.level} — ${env.lyme.ratePer100k}/100k in ${env.lyme.state}` : '—'}</b>
                </div>
              </div>
              <div className="hint">
                Current AQI from Open-Meteo (snapshot at run time, {env.air?.observedAt || 'time n/a'}). Radon zone from the EPA county map (1993; county potential, not a home test — test every home). Lyme incidence is a state-level proxy for tick-borne disease, not a local risk model.
              </div>
              </>
              ) : (
              <Unavailable what="Environmental health data" />
              )}
              </div>
              );
              })()}

              {/* Strategic assets: HAM repeaters & military installations */}
              {(() => {
              const a = f.assets;
              const ham = a?.ham?.available ? a.ham : null;
              const mil = a?.military?.available ? a.military : null;
              if (!a) return null;
              const allRepeaters: any[] = ham?.repeaters || [];
              const repeaterPageCount = Math.max(1, Math.ceil(allRepeaters.length / REPEATERS_PER_PAGE));
              const repeaterPageIdx = Math.min(Math.max(0, repeaterPage), repeaterPageCount - 1);
              const pageRows = allRepeaters.slice(
                repeaterPageIdx * REPEATERS_PER_PAGE,
                repeaterPageIdx * REPEATERS_PER_PAGE + REPEATERS_PER_PAGE,
              );
              const pageStart = allRepeaters.length ? repeaterPageIdx * REPEATERS_PER_PAGE + 1 : 0;
              const pageEnd = Math.min(allRepeaters.length, (repeaterPageIdx + 1) * REPEATERS_PER_PAGE);
              return (
              <div className="card fact-card wide">
              <h2>HAM repeaters &amp; military installations</h2>
              <div className="stats-row">
              <Stat label="Amateur repeaters" value={ham ? fmtNum(ham.totalCount) : '—'} />
              <Stat label="Nearest repeater" value={ham?.nearestMi != null ? `${ham.nearestCallsign || '—'} · ${fmtMi(ham.nearestMi)}` : '—'} />
              <Stat label="Military sites" value={mil ? fmtNum(mil.totalCount) : '—'} />
              <Stat label="Nearest site" value={mil?.nearestMi != null ? fmtMi(mil.nearestMi) : '—'} />
              </div>
              {ham && ham.repeaters?.length > 0 && (
              <>
              <div className="subblock" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                <b>Repeaters within {ham.radiusMi} mi — showing {pageStart}–{pageEnd} of {fmtNum(ham.totalCount)}</b>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setRepeaterPage(repeaterPageIdx - 1)}
                  disabled={repeaterPageIdx <= 0}
                >
                  Previous
                </button>
                <span className="hint">Page {repeaterPageIdx + 1} of {repeaterPageCount}</span>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setRepeaterPage(repeaterPageIdx + 1)}
                  disabled={repeaterPageIdx >= repeaterPageCount - 1}
                >
                  Next
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    downloadBlob(
                      `${slugify(study.name)}-repeaters.csv`,
                      new Blob([repeaterCsv(ham.repeaters)], { type: 'text/csv;charset=utf-8' }),
                    )
                  }
                  title="Download the full repeater list as CSV"
                >
                  Download repeaters CSV
                </button>
              </div>
              <div className="table-scroll">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Callsign</th>
                    <th>Frequency</th>
                    <th>Offset</th>
                    <th>Band</th>
                    <th>Mode</th>
                    <th>Tone</th>
                    <th>Use</th>
                    <th>Distance</th>
                    <th>Bearing</th>
                    <th>City</th>
                    </tr>
                    </thead>
                    <tbody>
                    {pageRows.map((r: any, i: number) => (
                    <tr key={repeaterPageIdx * REPEATERS_PER_PAGE + i}>
                    <td>{r.callsign}</td>
                    <td>{r.frequencyMhz != null ? `${r.frequencyMhz} MHz` : '—'}</td>
                    <td>{fmtOffset(r.offsetKhz)}</td>
                    <td>{r.band}</td>
                    <td>{r.mode || '—'}</td>
                    <td>{r.tone || '—'}</td>
                    <td>{r.operational === true ? 'OPEN' : r.operational === false ? 'CLOSED' : '—'}</td>
                    <td>{fmtMi(r.distanceMi)}</td>
                    <td>{r.bearing}</td>
                    <td>{r.city || '—'}</td>
                    </tr>
                    ))}
                </tbody>
              </table>
              </div>
              </>
              )}
              {mil && mil.sites?.length > 0 && (
              <div className="table-scroll">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Installation</th>
                    <th>Operator</th>
                    <th>Distance</th>
                    <th>Bearing</th>
                  </tr>
                </thead>
                <tbody>
                  {mil.sites.slice(0, 6).map((s: any, i: number) => (
                    <tr key={i}>
                      <td>{s.name}</td>
                      <td>{s.operator || '—'}</td>
                      <td>{fmtMi(s.distanceMi)}</td>
                      <td>{s.bearing}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              )}
              <div className="hint">
              Amateur repeaters from the Hearham open repeater list (within {study.outerMi} mi{ham?.source ? `; ${ham.source}` : ''}). The table pages {REPEATERS_PER_PAGE} repeaters at a time (nearest first) — use Previous/Next or “Download repeaters CSV” for the full list. Hearham does not publish per-repeater update dates. Military installations from HIFLD MIRTA (US only, within {mil?.radiusMi ?? '—'} mi). Repeater operational status is self-reported; "Use" reflects the listed operational flag.
              </div>
              </div>
              );
              })()}

              {/* GMRS repeaters (myGMRS public directory snapshot) */}
              {(() => {
              const g = f.gmrs;
              if (!g) return null;
              const allGmrs: any[] = g.repeaters || [];
              const gmrsPageCount = Math.max(1, Math.ceil(allGmrs.length / REPEATERS_PER_PAGE));
              const gmrsPageIdx = Math.min(Math.max(0, gmrsPage), gmrsPageCount - 1);
              const gmrsRows = allGmrs.slice(gmrsPageIdx * REPEATERS_PER_PAGE, gmrsPageIdx * REPEATERS_PER_PAGE + REPEATERS_PER_PAGE);
              const gmrsStart = allGmrs.length ? gmrsPageIdx * REPEATERS_PER_PAGE + 1 : 0;
              const gmrsEnd = Math.min(allGmrs.length, (gmrsPageIdx + 1) * REPEATERS_PER_PAGE);
              return (
              <div className="card fact-card wide">
              <h2>GMRS repeaters (myGMRS public directory)</h2>
              {g.available ? (
              <>
              <div className="stats-row">
                <Stat label="GMRS repeaters" value={fmtNum(g.totalCount)} />
                <Stat label="Nearest" value={g.nearestMi != null ? `${g.nearestName || '—'} · ${fmtMi(g.nearestMi)}` : '—'} />
                <Stat label="Online" value={fmtNum(g.onlineCount)} />
                <Stat label="Open systems" value={fmtNum(g.openCount)} />
              </div>
              {allGmrs.length > 0 ? (
              <>
              <div className="subblock" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
                <b>GMRS repeaters within {g.radiusMi} mi — showing {gmrsStart}–{gmrsEnd} of {fmtNum(g.totalCount)}</b>
                <button type="button" className="btn small" onClick={() => setGmrsPage(gmrsPageIdx - 1)} disabled={gmrsPageIdx <= 0}>
                  Previous
                </button>
                <span className="hint">Page {gmrsPageIdx + 1} of {gmrsPageCount}</span>
                <button type="button" className="btn small" onClick={() => setGmrsPage(gmrsPageIdx + 1)} disabled={gmrsPageIdx >= gmrsPageCount - 1}>
                  Next
                </button>
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    downloadBlob(
                      `${slugify(study.name)}-gmrs-repeaters.csv`,
                      new Blob([gmrsCsv(allGmrs)], { type: 'text/csv;charset=utf-8' }),
                    )
                  }
                  title="Download the full GMRS repeater list as CSV"
                >
                  Download GMRS CSV
                </button>
              </div>
              <div className="table-scroll">
                <table className="mini-table">
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Town</th>
                      <th>Type</th>
                      <th>Status</th>
                      <th>Travel tone</th>
                      <th>Updated</th>
                      <th>Coverage</th>
                      <th>HAAT</th>
                      <th>Distance</th>
                      <th>Bearing</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gmrsRows.map((r: any, i: number) => (
                      <tr key={gmrsPageIdx * REPEATERS_PER_PAGE + i}>
                        <td>{r.name}</td>
                        <td>{[r.location, r.state].filter(Boolean).join(', ') || '—'}</td>
                        <td>{r.type || '—'}</td>
                        <td>{r.status || '—'}</td>
                        <td>{r.travel || '—'}</td>
                        <td>{fmtUpdated(r.modified)}</td>
                        <td>{r.radiusMi != null && r.radiusMi > 0 ? `${fmtNum(r.radiusMi)} mi` : '—'}</td>
                        <td>{r.haatFt != null ? `${fmtNum(r.haatFt)} ft` : '—'}</td>
                        <td>{fmtMi(r.distanceMi)}</td>
                        <td>{r.bearing}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
              ) : (
                <div className="hint">No GMRS repeaters are listed in the myGMRS public directory within {g.radiusMi} mi.</div>
              )}
              <div className="hint">
                Source: {g.source}{g.generated ? ` — snapshot dated ${g.generated}` : ''}. The table pages {REPEATERS_PER_PAGE} listings at a time (nearest first) — use Previous/Next or “Download GMRS CSV” for the full list. {g.note} “Updated” is the listing's last-modified date in the myGMRS directory. Offsets are not listed because myGMRS omits output frequencies for anonymous access — GMRS repeater channels all use a standard +5 MHz offset (462.x MHz out / 467.x MHz in).
              </div>
              </>
              ) : (
              <Unavailable what="GMRS repeater directory" />
              )}
              </div>
              );
              })()}

              {/* Population pressure (Golden Horde model) */}
              {(() => {
              const p = f.pressure;
              if (!p) return null;
              return (
              <div className="card fact-card wide">
              <h2>Population pressure model (Golden Horde)</h2>
              {p.available ? (
              <>
              <div className="stats-row">
                <Stat label="Pressure index" value={`${p.pressureIndex}/100`} />
                <Stat label="Band" value={p.band} />
                <Stat label={`Settlements ≥5k within ${p.radiusMi} mi`} value={fmtNum(p.centersCount)} />
                <Stat label="Nearest major metro" value={p.nearestMajor ? `${p.nearestMajor.name} · ${fmtMi(p.nearestMajor.distanceMi)} ${p.nearestMajor.bearing}` : '—'} />
                <Stat label="Est. arrival (30 mph)" value={p.nearestMajor ? `~${p.nearestMajor.etaHours} h` : '—'} />
              <Stat label="Within 2-hour drive" value={p.populationWithin2HourDrive != null ? fmtNum(p.populationWithin2HourDrive) : '—'} />
              <Stat label="Within model radius" value={p.populationWithinRadiusMi != null ? fmtNum(p.populationWithinRadiusMi) : '—'} />
                <Stat label="Highest pressure from" value={p.highestSector ? `${p.highestSector.sector} (${p.highestSector.sharePct}%)` : '—'} />
                <Stat label="Quietest approach" value={p.quietestApproach ? `${p.quietestApproach.sector} (${p.quietestApproach.sharePct}%)` : '—'} />
              </div>
              {p.topCenters?.length > 0 && (
                <div className="table-scroll">
                  <table className="mini-table">
                    <thead>
                      <tr>
                        <th>Source metro</th>
                        <th>Population</th>
                        <th>Distance</th>
                        <th>Bearing</th>
                        <th>Pressure share</th>
                        <th>ETA @30 mph</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.topCenters.slice(0, 8).map((c: any, i: number) => (
                        <tr key={i}>
                          <td>{c.name}</td>
                          <td>{fmtNum(c.population)}</td>
                          <td>{fmtMi(c.distanceMi)}</td>
                          <td>{c.bearing}</td>
                          <td>{c.pressureSharePct}%</td>
                          <td>~{c.etaHours} h</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {p.corridors?.length > 0 && (
                <div className="subblock" style={{ marginTop: 10 }}>
                  <b>Modeled exodus corridors</b>
                  <div className="table-scroll">
                    <table className="mini-table">
                      <thead>
                        <tr>
                          <th>Source metro</th>
                          <th>Cluster pop</th>
                          <th>Heading</th>
                          <th>Approach from</th>
                          <th>Est. flow</th>
                          <th>Tier</th>
                          <th>ETA</th>
                        </tr>
                      </thead>
                      <tbody>
                        {p.corridors.map((c: any, i: number) => (
                          <tr key={i}>
                            <td>{c.source}</td>
                            <td>{fmtNum(c.clusterPopulation)}</td>
                            <td>{c.heading}</td>
                            <td>{c.bearingFromSite} · {fmtMi(c.distanceMi)}</td>
                            <td>{fmtNum(c.estFlow)}</td>
                            <td>{c.tier}</td>
                            <td>~{c.etaHours} h</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              <div className="hint">{p.method}</div>
              </>
              ) : (
              <Unavailable what="Population pressure model" />
              )}
              </div>
              );
              })()}

              {/* Tactical terrain */}
              {(() => {
              const t = f.tactical;
              if (!t) return null;
              const a = t.assessment;
              return (
              <div className="card fact-card wide">
              <h2>Tactical terrain assessment</h2>
              {t.available ? (
              <>
              <div className="stats-row">
                <Stat label="Defensibility score" value={a ? `${a.score}/100 (${a.rating})` : '—'} />
                <Stat label="High ground" value={a?.highGround ? (a.highGround.direction === 'Center' ? 'At study center' : `${a.highGround.direction} · +${fmtNum(a.highGround.reliefAboveCenterFt)} ft`) : '—'} />
                <Stat label="Approach routes" value={`${t.roadCount ?? 0} from ${a?.approachQuadrants?.length ?? 0} quadrant(s)`} />
                <Stat label="Bridges in range" value={fmtNum(t.bridgeCount ?? 0)} />
              </div>
              {a?.subscores?.length > 0 && (
                <div className="subblock" style={{ marginTop: 8 }}>
                  <b>Sub-assessments</b>
                  <div className="table-scroll">
                    <table className="mini-table wrap-last">
                      <thead>
                        <tr>
                          <th>Dimension</th>
                          <th>Score</th>
                          <th>Confidence</th>
                          <th>Priority</th>
                          <th>Summary</th>
                        </tr>
                      </thead>
                      <tbody>
                        {a.subscores.map((s: any) => (
                          <tr key={s.id}>
                            <td>{s.label}</td>
                            <td>{s.score != null ? `${s.score}/100` : '—'}</td>
                            <td>{s.confidence}</td>
                            <td>{s.priority}</td>
                            <td>{s.summary}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {a.subscores.map((s: any) =>
                    s.implications?.length ? (
                      <div key={s.id} style={{ marginTop: 6 }}>
                        <b>{s.label} — implications</b>
                        <ul className="recent-list">
                          {s.implications.map((x: string, i: number) => (
                            <li key={i}>{x}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null,
                  )}
                </div>
              )}
              {t.quadrants && (
                <div className="subblock" style={{ marginTop: 8 }}>
                  <b>Approach exposure by direction</b>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', height: 70 }}>
                    {['N', 'E', 'S', 'W'].map((q) => {
                      const val = t.quadrants[q] || 0;
                      const max = Math.max(1, ...['N', 'E', 'S', 'W'].map((k) => t.quadrants[k] || 0));
                      return (
                        <div key={q} style={{ textAlign: 'center', flex: 1 }}>
                          <div style={{ height: 42, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
                            <div
                              style={{
                                width: 22,
                                height: Math.max(2, (val / max) * 42),
                                background: '#c0703a',
                                borderRadius: 3,
                              }}
                            />
                          </div>
                          <div className="hint tiny">
                            {q} · {val}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {a?.considerations?.length > 0 && (
                <ul className="recent-list">
                  {a.considerations.map((c: string, i: number) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              )}
              <div className="hint">{a?.method || 'Tactical assessment unavailable.'}</div>
              </>
              ) : (
              <Unavailable what="Tactical terrain scan" />
              )}
              </div>
              );
              })()}

              {/* Walkable access & stock estimates */}
              {(() => {
              const s = f.sustainment;
              if (!s || !s.available) return null;
              const cats: [string, string][] = [
              ['hospital', 'Hospital'],
              ['clinic', 'Clinic / doctor'],
              ['pharmacy', 'Pharmacy'],
              ['supermarket', 'Supermarket'],
              ['fuel', 'Fuel'],
              ['hardware', 'Hardware'],
              ['fire', 'Fire station'],
              ['police', 'Police station'],
              ];
              return (
              <div className="card fact-card wide">
              <h2>Walkable access &amp; stock estimates</h2>
              <div className="stats-row">
              <Stat label="Walkable coverage (within 1 mi)" value={`${s.walkableCoveragePct}%`} />
              <Stat label="Supermarkets within 5 mi" value={fmtNum(s.supermarketsWithin5Mi)} />
              <Stat label="Retail food buffer (heuristic)" value={s.foodBufferDays != null ? `~${s.foodBufferDays} day(s)` : '—'} />
              <Stat label="Fuel buffer (heuristic)" value={s.fuelBufferDays != null ? `~${s.fuelBufferDays} day(s)` : '—'} />
              <Stat label="Hospital beds (OSM tags)" value={s.hospitalBeds ? fmtNum(s.hospitalBeds) : '—'} />
              </div>
              <div className="table-scroll">
              <table className="mini-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Within 1 mi</th>
                  <th>Within 2 mi</th>
                  <th>Within 5 mi</th>
                </tr>
              </thead>
              <tbody>
                {cats.map(([key, label]) => (
                  <tr key={key}>
                    <td>{label}</td>
                    <td>{fmtNum(s.counts?.[key]?.['1'] ?? 0)}</td>
                    <td>{fmtNum(s.counts?.[key]?.['2'] ?? 0)}</td>
                    <td>{fmtNum(s.counts?.[key]?.['5'] ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
              </table>
              </div>
              <div className="hint">{s.note}</div>
              </div>
              );
              })()}
              </div>
              );
              }
