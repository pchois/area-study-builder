/**
 * CDC reported Lyme disease incidence by state, 2023 (cases per 100,000 population).
 * Source: CDC, 2023 Case Incidence — Lyme Disease Rates by State or Locality.
 * Lyme disease is used as a proxy for tick-borne disease pressure; other tick-borne
 * illnesses (STARI, ehrlichiosis, Rocky Mountain spotted fever, anaplasmosis) vary locally.
 * States marked † by CDC are high-incidence jurisdictions (>=10 confirmed cases/100k for 3 years).
 */
export const LYME_RATE_2023: Record<string, number> = {
  "AK": 0.3, "AL": 0.7, "AR": 0.2, "AZ": 0.2, "CA": 0.3, "CO": 0.6, "CT": 89.9, "DC": 16.1, "DE": 34.7, "FL": 1.2, "GA": 0.2, "IA": 6.6, "ID": 0.6, "IL": 2.9, "IN": 3.8, "KS": 0.4, "KY": 2.7, "LA": 0.3, "MA": 138.9, "MD": 40.0, "ME": 213.4, "MI": 11.5, "MN": 51.4, "MO": 0.3, "MS": 0.1, "MT": 1.0, "NC": 2.2, "ND": 1.9, "NE": 0.3, "NH": 113.4, "NJ": 77.9, "NM": 0.5, "NV": 0.4, "NY": 111.7, "OH": 11.1, "OK": 0.1, "OR": 1.4, "PA": 128.1, "RI": 260.0, "SC": 1.1, "SD": 0.8, "TN": 0.7, "TX": 0.1, "UT": 0.5, "VA": 20.2, "VT": 223.3, "WA": 0.3, "WI": 106.9, "WV": 181.6, "WY": 0.3
};

export function lymeRiskLevel(stateCode?: string): { rate: number | null; level: 'High' | 'Moderate' | 'Low' | 'Unknown' } {
  if (!stateCode) return { rate: null, level: 'Unknown' };
  const code = stateCode.trim().toUpperCase();
  const rate = LYME_RATE_2023[code];
  if (rate === undefined) return { rate: null, level: 'Unknown' };
  if (rate >= 10) return { rate, level: 'High' };
  if (rate >= 2) return { rate, level: 'Moderate' };
  return { rate, level: 'Low' };
}
