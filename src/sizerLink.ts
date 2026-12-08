// Reads a trader's own numbers from a link such as ?entry=82000&stop=80500&lev=10&side=long&risk=1&account=5000.
//
// A param that is absent changes nothing. A figure is a plain decimal (no sign, comma or exponent).
// Anything else is refused, never rounded or clamped, and the rest of the link still applies.
// A stop is read against the entry, so a stop with no usable entry or one on the entry is refused.
// Without a side, the side comes from the stop (below the entry is a long). A side the stop
// contradicts is refused together with that stop.

export const SIZER_PARAMS = ['entry', 'stop', 'lev', 'side', 'risk', 'account'] as const;

export type SizerSide = 'long' | 'short';

export interface SizerPlan {
  side?: SizerSide;
  entry?: number;
  stop?: number;
  lev?: number;
  risk?: number;
  account?: number;
}

export interface SizerRead {
  // Null when nothing in the link could be used.
  plan: SizerPlan | null;
  // One plain clause for each figure the link carried and the rules refused.
  refused: string[];
}

export function hasSizerParams(search: string): boolean {
  const p = new URLSearchParams(search);
  return SIZER_PARAMS.some((k) => p.has(k));
}

const PLAIN_DECIMAL_RE = /^\d{1,15}(\.\d{1,12})?$/;

function plainNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const t = raw.trim();
  if (!PLAIN_DECIMAL_RE.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

type NumberField = 'account' | 'risk' | 'stop' | 'entry';

// What the sizer's number fields take: a plain figure inside the field's bound.
// A price is at most 1e9 and at least 1e-6 (below that String(n) turns to exponent form),
// an account at most 1e12, and risk at most 100 per cent.
function sane(field: NumberField, n: number): boolean {
  if (!Number.isFinite(n) || !/^\d*\.?\d*$/.test(String(n))) return false;
  if (field === 'account') return n <= 1e12;
  if (field === 'risk') return n <= 100;
  return n <= 1e9 && !(n > 0 && n < 1e-6);
}

export function sideFromStop(entry: number, stop: number): SizerSide | null {
  if (stop < entry) return 'long';
  if (stop > entry) return 'short';
  return null;
}

// What a link's numbers ask of the sizer, or null when the link carries none of its params.
export function resolveSizerQuery(search: string): SizerRead | null {
  const params = new URLSearchParams(search);
  if (!SIZER_PARAMS.some((k) => params.has(k))) return null;

  const refused: string[] = [];
  const plan: SizerPlan = {};

  let entry: number | null = null;
  if (params.has('entry')) {
    entry = plainNumber(params.get('entry'));
    if (entry === null || !sane('entry', entry) || entry <= 0) { entry = null; refused.push("the link's entry is not a price the sizer can use"); }
  }

  let side: SizerSide | null = null;
  if (params.has('side')) {
    const s = (params.get('side') ?? '').trim().toLowerCase();
    if (s === 'long' || s === 'short') side = s;
    else refused.push("the link's side is neither long nor short");
  }

  let stop: number | null = null;
  if (params.has('stop')) {
    const raw = plainNumber(params.get('stop'));
    if (raw === null || !sane('stop', raw) || raw <= 0) refused.push("the link's stop is not a price the sizer can use");
    else if (entry === null) refused.push("the link's stop has no usable entry to be read against");
    else if (raw === entry) refused.push("the link's stop is on its entry");
    else {
      const implied = sideFromStop(entry, raw);
      if (side && implied !== side) {
        refused.push(`the link's ${side} has its stop on the wrong side of the entry`);
        side = null;
      } else {
        stop = raw;
        side = side ?? implied;
      }
    }
  }

  let lev: number | null = null;
  if (params.has('lev')) {
    const raw = plainNumber(params.get('lev'));
    if (raw === null || !Number.isInteger(raw) || raw < 1 || raw > 1000) refused.push("the link's leverage is not a whole number from 1");
    else lev = raw;
  }

  let risk: number | null = null;
  if (params.has('risk')) {
    const raw = plainNumber(params.get('risk'));
    if (raw === null || raw <= 0 || !sane('risk', raw)) refused.push("the link's risk is not a percentage above 0 and up to 100");
    else risk = raw;
  }

  let account: number | null = null;
  if (params.has('account')) {
    const raw = plainNumber(params.get('account'));
    if (raw === null || raw <= 0 || !sane('account', raw)) refused.push("the link's account is not a size the sizer can use");
    else account = raw;
  }

  if (side) plan.side = side;
  if (entry !== null) plan.entry = entry;
  if (stop !== null) plan.stop = stop;
  if (lev !== null) plan.lev = lev;
  if (risk !== null) plan.risk = risk;
  if (account !== null) plan.account = account;
  const usable = Object.keys(plan).length > 0;
  return { plan: usable ? plan : null, refused };
}
