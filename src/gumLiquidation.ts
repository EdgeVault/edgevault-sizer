// GUM liquidates an isolated position when its margin, at the mark price, drops below the maintenance
// margin plus the fees to close, which are the taker fee and the market's liquidation fee.
// https://docs.gum.ag/perps/liquidation
//
// So the threshold is the maintenance rate plus (taker + liquidation fee), added to every tier's rate.
// Each tier keeps its own deduction, so the ladder stays continuous.
//
// Every function returns null where an input is missing or the position is past the published ladder.

export type Side = 'long' | 'short';

export interface Tier {
  lowerUsd: number;
  upperUsd: number | null;
  mmr: number;
  deductionUsd: number;
}

export interface GumMarket {
  // Flat maintenance rate (first tier), as a fraction of notional, and the notional it holds up to.
  mmr: number | null;
  mmrMaxNotionalUsd: number | null;
  // The market's full ladder, where it publishes one.
  tiers?: Tier[] | null;
  // Fractions of the value closed.
  takerFee: number | null;
  liquidationFee: number | null;
}

export interface Position {
  side: Side;
  sizeBase: number;
  entry: number;
  collateral: number;
  // Taken out of the posted margin at open, such as the opening fee.
  debits?: number;
}

// Liquidation price from posted margin, with maintenance = mmr * q * P - deduction:
//   long:  P = (q*E - C + debits - deduction) / (q * (1 - mmr))
//   short: P = (q*E + C - debits + deduction) / (q * (1 + mmr))
function liquidationFromMargin(pos: Position, mmr: number, deductionUsd = 0): number | null {
  const { side, sizeBase: q, entry: E, collateral: C } = pos;
  const d = pos.debits ?? 0;
  const k = deductionUsd;
  if (!(q > 0) || !(E > 0) || !Number.isFinite(C) || !Number.isFinite(d) || !Number.isFinite(k) || !(mmr >= 0) || mmr >= 1) return null;
  const p = side === 'long' ? (q * E - C + d - k) / (q * (1 - mmr)) : (q * E + C - d + k) / (q * (1 + mmr));
  return Number.isFinite(p) ? Math.max(0, p) : null;
}

// The ladder if it is usable (sorted, starting at 0, finite), else null.
function usableTiers(m: GumMarket): Tier[] | null {
  const t = m.tiers;
  if (!Array.isArray(t) || t.length === 0) return null;
  const ok = t.every((x) => Number.isFinite(x.lowerUsd) && x.lowerUsd >= 0 && Number.isFinite(x.mmr) && x.mmr >= 0 && x.mmr < 1
    && Number.isFinite(x.deductionUsd) && (x.upperUsd == null || (Number.isFinite(x.upperUsd) && x.upperUsd > x.lowerUsd)));
  if (!ok) return null;
  const sorted = [...t].sort((a, b) => a.lowerUsd - b.lowerUsd);
  return sorted[0].lowerUsd === 0 ? sorted : null;
}

// The tier a notional falls in. Without a ladder only the first tier is known, up to its bound.
function tierAt(m: GumMarket, notionalUsd: number): { mmr: number; deduction: number } | null {
  const tiers = usableTiers(m);
  if (tiers) {
    const n = Math.max(0, notionalUsd);
    const t = tiers.find((x) => n <= (x.upperUsd ?? Infinity) && (x === tiers[0] || n > x.lowerUsd));
    return t ? { mmr: t.mmr, deduction: t.deductionUsd } : null;
  }
  if (m.mmr == null) return null;
  if (m.mmrMaxNotionalUsd != null && notionalUsd > m.mmrMaxNotionalUsd) return null;
  return { mmr: m.mmr, deduction: 0 };
}

// The market with the fees to close added to every maintenance rate: GUM's liquidation threshold.
function withFees(m: GumMarket): GumMarket | null {
  const taker = m.takerFee;
  const liq = m.liquidationFee;
  if (taker == null || !Number.isFinite(taker)) return null;
  if (liq == null || !Number.isFinite(liq)) return null;
  const f = taker + liq;
  return {
    ...m,
    mmr: m.mmr == null ? m.mmr : m.mmr + f,
    tiers: m.tiers ? m.tiers.map((t) => ({ ...t, mmr: t.mmr + f })) : m.tiers,
  };
}

// The margin GUM needs held for q base at price P: maintenance plus the fees to close.
export function gumMaintenance(q: number, P: number, m: GumMarket): number | null {
  const t = withFees(m);
  if (!t) return null;
  const tier = tierAt(t, q * P);
  return tier == null ? null : tier.mmr * q * P - tier.deduction;
}

// The tier follows the position value at the liquidation price. Maintenance is continuous in the
// notional, so exactly one tier's solution lands inside its own bounds, and that one is the liquidation.
export function gumLiquidationPrice(pos: Position, m: GumMarket): number | null {
  const t = withFees(m);
  if (!t) return null;
  const tiers = usableTiers(t);
  if (tiers) {
    for (const tier of tiers) {
      const p = liquidationFromMargin(pos, tier.mmr, tier.deductionUsd);
      if (p == null) continue;
      const n = pos.sizeBase * p;
      const lo = tier === tiers[0] ? -Infinity : tier.lowerUsd;
      const hi = tier.upperUsd ?? Infinity;
      const tol = 1e-9 * Math.max(1, n);
      if (n >= lo - tol && n <= hi + tol) return p;
    }
    return null;
  }
  const first = tierAt(t, pos.sizeBase * pos.entry);
  if (first == null) return null;
  const p = liquidationFromMargin(pos, first.mmr);
  if (p == null) return null;
  // Only the first tier is known: check its bound again at the liquidation price's notional.
  return tierAt(t, pos.sizeBase * p) == null ? null : p;
}
