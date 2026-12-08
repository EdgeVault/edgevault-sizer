export type CheckTone = 'quiet' | 'close' | 'beyond' | 'unknown';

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
  lossSource: 'logged' | 'observed' | 'none';
  fmtUsd: (n: number) => string;
}): CheckRow | null {
  const loss = i.lossAtStopUsd;
  if (loss == null || !Number.isFinite(loss) || loss <= 0) return null;

  const limit = i.limit != null && Number.isFinite(i.limit) && i.limit > 0 ? i.limit : null;
  if (limit === null) {
    return unknownLimit('No daily limit set', 'Set a daily loss limit in the Tilt tracker and this row shows what this trade would leave of it.');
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

// How far the venue's liquidation sits from the stop, and whether funding over the planned hold
// brings it inside the stop.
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
