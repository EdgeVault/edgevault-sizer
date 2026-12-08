import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { gumLiquidationPrice, gumMaintenance, type GumMarket, type Tier } from '../src/gumLiquidation.ts';

// SOL on GUM's markets list: taker 3.5 bps, liquidation fee 50 bps, and a five tier ladder.
// Each tier has its own deduction, so maintenance is continuous at a bound (10,000 x 1% is 10,000 x 2% - 99.999997).
const tiers: Tier[] = [
  { lowerUsd: 0, upperUsd: 10_000, mmr: 0.01, deductionUsd: 0 },
  { lowerUsd: 10_000, upperUsd: 20_000, mmr: 0.02, deductionUsd: 99.999997 },
  { lowerUsd: 20_000, upperUsd: 50_000, mmr: 0.025, deductionUsd: 199.999994 },
  { lowerUsd: 50_000, upperUsd: 100_000, mmr: 0.05, deductionUsd: 1450.000012 },
  { lowerUsd: 100_000, upperUsd: 200_000, mmr: 0.1, deductionUsd: 6449.999993 },
];
const sol: GumMarket = { mmr: 0.01, mmrMaxNotionalUsd: 10_000, tiers, takerFee: 0.00035, liquidationFee: 0.005 };
const closeFees = 0.00035 + 0.005;

describe('gumLiquidationPrice', () => {
  it('first tier, worked by hand: long, 36 SOL at 68, 10x', () => {
    const q = 36;
    const E = 68;
    const C = (q * E) / 10;
    const p = gumLiquidationPrice({ side: 'long', sizeBase: q, entry: E, collateral: C }, sol)!;
    assert.ok(Math.abs(p - (q * E - C) / (q * (1 - (0.01 + 0.00035 + 0.005)))) < 1e-8);
    // The fees to close sit above the same figure on the maintenance rate alone.
    assert.ok(p > (q * E - C) / (q * (1 - 0.01)));
  });

  it("in the second tier it is that tier's maintenance plus the fees to close, on the value closed", () => {
    const q = 300;
    const E = 68;
    const C = (q * E) / 10;
    const p = gumLiquidationPrice({ side: 'long', sizeBase: q, entry: E, collateral: C }, sol)!;
    const N = q * p;
    const tier = tiers.find((t) => N > t.lowerUsd && N <= (t.upperUsd as number))!;
    assert.equal(tier.mmr, 0.02);
    const equity = C + q * (p - E);
    assert.ok(Math.abs(equity - (N * (tier.mmr + closeFees) - tier.deductionUsd)) < 1e-4);
  });

  it('a short liquidates above its entry, on the same rule', () => {
    const q = 36;
    const E = 68;
    const C = (q * E) / 10;
    const p = gumLiquidationPrice({ side: 'short', sizeBase: q, entry: E, collateral: C }, sol)!;
    assert.ok(Math.abs(p - (q * E + C) / (q * (1 + 0.01 + 0.00035 + 0.005))) < 1e-8);
    assert.ok(p > E);
  });

  it('takes the opening fee out of the margin', () => {
    const pos = { side: 'long' as const, sizeBase: 36, entry: 68, collateral: 244.8 };
    const without = gumLiquidationPrice(pos, sol)!;
    const withFee = gumLiquidationPrice({ ...pos, debits: 8.568 }, sol)!;
    assert.ok(withFee > without);
  });

  it('is null without the taker or the liquidation fee', () => {
    const pos = { side: 'long' as const, sizeBase: 36, entry: 68, collateral: 244.8 };
    assert.equal(gumLiquidationPrice(pos, { ...sol, takerFee: null }), null);
    assert.equal(gumLiquidationPrice(pos, { ...sol, liquidationFee: null }), null);
    assert.equal(gumLiquidationPrice(pos, { ...sol, liquidationFee: Number.NaN }), null);
  });

  it('is null past the published ladder', () => {
    const pos = { side: 'long' as const, sizeBase: 5000, entry: 68, collateral: 34_000 };
    assert.equal(gumLiquidationPrice(pos, sol), null);
  });

  it('without a ladder, reads the flat rate only up to its bound', () => {
    const flat: GumMarket = { ...sol, tiers: null };
    const small = { side: 'long' as const, sizeBase: 36, entry: 68, collateral: 244.8 };
    assert.ok(Math.abs(gumLiquidationPrice(small, flat)! - gumLiquidationPrice(small, sol)!) < 1e-12);
    assert.equal(gumLiquidationPrice({ ...small, sizeBase: 300, collateral: 2040 }, flat), null);
  });

  it('is null for a size or entry of nothing', () => {
    assert.equal(gumLiquidationPrice({ side: 'long', sizeBase: 0, entry: 68, collateral: 100 }, sol), null);
    assert.equal(gumLiquidationPrice({ side: 'long', sizeBase: 1, entry: 0, collateral: 100 }, sol), null);
  });
});

describe('gumMaintenance', () => {
  it('is the tier rate plus the fees to close on the notional, less the tier deduction', () => {
    assert.ok(Math.abs(gumMaintenance(100, 68, sol)! - 6800 * (0.01 + closeFees)) < 1e-9);
    assert.ok(Math.abs(gumMaintenance(300, 68, sol)! - (20_400 * (0.025 + closeFees) - 199.999994)) < 1e-9);
  });

  it('is continuous across a tier bound', () => {
    const below = gumMaintenance(10_000 / 68, 68, sol)!;
    const above = gumMaintenance(10_000.01 / 68, 68, sol)!;
    assert.ok(Math.abs(above - below) < 0.01);
  });

  it('is null without the fees, and past the ladder', () => {
    assert.equal(gumMaintenance(100, 68, { ...sol, takerFee: null }), null);
    assert.equal(gumMaintenance(10_000, 68, sol), null);
  });
});
