/**
 * Legal & regulatory quick reference — US state level.
 *
 * A short, curated guide for the six questions property buyers ask about a
 * state: firearms & carry, zoning & land use, well water rights, burn
 * regulations, property & income tax, and farm-stand / cottage food. Each topic
 * has a state-specific fact where one can be stated safely (income-tax status,
 * permitless-carry status, the computed effective property-tax rate) plus a
 * checklist and the mistakes people most commonly make. Nothing here is legal
 * advice — it points to the authority that actually decides (state statute,
 * county planning office, state health department, fire/forestry agency).
 *
 * State lists last reviewed: 2026-12 (see docs/SNAPSHOTS.md). Re-verify before
 * relying on them.
 */

/** States with no individual income tax on wages (NH's interest/dividends tax ended after 2024). */
export const NO_INCOME_TAX_STATES = ['AK', 'FL', 'NV', 'NH', 'SD', 'TN', 'TX', 'WA', 'WY'] as const;

/** States allowing permitless (constitutional) concealed carry for eligible residents, as of late 2026. */
export const PERMITLESS_CARRY_STATES = [
  'AL', 'AK', 'AZ', 'AR', 'FL', 'GA', 'ID', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MS', 'MO', 'MT', 'NE', 'NH', 'ND', 'OH', 'OK', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'WV', 'WY',
] as const;

export interface LegalTopic {
  id: string;
  title: string;
  /** State-specific fact, when the study is in the US and a safe statement exists. */
  stateFact: string | null;
  checklist: string[];
  commonMistakes: string[];
  whereToVerify: string;
  links?: { label: string; url: string }[];
}

export interface FreedomCategory {
  id: string;
  label: string;
  points: number;
  max: number;
  factors: { label: string; points: number; max: number }[];
}

export interface CompatibilityRow {
  activity: string;
  verdict: 'Clear' | 'Check local rules' | 'Often restricted';
  note: string;
}

/** States with a state estate tax and/or inheritance tax (2026). */
export const ESTATE_OR_INHERITANCE_TAX_STATES = ['CT', 'HI', 'IL', 'KY', 'ME', 'MD', 'MA', 'MN', 'NE', 'NJ', 'NY', 'OR', 'PA', 'RI', 'VT', 'WA', 'DC'] as const;

/** Right-to-work states (2026; Michigan repealed its law in 2024). */
export const RIGHT_TO_WORK_STATES = ['AL', 'AZ', 'AR', 'FL', 'GA', 'ID', 'IN', 'IA', 'KS', 'KY', 'LA', 'MS', 'NE', 'NV', 'NC', 'ND', 'OK', 'SC', 'SD', 'TN', 'TX', 'UT', 'VA', 'WV', 'WI', 'WY'] as const;

/** Average of the freedom tally across the 50 states + DC (share of states holding each factor × its weight). */
export const FREEDOM_NATIONAL_BASELINE = 47;
export const FREEDOM_NATIONAL_BASIS =
  '50 states + DC: 9 levy no wage income tax, 29 allow permitless carry, 26 are right-to-work, 34 have no estate/inheritance tax, typical effective property-tax rate ≈0.9%.';

/** Where to verify each topic — generic official starting points (no per-state deep links). */
const TOPIC_LINKS: Record<string, { label: string; url: string }[]> = {
  firearms: [
    { label: 'Justia — state codes', url: 'https://law.justia.com/codes/' },
    { label: 'USA.gov — state & local government', url: 'https://www.usa.gov/state-local-governments' },
  ],
  zoning: [
    { label: 'USA.gov — find your county/city government', url: 'https://www.usa.gov/state-local-governments' },
    { label: 'Justia — state codes', url: 'https://law.justia.com/codes/' },
  ],
  wells: [
    { label: 'USA.gov — state agencies', url: 'https://www.usa.gov/state-local-governments' },
    { label: 'Justia — state codes', url: 'https://law.justia.com/codes/' },
  ],
  burn: [
    { label: 'USA.gov — state agencies (forestry / fire)', url: 'https://www.usa.gov/state-local-governments' },
    { label: 'Justia — state codes', url: 'https://law.justia.com/codes/' },
  ],
  taxes: [
    { label: 'USA.gov — state & local government (revenue, assessor)', url: 'https://www.usa.gov/state-local-governments' },
    { label: 'Justia — state codes', url: 'https://law.justia.com/codes/' },
  ],
  cottage: [
    { label: 'USA.gov — state agriculture / health agencies', url: 'https://www.usa.gov/state-local-governments' },
    { label: 'Justia — state codes', url: 'https://law.justia.com/codes/' },
  ],
};

export interface LegalReference {
  available: boolean;
  stateCode: string | null;
  stateName: string | null;
  incomeTaxNone: boolean | null;
  permitlessCarry: boolean | null;
  propertyTaxRatePct: number | null;
  medianPropertyTax: number | null;
  estateOrInheritanceTax: boolean | null;
  rightToWork: boolean | null;
  freedom: {
    score: number;
    band: string;
    categories: FreedomCategory[];
    worksFor: string[];
    planAround: string[];
    nationalBaseline: number;
    nationalBasis: string;
    note: string;
  } | null;
  compatibility: CompatibilityRow[];
  topics: LegalTopic[];
  method: string;
}

export function deriveLegal(location: { stateCode?: string; state?: string }, facts: Record<string, any>): LegalReference {
  const code = (location.stateCode || '').toUpperCase() || null;
  const stateName = location.state || null;
  const isUS = !!code && code.length === 2;
  const incomeTaxNone = isUS ? (NO_INCOME_TAX_STATES as readonly string[]).includes(code) : null;
  const permitlessCarry = isUS ? (PERMITLESS_CARRY_STATES as readonly string[]).includes(code) : null;
  const estateOrInheritanceTax = isUS ? (ESTATE_OR_INHERITANCE_TAX_STATES as readonly string[]).includes(code) : null;
  const rightToWork = isUS ? (RIGHT_TO_WORK_STATES as readonly string[]).includes(code) : null;
  const cc = facts.countyCompare?.available ? facts.countyCompare : null;
  const propertyTaxRatePct: number | null = cc?.county?.propertyTaxRatePct ?? null;
  const medianPropertyTax: number | null = cc?.county?.medianPropertyTax ?? null;

  const propTaxFact =
    propertyTaxRatePct !== null
      ? `Effective property-tax rate ≈ ${propertyTaxRatePct}% of home value (median real estate taxes paid ${medianPropertyTax !== null ? `$${medianPropertyTax.toLocaleString('en-US')}` : 'n/a'} ÷ median home value; Census ACS, county level). Local millage and exemptions change the actual bill.`
      : null;

  const topics: LegalTopic[] = [
    {
      id: 'firearms',
      title: 'Firearms & carry',
      stateFact:
        permitlessCarry === null
          ? null
          : permitlessCarry
            ? `${code} allows permitless (constitutional) concealed carry for otherwise eligible residents as of late 2026. A state permit may still be worth keeping for reciprocity when travelling, and permitless carry does not remove sensitive-place, age or prohibited-person rules.`
            : `${code} requires a permit to carry a concealed handgun as of late 2026. Check whether the state issues to non-residents and which other states honour its permit.`,
      checklist: [
        'Age and eligibility rules (prohibited-person categories, resident vs non-resident).',
        'Sensitive places: schools, courts, government buildings, bars, parks, houses of worship — each state lists its own.',
        'Vehicle storage and duty-to-inform rules when stopped by police.',
        'Federal law still applies (federal buildings, interstate transport, prohibited persons, NFA items).',
      ],
      commonMistakes: [
        'Assuming home-state permitless carry works across state lines — reciprocity recognises permits, not permitless rules.',
        'Carrying in a prohibited place and facing a separate weapons charge.',
        'Buying a firearm as a gift for someone who cannot lawfully possess it.',
      ],
      whereToVerify: 'State legislature statute search (state police / attorney general firearms page) and the state concealed-carry permit office.',
    },
    {
      id: 'zoning',
      title: 'Zoning & land use',
      stateFact: null,
      checklist: [
        'Zoning district of the parcel and permitted uses (agricultural, residential, accessory dwelling, workshop, guest cabin, RV parking).',
        'Setbacks, minimum lot size, well & septic separation distances, driveway/access standards.',
        'County or city planning office: permitted-use table, conditional-use permits, variances, floodplain and wetland overlays.',
        'Any HOA / deed restrictions / conservation easement that sits on top of zoning.',
        'The county property appraiser for the legal description, boundaries, assessor parcels and easements.',
      ],
      commonMistakes: [
        'Buying "unrestricted" land that has no legal access or sits in a floodway.',
        'Assuming agricultural use means no permits — farm buildings, grading and ponds often still need them.',
        'Forgetting that county zoning and state environmental (wetland, shoreline) rules both apply to the same parcel.',
      ],
      whereToVerify: 'County/city planning & zoning department, county property appraiser, state environmental agency for wetland/shoreline rules.',
    },
    {
      id: 'wells',
      title: 'Well water rights & wells',
      stateFact: null,
      checklist: [
        'State well-construction permit and licensed driller requirement; county health department well permitting.',
        'Water-right doctrine: most eastern states (capped by doctrine of reasonable use), prior-appropriation in much of the West, with exempt-well limits (acre-feet/acres).',
        'Setbacks from septic systems, property lines and surface water; well yield (gpm) and depth; water testing (bacteria, nitrate, arsenic, PFAS where relevant).',
        'Whether the well is the sole supply, and what backup (storage tank, cistern, generator, hauling) you would need.',
      ],
      commonMistakes: [
        'Drilling without a permit or using an unlicensed driller — it can make the well unusable or uninsurable.',
        'Buying a parcel whose only water is a shallow well near a flood-prone creek.',
        'Not testing the water before closing, and not budgeting for a storage tank / treatment.',
      ],
      whereToVerify: 'State water-resources agency and county health department well program; ask a local licensed driller for typical depth and yield.',
    },
    {
      id: 'burn',
      title: 'Burn regulations',
      stateFact: null,
      checklist: [
        'Whether the state requires a burn permit or only a phone/online notification; typical burn seasons and "no-burn" drought alerts.',
        'County or city burn ordinance (yard waste, burn barrels, open fire) — often stricter than the state.',
        'Burn bans during drought / high fire danger; the state forestry or fire agency publishes them and may restrict all outdoor fire.',
        'Liability and insurance: you are usually responsible if an escaped fire damages a neighbour’s property.',
      ],
      commonMistakes: [
        'Assuming a burn permit covers a county burn ban — they are separate and the ban wins.',
        'Burning on a windy day or leaving a burn barrel unattended.',
        'Not checking the forestry agency’s fire-danger level before burning.',
      ],
      whereToVerify: 'State forestry / fire agency (burn permits and fire-danger level) and county fire marshal.',
    },
    {
      id: 'taxes',
      title: 'Property & income taxes',
      stateFact:
        code && incomeTaxNone !== null
          ? `${incomeTaxNone ? `${code} levies no individual income tax on wages.` : `${code} levies a state individual income tax on wages (check rates, brackets and retirement-income treatment).`}${propTaxFact ? ' ' + propTaxFact : ''}`
          : propTaxFact,
      checklist: [
        'Homestead exemption, agricultural / timber exemption, senior or veteran exemptions — the county property appraiser administers them.',
        'Millage breakdown: county + city + school + special districts; a 1% millage change is not "1% of the bill" in the way it sounds.',
        'Assessment appeal process and the notice deadlines (USPAP-style review board or hearings officer).',
        'State income tax: rates, retirement/Social Security treatment, and whether the state has a local income tax.',
      ],
      commonMistakes: [
        'Missing the exemption or agricultural-use application deadline and paying a full year of higher taxes.',
        'Not filing an assessment appeal within the short window on the notice.',
        'Comparing home prices between states without comparing the effective property-tax rate.',
      ],
      whereToVerify: 'County property appraiser (exemptions, millage, assessment appeal) and the state department of revenue.',
    },
    {
      id: 'cottage',
      title: 'Farm stand & cottage food',
      stateFact: 'All 50 states now allow some direct sale of cottage food from a home kitchen; the allowed product list, annual sales cap and labelling rules differ by state.',
      checklist: [
        'State cottage-food law: permitted products (usually shelf-stable baked goods, jams, honey, dried herbs), sales cap, direct-to-consumer vs retail sales.',
        'Labeling: name, address, ingredients, allergen statement, "made in a home kitchen" notice.',
        'Local health department registration or inspection; home-based business / zoning permission for a farm stand or pick-your-own.',
        'Food safety training (some states require a certificate) and liability insurance for on-site sales.',
      ],
      commonMistakes: [
        'Selling a product outside the state’s permitted cottage-food list (most states bar meat, dairy, low-acid canned goods).',
        'Ignoring the annual sales cap or selling through a retailer when only direct sales are allowed.',
        'Not checking whether a farm stand or guest cabin needs a zoning permit as a home-based business.',
      ],
      whereToVerify: 'State department of agriculture (cottage food guide) and county health department.',
    },
  ];

  // ── Freedom index — transparent tally of the factors this study can verify ──
  let freedom: LegalReference['freedom'] = null;
  if (isUS) {
    const incomePts = incomeTaxNone ? 30 : 0;
    const estatePts = estateOrInheritanceTax ? 0 : 15;
    const propPts = propertyTaxRatePct !== null ? Math.round(10 * Math.max(0, Math.min(1, (2.0 - propertyTaxRatePct) / 1.5))) : null;
    const carryPts = permitlessCarry ? 25 : 0;
    const rtwPts = rightToWork ? 20 : 0;
    const earned = incomePts + estatePts + carryPts + rtwPts + (propPts ?? 0);
    const max = 100 - (propPts === null ? 10 : 0);
    const score = Math.round((earned / max) * 100);
    const band = score >= 80 ? 'High' : score >= 60 ? 'Above average' : score >= 40 ? 'Middle' : 'Below average';
    const categories: FreedomCategory[] = [
      {
        id: 'taxes',
        label: 'Taxes & property',
        points: incomePts + estatePts + (propPts ?? 0),
        max: 55 - (propPts === null ? 10 : 0),
        factors: [
          { label: incomeTaxNone ? 'No state income tax on wages' : 'State income tax on wages', points: incomePts, max: 30 },
          { label: estateOrInheritanceTax ? 'State estate/inheritance tax' : 'No state estate/inheritance tax', points: estatePts, max: 15 },
          {
            label: propPts === null ? 'Property-tax rate (not available)' : `Effective property-tax rate ${propertyTaxRatePct}%`,
            points: propPts ?? 0,
            max: 10,
          },
        ],
      },
      {
        id: 'firearms',
        label: 'Firearm rights',
        points: carryPts,
        max: 25,
        factors: [{ label: permitlessCarry ? 'Permitless concealed carry' : 'Permit required to carry concealed', points: carryPts, max: 25 }],
      },
      {
        id: 'labor',
        label: 'Labor & business',
        points: rtwPts,
        max: 20,
        factors: [{ label: rightToWork ? 'Right-to-work state' : 'Not a right-to-work state', points: rtwPts, max: 20 }],
      },
    ];
    const worksFor: string[] = [];
    const planAround: string[] = [];
    (incomeTaxNone ? worksFor : planAround).push(incomeTaxNone ? 'No state income tax on wages' : 'State income tax on wages');
    (estateOrInheritanceTax ? planAround : worksFor).push(estateOrInheritanceTax ? 'State estate or inheritance tax applies' : 'No state estate or inheritance tax');
    (permitlessCarry ? worksFor : planAround).push(permitlessCarry ? 'Permitless concealed carry for eligible residents' : 'A permit is required to carry concealed');
    (rightToWork ? worksFor : planAround).push(rightToWork ? 'Right-to-work state' : 'Not a right-to-work state');
    freedom = {
      score,
      band,
      categories,
      worksFor,
      planAround,
      nationalBaseline: FREEDOM_NATIONAL_BASELINE,
      nationalBasis: FREEDOM_NATIONAL_BASIS,
      note:
        'Area Study Builder Freedom Index: a transparent 0–100 tally of the state-level factors this study can verify (no state income tax 30, no estate/inheritance tax 15, property-tax rate up to 10, permitless carry 25, right-to-work 20). It is not a comprehensive ranking, not a judgement about residents, and state law can change — verify before acting.',
    };
  }

  // ── Freedom compatibility: the seven common plans, and what usually decides them ──
  const compat: CompatibilityRow[] = [
    {
      activity: 'Buying 20+ acres',
      verdict: 'Check local rules',
      note: `Zoning, agricultural-use classification, access and minimum lot size are county decisions.${incomeTaxNone ? ' The state levies no income tax on wages.' : ''} Ask the county planning office about the agricultural exemption before you buy.`,
    },
    {
      activity: 'Solar (rooftop or ground array)',
      verdict: 'Clear',
      note: 'State law generally allows rooftop solar for homeowners; HOAs and historic districts can restrict it, and a ground array may count as a structure under zoning.',
    },
    {
      activity: 'Sheep / goats (small livestock)',
      verdict: 'Check local rules',
      note: 'Many exurban counties limit livestock density or require a minimum lot size — confirm the animal rules for that zoning district before buying.',
    },
    {
      activity: 'Workshop / outbuilding',
      verdict: 'Check local rules',
      note: 'Setbacks, height limits and impervious-surface caps are local; a farm-use exemption may not cover a commercial workshop.',
    },
    {
      activity: 'Guest cabin / ADU',
      verdict: 'Often restricted',
      note: 'Accessory dwellings are the most common zoning restriction — check ADU rules, setback and septic capacity for the parcel.',
    },
    {
      activity: 'Full-time RV living',
      verdict: 'Often restricted',
      note: 'Many counties cap how long an RV may be occupied or require a permitted dwelling on the parcel; some prohibit it outright.',
    },
    {
      activity: 'Farm business / farm stand',
      verdict: 'Check local rules',
      note: 'State cottage-food law allows direct sales of shelf-stable goods; the stand may still need a home-based-business or zoning permit, and some states cap annual sales.',
    },
  ];

  return {
    available: !!code,
    stateCode: code,
    stateName,
    incomeTaxNone,
    permitlessCarry,
    propertyTaxRatePct,
    medianPropertyTax,
    estateOrInheritanceTax,
    rightToWork,
    freedom,
    compatibility: compat,
    topics: topics.map((t) => ({ ...t, links: TOPIC_LINKS[t.id] || [] })),
    method:
      'Curated state-level quick reference (states lists last reviewed 2026-12); property-tax rate computed from Census ACS (median real estate taxes ÷ median home value). Not legal advice. Confirm with the state statute, county planning/health/fire office or a local attorney before acting.',
  };
}
