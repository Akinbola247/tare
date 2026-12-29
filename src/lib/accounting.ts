import { SOL, STABLES, type Annotation, type ChainEvent, type Disposal, type Ledger, type LedgerRow, type Position, type Settings } from "./types";
import { addDisposals, countryOf, emptyYear, holdingTerm, taxYear } from "./tax";

interface Lot { quantity: number; cost: number | null; acquired: number | null }
const EPS = 1e-10;

export function taxOn(gain: number, rate: number | null): number | null {
  return rate == null ? null : Math.max(0, gain) * rate / 100;
}

export function estimateSale(proceeds: number, basis: number | null, annualGain: number, rate: number | null) {
  if (basis == null || rate == null) return { gain: basis == null ? null : proceeds - basis, tax: null, keep: null };
  const gain = proceeds - basis;
  const change = (taxOn(annualGain + gain, rate) ?? 0) - (taxOn(annualGain, rate) ?? 0);
  return { gain, tax: change, keep: proceeds - Math.max(0, change) };
}

export function positionBasis(position: Position | undefined, quantity: number): number | null {
  if (!position || quantity <= 0) return null;
  const total = position.quantity + position.unknownQuantity;
  if (total + Math.max(EPS, quantity * 1e-8) < quantity || position.unknownQuantity > EPS) return null;
  if (position.fifo) {
    let remaining = quantity, cost = 0;
    for (const lot of position.fifo) {
      if (remaining <= EPS) break;
      const take = Math.min(lot.quantity, remaining);
      if (lot.cost == null) return null;
      cost += lot.cost * take / lot.quantity;
      remaining -= take;
    }
    return cost;
  }
  return position.cost * Math.min(1, quantity / position.quantity);
}

export function buildLedger(events: ChainEvent[], annotations: Record<string, Annotation>, settings: Settings, stables: Set<string> = STABLES): Ledger {
  const inventory = new Map<string, Lot[]>();
  const rows: LedgerRow[] = [];
  const years: Ledger["years"] = {};
  const country = countryOf(settings);

  function add(mint: string, quantity: number, cost: number | null, acquired: number | null) {
    if (stables.has(mint) || quantity <= EPS) return;
    const lots = inventory.get(mint) ?? [];
    lots.push({ quantity, cost, acquired });
    if (country === "US" && acquired != null && lots.some(l => l.acquired != null && l.acquired > acquired)) {
      lots.sort((a, b) => (a.acquired ?? Infinity) - (b.acquired ?? Infinity));
    }
    inventory.set(mint, lots);
  }

  function remove(mint: string, quantity: number): { basis: number | null; incomplete: boolean; lots: Lot[] } {
    if (stables.has(mint)) return { basis: quantity, incomplete: false, lots: [{ quantity, cost: quantity, acquired: null }] };
    const lots = inventory.get(mint) ?? [];
    const total = lots.reduce((s, l) => s + l.quantity, 0);
    let basis = 0;
    let incomplete = quantity > total + Math.max(EPS, quantity * 1e-8);
    const used: Lot[] = [];

    if (settings.method === "average") {
      const fraction = total > 0 ? Math.min(1, quantity / total) : 0;
      for (const lot of lots) {
        if (lot.cost == null) incomplete = true;
        else basis += lot.cost * fraction;
        used.push({ quantity: lot.quantity * fraction, cost: lot.cost == null ? null : lot.cost * fraction, acquired: lot.acquired });
        lot.quantity *= 1 - fraction;
        if (lot.cost != null) lot.cost *= 1 - fraction;
      }
    } else {
      let remaining = quantity;
      for (const lot of lots) {
        if (remaining <= EPS) break;
        const take = Math.min(lot.quantity, remaining);
        const fraction = lot.quantity > 0 ? take / lot.quantity : 0;
        used.push({ quantity: take, cost: lot.cost == null ? null : lot.cost * fraction, acquired: lot.acquired });
        if (lot.cost == null) incomplete = true;
        else {
          basis += lot.cost * fraction;
          lot.cost *= 1 - fraction;
        }
        lot.quantity -= take;
        remaining -= take;
      }
    }
    const covered = used.reduce((s, l) => s + l.quantity, 0);
    if (quantity - covered > Math.max(EPS, quantity * 1e-8)) used.push({ quantity: quantity - covered, cost: null, acquired: null });
    inventory.set(mint, lots.filter(l => l.quantity > EPS));
    return { basis: incomplete ? null : basis, incomplete, lots: used };
  }

  const sorted = [...events].sort((a, b) => a.time - b.time || a.slot - b.slot);
  for (const original of sorted) {
    const annotation = annotations[original.signature] ?? {};
    const event = { ...original };
    if (annotation.valueUsd != null) {
      event.valueUsd = annotation.valueUsd;
      event.valueSource = "manual";
    }
    const year = taxYear(event.time, country);
    const summary = years[year] ??= emptyYear();
    const row: LedgerRow = { ...event, label: annotation.label, basis: null, gain: null, incomplete: false };
    if (annotation.acquired != null) row.acquired = annotation.acquired;
    const fee = event.feeUsd ?? 0;

    // Network fees consume SOL. Remove that SOL from inventory without treating it as a separate sale.
    if (event.feeSol > 0) {
      const sol = inventory.get(SOL) ?? [];
      const available = sol.reduce((s, l) => s + l.quantity, 0);
      if (available > EPS) remove(SOL, Math.min(available, event.feeSol));
    }
    summary.fees += fee;
    if (event.feeSol > 0 && event.feeUsd == null) row.incomplete = true;

    const outgoing = event.changes.filter(c => c.amount < 0);
    const incoming = event.changes.filter(c => c.amount > 0);

    const recordDisposal = (parts: { mint: string; lots: Lot[] }[], known: boolean) => {
      const total = parts.reduce((s, p) => s + p.lots.reduce((n, l) => n + l.quantity, 0), 0);
      const disposals: Disposal[] = [];
      for (const part of parts) {
        // Allocate proceeds across different assets by their recorded cost only if needed.
        for (const lot of part.lots) {
          const share = total > 0 ? lot.quantity / total : 0;
          const proceeds = event.valueUsd == null ? null : event.valueUsd * share;
          const taxableProceeds = proceeds == null ? null : proceeds - (country === "IN" ? 0 : fee * share);
          disposals.push({
            mint: part.mint,
            quantity: lot.quantity,
            acquired: lot.acquired,
            basis: lot.cost,
            proceeds,
            gain: known && taxableProceeds != null && lot.cost != null ? taxableProceeds - lot.cost : null,
            term: stables.has(part.mint) ? "short" : holdingTerm(lot.acquired, event.time, country),
          });
        }
      }
      row.disposals = disposals;
      if (row.gain != null) {
        addDisposals(summary, disposals);
        const taxable = country === "IN" ? row.gain + fee : row.gain;
        summary.positiveGains = (summary.positiveGains ?? 0) + Math.max(0, taxable);
      }
    };

    if (event.kind === "swap" && outgoing.length === 1 && incoming.length === 1) {
      const out = outgoing[0], inc = incoming[0];
      const disposed = remove(out.mint, -out.amount);
      const value = event.valueUsd;
      row.basis = disposed.basis;
      if (stables.has(out.mint)) {
        add(inc.mint, inc.amount, value == null ? null : value + fee, event.time);
        row.basis = value == null ? null : value + fee;
      } else {
        if (value != null) summary.sales += value;
        if (value != null && disposed.basis != null) {
          row.gain = value - fee - disposed.basis;
          summary.gain += row.gain;
        } else row.incomplete = true;
        recordDisposal([{ mint: out.mint, lots: disposed.lots }], disposed.basis != null);
        add(inc.mint, inc.amount, value == null ? null : value, event.time);
      }
      if (value == null) row.incomplete = true;
    } else if (event.kind === "incoming") {
      const allocated = event.changes.length > 1 && event.changes.every(c => c.valueUsd != null);
      const allocatedTotal = allocated ? event.changes.reduce((sum, c) => sum + (c.valueUsd ?? 0), 0) : 0;
      for (const c of incoming) {
        const value = allocated && event.valueUsd != null
          ? annotation.valueUsd != null
            ? allocatedTotal > 0 ? event.valueUsd * (c.valueUsd ?? 0) / allocatedTotal : null
            : c.valueUsd ?? null
          : event.valueUsd == null && event.changes.length > 1
            ? c.valueUsd ?? (stables.has(c.mint) ? c.amount : null)
            : event.valueUsd;
        const acquired = annotation.acquired ??
          (country !== "custom" && annotation.label !== "payment" && annotation.label !== "airdrop" ? null : event.time);
        if (annotation.label === "payment" || annotation.label === "airdrop") {
          if (value != null) summary.income += value;
          else row.incomplete = true;
          add(c.mint, c.amount, value, acquired);
        } else {
          add(c.mint, c.amount, value, acquired);
          if (value == null && !stables.has(c.mint)) row.incomplete = true;
        }
      }
      if (!annotation.label) row.incomplete = true;
    } else if (event.kind === "outgoing") {
      let basis = 0;
      let known = true;
      const parts: { mint: string; lots: Lot[] }[] = [];
      for (const c of outgoing) {
        const result = remove(c.mint, -c.amount);
        parts.push({ mint: c.mint, lots: result.lots });
        if (result.basis == null) known = false;
        else basis += result.basis;
      }
      row.basis = known ? basis : null;
      if (annotation.label === "payment") {
        if (known && event.valueUsd != null) {
          row.gain = event.valueUsd - fee - basis;
          summary.gain += row.gain;
        } else row.incomplete = true;
        if (parts.length <= 1) recordDisposal(parts, known);
        else {
          // Multiple assets have different units; allocate by value when available.
          const weights = parts.map(p => {
            const change = outgoing.find(c => c.mint === p.mint);
            return change?.valueUsd ?? Math.max(0, p.lots.reduce((s, l) => s + (l.cost ?? 0), 0));
          });
          const weightTotal = weights.reduce((s, w) => s + w, 0);
          const disposals: Disposal[] = [];
          parts.forEach((p, i) => {
            const assetShare = weightTotal > 0 ? weights[i] / weightTotal : 1 / parts.length;
            const qty = p.lots.reduce((s, l) => s + l.quantity, 0);
            for (const lot of p.lots) {
              const share = qty > 0 ? assetShare * lot.quantity / qty : 0;
              const proceeds = event.valueUsd == null ? null : event.valueUsd * share;
              disposals.push({
                mint: p.mint, quantity: lot.quantity, acquired: lot.acquired, basis: lot.cost, proceeds,
                gain: row.gain != null && proceeds != null && lot.cost != null
                  ? proceeds - (country === "IN" ? 0 : fee * share) - lot.cost : null,
                term: stables.has(p.mint) ? "short" : holdingTerm(lot.acquired, event.time, country),
              });
            }
          });
          row.disposals = disposals;
          if (row.gain != null) {
            addDisposals(summary, disposals);
            summary.positiveGains = (summary.positiveGains ?? 0) + Math.max(0, row.gain + (country === "IN" ? fee : 0));
          }
        }
      } else if (!annotation.label) row.incomplete = true;
    } else if (event.kind === "other") {
      for (const c of outgoing) remove(c.mint, -c.amount);
      for (const c of incoming) add(c.mint, c.amount, null, null);
      if (event.changes.length > 0) row.incomplete = true;
    }
    if (row.incomplete) summary.incomplete++;
    rows.push(row);
  }

  const positions: Record<string, Position> = {};
  for (const [mint, lots] of inventory) {
    const p: Position = { mint, quantity: 0, cost: 0, unknownQuantity: 0 };
    for (const lot of lots) {
      if (lot.cost == null) p.unknownQuantity += lot.quantity;
      else {
        p.quantity += lot.quantity;
        p.cost += lot.cost;
      }
    }
    if (settings.method === "fifo") p.fifo = lots.map(l => ({ ...l }));
    p.lots = lots.map(l => ({ ...l }));
    positions[mint] = p;
  }
  return { rows: rows.reverse(), positions, years };
}
