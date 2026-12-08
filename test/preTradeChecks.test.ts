import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { limitAfterTrade, liquidationTail, minutesWords, orderEntryRow, sinceLastLoss, type CheckRow } from '../src/preTradeChecks.ts';

const fmtUsd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

const has = (text: string, part: string) => assert.ok(text.includes(part), `${JSON.stringify(text)} should include ${JSON.stringify(part)}`);
const lacks = (text: string, part: string) => assert.ok(!text.includes(part), `${JSON.stringify(text)} should not include ${JSON.stringify(part)}`);

const base = {
  lossAtStopUsd: 100 as number | null,
  worstCaseUsd: 150 as number | null,
  todayNet: 0,
  limit: 200 as number | null,
  percentLimit: null as number | null,
  limitUnread: false,
  limitReading: false,
  logUnread: false,
  lossSource: 'none' as 'logged' | 'observed' | 'none',
  fmtUsd,
};
const limitRow = (over: Partial<typeof base> = {}) => limitAfterTrade({ ...base, ...over });

describe('limitAfterTrade', () => {
  it('is null while there is no loss at the stop to size', () => {
    assert.equal(limitRow({ lossAtStopUsd: null }), null);
    assert.equal(limitRow({ lossAtStopUsd: 0 }), null);
    assert.equal(limitRow({ lossAtStopUsd: Number.NaN }), null);
  });

  it('reads the day down, flat and up', () => {
    const down = limitRow({ todayNet: -50 })!;
    assert.equal(down.value, '$150 of $200');
    has(down.hint, "You're $50 down today, and this trade loses $100 at your stop.");
    const flat = limitRow()!;
    assert.equal(flat.value, '$100 of $200');
    has(flat.hint, 'This trade loses $100 at your stop. That would put today at $100 of your $200 daily limit.');
    const up = limitRow({ todayNet: 50 })!;
    assert.equal(up.value, '$50 of $200');
    has(up.hint, "You're $50 up today");
  });

  it('nets a profit day against the loss and never goes below zero', () => {
    assert.equal(limitRow({ todayNet: 250 })!.value, '$0 of $200');
  });

  it('steps tone at exactly 75% and just past 100%', () => {
    assert.equal(limitRow({ lossAtStopUsd: 149.99 })!.tone, 'quiet');
    assert.equal(limitRow({ lossAtStopUsd: 150 })!.tone, 'close');
    assert.equal(limitRow({ lossAtStopUsd: 200 })!.tone, 'close');
    const beyond = limitRow({ lossAtStopUsd: 200.01 })!;
    assert.equal(beyond.tone, 'beyond');
    has(beyond.hint, "That's $0.01 past your limit.");
  });

  it('counts how many losses this size the limit holds, floored and never negative', () => {
    has(limitRow()!.hint, 'Your limit covers 2 losses this size today.');
    has(limitRow({ lossAtStopUsd: 150 })!.hint, 'Your limit covers 1 loss this size today.');
    has(limitRow({ todayNet: -150 })!.hint, "Your limit doesn't cover a loss this size today.");
    // Already past the limit on the day: still zero, not a negative count.
    has(limitRow({ todayNet: -500 })!.hint, "Your limit doesn't cover a loss this size today.");
  });

  it('counts a day in profit as room, floor((limit + net) / loss)', () => {
    // $100 up on a $200 limit: three $100 losses put the day $200 down, exactly the limit.
    has(limitRow({ todayNet: 100 })!.hint, 'Your limit covers 3 losses this size today.');
    // $50 up: 2.5, floored to 2.
    has(limitRow({ todayNet: 50 })!.hint, 'Your limit covers 2 losses this size today.');
    // $250 up with a $150 loss: (200 + 250) / 150 = 3.
    has(limitRow({ todayNet: 250, lossAtStopUsd: 150 })!.hint, 'Your limit covers 3 losses this size today.');
  });

  it('adds the worst case only where there is one', () => {
    has(limitRow()!.hint, 'If the position is liquidated instead, $150 of $200.');
    lacks(limitRow({ worstCaseUsd: null })!.hint, 'liquidated instead');
  });

  it('says where the day came from', () => {
    has(limitRow({ lossSource: 'observed' })!.hint, "Today's figure is measured from your fills.");
    has(limitRow({ lossSource: 'logged' })!.hint, "Today's figure is what you logged in the Tilt tracker.");
    lacks(limitRow()!.hint, "Today's figure");
  });

  it('is unknown, never quiet, for no limit, a percentage, loading, locked, unread and an unread log', () => {
    const none = limitRow({ limit: null })!;
    assert.equal(none.value, 'No daily limit set');
    const pct = limitRow({ limit: null, percentLimit: 2 })!;
    assert.equal(pct.value, '2% limit, not measured');
    has(pct.hint, "EdgeVault can't read your account equity");
    assert.equal(limitRow({ limit: null, percentLimit: 1.5 })!.value, '1.5% limit, not measured');
    const reading = limitRow({ limitReading: true, limitUnread: true })!;
    assert.equal(reading.value, 'Checking your limit');
    const locked = limitAfterTrade({ ...base, limitUnread: true, limitLocked: true })!;
    assert.equal(locked.value, 'Vault locked');
    const unread = limitRow({ limitUnread: true })!;
    assert.equal(unread.value, "Couldn't read your limit");
    const log = limitRow({ logUnread: true })!;
    assert.equal(log.value, "Couldn't read today's log");
    for (const r of [none, pct, reading, locked, unread, log]) {
      assert.equal(r.tone, 'unknown');
      assert.equal(r.items, undefined);
    }
  });

  it('puts the value alone in `value`', () => {
    lacks(limitRow()!.value, '·');
  });
});

describe('minutesWords', () => {
  it('reads minutes and hours', () => {
    assert.equal(minutesWords(30_000), 'under 1 min');
    assert.equal(minutesWords(4 * 60_000 + 10_000), '4 min');
    assert.equal(minutesWords(60 * 60_000), '1 h');
    assert.equal(minutesWords(125 * 60_000), '2 h 5 min');
    assert.equal(minutesWords(-5_000), 'under 1 min');
  });
});

const NOW = 1_000_000_000_000;
const lastLoss = (over: Partial<Parameters<typeof sinceLastLoss>[0]> = {}) =>
  sinceLastLoss({ run: 2, lastLossAtMs: NOW - 4 * 60_000, nowMs: NOW, breakOn: false, breakCount: 3, breakMinutes: 10, breakRunning: false, ...over });

describe('sinceLastLoss', () => {
  it('is null with no loss today or after a win (a run of zero)', () => {
    assert.equal(lastLoss({ run: 0, lastLossAtMs: null }), null);
    assert.equal(lastLoss({ run: 0 }), null);
    assert.equal(lastLoss({ lastLossAtMs: null }), null);
  });

  it('shows the time and the run', () => {
    const r = lastLoss()!;
    assert.equal(r.value, '4 min');
    assert.deepEqual(r.items, ['2 in a row']);
    assert.deepEqual(lastLoss({ run: 1 })!.items, ['1 loss']);
  });

  it('is quiet with no break set, and the hint says so', () => {
    const r = lastLoss()!;
    assert.equal(r.tone, 'quiet');
    has(r.hint, "You haven't set a break after losses.");
    has(r.hint, 'from the trades EdgeVault has read today');
  });

  it('is amber one loss short of the break, and the hint says what the next loss does', () => {
    const r = lastLoss({ breakOn: true, breakCount: 3 })!;
    assert.equal(r.tone, 'close');
    has(r.hint, 'Your break starts after 3 in a row and lasts 10 minutes.');
    has(r.hint, 'One more loss in a row starts your break.');
  });

  it('is quiet while further than one loss from the break', () => {
    assert.equal(lastLoss({ run: 1, breakOn: true, breakCount: 3 })!.tone, 'quiet');
  });

  it('is rose while the break runs', () => {
    const r = lastLoss({ run: 3, breakOn: true, breakCount: 3, breakRunning: true })!;
    assert.equal(r.tone, 'beyond');
    lacks(r.hint, 'One more loss');
  });

  it('is amber after a break that has run out, since the next loss starts another', () => {
    assert.equal(lastLoss({ run: 3, breakOn: true, breakCount: 3, breakRunning: false })!.tone, 'close');
  });

  it('says "under 1 min" inside the first minute', () => {
    const r = lastLoss({ lastLossAtMs: NOW - 10_000 })!;
    assert.equal(r.value, 'under 1 min');
    has(r.hint, 'closed under 1 min ago');
  });
});

describe('orderEntryRow', () => {
  it('is null while nothing is held and the limit is read', () => {
    assert.equal(orderEntryRow({ locked: false, ready: true }), null);
  });

  it("maps each hold to its words, with the hold's own message as the hint", () => {
    const daily = orderEntryRow({ locked: true, ready: true, holdReason: 'daily-limit', message: 'Daily limit hit. Your note: walk the dog' })!;
    assert.equal(daily.value, 'Off until midnight');
    assert.equal(daily.tone, 'beyond');
    assert.equal(daily.hint, 'Order entry\nDaily limit hit. Your note: walk the dog');
    assert.equal(orderEntryRow({ locked: true, ready: true, holdReason: 'max-trades' })!.value, 'Off until midnight');
    assert.equal(orderEntryRow({ locked: true, ready: true, holdReason: 'max-positions' })!.value, 'Off until a position closes');
    assert.equal(orderEntryRow({ locked: true, ready: true, holdReason: 'break-after-losses', minutesLeft: 8 })!.value, 'Off for 8 min');
    assert.equal(orderEntryRow({ locked: true, ready: true, holdReason: 'break-after-losses' })!.value, 'Off for 1 min');
  });

  it('reads "Exit only" in muted grey while the limit is not read', () => {
    const r = orderEntryRow({ locked: false, ready: false, message: 'Checking your limit. Exit only until it loads.' })!;
    assert.equal(r.value, 'Exit only');
    assert.equal(r.tone, 'unknown');
    assert.equal(r.hint, 'Order entry\nChecking your limit. Exit only until it loads.');
    has(orderEntryRow({ locked: false, ready: false })!.hint, 'Exit only until it loads');
  });
});

describe('liquidationTail', () => {
  it('reads how far past the stop liquidation sits, quiet', () => {
    assert.deepEqual(liquidationTail({ gapBps: 20, insideStop: false, fundingHoldHours: null }), { text: '0.2% past stop', tone: 'quiet' });
  });

  it('is rose where liquidation comes before the stop', () => {
    assert.deepEqual(liquidationTail({ gapBps: -200, insideStop: true, fundingHoldHours: null }), { text: '2.0% before your stop', tone: 'beyond' });
    assert.deepEqual(liquidationTail({ gapBps: null, insideStop: true, fundingHoldHours: null }), { text: 'before your stop', tone: 'beyond' });
  });

  it('is amber where funding over the planned hold takes liquidation past the stop', () => {
    assert.deepEqual(liquidationTail({ gapBps: 20, insideStop: false, fundingHoldHours: 72 }), { text: 'before your stop after 3 days', tone: 'close' });
  });

  it('says the hold in words', () => {
    const text = (fundingHoldHours: number) => liquidationTail({ gapBps: 20, insideStop: false, fundingHoldHours })!.text;
    assert.equal(text(8), 'before your stop after 8 hours');
    assert.equal(text(1), 'before your stop after 1 hour');
    assert.equal(text(24), 'before your stop after 1 day');
    assert.equal(text(36), 'before your stop after 36 hours');
    assert.equal(text(168), 'before your stop after 1 week');
  });

  it('is null with no gap figure', () => {
    assert.equal(liquidationTail({ gapBps: null, insideStop: false, fundingHoldHours: null }), null);
  });
});

describe('no verdict words', () => {
  const VERDICT = /\b(safe|pass(ed)?|fail(ed)?|good|ok(ay)?|all clear|ready|go)\b/i;

  it('appears in no string the module returns', () => {
    const rows: CheckRow[] = [];
    const push = (r: CheckRow | null) => { if (r) rows.push(r); };
    for (const todayNet of [-300, -50, 0, 50, 300]) {
      for (const lossAtStopUsd of [40, 100, 160, 200, 260]) {
        for (const lossSource of ['logged', 'observed', 'none'] as const) {
          push(limitRow({ todayNet, lossAtStopUsd, lossSource }));
        }
      }
    }
    push(limitRow({ limit: null }));
    push(limitRow({ limit: null, percentLimit: 2 }));
    push(limitRow({ limit: null, percentLimit: 1.5 }));
    push(limitRow({ limitReading: true }));
    push(limitRow({ limitUnread: true }));
    push(limitRow({ logUnread: true }));
    push(limitRow({ worstCaseUsd: null }));
    for (const run of [1, 2, 3, 4]) {
      for (const lastLossAtMs of [NOW - 10_000, NOW - 4 * 60_000, NOW - 125 * 60_000]) {
        for (const breakOn of [false, true]) {
          for (const breakRunning of [false, true]) push(lastLoss({ run, lastLossAtMs, breakOn, breakRunning }));
        }
      }
    }
    // The hold's own words are passed through; the module's fallbacks are checked here.
    push(orderEntryRow({ locked: false, ready: false }));
    push(orderEntryRow({ locked: true, ready: true }));
    for (const holdReason of ['daily-limit', 'break-after-losses', 'max-trades', 'max-positions'] as const) {
      push(orderEntryRow({ locked: true, ready: true, holdReason, minutesLeft: 8 }));
    }
    assert.ok(rows.length > 40);
    for (const r of rows) {
      for (const s of [r.value, ...(r.items ?? []), r.hint]) assert.doesNotMatch(s, VERDICT);
    }
    for (const t of [
      liquidationTail({ gapBps: 20, insideStop: false, fundingHoldHours: null }),
      liquidationTail({ gapBps: -20, insideStop: true, fundingHoldHours: null }),
      liquidationTail({ gapBps: 20, insideStop: false, fundingHoldHours: 72 }),
    ]) assert.doesNotMatch(t!.text, VERDICT);
  });
});
