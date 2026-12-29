import type { ReactNode } from 'react';
import type { Study } from '../types';
import { fmtMi, fmtNum } from '../lib/util';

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
];

function Unavailable({ what }: { what: string }) {
  return <div className="hint">{what} not available for this location.</div>;
}

export default function FactsGrid({ study }: { study: Study }) {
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
            </div>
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
                </div>
                <div className="hint">
                  ACS 5-year estimates aggregated over whole tracts whose centroid falls in the outer ring (tables B01001, B11001, B15003, B23025, B25077, B25064). Approximate.
                </div>
              </div>
            )}
          </>
        ) : (
          <Unavailable what="Census population data" />
        )}
      </div>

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
                      <td>{fmtMi(osm.nearestMi?.[key])}</td>
                      <td>{fmtNum(osm.counts?.[key] ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="hint">
              Straight-line distances within the {study.outerMi}-mile ring. {populationStats ? '' : ''}OSM coverage varies — verify critical facilities yourself.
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
                  {sol.hardinessZone && (
                    <div><span>Est. USDA hardiness zone</span><b>Zone {sol.hardinessZone}</b></div>
                  )}
                  {sol.annualMinTempF != null && (
                    <div><span>Avg annual extreme min</span><b>{fmtNum(sol.annualMinTempF, 1)}°F</b></div>
                  )}
                </div>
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
              return (
              <div className="card fact-card">
              <h2>HAM repeaters &amp; military installations</h2>
              <div className="stats-row">
              <Stat label="Amateur repeaters" value={ham ? fmtNum(ham.totalCount) : '—'} />
              <Stat label="Nearest repeater" value={ham?.nearestMi != null ? `${ham.nearestCallsign || '—'} · ${fmtMi(ham.nearestMi)}` : '—'} />
              <Stat label="Military sites" value={mil ? fmtNum(mil.totalCount) : '—'} />
              <Stat label="Nearest site" value={mil?.nearestMi != null ? fmtMi(mil.nearestMi) : '—'} />
              </div>
              {ham && ham.repeaters?.length > 0 && (
              <div className="table-scroll">
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Callsign</th>
                    <th>Frequency</th>
                    <th>Band</th>
                    <th>Mode</th>
                    <th>Distance</th>
                    <th>Bearing</th>
                  </tr>
                </thead>
                <tbody>
                  {ham.repeaters.slice(0, 6).map((r: any, i: number) => (
                    <tr key={i}>
                      <td>{r.callsign}</td>
                      <td>{r.frequencyMhz != null ? `${r.frequencyMhz} MHz` : '—'}</td>
                      <td>{r.band}</td>
                      <td>{r.mode || '—'}</td>
                      <td>{fmtMi(r.distanceMi)}</td>
                      <td>{r.bearing}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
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
              Amateur repeaters from the Hearham open repeater list (within {study.outerMi} mi). Military installations from HIFLD MIRTA (US only, within {mil?.radiusMi ?? '—'} mi). Repeater operational status is self-reported.
              </div>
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
              <div className="card fact-card">
              <h2>Tactical terrain assessment</h2>
              {t.available ? (
              <>
              <div className="stats-row">
                <Stat label="Defensibility score" value={a ? `${a.score}/100 (${a.rating})` : '—'} />
                <Stat label="High ground" value={a?.highGround ? (a.highGround.direction === 'Center' ? 'At study center' : `${a.highGround.direction} · +${fmtNum(a.highGround.reliefAboveCenterFt)} ft`) : '—'} />
                <Stat label="Approach routes" value={`${t.roadCount ?? 0} from ${a?.approachQuadrants?.length ?? 0} quadrant(s)`} />
                <Stat label="Bridges in range" value={fmtNum(t.bridgeCount ?? 0)} />
              </div>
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
