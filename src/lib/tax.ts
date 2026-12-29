import type { Country, Disposal, Position, Settings, Term, YearSummary } from "./types";

interface CountryProfile {
  name: string;
  short: string;
  method: Settings["method"];
  methods: Settings["method"][];
  rate: number | null;
  longTermRate?: number | null;
  description: string;
  source?: string;
}

export const COUNTRIES: Record<Country, CountryProfile> = {
  US: {
    name: "United States", short: "US", method: "fifo", methods: ["fifo"], rate: null, longTermRate: null,
    description: "FIFO for this wallet. Assets held more than one year are long-term. Net capital losses can offset up to $3,000 of recorded income per year. Federal estimate; excludes state taxes, the net investment income tax, and wash-sale rules.",
    source: "https://www.irs.gov/individuals/international-taxpayers/frequently-asked-questions-on-digital-asset-transactions",
  },
  NG: {
    name: "Nigeria", short: "Nigeria", method: "fifo", methods: ["fifo", "average"], rate: null,
    description: "Enter your personal income tax rate. Virtual-asset gains and losses are netted, and unused losses carry forward. Tare does not deduct any tax already withheld.",
    source: "https://nrs.gov.ng/uploads/Guidelines_on_taxation_of_Virtual_Assets_31_7_26_7cd2ef8dab.pdf",
  },
  GB: {
    name: "United Kingdom", short: "UK", method: "average", methods: ["average"], rate: null,
    description: "Tax year runs from 6 April to 5 April. Uses average cost as an approximation of UK matching rules. The £3,000 annual exempt amount is not deducted. Values are in USD.",
    source: "https://www.gov.uk/government/publications/rates-and-allowances-capital-gains-tax/capital-gains-tax-rates-and-allowances",
  },
  DE: {
    name: "Germany", short: "Germany", method: "fifo", methods: ["fifo"], rate: null, longTermRate: 0,
    description: "FIFO. Gains and losses on assets held more than one year are excluded. The €1,000 annual exemption threshold is not applied. Values are in USD.",
    source: "https://www.gesetze-im-internet.de/estg/__23.html",
  },
  CA: {
    name: "Canada", short: "Canada", method: "average", methods: ["average"], rate: null,
    description: "Average cost. Half of net capital gains is taxable at your income tax rate. Values are in USD and exclude currency gains and superficial-loss adjustments.",
    source: "https://www.canada.ca/en/revenue-agency/programs/about-canada-revenue-agency-cra/cra-crypto-asset-reporting.html",
  },
  AU: {
    name: "Australia", short: "Australia", method: "fifo", methods: ["fifo"], rate: null,
    description: "Tax year runs from 1 July to 30 June. FIFO. Assets held at least 12 months receive a 50% discount before 1 July 2027. Values are in USD.",
    source: "https://www.ato.gov.au/individuals-and-families/investments-and-assets/crypto-asset-investments/tax-on-crypto",
  },
  IN: {
    name: "India", short: "India", method: "fifo", methods: ["fifo"], rate: 31.2,
    description: "Tax year runs from 1 April to 31 March. FIFO. 30% plus 4% cess, excluding surcharge. Losses do not offset gains, and disposal network fees are not deducted.",
    source: "https://www.incometaxindia.gov.in/w/section-115bbh-1",
  },
  AE: {
    name: "United Arab Emirates", short: "UAE", method: "fifo", methods: ["fifo", "average"], rate: 0,
    description: "Personal investment gains are generally not taxed. Business activity may be subject to corporate tax.",
    source: "https://mof.gov.ae/",
  },
  custom: {
    name: "Other country — custom rate", short: "Custom", method: "average", methods: ["average", "fifo"], rate: null,
    description: "Applies one rate to annual net realized gains and recorded income.",
  },
};

export function countryOf(settings: Settings | null | undefined): Country {
  return settings?.country ?? "custom";
}

export function normalizeSettings(settings: Settings): Settings {
  const country = countryOf(settings);
  if (country === "custom") return { taxRate: settings.taxRate, method: settings.method, ...(settings.country ? { country } : {}) };
  const profile = COUNTRIES[country];
  const method = profile.methods.includes(settings.method) ? settings.method : profile.method;
  return {
    country,
    method,
    taxRate: country === "AE" ? 0 : country === "IN" ? 31.2 : settings.taxRate,
    ...(country === "US" ? { longTermRate: settings.longTermRate ?? null } : {}),
  };
}

export function taxConfigured(settings: Settings | null | undefined): boolean {
  if (!settings || settings.taxRate == null) return false;
  return settings.country !== "US" || settings.longTermRate != null;
}

export function taxYear(time: number, country: Country = "custom"): string {
  const d = new Date(time * 1000);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  if (country === "GB") return String(m < 3 || (m === 3 && day < 6) ? y - 1 : y);
  if (country === "AU") return String(m < 6 ? y - 1 : y);
  if (country === "IN") return String(m < 3 ? y - 1 : y);
  return String(y);
}

export function yearLabel(year: string, country: Country = "custom"): string {
  if (year === "all") return "All years";
  if (country === "GB" || country === "AU" || country === "IN") return `${year}–${String(Number(year) + 1).slice(-2)}`;
  return year;
}

function dayNumber(time: number) {
  return Math.floor(time / 86400);
}

export function holdingTerm(acquired: number | null | undefined, sold: number, country: Country = "US"): Term {
  if (acquired == null) return "unknown";
  const a = new Date(acquired * 1000);
  const anniversary = Date.UTC(a.getUTCFullYear() + 1, a.getUTCMonth(), a.getUTCDate()) / 1000;
  const soldDay = dayNumber(sold), end = dayNumber(anniversary);
  if (country === "AU") return soldDay >= end ? "long" : "short";
  return soldDay > end ? "long" : "short";
}

export function emptyYear(): YearSummary {
  return { gain: 0, sales: 0, fees: 0, income: 0, incomplete: 0, shortGain: 0, longGain: 0, unknownGain: 0, positiveGains: 0 };
}

export interface AnnualTax {
  year: string;
  tax: number;
  shortGain: number;
  longGain: number;
  carryShort: number;
  carryLong: number;
}

interface Carry { short: number; long: number }

function calculate(year: string, y: YearSummary, settings: Settings, carry: Carry): { result: AnnualTax; carry: Carry } {
  const country = countryOf(settings);
  const rate = (settings.taxRate ?? 0) / 100;
  const short = (y.shortGain ?? 0) + (y.unknownGain ?? 0) - carry.short;
  const long = (y.longGain ?? 0) - carry.long;
  let tax = 0;
  const next: Carry = { short: 0, long: 0 };

  if (country === "custom") {
    tax = Math.max(0, y.gain + y.income) * rate;
  } else if (country === "US") {
    const longRate = (settings.longTermRate ?? 0) / 100;
    let st = short, lt = long;
    if (st < 0 && lt > 0) { lt += st; st = 0; }
    else if (lt < 0 && st > 0) { st += lt; lt = 0; }
    if (st >= 0 && lt >= 0) {
      tax = st * rate + lt * longRate + y.income * rate;
    } else {
      let deduction = 3000;
      const usedShort = Math.min(deduction, -Math.min(0, st));
      deduction -= usedShort;
      const usedLong = Math.min(deduction, -Math.min(0, lt));
      next.short = Math.max(0, -st - usedShort);
      next.long = Math.max(0, -lt - usedLong);
      tax = Math.max(0, y.income - (usedShort + usedLong)) * rate;
    }
  } else if (country === "IN") {
    tax = ((y.positiveGains ?? 0) + Math.max(0, y.income)) * rate;
  } else if (country === "AE") {
    tax = 0;
  } else if (country === "DE") {
    const net = (y.shortGain ?? 0) + (y.unknownGain ?? 0) - carry.short;
    tax = Math.max(0, net) * rate + Math.max(0, y.income) * rate;
    next.short = Math.max(0, -net);
  } else if (country === "AU") {
    let st = (y.shortGain ?? 0) + (y.unknownGain ?? 0);
    let lt = y.longGain ?? 0;
    let losses = carry.short;
    if (st < 0) { losses -= st; st = 0; }
    if (lt < 0) { losses -= lt; lt = 0; }
    const useShort = Math.min(st, losses);
    st -= useShort; losses -= useShort;
    const useLong = Math.min(lt, losses);
    lt -= useLong; losses -= useLong;
    // The 50% discount applies to Australian tax years before 2027–28.
    const discount = Number(year) < 2027 ? 0.5 : 1;
    tax = (st + lt * discount) * rate + Math.max(0, y.income) * rate;
    next.short = losses;
  } else {
    const net = y.gain - carry.short;
    const inclusion = country === "CA" ? 0.5 : 1;
    tax = Math.max(0, net) * inclusion * rate + Math.max(0, y.income) * rate;
    next.short = Math.max(0, -net);
  }
  return {
    result: {
      year, tax,
      shortGain: (y.shortGain ?? 0),
      longGain: (y.longGain ?? 0),
      carryShort: next.short,
      carryLong: next.long,
    },
    carry: next,
  };
}

export function annualTaxes(years: Record<string, YearSummary>, settings: Settings): Record<string, AnnualTax> | null {
  if (!taxConfigured(settings)) return null;
  const out: Record<string, AnnualTax> = {};
  let carry: Carry = { short: 0, long: 0 };
  for (const year of Object.keys(years).sort()) {
    const c = calculate(year, years[year], settings, carry);
    out[year] = c.result;
    carry = c.carry;
  }
  return out;
}

export function addDisposals(y: YearSummary, disposals: Disposal[]) {
  y.shortGain ??= 0; y.longGain ??= 0; y.unknownGain ??= 0; y.positiveGains ??= 0;
  for (const d of disposals) {
    if (d.gain == null) continue;
    if (d.term === "long") y.longGain += d.gain;
    else if (d.term === "short") y.shortGain += d.gain;
    else y.unknownGain += d.gain;
  }
}

export function saleDisposals(
  position: Position | undefined, quantity: number, proceeds: number, basis: number | null,
  settings: Settings, time = Date.now() / 1000, fee = 0,
): Disposal[] {
  if (basis == null || quantity <= 0) return [];
  const country = countryOf(settings);
  const lots = position?.lots ?? position?.fifo ?? [];
  const total = lots.reduce((s, l) => s + l.quantity, 0);
  const parts: { quantity: number; cost: number; acquired: number | null }[] = [];
  if (total > 0 && total + Math.max(1e-10, quantity * 1e-8) >= quantity && lots.every(l => l.cost != null)) {
    if (settings.method === "average") {
      for (const l of lots) parts.push({ quantity: l.quantity * quantity / total, cost: (l.cost ?? 0) * quantity / total, acquired: l.acquired ?? null });
    } else {
      let remaining = quantity;
      for (const l of lots) {
        if (remaining <= 1e-10) break;
        const take = Math.min(l.quantity, remaining);
        parts.push({ quantity: take, cost: (l.cost ?? 0) * take / l.quantity, acquired: l.acquired ?? null });
        remaining -= take;
      }
    }
  }
  const recorded = parts.reduce((s, p) => s + p.cost, 0);
  const covered = parts.reduce((s, p) => s + p.quantity, 0);
  if (!parts.length || covered <= 0) {
    const gain = proceeds + (country === "IN" ? fee : 0) - basis;
    return [{ mint: position?.mint ?? "", quantity, acquired: null, basis, proceeds, gain, term: "unknown" }];
  }
  return parts.map(p => {
    const share = p.quantity / covered;
    const cost = Math.abs(recorded - basis) < 1e-8 ? p.cost : basis * share;
    const value = proceeds * share;
    return {
      mint: position?.mint ?? "", quantity: p.quantity, acquired: p.acquired, basis: cost, proceeds: value,
      gain: value + (country === "IN" ? fee * share : 0) - cost,
      term: holdingTerm(p.acquired, time, country),
    };
  });
}

export function profileSale(
  years: Record<string, YearSummary>, settings: Settings, proceeds: number, basis: number | null,
  disposals: Disposal[], time = Date.now() / 1000,
) {
  if (basis == null || !taxConfigured(settings)) return { gain: basis == null ? null : proceeds - basis, tax: null, keep: null };
  const gain = proceeds - basis;
  const year = taxYear(time, countryOf(settings));
  const current = { ...(years[year] ?? emptyYear()) };
  current.gain += gain;
  addDisposals(current, disposals);
  current.positiveGains = (current.positiveGains ?? 0) + Math.max(0, disposals.reduce((s, d) => s + (d.gain ?? 0), 0));
  const before = annualTaxes(years, settings)!;
  const after = annualTaxes({ ...years, [year]: current }, settings)!;
  const sum = (a: Record<string, AnnualTax>) => Object.values(a).reduce((s, y) => s + y.tax, 0);
  const tax = sum(after) - sum(before);
  return { gain, tax, keep: proceeds - Math.max(0, tax) };
}
