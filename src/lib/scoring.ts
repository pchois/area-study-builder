import type { Confidence, StudyLocation, ThreatRow } from '../types';
import { round } from './util';

export interface MatrixInput {
  location: StudyLocation;
  ringsMi: number[];
  facts: Record<string, any>;
}

type RowSeed = Omit<ThreatRow, 'baseLikelihood' | 'baseImpact' | 'baseNotes' | 'baseMitigations'>;

function row(seed: RowSeed): ThreatRow {
  return {
    ...seed,
    baseLikelihood: seed.likelihood,
    baseImpact: seed.impact,
    baseNotes: seed.notes,
    baseMitigations: seed.mitigations,
  };
}

/** Reset a row's editable fields to the generated baseline. */
export function resetRow(r: ThreatRow): ThreatRow {
  return { ...r, likelihood: r.baseLikelihood, impact: r.baseImpact, notes: r.baseNotes, mitigations: r.baseMitigations };
}

export function riskScore(r: ThreatRow): number | null {
  return r.likelihood === null ? null : r.likelihood * r.impact;
}

export function riskBand(score: number | null): { label: string; className: string } {
  if (score === null) return { label: 'Not scored', className: 'band-none' };
  if (score >= 20) return { label: 'Critical', className: 'band-critical' };
  if (score >= 12) return { label: 'High', className: 'band-high' };
  if (score >= 6) return { label: 'Moderate', className: 'band-moderate' };
  return { label: 'Low', className: 'band-low' };
}

function n(v: any): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function buildMatrix(input: MatrixInput): ThreatRow[] {
  const { facts, location, ringsMi } = input;
  const outerMi = ringsMi.length ? Math.max(...ringsMi) : 30;
  const osm = facts.osm || null;
  const osmCounts: Record<string, number> | null = osm?.counts || null;
  const osmNearest: Record<string, number> = osm?.nearestMi || {};
  const fema = facts.fema?.available ? facts.fema : null;
  const fc = fema?.counts || null;
  const climate = facts.climate || null;
  const alerts: any[] = Array.isArray(facts.alerts) ? facts.alerts : [];
  const alertEvents = alerts.map((a) => a.event).filter(Boolean);
  const alertText = alertEvents.length ? Array.from(new Set(alertEvents)).slice(0, 4).join(', ') : 'none active';
  const severeAlertRe = /heat|wind|winter|storm|ice|freeze|hurricane|tropical|flood|red flag/i;
  const activeSevereAlerts = alertEvents.filter((e: string) => severeAlertRe.test(e));
  const rows: ThreatRow[] = [];

  // ───────────────────────── 1. Flooding ─────────────────────────
  {
    const fl = facts.flood;
    const hasData = !!fl && !!(fl.zonesAtAddress?.length || fl.sfhaSharePct !== null || fl.sfhaPolygonsFound > 0);
    if (hasData) {
      const sfha = !!fl.sfhaAtAddress;
      const share = n(fl.sfhaSharePct);
      let likelihood: number;
      if (sfha) likelihood = 5;
      else if (share !== null && share >= 25) likelihood = 4;
      else if (share !== null && share >= 10) likelihood = 3;
      else likelihood = 2;
      const exposure = sfha
        ? `Address inside FEMA Special Flood Hazard Area (zone ${fl.zone || 'SFHA'}).`
        : `Address outside mapped SFHA${share !== null ? `; ~${share}% of the ${fl.sfhaShareRadiusMi}-mile ring is mapped as SFHA` : ''}.`;
      const evidence = `FEMA NFHL zone at address: ${fl.zoneLabel || 'not mapped'}${fl.baseFloodElevationFt ? ` (BFE ${fl.baseFloodElevationFt} ft)` : ''}. ${fl.sfhaPolygonsFound ?? 0} SFHA polygon(s) in the local ${fl.layerRadiusMi ?? Math.min(outerMi, 15)}-mile query${share !== null ? `; approx. ${share}% of the ${fl.sfhaShareRadiusMi}-mile ring in SFHA` : ''}.`;
      rows.push(
        row({
          id: 'flood',
          threat: 'Flooding (riverine, flash, storm surge)',
          category: 'Natural hazard',
          likelihood,
          impact: sfha ? 5 : 4,
          exposure,
          warningTime: 'Flash floods: <6 h. River floods: hours to days. Coastal: days.',
          keyIndicators: 'NWS Flood Watch/Warning, heavy-rainfall forecast, river-gauge crest forecasts, recent burn scars upstream, drainage capacity, saturated soils.',
          mitigations:
            'Carry flood insurance (NFIP) even where not required; keep an elevation certificate; install sump pump and backflow valve; store documents and valuables above expected flood depth; pre-plan an evacuation route to higher ground; keep sandbags and a battery sump backup.',
          evidence,
          sources: 'FEMA NFHL (via Esri USA Flood Hazard Areas)',
          confidence: 'High',
          notes: sfha
            ? 'Address is in a mapped high-hazard zone. Verify the effective FIRM panel date with the local floodplain administrator.'
            : 'Mapped zones do not capture pluvial (urban drainage) flooding or areas with no NFHL study. Confirm locally.',
        }),
      );
    } else {
      rows.push(
        row({
          id: 'flood',
          threat: 'Flooding (riverine, flash, storm surge)',
          category: 'Natural hazard',
          likelihood: null,
          impact: 4,
          exposure: 'Unknown — flood data unavailable',
          warningTime: 'Flash floods: <6 h. River floods: hours to days.',
          keyIndicators: 'NWS Flood Watch/Warning, heavy-rainfall forecast, river-gauge crest forecasts, local drainage capacity.',
          mitigations: 'Check the FEMA Flood Map Service Center for the effective FIRM panel; carry flood insurance if available; plan a route to higher ground.',
          evidence: `FEMA flood lookup did not return usable data${facts.flood?.error ? ` (${facts.flood.error})` : ''}.`,
          sources: 'FEMA NFHL — unavailable',
          confidence: 'None',
          notes: 'Not scored because the flood service failed or had no coverage. Verify at msc.fema.gov.',
        }),
      );
    }
  }

  // ───────────────────────── 2. Earthquake ─────────────────────────
  {
    const sd = facts.seismic?.design;
    const sh = facts.seismic?.history;
    if (sd || sh) {
      let likelihood: number | null = null;
      let conf: Confidence = 'High';
      const pgam = n(sd?.pgam);
      if (pgam !== null) {
        likelihood = pgam >= 0.3 ? 5 : pgam >= 0.2 ? 4 : pgam >= 0.1 ? 3 : pgam >= 0.05 ? 2 : 1;
      } else if (sh) {
        const mx = n(sh.maxMagnitude);
        likelihood = mx !== null && mx >= 5 ? 3 : mx !== null && mx >= 4 ? 2 : (sh.count ?? 0) > 0 ? 2 : 1;
        conf = 'Low';
      }
      const evParts: string[] = [];
      if (sd) {
        evParts.push(
          `USGS ASCE 7-22 (Risk Cat. III, Site Class D): PGA_M ${sd.pgam ?? '—'} g, S_S ${sd.ss ?? '—'} g, S_1 ${sd.s1 ?? '—'} g, S_DS ${sd.sds ?? '—'} g, SDC ${sd.sdc ?? '—'}.`,
        );
      } else {
        evParts.push('USGS design ground-motion lookup unavailable (non-US or service error).');
      }
      if (sh) {
        evParts.push(
          `${sh.count} M≥${sh.minMagnitude} earthquake(s) within ${sh.radiusMi} mi in the last ${sh.windowYears} years${sh.maxMagnitude ? `, largest M${sh.maxMagnitude}` : ''}${sh.cappedAt200 ? ' (catalog capped at 200 events)' : ''}.`,
        );
      }
      rows.push(
        row({
          id: 'earthquake',
          threat: 'Earthquake',
          category: 'Natural hazard',
          likelihood,
          impact: 5,
          exposure: sd ? `Seismic design category ${sd.sdc ?? '—'}; site class D assumed (stiff soil).` : 'Site soil class not evaluated.',
          warningTime: 'Seconds — ShakeAlert may give seconds of warning; no warning for the shaking itself.',
          keyIndicators: 'USGS ShakeAlert notifications, felt or felt-by-others reports, unreinforced masonry construction, older foundations, water-heater/gas-line vulnerability.',
          mitigations:
            'Bolt bookcases and water heaters; install flexible gas connectors and an automatic gas shutoff valve; secure TVs and tall furniture; retrofit per local code (cripple walls, foundation bolts); keep shoes, glasses, and a flashlight by each bed; learn Drop-Cover-Hold-On and how to shut off gas.',
          evidence: evParts.join(' '),
          sources: 'USGS ASCE 7-22 design maps; USGS earthquake catalog (FDSN)',
          confidence: conf,
          notes:
            sh?.cappedAt200
              ? 'Catalog hit the 200-event cap — treat counts as a lower bound; max magnitude is from the most recent 200 events.'
              : 'Design maps describe building-code ground motion, not your specific structure. Get a site-specific assessment for critical facilities.',
        }),
      );
    } else {
      rows.push(
        row({
          id: 'earthquake',
          threat: 'Earthquake',
          category: 'Natural hazard',
          likelihood: null,
          impact: 5,
          exposure: 'Unknown',
          warningTime: 'Seconds',
          keyIndicators: 'Felt earthquakes; USGS event pages; unreinforced masonry.',
          mitigations: 'Anchor furniture and water heaters; flexible gas connectors; learn gas shutoff.',
          evidence: 'USGS seismic services were unavailable.',
          sources: 'USGS — unavailable',
          confidence: 'None',
          notes: 'Not scored. Check the USGS earthquake hazards program for local hazard.',
        }),
      );
    }
  }

  // ───────────────────────── 3. Severe storms ─────────────────────────
  {
    const decl = fc ? fc.severeStorm : null;
    const gust = n(climate?.meanAnnualMaxGustMph);
    let likelihood: number | null = null;
    let conf: Confidence = 'Medium';
    if (decl !== null) {
      likelihood = decl >= 5 ? 5 : decl >= 3 ? 4 : decl >= 2 ? 3 : decl >= 1 ? 2 : gust !== null && gust >= 45 ? 3 : 2;
      conf = 'High';
    } else if (gust !== null) {
      likelihood = gust >= 50 ? 4 : gust >= 40 ? 3 : 2;
      conf = 'Medium';
    }
    rows.push(
      row({
        id: 'severe-storm',
        threat: 'Severe storms (wind, hail, lightning)',
        category: 'Natural hazard',
        likelihood,
        impact: 4,
        exposure: 'Roof, trees, windows, power lines and vehicles are exposed county-wide; mobile homes and large trees near structures are higher risk.',
        warningTime: 'Hours (Severe Thunderstorm Watch) to tens of minutes (Warning).',
        keyIndicators: 'NWS Severe Thunderstorm Watch/Warning, CAPE and shear forecasts, radar signatures, months with peak activity (spring–summer), downed-tree reports.',
        mitigations:
          'Remove dead limbs and hazard trees; secure or store loose outdoor items; maintain roof and gutters; have tarps and plywood on hand; keep a battery NOAA weather radio with SAME alerts; identify an interior room with no windows; charge devices before forecast events.',
        evidence: `${decl !== null ? `${decl} FEMA-declared severe-storm event(s) for the county since ${fema?.sinceYear ?? 2005}. ` : ''}${climate ? `Mean annual maximum wind gust ${climate.meanAnnualMaxGustMph ?? '—'} mph over ${climate.period}, maximum ${climate.maxGustMph ?? '—'} mph.` : ''} Active NWS alerts: ${alertText}.`,
        sources: 'OpenFEMA; Open-Meteo ERA5 archive; NWS',
        confidence: conf,
        notes: decl !== null ? 'County declaration counts understate local frequency (only damage-threshold events get declared).' : 'Counties without declaration matching fall back to climate indicators.',
      }),
    );
  }

  // ───────────────────────── 4. Tornado ─────────────────────────
  {
    const decl = fc ? fc.tornado : null;
    const likelihood = decl === null ? null : decl >= 3 ? 4 : decl >= 2 ? 3 : decl >= 1 ? 2 : 1;
    rows.push(
      row({
        id: 'tornado',
        threat: 'Tornado',
        category: 'Natural hazard',
        likelihood,
        impact: 5,
        exposure: 'Mobile homes and manufactured housing are most vulnerable; densely built areas raise debris and downed-line exposure.',
        warningTime: 'Typically 10–20 minutes; watches hours ahead.',
        keyIndicators: 'NWS Tornado Watch/Warning, tornado emergency alerts, peak season (spring, and fall in some regions), radar-confirmed rotation.',
        mitigations:
          'Identify the best available shelter (basement or FEMA safe room; interior, lowest-floor, windowless room as fallback); keep helmets, sturdy shoes and a flashlight there; register for Wireless Emergency Alerts and a NOAA weather radio; practice the shelter drill; know how to shut off utilities.',
        evidence: `${decl !== null ? `${decl} FEMA-declared tornado event(s) for the county since ${fema?.sinceYear ?? 2005}.` : 'County declaration history unavailable.'} Active NWS alerts: ${alertText}.`,
        sources: 'OpenFEMA; NWS',
        confidence: decl !== null ? 'Medium' : 'None',
        notes:
          'Low counts do not mean zero risk. The matrix uses county declaration history as a proxy and does not model local path history.',
      }),
    );
  }

  // ───────────────────────── 5. Extreme heat ─────────────────────────
  {
    const hot = n(climate?.hotDays95PerYear);
    const likelihood = hot === null ? null : hot >= 45 ? 5 : hot >= 25 ? 4 : hot >= 10 ? 3 : hot >= 1 ? 2 : 1;
    rows.push(
      row({
        id: 'extreme-heat',
        threat: 'Extreme heat',
        category: 'Natural hazard',
        likelihood,
        impact: 4,
        exposure: 'Households without air conditioning, elderly, infants, outdoor workers and people with chronic illness are most exposed; urban heat islands raise risk.',
        warningTime: 'Days (NWS Heat Advisory / Excessive Heat Watch), typically 24–72 h.',
        keyIndicators: 'NWS Heat Advisory / Excessive Heat Warning, forecast heat index, overnight lows staying above 75–80°F, cooling-center openings.',
        mitigations:
          'Plan access to air-conditioned space (home, library, cooling center, family); keep water and oral rehydration salts; place fans for cross-ventilation; never rely on a fan alone in extreme heat; check on neighbors; know heat-illness signs; keep a battery radio for power outages.',
        evidence: climate
          ? `10-year (${climate.period}) daily reanalysis: average ${climate.hotDays95PerYear} days/yr at/above 95°F, mean annual high ${climate.avgAnnualHighF ?? '—'}°F, mean annual low ${climate.avgAnnualLowF ?? '—'}°F.`
          : 'Climate archive unavailable — heat likelihood not scored.',
        sources: 'Open-Meteo ERA5 archive; NWS',
        confidence: climate ? 'High' : 'None',
        notes: climate ? 'Daily reanalysis is a regional grid value (roughly 10–25 km), not a station reading.' : '',
      }),
    );
  }

  // ───────────────────────── 6. Wildfire ─────────────────────────
  {
    const fires = facts.fires;
    const active = n(fires?.count);
    const nearest = n(fires?.nearestMi);
    const decl = fc ? fc.fire : null;
    const fireRadius = n(fires?.radiusMi) ?? Math.max(outerMi * 2, 50);
    let likelihood: number | null = null;
    let conf: Confidence = 'Medium';
    if (decl !== null || active !== null) {
      let base = decl === null ? 1 : decl >= 3 ? 4 : decl >= 2 ? 3 : decl >= 1 ? 2 : 1;
      if (active !== null && active > 0 && nearest !== null && nearest <= outerMi) base = Math.min(5, base + 1);
      likelihood = Math.max(1, base);
      conf = active !== null && decl !== null ? 'Medium' : 'Low';
    }
    rows.push(
      row({
        id: 'wildfire',
        threat: 'Wildfire',
        category: 'Natural hazard',
        likelihood,
        impact: 4,
        exposure: 'Wildland–urban interface, dry fuels, single-access roads and wood-shingle roofs raise exposure; smoke affects everyone downwind.',
        warningTime: 'Hours to days for fire weather; minutes for a fast-moving fire front.',
        keyIndicators: 'NWS Red Flag Warning, NIFC/state incident reports, fire-weather forecasts, relative humidity and wind, local evacuation zones and road closures.',
        mitigations:
          'Create and maintain defensible space (0–5 ft noncombustible zone, 5–30 ft lean-and-clean); harden vents and roof; keep go-bags packed and vehicle fueled; register for local emergency alerts; know two egress routes and a rally point; plan for smoke (N95 masks, HEPA filter).',
        evidence: `${active !== null ? `${active} active WFIGS incident(s) within ${fireRadius} mi${nearest !== null ? ` (nearest ${nearest} mi)` : ''}. ` : 'Active-fire feed unavailable. '}${decl !== null ? `${decl} FEMA-declared fire event(s) since ${fema?.sinceYear ?? 2005}.` : ''}`.trim(),
        sources: 'NIFC WFIGS (current incidents); OpenFEMA',
        confidence: likelihood === null ? 'None' : conf,
        notes:
          'Active-fire counts are a snapshot at run time. Fuel load, terrain slope and structure ignitability are not modeled — use state fire-hazard maps and a home-ignition-zone assessment.',
      }),
    );
  }

  // ───────────────────────── 7. Winter storm / cold ─────────────────────────
  {
    const decl = fc ? fc.winter : null;
    const hardFreeze = n(climate?.hardFreezeDays10PerYear);
    const freeze = n(climate?.freezeDays32PerYear);
    let likelihood: number | null = null;
    if (decl !== null) {
      likelihood = decl >= 5 ? 5 : decl >= 3 ? 4 : decl >= 2 ? 3 : decl >= 1 ? 2 : hardFreeze !== null && hardFreeze >= 1 ? 2 : 1;
    } else if (freeze !== null) {
      likelihood = freeze >= 60 ? 4 : freeze >= 20 ? 3 : freeze >= 1 ? 2 : 1;
    }
    rows.push(
      row({
        id: 'winter-storm',
        threat: 'Winter storm / extreme cold',
        category: 'Natural hazard',
        likelihood,
        impact: 4,
        exposure: 'Power and heat loss during cold snaps, burst pipes, unsafe roads, and carbon-monoxide risk from improvised heating.',
        warningTime: 'Days (Winter Storm Watch) to 24–48 h (Warning); cold advects in within a day.',
        keyIndicators: 'NWS Winter Storm Watch/Warning, Ice Storm Warning, wind-chill forecasts, forecast ice accretion, local road conditions, grid emergency notices.',
        mitigations:
          'Insulate exposed pipes and know where the shutoff is; keep a safe indoor heat plan (and a CO alarm — never use a generator or grill indoors); stock 7 days of food, water and medications; keep winter car kit; charge devices and power banks; learn to spot hypothermia.',
        evidence: `${decl !== null ? `${decl} FEMA-declared winter/snow/ice event(s) since ${fema?.sinceYear ?? 2005}. ` : ''}${climate ? `Average ${climate.freezeDays32PerYear} days/yr at/below 32°F and ${climate.hardFreezeDays10PerYear} days/yr at/below 10°F; mean annual low ${climate.avgAnnualLowF ?? '—'}°F.` : 'Climate archive unavailable.'}`,
        sources: 'OpenFEMA; Open-Meteo ERA5 archive; NWS',
        confidence: decl !== null || climate ? 'High' : 'None',
        notes: '',
      }),
    );
  }

  // ───────────────────────── 8. Hurricane / tropical ─────────────────────────
  {
    const decl = fc ? fc.hurricane : null;
    const activeHurr = alertEvents.some((e: string) => /hurricane|tropical|storm surge|coastal flood/i.test(e));
    let likelihood: number | null = null;
    if (decl !== null || alerts.length || facts.fema?.available) {
      const base = decl === null ? 1 : decl >= 5 ? 5 : decl >= 3 ? 4 : decl === 2 ? 3 : decl === 1 ? 2 : 1;
      likelihood = activeHurr ? Math.max(base, 4) : base;
    }
    rows.push(
      row({
        id: 'hurricane',
        threat: 'Hurricane / tropical storm',
        category: 'Natural hazard',
        likelihood,
        impact: 5,
        exposure: 'Coastal and low-lying zones face storm surge and wind; inland areas face wind, tornadoes, and prolonged power/water outages.',
        warningTime: 'Days (track and watches) to 24–36 h (warnings); landfall impacts then arrive over hours.',
        keyIndicators: 'NHC forecast cone and warnings, NWS Storm Surge Watch/Warning, local evacuation zones and orders, fuel and water supply status.',
        mitigations:
          'Know your evacuation zone and route; keep a hurricane kit (water, food, meds, documents, cash); board or shutter windows; secure lanai/outdoor items; have a generator plan with safe CO placement; document property beforehand; follow evacuation orders for surge zones.',
        evidence: `${decl !== null ? `${decl} FEMA-declared hurricane/tropical/coastal-storm event(s) for the county since ${fema?.sinceYear ?? 2005}. ` : ''}Active NWS alerts: ${alertText}.`,
        sources: 'OpenFEMA; NWS',
        confidence: decl !== null ? 'High' : likelihood !== null ? 'Medium' : 'None',
        notes: 'Inland counties can still see weakening storms and tornadoes; the score reflects county declaration history, not distance to the coast.',
      }),
    );
  }

  // ───────────────────────── 9. HAZMAT / industrial ─────────────────────────
  {
    const epa = facts.epa?.available ? facts.epa : null;
    const hasData = !!epa && epa.totalCount > 0;
    let likelihood: number | null = null;
    let confidence: Confidence = 'None';
    let exposure =
      'Unknown — no facility inventory was retrieved. Facilities with toxic-release inventories, pipelines, rail lines, and water-treatment chlorine supplies are typical concerns.';
    let evidence = 'No free, no-key HAZMAT/TRI facility inventory is wired into this build.';
    let sources = 'Gap — EPA ECHO/TRI and state DEQ not queried';

    if (hasData) {
      const triCount = epa.triCount ?? 0;
      const rmpCount = epa.rmpCount ?? 0;
      const nearestMi = n(epa.nearestMi);
      const total = epa.totalCount ?? 0;

      if (nearestMi !== null && nearestMi < 3 && (triCount > 0 || rmpCount > 0)) likelihood = 3;
      else if (nearestMi !== null && nearestMi < 5 && (triCount > 0 || rmpCount > 0)) likelihood = 2;
      else if (triCount > 0 || rmpCount > 0) likelihood = 2;
      else likelihood = 1;

      if (total > 10 && nearestMi !== null && nearestMi < 5) likelihood = Math.min(5, likelihood + 1);

      exposure = `${total} EPA-tracked facility(ies) within ${epa.radiusMi} mi; ${triCount} TRI reporter(s), ${rmpCount} RMP facility(ies). Nearest: ${epa.nearestName || '?'} at ${nearestMi ?? '?'} mi.`;
      evidence = `EPA ECHO query within ${epa.radiusMi} mi returned ${total} facilities (${triCount} TRI, ${rmpCount} RMP). Nearest ${epa.nearestName || 'facility'} at ${nearestMi ?? '?'} mi.`;
      sources = 'EPA ECHO facility search';
      confidence = triCount > 0 || rmpCount > 0 ? 'Medium' : 'Low';
    } else if (epa?.available && epa.totalCount === 0) {
      likelihood = 1;
      exposure = `No EPA-tracked facilities within ${epa.radiusMi} mi.`;
      evidence = `EPA ECHO query within ${epa.radiusMi} mi returned no facilities.`;
      sources = 'EPA ECHO facility search';
      confidence = 'Medium';
    }

    rows.push(
      row({
        id: 'hazmat',
        threat: 'HAZMAT / fixed-facility industrial release',
        category: 'Natural hazard',
        likelihood,
        impact: 4,
        exposure,
        warningTime: 'Minutes to hours; shelter-in-place is often the first instruction.',
        keyIndicators: 'Smell or visible plume, emergency-alert sirens, county CodeRED/IPAWS notices, chemical facility incident reports, pipeline markers.',
        mitigations:
          'Identify upwind and uphill routes; learn shelter-in-place (close windows/HVAC, seal a room, go to an interior room); keep goggles/N95; know how to report a spill; subscribe to local emergency notifications.',
        evidence,
        sources,
        confidence,
        notes: hasData
          ? 'EPA ECHO includes facilities reporting under TRI, RCRA, CAA, CWA and RMP. Actual release risk depends on chemical inventories, site compliance history and weather.'
          : 'Not scored. Next step: query EPA Envirofacts/TRI and state DEQ facility lists against the rings, plus local LEPC and pipeline-operator maps.',
      }),
    );
  }

  // ───────────────────────── 10. Nuclear facility ─────────────────────────
  {
    const has = osmCounts !== null;
    const count = osmCounts?.nuclear;
    const nearest = n(osmNearest.nuclear);
    const nucRadius = n(osm?.nuclearRadiusMi) ?? 80;
    let likelihood: number | null = null;
    let exposure = 'Unknown — OpenStreetMap facility scan unavailable.';
    let evidence = 'OpenStreetMap Overpass lookup failed; nuclear facilities were not assessed.';
    if (has) {
      if (count && count > 0) {
        likelihood = nearest !== null && nearest < 10 ? 2 : 1;
        exposure = `${count} nuclear power plant(s) within ${nucRadius} mi; nearest ${nearest ?? '?'} mi.`;
        evidence = `OpenStreetMap tags (power=plant, plant:source=nuclear) within ${nucRadius} mi.`;
      } else {
        likelihood = 1;
        exposure = `No nuclear power plants mapped within ${nucRadius} mi.`;
        evidence = `OpenStreetMap nuclear-plant query within ${nucRadius} mi returned no features.`;
      }
    }
    rows.push(
      row({
        id: 'nuclear',
        threat: 'Nuclear facility release (off-site)',
        category: 'Natural hazard',
        likelihood,
        impact: 5,
        exposure,
        warningTime: 'Minutes to hours; sirens and emergency-alert systems, then shelter or evacuate per officials.',
        keyIndicators: 'Plant sirens and FEMA alert tones, NRC event notifications, state radiation-monitoring readings, official shelter/evacuation orders.',
        mitigations:
          'Know whether you are inside a 10-mile plume-exposure EPZ or 50-mile ingestion pathway zone; keep KI only if directed by health authorities and within their guidance; plan shelter-in-place for a sealed interior room; keep a battery radio for EAS; know the designated reception center for your sector.',
        evidence,
        sources: 'OpenStreetMap (Overpass)',
        confidence: has ? 'Low' : 'None',
        notes:
          'Risk of a release is very low; the score reflects exposure and consequence, not likelihood of an accident. Confirm EPZ boundaries and plans with the state radiation-control program.',
      }),
    );
  }

  // ───────────────────────── 11. Dam failure ─────────────────────────
  {
    const nid = facts.dams?.available ? facts.dams : null;
    const has = osmCounts !== null || !!nid;
    const osmCount = osmCounts?.dam;
    const osmDamNearest = n(osmNearest.dam);
    let likelihood: number | null = null;
    let evidence = 'OpenStreetMap Overpass lookup failed; dams were not assessed.';
    let exposure = 'Unknown — dam inventory unavailable.';
    let sources = 'OpenStreetMap (Overpass); state dam-safety data not queried';
    let conf: Confidence = has ? 'Low' : 'None';

    if (nid) {
      // Prefer NID data
      const hc = nid.highCount ?? 0;
      const sc = nid.significantCount ?? 0;
      const total = nid.totalCount ?? 0;
      const nearDist = n(nid.nearestMi);

      if (hc > 0) {
        likelihood = nearDist !== null && nearDist < 5 ? 3 : nearDist !== null && nearDist < 10 ? 2 : 2;
      } else if (sc > 0) {
        likelihood = nearDist !== null && nearDist < 5 ? 2 : 1;
      } else if (total > 0) {
        likelihood = 1;
      } else {
        likelihood = 1;
      }

      exposure = `${total} NID dam(s) within ${nid.radiusMi} mi; ${hc} high-hazard, ${sc} significant. Nearest: ${nid.nearestName || '?'} at ${nearDist ?? '?'} mi (${nid.nearestHazard || '?'} hazard).`;
      evidence = `USACE NID query within ${nid.radiusMi} mi: ${total} dams, ${hc} high-hazard, ${sc} significant-hazard. Nearest ${nid.nearestName || 'dam'} at ${nearDist ?? '?'} mi.`;
      sources = 'USACE National Inventory of Dams (NID)';
      conf = hc > 0 ? 'Medium' : 'Low';
    } else if (osmCounts !== null) {
      if (osmCount && osmCount > 0) {
        likelihood = osmDamNearest !== null && osmDamNearest < 5 ? 2 : 1;
        exposure = `${osmCount} mapped dam(s) within ${outerMi} mi; nearest ${osmDamNearest ?? '?'} mi. Downstream inundation not evaluated.`;
        evidence = `OpenStreetMap waterway=dam features within ${outerMi} mi.`;
      } else {
        likelihood = 1;
        exposure = `No dams mapped within ${outerMi} mi in OSM.`;
        evidence = `OpenStreetMap dam query within ${outerMi} mi returned no features.`;
      }
    }

    rows.push(
      row({
        id: 'dam',
        threat: 'Dam failure / uncontrolled release',
        category: 'Natural hazard',
        likelihood,
        impact: 5,
        exposure,
        warningTime: 'Minutes to hours after a breach; days of antecedent flooding may precede it.',
        keyIndicators: 'Heavy rainfall over the watershed, state dam-safety incident notices, sudden drop or rise in downstream river level, emergency alerts.',
        mitigations:
          'Look up whether the home is in a mapped dam-breach inundation zone (state dam-safety office); identify high ground outside the valley; have a go-bag; register for local alerts; if you hear a rumble or see rapidly changing water, move uphill immediately.',
        evidence,
        sources,
        confidence: conf,
        notes: nid
          ? 'NID hazard classification reflects downstream consequences, not dam condition or failure probability. Check the state dam-safety database for EAP inundation maps.'
          : 'OSM dams are a proxy: hazard classification (High/Significant/Low), condition, and EAP inundation maps were not evaluated. Check the state dam-safety database and the National Inventory of Dams.',
      }),
    );
  }

  // ───────────────────────── 12. Utility / power outage ─────────────────────────
  {
    const has = osmCounts !== null;
    const subs = osmCounts?.substation;
    const plants = osmCounts?.powerplant;
    const hot = n(climate?.hotDays95PerYear);
    const freeze = n(climate?.freezeDays32PerYear);
    let likelihood: number | null = null;
    if (has) {
      likelihood = 3;
      if ((hot !== null && hot >= 45) || (freeze !== null && freeze >= 60)) likelihood = 4;
      if (activeSevereAlerts.length) likelihood = Math.max(likelihood, 4);
    }
    rows.push(
      row({
        id: 'utility-outage',
        threat: 'Extended utility outage (electric, gas)',
        category: 'Infrastructure',
        likelihood,
        impact: 4,
        exposure: `${has ? `${subs ?? 0} mapped substation(s) and ${plants ?? 0} power plant(s) within ${outerMi} mi — more nodes mean more failure points and more restoration resources. ` : ''}Loss of power also disables well pumps, sump pumps, HVAC, fuel pumps and many communications.`,
        warningTime: 'None for most faults; hours for forecast-driven pre-emptive shutoffs (wildfire, storm).',
        keyIndicators: 'Utility outage maps, NWS high-wind/ice/heat alerts, Public Safety Power Shutoff notices, local grid emergency declarations.',
        mitigations:
          'Keep a backup power plan matched to critical loads (fridge/freezer, medical devices, sump pump, communications); battery bank + generator with safe outdoor placement and CO alarm; spare fuel rotated; grid-down lighting; cash; know how to manually open garage doors; plan for medical-device power.',
        evidence: has
          ? `OpenStreetMap: ${subs ?? 0} substations, ${plants ?? 0} power plants within ${outerMi} mi. ${climate ? `Climate stress: ${hot ?? '—'} hot days (≥95°F)/yr and ${freeze ?? '—'} freeze days (≤32°F)/yr.` : ''} Active NWS alerts: ${alertText}.`
          : 'OpenStreetMap utility scan unavailable.',
        sources: 'OpenStreetMap (Overpass); Open-Meteo ERA5 archive; NWS',
        confidence: has ? 'Low' : 'None',
        notes: 'Likelihood is a climate- and alert-driven baseline; utility reliability data (SAIDI/SAIFI) is not included.',
      }),
    );
  }

  // ───────────────────────── 13. Water supply ─────────────────────────
  {
    const has = osmCounts !== null;
    const works = osmCounts?.water;
    const nearest = n(osmNearest.water);
    const freeze = n(climate?.freezeDays32PerYear);
    let likelihood: number | null = null;
    if (has) {
      likelihood = 2;
      if (freeze !== null && freeze >= 60) likelihood = 3;
      if (!works) likelihood = 3;
    }
    rows.push(
      row({
        id: 'water-supply',
        threat: 'Water supply / treatment disruption',
        category: 'Infrastructure',
        likelihood,
        impact: 4,
        exposure: `${has ? `${works ?? 0} water-treatment facility(ies) mapped within ${outerMi} mi${nearest !== null ? `, nearest ${nearest} mi` : ''}. ` : ''}Most households depend on a single pressurized system; boil-water notices and pump-power loss are the common failure modes.`,
        warningTime: 'Hours to days for contamination; none for earthquake or main breaks.',
        keyIndicators: 'Boil-water notices, loss of pressure, discolored water, utility service alerts, flooding at treatment plants.',
        mitigations:
          'Store 1 gallon per person per day for at least 14 days (plus pets); keep a gravity/pump water filter and purification (unscented bleach or tablets); know how to shut off the main and drain pipes before a freeze; identify a backup source (well, spring, rainwater) and its treatment plan.',
        evidence: has
          ? `OpenStreetMap water_works within ${outerMi} mi: ${works ?? 0} (nearest ${nearest ?? '—'} mi). ${climate ? `Freeze exposure: ${climate.freezeDays32PerYear} days/yr ≤32°F.` : ''}`
          : 'OpenStreetMap water-works scan unavailable.',
        sources: 'OpenStreetMap (Overpass); Open-Meteo ERA5 archive',
        confidence: has ? 'Low' : 'None',
        notes: 'Water-system vulnerability assessments (EPA VSAT) and source-water protection plans are not public in every state; check with the utility.',
      }),
    );
  }

  // ───────────────────────── 14. Medical access ─────────────────────────
  {
    const has = osmCounts !== null;
    const count = osmCounts?.hospital;
    const nearest = n(osmNearest.hospital);
    let likelihood: number | null = null;
    let confidence: Confidence = 'Low';
    if (has) {
      if (count && count > 0 && nearest !== null) {
        likelihood = nearest > 30 ? 4 : nearest > 15 ? 3 : 2;
        confidence = 'Medium';
      } else if (count === 0) {
        likelihood = 4;
      }
    }
    rows.push(
      row({
        id: 'medical-access',
        threat: 'Medical access failure (injury, chronic care, medications)',
        category: 'Access & resources',
        likelihood,
        impact: 5,
        exposure: has
          ? `${count ?? 0} hospital(s) within ${outerMi} mi${nearest !== null ? `; nearest ${nearest} mi straight-line` : ''}. Trauma-center status and emergency-department capacity are not verified.`
          : 'Hospital scan unavailable.',
        warningTime: 'Not applicable — depends on the medical event; road blockage or prolonged outages can delay care.',
        keyIndicators: 'Nearest emergency department and Level I/II trauma center, EMS response times, hospital diversion status, road closures, pharmacy hours.',
        mitigations:
          'Keep 30–90 days of prescriptions and a medication list; first-aid and CPR training; a stocked trauma kit including tourniquets; know two routes to the nearest ED and the nearest trauma center; plan for power-dependent medical devices; identify urgent-care and pharmacy backups.',
        evidence: has
          ? `OpenStreetMap hospitals within ${outerMi} mi: ${count ?? 0}; nearest ${nearest ?? '—'} mi.`
          : 'OpenStreetMap hospital scan unavailable.',
        sources: 'OpenStreetMap (Overpass)',
        confidence,
        notes: 'Straight-line distance underestimates drive time in rural areas. Verify trauma-center designation and closures with state health department data.',
      }),
    );
  }

  // ───────────────────────── 15. Food / supply chain ─────────────────────────
  {
    const has = osmCounts !== null;
    const sup = osmCounts?.supermarket;
    const conv = osmCounts?.convenience;
    const nearest = n(osmNearest.supermarket);
    let likelihood: number | null = null;
    if (has) {
      if (!sup) likelihood = 4;
      else if (nearest !== null && nearest > 10) likelihood = 4;
      else if (nearest !== null && nearest > 5) likelihood = 3;
      else likelihood = 2;
    }
    rows.push(
      row({
        id: 'food-supply',
        threat: 'Food supply / grocery access disruption',
        category: 'Access & resources',
        likelihood,
        impact: 3,
        exposure: has
          ? `${sup ?? 0} supermarket(s) and ${conv ?? 0} convenience store(s) mapped within ${outerMi} mi${nearest !== null ? `; nearest full grocery ${nearest} mi` : ''}. Just-in-time store inventory typically lasts 2–3 days of heavy demand.`
          : 'Retail food scan unavailable.',
        warningTime: 'Panic buying can empty shelves within hours of a credible forecast; truck deliveries resume in days after an outage.',
        keyIndicators: 'Empty shelves or purchase limits, fuel shortages affecting trucking, road closures, utility outages at warehouses and stores, NWS warnings.',
        mitigations:
          'Keep a 14-day pantry based on foods you already eat and rotate it; extra water; manual can opener, camping stove and fuel (ventilated use only); garden and food-preservation skills; know which stores take cash and which have generators; keep a shopping plan for day one of a forecast event.',
        evidence: has
          ? `OpenStreetMap: supermarkets ${sup ?? 0}, convenience stores ${conv ?? 0}, hardware/DIY stores ${osmCounts?.hardware ?? 0} within ${outerMi} mi; nearest supermarket ${nearest ?? '—'} mi.`
          : 'OpenStreetMap retail scan unavailable.',
        sources: 'OpenStreetMap (Overpass)',
        confidence: has ? 'Medium' : 'None',
        notes: 'OSM store coverage is good in urban areas and weaker in rural ones; confirm the nearest full-service grocery yourself.',
      }),
    );
  }

  // ───────────────────────── 16. Fuel ─────────────────────────
  {
    const has = osmCounts !== null;
    const count = osmCounts?.fuel;
    const nearest = n(osmNearest.fuel);
    let likelihood: number | null = null;
    if (has) {
      if (!count) likelihood = 4;
      else if (nearest !== null && nearest > 15) likelihood = 4;
      else if (nearest !== null && nearest > 5) likelihood = 3;
      else likelihood = 2;
    }
    rows.push(
      row({
        id: 'fuel',
        threat: 'Fuel supply disruption',
        category: 'Access & resources',
        likelihood,
        impact: 3,
        exposure: has
          ? `${count ?? 0} fuel station(s) mapped within ${outerMi} mi${nearest !== null ? `; nearest ${nearest} mi` : ''}. Station fuel depends on electricity and truck deliveries.`
          : 'Fuel station scan unavailable.',
        warningTime: 'Hours to days during a regional event; price spikes can be immediate.',
        keyIndicators: 'Station closures or bagged pumps, tanker-delivery disruptions, refinery or pipeline outages, utility power status, evacuation traffic.',
        mitigations:
          'Keep vehicles at least half full and rotate stored fuel safely; know the nearest stations with backup generators; keep a paid siphon-free can for small engines; consider alternate transport (bike, e-bike); keep cash for stations without card connectivity.',
        evidence: has
          ? `OpenStreetMap amenity=fuel within ${outerMi} mi: ${count ?? 0}; nearest ${nearest ?? '—'} mi.`
          : 'OpenStreetMap fuel scan unavailable.',
        sources: 'OpenStreetMap (Overpass)',
        confidence: has ? 'Medium' : 'None',
        notes: '',
      }),
    );
  }

  // ───────────────────────── 17. Communications ─────────────────────────
  {
    const has = osmCounts !== null;
    const towers = osmCounts?.commtower;
    const likelihood = has ? (towers ? 2 : 3) : null;
    rows.push(
      row({
        id: 'comms',
        threat: 'Communications outage (cellular, internet, broadcast)',
        category: 'Infrastructure',
        likelihood,
        impact: 3,
        exposure: has
          ? `${towers ?? 0} communications tower(s) mapped within ${outerMi} mi. Cell sites depend on grid power and backhaul; internet and VoIP fail together.`
          : 'Communications infrastructure scan unavailable.',
        warningTime: 'Immediate; usually restored within hours to days depending on damage and fuel for backup generators.',
        keyIndicators: 'No service indicator, NWS/emergency alerts on broadcast radio, carrier outage maps, power status at home and nearby sites.',
        mitigations:
          'Keep a battery or hand-crank NOAA weather radio with SAME; family reunion plan with an out-of-region text contact; satellite messenger for remote areas; power banks and car charging; printed contact list and maps; know which local radio stations carry EAS.',
        evidence: has
          ? `OpenStreetMap communication towers within ${outerMi} mi: ${towers ?? 0}. Active NWS alerts: ${alertText}.`
          : 'OpenStreetMap communications-tower scan unavailable.',
        sources: 'OpenStreetMap (Overpass)',
        confidence: has ? 'Low' : 'None',
        notes: 'OSM tower tagging is incomplete; FCC coverage data is not wired into this build.',
      }),
    );
  }

  // ───────────────────────── 18. Transportation ─────────────────────────
  {
    const has = osmCounts !== null;
    const airports = osmCounts?.airport;
    const rail = osmCounts?.rail;
    rows.push(
      row({
        id: 'transport',
        threat: 'Transportation blockage / egress disruption',
        category: 'Infrastructure',
        likelihood: has ? 2 : null,
        impact: 3,
        exposure: has
          ? `${airports ?? 0} airport(s)/airfield(s) and ${rail ?? 0} rail station(s) within ${outerMi} mi. Bridges, overpasses and major roads are the choke points for evacuation.`
          : 'Transportation scan unavailable.',
        warningTime: 'Hours to days for flooding, ice, debris or security closures.',
        keyIndicators: 'State DOT road conditions and closures, NWS warnings, bridge and tunnel incidents, rail-service notices, evacuation orders.',
        mitigations:
          'Map two egress routes in opposite directions plus a rally point outside the hazard; keep a paper road atlas; maintain vehicle fuel and a car emergency kit; know which low-water crossings and bridges flood first; pre-identify a walkable fallback from home.',
        evidence: has
          ? `OpenStreetMap: ${airports ?? 0} aerodromes, ${rail ?? 0} rail stations within ${outerMi} mi.`
          : 'OpenStreetMap transportation scan unavailable.',
        sources: 'OpenStreetMap (Overpass); state DOT not queried',
        confidence: has ? 'Low' : 'None',
        notes: 'Road-network connectivity, bridge condition and evacuation-route designations are not evaluated in this build.',
      }),
    );
  }

  // ───────────────────────── 19. Civil unrest / crime ─────────────────────────
  {
    const cr = facts.crime?.available ? facts.crime : null;
    const ratio = cr?.vsNationalViolent != null ? cr.vsNationalViolent / 100 : null;
    const crimeLk = ratio === null ? null : ratio < 0.6 ? 1 : ratio < 1.2 ? 2 : ratio < 2 ? 3 : 4;
    rows.push(
      row({
        id: 'civil-unrest',
        threat: 'Civil unrest / crime',
        category: 'Security & human-caused',
        likelihood: crimeLk,
        impact: 4,
        exposure: cr
          ? `County reported-offense rate: ${cr.violentPer100k} violent and ${cr.propertyPer100k} property crimes per 100,000 residents (FBI CDE ${cr.year}; agencies covering ${cr.coveragePct}% of the county). Area population approx. ${(facts.population?.totalPopOuterRing ?? 0).toLocaleString()} within ${outerMi} mi.`
          : hasOsm(osmCounts)
            ? `Area population approx. ${(facts.population?.totalPopOuterRing ?? 0).toLocaleString()} within ${outerMi} mi; density and transience affect unrest potential. Crime statistics were not retrieved.`
            : 'Crime statistics were not retrieved.',
        warningTime: 'Hours to days (demonstrations and planned events are often announced); crimes are mostly sudden.',
        keyIndicators:
          'Local protest or strike announcements, active-shooter/emergency alerts, curfews, elevated local crime reports, tense local politics or trials.',
        mitigations:
          'Learn the local crime pattern from the police department open-data portal; harden home entry and lighting; avoid crowds and flashpoints; keep situational awareness and an exit plan; maintain neighbors network and communications plan; document valuables (photos, serial numbers).',
        evidence: cr
          ? `FBI Crime Data Explorer county offenses (${cr.year}, window ${cr.window}): ${cr.violentPer100k} violent and ${cr.propertyPer100k} property crimes per 100,000 — ${cr.vsNationalViolent}% of the US violent rate (${cr.national?.violentPer100k}) and ${cr.vsNationalProperty}% of the US property rate (${cr.national?.propertyPer100k}); ${cr.agencies} reporting agency(ies) covering ${cr.coveragePct}% of residents; 5-year totals ${cr.violent5y.toLocaleString('en-US')} violent / ${cr.property5y.toLocaleString('en-US')} property.`
          : 'No free, no-key crime or unrest feed is wired into this build.',
        sources: cr
          ? 'FBI Crime Data Explorer county offenses (Zenodo 23772522 compilation, CC-BY-4.0; bundled snapshot)'
          : 'Gap — FBI Crime Data Explorer (free key) or local open-data portal not wired',
        confidence: cr ? (cr.coveragePct >= 80 ? 'Medium' : 'Low') : 'None',
        notes: cr
          ? `Likelihood set from the county violent-crime rate relative to the US rate (<60% → 1, <120% → 2, <200% → 3, else 4). Reported offenses are what police reported, not a census of crime; coverage and reporting practices vary by agency. Crime is a county-level proxy — neighbourhood patterns differ.`
          : 'Not scored. Next step: query the FBI Crime Data Explorer API (free api.data.gov key) or the local police department Socrata/ArcGIS open-data portal for the county.',
      }),
    );
  }

  // ───────────────────────── NRI confidence adjustments ─────────────────────────
  {
    const nri = facts.nri?.available ? facts.nri : null;
    if (nri?.hazards) {
      const nriMap: Record<string, string> = {
        'Tornado': 'tornado',
        'Earthquake': 'earthquake',
        'Hurricane': 'hurricane',
        'Riverine flooding': 'flood',
        'Coastal flooding': 'flood',
        'Wildfire': 'wildfire',
        'Strong wind': 'severe-storm',
        'Hail': 'severe-storm',
        'Lightning': 'severe-storm',
        'Winter weather': 'winter-storm',
        'Ice storm': 'winter-storm',
        'Cold wave': 'winter-storm',
        'Heat wave': 'extreme-heat',
        'Landslide': 'flood', // landslide proximity to flood
      };
      const ratingRank = (r: string | null): number => {
        if (!r) return 0;
        const s = r.toLowerCase();
        if (s.includes('very high')) return 5;
        if (s.includes('relatively high')) return 4;
        if (s.includes('relatively moderate')) return 3;
        if (s.includes('relatively low')) return 2;
        if (s.includes('very low')) return 1;
        return 0;
      };

      for (const [hazLabel, rowId] of Object.entries(nriMap)) {
        const rating = nri.hazards[hazLabel];
        const rank = ratingRank(rating);
        if (rank === 0) continue;
        const target = rows.find((r) => r.id === rowId);
        if (!target) continue;
        // Boost confidence if NRI corroborates
        if (target.confidence === 'None' || target.confidence === 'Low') {
          if (rank >= 3) target.confidence = 'Medium';
          else if (target.confidence === 'None') target.confidence = 'Low';
        }
        // Append NRI citation
        const nriNote = `NRI ${hazLabel} risk: ${rating}.`;
        if (!target.evidence.includes('NRI')) {
          target.evidence = `${target.evidence} ${nriNote}`;
        }
        if (!target.sources.includes('NRI')) {
          target.sources = `${target.sources}; FEMA NRI`;
        }
      }
    }
  }

  // ───────────────────────── Extended facts: evidence enrichment ─────────────────────────
  {
    const target = (id: string) => rows.find((r) => r.id === id);
    const addSource = (r: ThreatRow, source: string) => {
      if (!r.sources.includes(source)) r.sources = `${r.sources}; ${source}`;
    };

    // Environmental health → HAZMAT (air quality)
    const env = facts.environment;
    if (env?.air?.usAqi != null) {
      const haz = target('hazmat');
      if (haz) {
        const aq = env.air;
        haz.evidence = `${haz.evidence} Current air quality near the study center: US AQI ${aq.usAqi}${aq.category ? ` (${aq.category})` : ''}${aq.pm25 != null ? `, PM2.5 ${aq.pm25} µg/m³` : ''}${aq.ozone != null ? `, ozone ${aq.ozone} µg/m³` : ''}.`.trim();
        addSource(haz, 'Open-Meteo Air Quality');
        if (haz.confidence === 'None') haz.confidence = 'Low';
      }
    }

    // Walkable access, stock heuristics → food, fuel, medical
    const sus = facts.sustainment;
    if (sus?.available) {
      const food = target('food-supply');
      if (food) {
        const c = sus.counts?.supermarket;
        if (c) {
          food.evidence = `${food.evidence} Walkable access: ${c['1']} supermarket(s) within 1 mi, ${c['2']} within 2 mi, ${c['5']} within 5 mi.`;
        }
        if (sus.foodBufferDays != null) food.evidence = `${food.evidence} Heuristic retail food buffer (stores within 5 mi): ~${sus.foodBufferDays} day(s) of normal demand.`;
        if (sus.peoplePerSupermarket5Mi != null) food.evidence = `${food.evidence} ~${Number(sus.peoplePerSupermarket5Mi).toLocaleString('en-US')} residents per supermarket within 5 mi.`;
        addSource(food, 'US Census / ACS; OpenStreetMap ring counts');
      }
      const fuelRow = target('fuel');
      if (fuelRow) {
        const c = sus.counts?.fuel;
        if (c) {
          fuelRow.evidence = `${fuelRow.evidence} Walkable access: ${c['1']} station(s) within 1 mi, ${c['2']} within 2 mi, ${c['5']} within 5 mi.`;
        }
        if (sus.fuelBufferDays != null) fuelRow.evidence = `${fuelRow.evidence} Heuristic fuel buffer (stations within 5 mi): ~${sus.fuelBufferDays} day(s) of normal demand.`;
        addSource(fuelRow, 'US Census / ACS; OpenStreetMap ring counts');
      }
      const med = target('medical-access');
      if (med) {
        if (sus.hospitalBeds) {
          med.evidence = `${med.evidence} Bed count from OSM tags: ${Number(sus.hospitalBeds).toLocaleString('en-US')} bed(s)${sus.bedsPer1000 != null ? ` (${sus.bedsPer1000} per 1,000 residents)` : ''}.`;
          addSource(med, 'OpenStreetMap bed tags');
        }
        const c = sus.counts?.hospital;
        if (c && c['1'] > 0 && med.confidence === 'Low') med.confidence = 'Medium';
      }
    }

    // Strategic assets → comms & transport
    const assets = facts.assets;
    if (assets?.ham?.available && assets.ham.totalCount > 0) {
      const comms = target('comms');
      if (comms) {
        const bands = Object.entries(assets.ham.bands || {})
          .sort((a, b) => Number(b[1]) - Number(a[1]))
          .slice(0, 3)
          .map(([b, n]) => `${b} (${n})`)
          .join(', ');
        comms.evidence = `${comms.evidence} ${assets.ham.totalCount} amateur-radio repeater(s) in range${bands ? ` — ${bands}` : ''}; nearest ${assets.ham.nearestCallsign || '—'}${assets.ham.nearestMi != null ? ` at ${assets.ham.nearestMi} mi` : ''}.`;
        addSource(comms, 'Hearham repeater list');
        if (assets.ham.totalCount >= 2 && comms.confidence === 'Low') comms.confidence = 'Medium';
      }
    }
    const tac = facts.tactical;
    if (tac?.available) {
      const tr = target('transport');
      if (tr) {
        const q = (tac.quadrants || {}) as Record<string, number>;
        tr.evidence = `${tr.evidence} Major roads (motorway/trunk/primary): ${tac.roadCount ?? 0} route(s) from ${['N', 'E', 'S', 'W'].filter((d) => (q[d] || 0) > 0).join('/') || '—'}; ${tac.bridgeCount ?? 0} bridge crossing(s) mapped.`;
        addSource(tr, 'OpenStreetMap tactical scan');
        if (tr.confidence === 'Low') tr.confidence = 'Medium';
      }
    }

    // Population pressure → civil unrest / crime
    const pressure = facts.pressure;
    if (pressure?.available) {
      const cu = target('civil-unrest');
      if (cu) {
        cu.evidence = `${cu.evidence} Population pressure model: index ${pressure.pressureIndex}/100 (${pressure.band}); ${Number(pressure.centersCount ?? 0)} settlements ≥5,000 within ${pressure.radiusMi} mi${pressure.nearestMajor ? `; nearest major metro ${pressure.nearestMajor.name} (${Number(pressure.nearestMajor.population).toLocaleString('en-US')}) at ${pressure.nearestMajor.distanceMi} mi to the ${pressure.nearestMajor.bearing}` : ''}; highest inbound pressure from ${pressure.highestSector?.sector || '—'} (${pressure.highestSector?.sharePct ?? 0}%).`;
        addSource(cu, 'Wikidata population centers; Golden Horde gravity model');
      }
    }
  }

  return rows;
}

function hasOsm(osmCounts: Record<string, number> | null): boolean {
  return osmCounts !== null;
}
