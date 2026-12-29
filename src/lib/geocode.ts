import type { AddressParts, GeocodeInput, StudyLocation } from '../types';
import { fetchJson } from './util';

/**
 * Geocoding chain (all free, no API key):
 *   1. US Census Geocoder (structured address match) — JSONP so it works from the
 *      browser even though the endpoint does not send CORS headers. Best source
 *      for US street addresses; knows house-number ranges that OSM often lacks.
 *   2. Nominatim structured search, then free-form search (OpenStreetMap).
 *   3. Photon (OpenStreetMap, komoot) — street-level match, validated against the
 *      street name and ZIP so unrelated hits are rejected.
 *   4. Nominatim ZIP / city centroid — last resort; result is flagged approximate.
 * Outside the US, steps 2–4 are used.
 */

const STATE_NAME_TO_CODE: Record<string, string> = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO',
  Connecticut: 'CT', Delaware: 'DE', 'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA',
  Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY',
  Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN',
  Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH',
  'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND',
  Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI',
  'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT',
  Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY',
  'Puerto Rico': 'PR', Guam: 'GU', 'Virgin Islands': 'VI', 'American Samoa': 'AS',
  'Northern Mariana Islands': 'MP',
};
const US_CODES = new Set(Object.values(STATE_NAME_TO_CODE));

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const CENSUS = 'https://geocoding.geo.census.gov/geocoder/locations';
const PHOTON = 'https://photon.komoot.io/api/';

/** Return the 2-letter US state code if the value is a US state name or code. */
export function usStateCode(value?: string): string | undefined {
  if (!value) return undefined;
  const v = value.trim();
  if (!v) return undefined;
  const up = v.toUpperCase();
  if (US_CODES.has(up)) return up;
  const hit = Object.keys(STATE_NAME_TO_CODE).find((name) => name.toLowerCase() === v.toLowerCase());
  return hit ? STATE_NAME_TO_CODE[hit] : undefined;
}

/** Compose the structured address fields into one readable line. */
export function composeAddress(parts: AddressParts): string {
  const street = [parts.street1?.trim(), parts.street2?.trim()].filter(Boolean).join(', ');
  const stateZip = [parts.state?.trim(), parts.zip?.trim()].filter(Boolean).join(' ');
  const cityState = [parts.city?.trim(), stateZip].filter(Boolean).join(', ');
  return [street, cityState].filter(Boolean).join(', ');
}

function cleanParts(parts: AddressParts): AddressParts {
  const out: AddressParts = {
    street1: (parts.street1 || '').trim(),
    city: (parts.city || '').trim(),
    state: (parts.state || '').trim(),
  };
  if (parts.street2?.trim()) out.street2 = parts.street2.trim();
  if (parts.zip?.trim()) out.zip = parts.zip.trim();
  return out;
}

/** Accepts "lat, lon" text (used for pasted strings / legacy values). */
export function parseLatLon(input: string): { lat: number; lon: number } | null {
  const m = input.trim().match(/^(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

function deriveStateCode(address: Record<string, string>): string | undefined {
  const iso = address['ISO3166-2-lvl4'] || address['ISO3166-2-lvl6'] || '';
  const m = iso.match(/^US-([A-Z]{2})$/);
  if (m) return m[1];
  if (address.state) {
    const c = usStateCode(address.state);
    if (c) return c;
  }
  if (address.state_code) return address.state_code.toUpperCase();
  return undefined;
}

function buildLocation(
  input: string,
  lat: number,
  lon: number,
  displayName: string,
  address: Record<string, string>,
  resolvedBy: string,
): StudyLocation {
  const countryCode = (address.country_code || '').toLowerCase() || undefined;
  return {
    input,
    displayName,
    lat,
    lon,
    address,
    city:
      address.city || address.town || address.village || address.hamlet || address.municipality || undefined,
    county: address.county || address['county, district'] || address.district || undefined,
    state: address.state || undefined,
    stateCode: deriveStateCode(address),
    postcode: address.postcode || undefined,
    country: address.country || undefined,
    countryCode,
    resolvedBy,
  };
}

// ───────────────────────── JSONP for the Census geocoder ─────────────────────────

function censusJsonp(url: string, timeoutMs = 18000): Promise<any> {
  return new Promise((resolve, reject) => {
    const cb = `__areaStudyCb_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    const w = window as any;
    let settled = false;
    const script = document.createElement('script');
    const cleanup = () => {
      try {
        delete w[cb];
      } catch {
        w[cb] = undefined;
      }
      script.remove();
      clearTimeout(timer);
    };
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Census geocoder timed out'));
    }, timeoutMs);
    w[cb] = (data: any) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(data);
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Census geocoder could not be loaded'));
    };
    script.src = `${url}${url.includes('?') ? '&' : '?'}callback=${cb}`;
    document.head.appendChild(script);
  });
}

interface CensusMatch {
  lat: number;
  lon: number;
  matched: string;
}

async function censusLookup(parts: AddressParts, stateCode: string): Promise<CensusMatch | null> {
  const pick = (d: any): CensusMatch | null => {
    const m = d?.result?.addressMatches?.[0];
    if (m?.coordinates && Number.isFinite(m.coordinates.x) && Number.isFinite(m.coordinates.y)) {
      return { lat: m.coordinates.y, lon: m.coordinates.x, matched: m.matchedAddress || '' };
    }
    return null;
  };

  // Structured endpoint: best with separate fields.
  try {
    const qs = new URLSearchParams({
      street: parts.street1,
      city: parts.city,
      state: stateCode,
      benchmark: 'Public_AR_Current',
      format: 'json',
    });
    if (parts.zip) qs.set('zip', parts.zip);
    const hit = pick(await censusJsonp(`${CENSUS}/address?${qs}`));
    if (hit) return hit;
  } catch {
    /* try next method */
  }

  // One-line endpoint fallback.
  try {
    const qs = new URLSearchParams({
      address: composeAddress(parts),
      benchmark: 'Public_AR_Current',
      format: 'json',
    });
    const hit = pick(await censusJsonp(`${CENSUS}/onelineaddress?${qs}`));
    if (hit) return hit;
  } catch {
    /* ignore */
  }
  return null;
}

// ───────────────────────── Nominatim / Photon helpers ─────────────────────────

async function nominatimSearch(params: Record<string, string>): Promise<any[]> {
  const qs = new URLSearchParams({ ...params, format: 'jsonv2', addressdetails: '1', limit: '1' });
  try {
    const r = await fetchJson<any[]>(`${NOMINATIM}/search?${qs}`, { timeoutMs: 25000 });
    return Array.isArray(r) ? r : [];
  } catch {
    return [];
  }
}

async function reverseNominatim(lat: number, lon: number): Promise<{ display_name?: string; address?: Record<string, string> } | null> {
  try {
    return await fetchJson<any>(
      `${NOMINATIM}/reverse?lat=${lat}&lon=${lon}&format=jsonv2&addressdetails=1&zoom=14`,
      { timeoutMs: 20000 },
    );
  } catch {
    return null;
  }
}

const STREET_STOPWORDS = new Set([
  'st', 'street', 'ave', 'avenue', 'av', 'blvd', 'boulevard', 'rd', 'road', 'dr', 'drive', 'ln', 'lane',
  'ct', 'court', 'way', 'cir', 'circle', 'pkwy', 'parkway', 'hwy', 'highway', 'ter', 'terrace', 'pl', 'place',
  'loop', 'trl', 'trail', 'n', 's', 'e', 'w', 'north', 'south', 'east', 'west', 'ne', 'nw', 'se', 'sw',
  'apt', 'unit', 'ste', 'suite', '#',
]);

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** True when a Photon street/name hit actually corresponds to the street the user typed. */
function streetTokensMatch(street1: string, hitName: string): boolean {
  const target = tokens(street1).filter((t) => !/^\d+[a-z]?$/.test(t) && !STREET_STOPWORDS.has(t));
  if (!target.length) return true;
  const nameTokens = new Set(tokens(hitName));
  if (!nameTokens.has(target[0])) return false;
  const matched = target.filter((t) => nameTokens.has(t)).length;
  return matched >= Math.min(2, target.length);
}

function photonToLocation(f: any, parts: AddressParts, stateCode: string | undefined, resolvedBy: string): StudyLocation | null {
  const coords = f?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const lon = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const p = f.properties || {};
  const countryCode = String(p.countrycode || '').toLowerCase();
  const address: Record<string, string> = {};
  if (p.housenumber) address.house_number = String(p.housenumber);
  const road = p.street || p.name;
  if (road) address.road = String(road);
  const city = p.city || p.town || p.village || p.district;
  if (city) address.city = String(city);
  if (p.county) address.county = String(p.county);
  if (p.state) address.state = String(p.state);
  if (p.postcode) address.postcode = String(p.postcode);
  if (p.country) address.country = String(p.country);
  if (countryCode) address.country_code = countryCode;
  if (stateCode) address.state_code = stateCode;

  const loc = buildLocation(composeAddress(parts), lat, lon, composeAddress(parts), address, resolvedBy);
  loc.parts = parts;
  if (!loc.stateCode && stateCode) loc.stateCode = stateCode;
  loc.city = loc.city || parts.city;
  loc.postcode = loc.postcode || parts.zip;
  return loc;
}

async function photonLookup(parts: AddressParts, stateCode: string | undefined): Promise<StudyLocation | null> {
  let features: any[] = [];
  try {
    const d = await fetchJson<any>(`${PHOTON}?q=${encodeURIComponent(composeAddress(parts))}&limit=8`, { timeoutMs: 22000 });
    features = Array.isArray(d?.features) ? d.features : [];
  } catch {
    return null;
  }
  if (!features.length) return null;

  const zip = parts.zip || '';
  const city = parts.city.toLowerCase();
  const score = (f: any): number => {
    const p = f.properties || {};
    let s = 0;
    if (zip && String(p.postcode || '') === zip) s += 4;
    if (city && String(p.city || p.town || p.village || p.district || '').toLowerCase() === city) s += 2;
    if (String(p.countrycode || '').toLowerCase() === 'us') s += 1;
    if (p.housenumber) s += 1;
    return s;
  };

  const candidates = [...features].sort((a, b) => score(b) - score(a));
  for (const f of candidates) {
    const p = f.properties || {};
    if (zip && p.postcode && String(p.postcode) !== zip) continue;
    const nm = String(p.name || p.street || '');
    if (!streetTokensMatch(parts.street1, nm)) continue;
    const hasNumber = !!p.housenumber;
    const loc = photonToLocation(
      f,
      parts,
      stateCode,
      hasNumber ? 'OpenStreetMap via Photon (address match)' : 'OpenStreetMap via Photon (street-level match)',
    );
    if (!loc) continue;
    if (!hasNumber) {
      loc.approximate = true;
      loc.geocodeNote = `house number not found; pinned at street level (${nm})`;
    }
    return loc;
  }
  return null;
}

async function looseFallback(parts: AddressParts, stateCode: string | undefined): Promise<StudyLocation | null> {
  const zip = parts.zip || '';
  const city = parts.city;
  const state = parts.state;
  const attempts: { params: Record<string, string>; note: string }[] = [];
  if (zip && stateCode) attempts.push({ params: { postalcode: zip, country: 'United States' }, note: `ZIP ${zip} centroid — exact address not matched` });
  if (zip && !stateCode) attempts.push({ params: { postalcode: zip }, note: `postal code ${zip} centroid — exact address not matched` });
  if (city && state) attempts.push({ params: { city, state }, note: `${city}, ${state} centroid — exact address not matched` });
  if (!zip && city && stateCode) attempts.push({ params: { city, country: 'United States' }, note: `${city} centroid — exact address not matched` });

  for (const a of attempts) {
    const r = await nominatimSearch(a.params);
    if (!r.length) continue;
    const x = r[0];
    const lat = Number(x.lat);
    const lon = Number(x.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const addr: Record<string, string> = { ...(x.address || {}) };
    if (stateCode) addr.state_code = stateCode;
    const loc = buildLocation(composeAddress(parts), lat, lon, composeAddress(parts), addr, 'Nominatim (approximate fallback)');
    loc.parts = parts;
    loc.approximate = true;
    loc.geocodeNote = a.note;
    if (!loc.stateCode && stateCode) loc.stateCode = stateCode;
    if (!loc.postcode && zip) loc.postcode = zip;
    return loc;
  }
  return null;
}

// ───────────────────────── Public API ─────────────────────────

/** Geocode a structured address or explicit coordinates. */
export async function geocode(input: GeocodeInput): Promise<StudyLocation> {
  if (input.mode === 'coords') {
    const { lat, lon } = input;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      throw new Error('Enter a valid latitude (-90 to 90) and longitude (-180 to 180).');
    }
    const inputLabel = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    let displayName = inputLabel;
    let address: Record<string, string> = {};
    let resolvedBy = 'coordinates';
    const rev = await reverseNominatim(lat, lon);
    if (rev && rev.display_name) {
      displayName = rev.display_name;
      address = rev.address || {};
      resolvedBy = 'coordinates + OpenStreetMap reverse geocode';
    }
    return buildLocation(inputLabel, lat, lon, displayName, address, resolvedBy);
  }

  const parts = cleanParts(input.parts);
  if (!parts.street1) throw new Error('Enter a street address (street 1).');
  if (!parts.city) throw new Error('Enter a city.');
  if (!parts.state) throw new Error('Enter a state or province/region.');
  const composed = composeAddress(parts);
  const stateCode = usStateCode(parts.state);

  // 1) US Census — authoritative address-range match for US addresses.
  if (stateCode) {
    const match = await censusLookup(parts, stateCode);
    if (match) {
      const rev = await reverseNominatim(match.lat, match.lon);
      const address: Record<string, string> = { ...(rev?.address || {}) };
      address.country_code = address.country_code || 'us';
      address.state_code = address.state_code || stateCode;
      if (!address.postcode && parts.zip) address.postcode = parts.zip;
      if (!address.city) address.city = parts.city;
      address.house_number = parts.street1.match(/^\s*(\d+[A-Za-z]?)\b/)?.[1] || address.house_number || '';
      address.road = address.road || parts.street1.replace(/^\s*\d+[A-Za-z]?\s+/, '');

      const loc = buildLocation(composed, match.lat, match.lon, composed, address, 'US Census geocoder (address match)');
      loc.parts = parts;
      loc.matchedAddress = match.matched;
      loc.approximate = false;
      if (!loc.stateCode) loc.stateCode = stateCode;
      if (!loc.postcode && parts.zip) loc.postcode = parts.zip;
      if (!loc.county && parts.city) {
        // county is filled from reverse geocode when available; leave undefined otherwise
      }
      return loc;
    }
  }

  // 2) Nominatim structured, then free-form.
  const structured: Record<string, string> = { street: parts.street1, city: parts.city, state: parts.state };
  if (parts.zip) structured.postalcode = parts.zip;
  let rows = await nominatimSearch(structured);
  if (!rows.length) {
    rows = await nominatimSearch({ q: composed });
  }
  if (rows.length) {
    const x = rows[0];
    const lat = Number(x.lat);
    const lon = Number(x.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      const loc = buildLocation(composed, lat, lon, x.display_name || composed, x.address || {}, 'Nominatim (OpenStreetMap) address match');
      loc.parts = parts;
      return loc;
    }
  }

  // 3) Photon — OSM street-level match, validated against street name + ZIP.
  const ph = await photonLookup(parts, stateCode);
  if (ph) return ph;

  // 4) Approximate fallback: ZIP / city centroid, clearly flagged.
  const loose = await looseFallback(parts, stateCode);
  if (loose) return loose;

  throw new Error(
    `No match found for "${composed}". Check the street, city, state and ZIP, or switch to GPS coordinates and enter the latitude and longitude.`,
  );
}

/** Free-form place lookup (e.g. "Orlando, FL") — used for route destinations. */
export async function geocodePlace(query: string): Promise<StudyLocation | null> {
  const rows = await nominatimSearch({ q: query });
  if (!rows.length) return null;
  const x = rows[0];
  const lat = Number(x.lat);
  const lon = Number(x.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return buildLocation(query, lat, lon, x.display_name || query, x.address || {}, 'Nominatim (OpenStreetMap) place match');
}

/** Look up county FIPS (5 digits) via Census TIGERweb. US only; returns undefined on failure. */
export async function lookupCountyFips(lat: number, lon: number): Promise<string | undefined> {
  try {
    const params = new URLSearchParams({
      where: '1=1',
      geometry: `${lon},${lat}`,
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      distance: '2000',
      units: 'esriSRUnit_Meter',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'STATE,COUNTY',
      returnGeometry: 'false',
      resultRecordCount: '1',
      f: 'json',
    });
    const data = await fetchJson<any>(
      `https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Tracts_Blocks/MapServer/0/query?${params}`,
      { timeoutMs: 25000 },
    );
    const a = data?.features?.[0]?.attributes;
    if (a && a.STATE && a.COUNTY) return `${a.STATE}${a.COUNTY}`;
  } catch {
    // leave undefined; dependent sources will skip with a clear message
  }
  return undefined;
}

export const GEOCODE_SOURCES = [NOMINATIM, CENSUS, PHOTON];
