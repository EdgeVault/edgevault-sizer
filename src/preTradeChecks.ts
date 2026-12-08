export type CheckTone = 'quiet' | 'close' | 'beyond' | 'unknown';

export type HoldReason = 'daily-limit' | 'break-after-losses' | 'max-trades' | 'max-positions';

export interface CheckRow {
  value: string;
  items?: string[];
  tone: CheckTone;
  hint: string;
}

// Share of the daily limit at which a row turns from quiet to close.
const LOSS_WARN_RATIO = 0.75;

// Under this much of a day's net, a figure reads as flat.
const FLAT_EPSILON = 0.005;

const LIMIT_TITLE = 'Limit after this trade';

function unknownLimit(value: string, body: string): CheckRow {
  return { value, tone: 'unknown', hint: `${LIMIT_TITLE}\n${body}` };
}

// Where today would stand against the daily loss limit if this trade stops out.
// todayNet is negative when down, so a trader $50 up who loses $99.98 is $49.98 down.
export function limitAfterTrade(i: {
  lossAtStopUsd: number | null;
  worstCaseUsd: number | null;
  todayNet: number;
  limit: number | null;
  percentLimit: number | null;
  limitUnread: boolean;
  limitReading: boolean;
  limitLocked?: boolean;
  logUnread: boolean;
  lossSource: 'logged' | 'observed' | 'none';
  fmtUsd: (n: number) => string;
}): CheckRow | null {
  const loss = i.lossAtStopUsd;
  if (loss == null || !Number.isFinite(loss) || loss <= 0) return null;

  if (i.limitReading) {
    return unknownLimit('Checking your limit', 'Your daily loss limit is still being read.');
  }
  if (i.limitUnread && i.limitLocked) {
    return unknownLimit('Vault locked', 'Your daily loss limit is in your vault. Unlock it and this row shows what this trade would leave of it.');
  }
  if (i.limitUnread) {
    return unknownLimit("Couldn't read your limit", "Your daily loss limit couldn't be read, so this trade can't be set against it. Refresh to try again.");
  }
  const limit = i.limit != null && Number.isFinite(i.limit) && i.limit > 0 ? i.limit : null;
  if (limit === null && i.percentLimit != null && Number.isFinite(i.percentLimit) && i.percentLimit > 0) {
    const pct = `${i.percentLimit.toFixed(Number.isInteger(i.percentLimit) ? 0 : 1)}%`;
    return unknownLimit(
      `${pct} limit, not measured`,
      `Your limit is ${pct} of your account. EdgeVault can't read your account equity, so it can't measure this trade against it. Set the limit in currency to see it here.`,
    );
  }
  if (limit === null) {
    return unknownLimit('No daily limit set', 'Set a daily loss limit in the Tilt tracker and this row shows what this trade would leave of it.');
  }
  if (i.logUnread) {
    return unknownLimit("Couldn't read today's log", "Today's log couldn't be read, so the day's figure here may be partial. Refresh to try again.");
  }

  const net = Number.isFinite(i.todayNet) ? i.todayNet : 0;
  const after = Math.max(0, loss - net);
  // n losses fit while n x loss - net <= limit, so a day in profit has that much more room.
  const covers = Math.max(0, Math.floor((limit + net) / loss));
  const tone: CheckTone = after > limit ? 'beyond' : after >= limit * LOSS_WARN_RATIO ? 'close' : 'quiet';

  const lossText = i.fmtUsd(loss);
  const afterText = i.fmtUsd(after);
  const limitText = i.fmtUsd(limit);
  const lead = net < -FLAT_EPSILON
    ? `You're ${i.fmtUsd(-net)} down today, and this trade loses ${lossText} at your stop.`
    : net > FLAT_EPSILON
      ? `You're ${i.fmtUsd(net)} up today, and this trade loses ${lossText} at your stop.`
      : `This trade loses ${lossText} at your stop.`;
  const lines = [`${lead} That would put today at ${afterText} of your ${limitText} daily limit.`];
  if (after > limit) lines.push(`That's ${i.fmtUsd(after - limit)} past your limit.`);
  if (i.worstCaseUsd != null && Number.isFinite(i.worstCaseUsd) && i.worstCaseUsd > 0) {
    lines.push(`If the position is liquidated instead, ${i.fmtUsd(Math.max(0, i.worstCaseUsd - net))} of ${limitText}.`);
  }
  lines.push(
    covers === 0
      ? "Your limit doesn't cover a loss this size today."
      : `Your limit covers ${covers} ${covers === 1 ? 'loss' : 'losses'} this size today.`,
  );
  if (i.lossSource === 'observed') lines.push("Today's figure is measured from your fills.");
  else if (i.lossSource === 'logged') lines.push("Today's figure is what you logged in the Tilt tracker.");

  return { value: `${afterText} of ${limitText}`, tone, hint: `${LIMIT_TITLE}\n${lines.join(' ')}` };
}

// "4 min", "1 h 5 min", "2 h"; under a minute reads "under 1 min".
export function minutesWords(ms: number): string {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  if (mins < 1) return 'under 1 min';
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

// How long ago today's last losing trade closed, and the run of losses it sits in.
// Null with no loss today, or once a win or a breakeven has ended the run.
export function sinceLastLoss(i: {
  run: number;
  lastLossAtMs: number | null;
  nowMs: number;
  breakOn: boolean;
  breakCount: number;
  breakMinutes: number;
  breakRunning: boolean;
}): CheckRow | null {
  if (!(i.run > 0) || i.lastLossAtMs == null || !Number.isFinite(i.lastLossAtMs)) return null;
  const time = minutesWords(i.nowMs - i.lastLossAtMs);
  const ago = time === 'under 1 min' ? 'under 1 min ago' : `${time} ago`;
  const tone: CheckTone = i.breakOn && i.breakRunning ? 'beyond' : i.breakOn && i.run + 1 >= i.breakCount ? 'close' : 'quiet';
  const base = `Your last losing trade closed ${ago}, and it was loss ${i.run} in a row, from the trades EdgeVault has read today.`;
  const lines = [
    i.breakOn
      ? `${base} Your break starts after ${i.breakCount} in a row and lasts ${i.breakMinutes} minutes.`
      : `${base} You haven't set a break after losses.`,
  ];
  if (tone === 'close') lines.push('One more loss in a row starts your break.');
  return {
    value: time,
    items: [i.run === 1 ? '1 loss' : `${i.run} in a row`],
    tone,
    hint: `Since your last loss\n${lines.join(' ')}`,
  };
}

const CHECKING_LINE = 'Checking your limit. Exit only until it loads.';

// Whether order entry is off, and until when. Null while nothing is held.
export function orderEntryRow(lock: {
  locked: boolean;
  ready: boolean;
  message?: string;
  holdReason?: HoldReason;
  minutesLeft?: number;
}): CheckRow | null {
  if (!lock.ready) {
    return { value: 'Exit only', tone: 'unknown', hint: `Order entry\n${lock.message?.trim() || CHECKING_LINE}` };
  }
  if (!lock.locked) return null;
  let value: string;
  switch (lock.holdReason) {
    case 'break-after-losses':
      value = `Off for ${Math.max(1, lock.minutesLeft ?? 1)} min`;
      break;
    case 'max-positions':
      value = 'Off until a position closes';
      break;
    default:
      value = 'Off until midnight';
  }
  return { value, tone: 'beyond', hint: `Order entry\n${lock.message?.trim() || 'EdgeVault order entry is off. Exits stay open.'}` };
}

function gapPct(gapBps: number): string {
  return `${(gapBps / 100).toFixed(1)}%`;
}

// "31.8% past stop"; a liquidation on the near side of the stop reads "0.3% before your stop".
function gapPastStopText(gapBps: number | null | undefined): string | null {
  if (gapBps == null || !Number.isFinite(gapBps)) return null;
  return gapBps < 0 ? `${gapPct(-gapBps)} before your stop` : `${gapPct(gapBps)} past stop`;
}

// "8 hours", "1 day", "3 days", "36 hours", "1 week".
function formatHold(hours: number): string {
  if (hours === 168) return '1 week';
  if (hours >= 24 && hours % 24 === 0) {
    const d = hours / 24;
    return `${d} ${d === 1 ? 'day' : 'days'}`;
  }
  return `${Math.round(hours * 100) / 100} ${hours === 1 ? 'hour' : 'hours'}`;
}

// How far the venue's liquidation sits from the trader's stop. Rose where liquidation is already
// before the stop, amber where funding over the planned hold takes it there, otherwise quiet.
export function liquidationTail(i: {
  gapBps: number | null;
  insideStop: boolean;
  fundingHoldHours: number | null;
}): { text: string; tone: CheckTone } | null {
  const gap = gapPastStopText(i.gapBps);
  if (i.insideStop) return { text: gap ?? 'before your stop', tone: 'beyond' };
  if (i.fundingHoldHours != null && Number.isFinite(i.fundingHoldHours) && i.fundingHoldHours > 0) {
    return { text: `before your stop after ${formatHold(i.fundingHoldHours)}`, tone: 'close' };
  }
  return gap ? { text: gap, tone: 'quiet' } : null;
}
