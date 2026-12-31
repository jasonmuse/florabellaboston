// What Florabella's two functions share: the database, Square, the prices, the pickup times, and what counts as paid.
// No libraries, only fetch, so there is nothing to keep up to date. Secrets stay in Supabase › Edge Functions › Secrets:
//   SQUARE_ACCESS_TOKEN, SQUARE_LOCATION_ID, SQUARE_WEBHOOK_KEY   from Square (supabase/README.md says where)
//   SQUARE_API_BASE      leave it out for the real Square; https://connect.squareupsandbox.com to practise
// SUPABASE_URL and the database key are there by themselves.

export const env = (k: string): string => (Deno.env.get(k) ?? '').trim();
const LIVE_HOST = 'connect.squareup.com';
const VERSION = '2026-11-18'; // Square's API version these calls were written against
export const squareBase = (): string => (env('SQUARE_API_BASE') || `https://${LIVE_HOST}`).replace(/\/+$/, '');
/** True only when the calls go to the real Square, where cards are really charged. */
export const isLive = (): boolean => { try { const u = new URL(squareBase()); return u.protocol === 'https:' && u.host === LIVE_HOST; } catch { return false; } };

export const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info', 'access-control-allow-methods': 'POST, OPTIONS' };
export const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });

// ---------- the database ----------
export type Order = {
  id: string; no: number; token: string; attempt: string; sig: string; state: 'waiting' | 'paid' | 'refunded' | 'closed' | 'check'; test: boolean; items: Line[]; total_cents: number; tax_cents: number;
  name: string; phone: string; note: string; pickup_at: string; square_link_id: string | null; square_order_id: string | null; pay_url: string | null; payment_id: string | null; paid_cents: number; refunded_cents: number; receipt_url: string | null; paid_at: string | null; again?: boolean;
};
export type Shop = { flowers: unknown; settings: Settings; ordering: 'off' | 'test' | 'on'; test_key: string; page: string };
const dbKey = (): string => {
  try { const k = JSON.parse(env('SUPABASE_SECRET_KEYS') || 'null'), v = k && (k.default ?? Object.values(k)[0]); if (v) return String(v); } catch { /* the older key below */ }
  return env('SUPABASE_SERVICE_ROLE_KEY');
};
// deno-lint-ignore no-explicit-any
export async function db<T = any>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const key = dbKey();
  const r = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/${fn}`, {
    method: 'POST', body: JSON.stringify(args), signal: AbortSignal.timeout(10_000),
    headers: { 'content-type': 'application/json', apikey: key, ...(key.startsWith('sb_') ? {} : { authorization: `Bearer ${key}` }) }, // the newer keys go on apikey only
  });
  if (!r.ok) { await r.body?.cancel(); throw new Error(`database: ${fn} answered ${r.status}`); }
  return await r.json() as T;
}

// ---------- Square ----------
// deno-lint-ignore no-explicit-any
export type Answer = { ok: boolean; status: number; data: any; errors: { code?: string; field?: string }[] };
/** ok = Square did it and named no error. An answer with an error in it is an error, whatever else came along. */
export async function square(method: string, path: string, body?: unknown): Promise<Answer> {
  const r = await fetch(squareBase() + path, {
    method, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    headers: { 'square-version': VERSION, authorization: `Bearer ${env('SQUARE_ACCESS_TOKEN')}`, 'content-type': 'application/json' },
  });
  const data = (await r.json().catch(() => null)) ?? {}, errors: Answer['errors'] = Array.isArray(data.errors) ? data.errors : [], ok = r.ok && !errors.length;
  // what went wrong, in codes only: never the buyer's name or number
  if (!ok) console.error('square', method, path.split('/').slice(0, 4).join('/'), r.status, errors.map((e) => `${e.code ?? ''}${e.field ? ` (${e.field})` : ''}`).join(', '));
  return { ok, status: r.status, data, errors };
}

// ---------- what the shop set on admin.html ----------
type Priced = { id?: string; name?: string; price?: number | null; on?: boolean };
export type Settings = {
  vases?: Priced[]; wrap?: Priced; addons?: Priced[];
  hours?: Record<string, [string, string] | null>; // mon…sun: ["09:00", "19:00"], or null for a day off
  closed?: { from?: string; to?: string; note?: string }[]; // whole days, both dates included
  lead?: number | null; // minutes the shop needs before a pickup
  tax?: number | null; // percent
  paused?: boolean;
};
export type Line = { kind: 'flower' | 'vase' | 'wrap' | 'addon'; id: string; name: string; n: number; cents: number };
/** A price as cents, or null when the shop has not set one. */
const cents = (v: unknown): number | null => { if (v === null || v === undefined || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 1000 ? Math.round(n * 100) : null; };
/** Wine stays off until the shop has a license for it. This refuses it here, whatever the page or the shop's list says. */
export const ALCOHOL = /\b(wines?|champagnes?|prosecco|cava|ros[eé]s?|beers?|ciders?|mimosas?|sangria|liquors?|spirits|vodka|whiske?y|tequila|rum|gin|alcohol|boozy?|bubbly)(?![\p{L}\d])/iu;
export const taxPercent = (s: Settings): number => { const t = Number(s.tax ?? 0); return Number.isFinite(t) && t > 0 && t < 20 ? Math.round(t * 1000) / 1000 : 0; };

/** Prices an order from the shop's own list. The page only says which and how many. */
export function priceOrder(shop: Shop, want: Record<string, unknown>): { lines: Line[]; tax: number; total: number } | { error: string } {
  const s = shop.settings ?? {}, lines: Line[] = [];
  const flowers = Array.isArray(shop.flowers) ? shop.flowers as (Priced & { inStock?: boolean })[] : [];
  const counts = (o: unknown, max: number): [string, number][] | null => {
    if (o === undefined || o === null) return [];
    if (typeof o !== 'object' || Array.isArray(o)) return null;
    const e = Object.entries(o as Record<string, unknown>);
    return e.length <= 40 && e.every(([, n]) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= max) ? e as [string, number][] : null;
  };
  const stems = counts(want.flowers, 24), extras = counts(want.addons, 5);
  if (!stems || !extras) return { error: 'bad_order' };
  if (!stems.length) return { error: 'empty' };
  for (const [id, n] of stems) {
    const f = flowers.find((x) => x?.id === id), c = cents(f?.price);
    if (!f || f.inStock === false || !c) return { error: 'sold_out' }; // gone, sold out, or no price yet. $0 is no price: only the vase and the wrap can be free, and the stand's order in Square leaves out what costs nothing
    lines.push({ kind: 'flower', id, name: String(f.name ?? id).slice(0, 60), n, cents: c });
  }
  if (want.mode === 'wrap') {
    const c = cents(s.wrap?.price);
    if (!s.wrap || s.wrap.on === false || c === null) return { error: 'price_changed' };
    lines.push({ kind: 'wrap', id: 'wrap', name: String(s.wrap.name || 'Paper wrap').slice(0, 60), n: 1, cents: c });
  } else {
    const v = (Array.isArray(s.vases) ? s.vases : []).find((x) => x?.id === want.vase), c = cents(v?.price);
    if (!v || v.on === false || c === null) return { error: 'price_changed' };
    lines.push({ kind: 'vase', id: String(v.id), name: String(v.name ?? 'Vase').slice(0, 60), n: 1, cents: c });
  }
  for (const [id, n] of extras) {
    const a = (Array.isArray(s.addons) ? s.addons : []).find((x) => x?.id === id), c = cents(a?.price);
    if (!a || a.on !== true || !c || ALCOHOL.test(`${a.name} ${a.id}`)) return { error: 'extra_gone' };
    lines.push({ kind: 'addon', id, name: String(a.name ?? id).slice(0, 60), n, cents: c });
  }
  const sum = lines.reduce((t, l) => t + l.cents * l.n, 0), tax = Math.round(sum * taxPercent(s) / 100);
  if (sum <= 0 || sum + tax > 500_000) return { error: 'bad_order' };
  return { lines, tax, total: sum + tax };
}

// ---------- pickup days and times, always on Boston's clock ----------
const TZ = 'America/New_York', DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], AHEAD = 14, STEP = 30;
const clock = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const parts = (d: Date): Record<string, string> => Object.fromEntries(clock.formatToParts(d).map((p) => [p.type, p.value]));
export const bostonDate = (d: Date): string => { const p = parts(d); return `${p.year}-${p.month}-${p.day}`; };
/** "2027-03-14", "09:30" in Boston, as a moment. Right on both sides of a clock change. */
export function bostonTime(date: string, time: string): Date {
  const want = Date.parse(`${date}T${time}:00Z`); let t = want;
  for (let i = 0; i < 2; i++) { const p = parts(new Date(t)); t = want - (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000); }
  return new Date(t);
}
const mins = (t: unknown): number | null => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(t ?? '')); return m ? +m[1] * 60 + +m[2] : null; };
const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** The times someone can choose for the next two weeks. No hours set, or no lead time set, means none: nothing is guessed. */
export function pickupDays(s: Settings, now = new Date()): { date: string; times: string[] }[] {
  const lead = Number(s.lead), out: { date: string; times: string[] }[] = [];
  if (s.lead === null || s.lead === undefined || !Number.isFinite(lead) || lead < 0 || lead > 20160) return out;
  const first = bostonDate(now), soonest = now.getTime() + lead * 60_000;
  for (let i = 0; i < AHEAD; i++) {
    const noon = new Date(Date.parse(`${first}T12:00:00Z`) + i * 864e5), date = noon.toISOString().slice(0, 10), h = s.hours?.[DAYS[noon.getUTCDay()]];
    if ((Array.isArray(s.closed) ? s.closed : []).some((c) => c?.from && date >= c.from && date <= (c.to || c.from))) continue;
    const a = mins(h?.[0]), b = mins(h?.[1]); if (a === null || b === null) continue;
    const times: string[] = [];
    for (let m = Math.ceil(a / STEP) * STEP; m + STEP <= b; m += STEP) if (bostonTime(date, hhmm(m)).getTime() >= soonest) times.push(hhmm(m));
    if (times.length) out.push({ date, times });
  }
  return out;
}

// ---------- paid, or not ----------
/** A practice order after the switch to the real Square (or the other way round): the Square we talk to now has never heard of it. */
export const otherSquare = (o: Order): boolean => o.test === isLive();
/** Asks Square about one order and writes down what it says. Coming back to our page proves nothing, and neither does the text of a message:
 *  "paid" needs Square's own order and payments to say so, for this shop, for the full amount, with the money actually taken. */
export async function settle(o: Order, event?: { id: string; kind: string }): Promise<{ order: Order; pending: boolean }> {
  if (!o.square_order_id || otherSquare(o)) return { order: o, pending: false };
  const r = await square('GET', `/v2/orders/${encodeURIComponent(o.square_order_id)}`);
  if (!r.ok || !r.data.order) throw new Error(`square: order answered ${r.status}`);
  const so = r.data.order, ids: string[] = [...new Set<string>((so.tenders ?? []).map((t: { id?: string; payment_id?: string }) => String(t.payment_id || t.id || '')).filter(Boolean))].slice(0, 5);
  let paid = 0, back = 0, pending = false, done = 0, receipt: string | null = null, pid: string | null = null;
  for (const id of ids) {
    const p = await square('GET', `/v2/payments/${encodeURIComponent(id)}`);
    if (!p.ok || !p.data.payment) throw new Error(`square: payment answered ${p.status}`);
    const x = p.data.payment;
    if (x.status === 'COMPLETED' && x.order_id === o.square_order_id) { done++; pid = x.id; paid += Number(x.total_money?.amount ?? 0); back += Number(x.refunded_money?.amount ?? 0); receipt = receipt ?? x.receipt_url ?? null; }
    else if (x.status === 'PENDING' || x.status === 'APPROVED') pending = true;
  }
  const right = paid === o.total_cents && Number(so.total_money?.amount) === o.total_cents && so.total_money?.currency === 'USD' && so.location_id === env('SQUARE_LOCATION_ID');
  // money that is in but isn't what we asked for: a person looks at it, the page does not say thank you
  const state = done ? (back >= paid ? 'refunded' : pending ? 'waiting' : right ? 'paid' : 'check') : so.state === 'CANCELED' ? 'closed' : 'waiting';
  const order = await db<Order>('fb_settle', { p_id: o.id, p_state: state, p_payment: pid, p_paid: paid, p_refunded: back, p_receipt: receipt, p_event: event?.id ?? null, p_kind: event?.kind ?? null });
  return { order, pending: pending && order.state === 'waiting' };
}

/** Takes an unpaid payment page down, so it can't be paid later by mistake. Only "closed" means nobody can pay on it any more.
 *  Paid a moment ago? Then that wins. Still "waiting"? Then it can still be paid: a payment is on its way (pending), or Square didn't take the page down. */
export async function closeOrder(o: Order): Promise<{ order: Order; pending: boolean }> {
  let now = await settle(o);
  if (now.order.state !== 'waiting' || now.pending) return now;
  if (o.square_link_id && !otherSquare(o)) {
    const r = await square('DELETE', `/v2/online-checkout/payment-links/${encodeURIComponent(o.square_link_id)}`);
    now = await settle(now.order); // Square cancels the order along with its page, so the order is the better proof
    if (now.order.state !== 'waiting' || now.pending || !(r.ok || r.status === 404)) return now;
  }
  return { order: await db<Order>('fb_settle', { p_id: o.id, p_state: 'closed' }), pending: false }; // its page is gone, or there never was one
}
