import { useState } from 'react';
import type { AddressParts, GeocodeInput } from '../types';
import { composeAddress } from '../lib/geocode';

export interface RunPayload {
  name: string;
  geocode: GeocodeInput;
  inputLabel: string;
  ringsMi: number[];
}

const RING_OPTIONS = [1, 5, 15, 30];

const US_STATES: [string, string][] = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'],
  ['CO', 'Colorado'], ['CT', 'Connecticut'], ['DE', 'Delaware'], ['DC', 'District of Columbia'], ['FL', 'Florida'],
  ['GA', 'Georgia'], ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'], ['IN', 'Indiana'], ['IA', 'Iowa'],
  ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'],
  ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'], ['MO', 'Missouri'],
  ['MT', 'Montana'], ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'],
  ['NM', 'New Mexico'], ['NY', 'New York'], ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'],
  ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'], ['RI', 'Rhode Island'], ['SC', 'South Carolina'],
  ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'], ['VT', 'Vermont'],
  ['VA', 'Virginia'], ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'],
];

interface Props {
  onRun: (payload: RunPayload) => void;
  running: boolean;
}

export default function StudyForm({ onRun, running }: Props) {
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'address' | 'coords'>('address');
  const [street1, setStreet1] = useState('');
  const [street2, setStreet2] = useState('');
  const [city, setCity] = useState('');
  const [stateVal, setStateVal] = useState('');
  const [zip, setZip] = useState('');
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [rings, setRings] = useState<number[]>([1, 5, 15, 30]);
  const [err, setErr] = useState<string | null>(null);

  const toggleRing = (r: number) => {
    setRings((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r].sort((a, b) => a - b)));
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!rings.length) {
      setErr('Select at least one ring radius.');
      return;
    }

    if (mode === 'coords') {
      const la = Number(lat.trim());
      const lo = Number(lon.trim());
      if (!lat.trim() || !lon.trim() || !Number.isFinite(la) || !Number.isFinite(lo)) {
        setErr('Enter numeric latitude and longitude (decimal degrees).');
        return;
      }
      if (Math.abs(la) > 90 || Math.abs(lo) > 180) {
        setErr('Latitude must be between -90 and 90; longitude between -180 and 180.');
        return;
      }
      setErr(null);
      onRun({
        name: name.trim(),
        geocode: { mode: 'coords', lat: la, lon: lo },
        inputLabel: `${la.toFixed(5)}, ${lo.toFixed(5)}`,
        ringsMi: rings,
      });
      return;
    }

    const parts: AddressParts = {
      street1: street1.trim(),
      city: city.trim(),
      state: stateVal.trim(),
      ...(street2.trim() ? { street2: street2.trim() } : {}),
      ...(zip.trim() ? { zip: zip.trim() } : {}),
    };
    if (!parts.street1) {
      setErr('Enter a street address (street 1).');
      return;
    }
    if (!parts.city) {
      setErr('Enter a city.');
      return;
    }
    if (!parts.state) {
      setErr('Enter a state, or switch to GPS coordinates.');
      return;
    }
    setErr(null);
    onRun({
      name: name.trim(),
      geocode: { mode: 'address', parts },
      inputLabel: composeAddress(parts),
      ringsMi: rings,
    });
  };

  return (
    <form className="card" onSubmit={submit}>
      <h2>New area study</h2>

      <label className="field">
        <span className="lbl">Study name</span>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          disabled={running}
          autoComplete="off"
        />
        <div className="hint">Labels the map, CSV, exported files and the saved-study library. Leave blank to auto-name from the address.</div>
      </label>

      <div className="field">
        <span className="lbl">Location</span>
        <div className="segmented" role="tablist" aria-label="Location input mode">
          <button type="button" role="tab" aria-selected={mode === 'address'} className={mode === 'address' ? 'active' : ''} onClick={() => setMode('address')} disabled={running}>
            Address
          </button>
          <button type="button" role="tab" aria-selected={mode === 'coords'} className={mode === 'coords' ? 'active' : ''} onClick={() => setMode('coords')} disabled={running}>
            GPS coordinates
          </button>
        </div>

        {mode === 'address' ? (
          <>
            <label className="field">
              <span className="lbl">Street 1</span>
              <input
                type="text"
                value={street1}
                onChange={(e) => setStreet1(e.target.value)}
                disabled={running}
                autoComplete="address-line1"
              />
            </label>
            <label className="field">
              <span className="lbl">Street 2 (optional)</span>
              <input
                type="text"
                value={street2}
                onChange={(e) => setStreet2(e.target.value)}
                disabled={running}
                autoComplete="address-line2"
              />
            </label>
            <div className="addr-row">
              <label className="field">
                <span className="lbl">City</span>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  disabled={running}
                  autoComplete="address-level2"
                />
              </label>
              <label className="field">
                <span className="lbl">State</span>
                <input
                  type="text"
                  value={stateVal}
                  onChange={(e) => setStateVal(e.target.value)}
                  list="us-state-list"
                  maxLength={24}
                  disabled={running}
                  autoComplete="address-level1"
                />
              </label>
              <label className="field">
                <span className="lbl">ZIP code</span>
                <input
                  type="text"
                  value={zip}
                  onChange={(e) => setZip(e.target.value)}
                  inputMode="numeric"
                  maxLength={10}
                  disabled={running}
                  autoComplete="postal-code"
                />
              </label>
            </div>
            <datalist id="us-state-list">
              {US_STATES.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </datalist>
            <div className="hint">
              US addresses are matched with the US Census geocoder first, then OpenStreetMap. Outside the US leave the state as entered and a global
              OpenStreetMap lookup is used. If only the street or ZIP can be matched, the study is flagged “approximate”.
            </div>
          </>
        ) : (
          <>
            <div className="addr-row two">
              <label className="field">
                <span className="lbl">Latitude</span>
                <input
                  type="text"
                  value={lat}
                  onChange={(e) => setLat(e.target.value)}
                  inputMode="decimal"
                  disabled={running}
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span className="lbl">Longitude</span>
                <input
                  type="text"
                  value={lon}
                  onChange={(e) => setLon(e.target.value)}
                  inputMode="decimal"
                  disabled={running}
                  autoComplete="off"
                />
              </label>
            </div>
            <div className="hint">Decimal degrees (WGS84). Negative longitude = western hemisphere, negative latitude = southern hemisphere.</div>
          </>
        )}
      </div>

      <div className="field">
        <span className="lbl">Study rings (miles)</span>
        <div className="chips">
          {RING_OPTIONS.map((r) => (
            <label key={r} className={`chip ${rings.includes(r) ? 'on' : ''}`}>
              <input type="checkbox" checked={rings.includes(r)} onChange={() => toggleRing(r)} disabled={running} />
              {r} mi
            </label>
          ))}
        </div>
        <div className="hint">Data is gathered inside the largest ring; the smaller rings break down population and flood exposure.</div>
      </div>

      {err && <div className="error-box">{err}</div>}

      <button type="submit" className="btn primary big" disabled={running}>
        {running ? 'Building area study…' : 'Run area study'}
      </button>
      <div className="hint" style={{ marginTop: 8 }}>
        Free public data only — no API keys. A run typically takes 15–40 seconds.
      </div>
    </form>
  );
}
