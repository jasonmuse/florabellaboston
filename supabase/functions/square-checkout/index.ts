// Florabella's checkout. The vase builder (builder-off.html) talks to this and to nothing else about money. One address, POST, three things to ask:
//   { do: 'open' }    is ordering open, and which pickup days and times are there
//   { do: 'start' }   which flowers, how many, when. This prices it from the shop's own list and answers with Square's payment page
//   { do: 'status' }  is this order paid (asks Square when it isn't sure)
// It never trusts a price, a total or a "paid" from the page. Deploy it with verify_jwt off: buyers have no account.
import { bostonDate, bostonTime, closeOrder, CORS, db, env, isLive, json, type Line, type Order, pickupDays, priceOrder, settle, type Shop, square, taxPercent } from '../_shared/florabella.ts';

const text = (v: unknown, max: number): string => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const usPhone = (v: unknown): string | null => { const d = String(v ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return /^[2-9]\d{9}$/.test(d) ? `+1${d}` : null; };
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const isToken = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const scramble = async (t: string): Promise<string> => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((b) => b.toString(16).padStart(2, '0')).join('');
const same = (a: string, b: string): boolean => { if (!a || a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; };

/** off, paused, test or on, for whoever is asking. "on" with the practice Square counts as off: a test card must never buy real flowers. */
function door(shop: Shop, key: unknown): 'off' | 'paused' | 'test' | 'on' {
  if (!env('SQUARE_ACCESS_TOKEN') || !env('SQUARE_LOCATION_ID') || !env('SQUARE_WEBHOOK_KEY')) return 'off'; // not connected yet
  if (shop.ordering === 'on' && isLive()) return shop.settings?.paused === true ? 'paused' : 'on';
  return shop.ordering === 'test' && same(String(key ?? ''), shop.test_key) ? 'test' : 'off';
}
/** What the page may know about an order: nothing it doesn't need, so no phone number and no note. */
const show = (o: Order, extra: Record<string, unknown> = {}) => ({
  state: o.state, no: `F${o.no}`, name: o.name.split(' ')[0], total: o.total_cents, tax: o.tax_cents, back: o.refunded_cents, pickup: o.pickup_at, test: o.test, receipt: o.receipt_url,
  late: !!o.paid_at && Date.parse(o.paid_at) > Date.parse(o.pickup_at), items: o.items.map((l) => ({ kind: l.kind, name: l.name, n: l.n, cents: l.cents })),
  ...(o.state === 'waiting' ? { url: o.pay_url } : {}), ...extra,
});
const say = (d: string): string => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(d));

async function start(shop: Shop, b: Record<string, unknown>, req: Request): Promise<Response> {
  const at = door(shop, b.test);
  if (at === 'off' || at === 'paused') return json({ error: at === 'paused' ? 'paused' : 'ordering_off' }, 403);
  if (!isUuid(b.attempt)) return json({ error: 'bad_order' }, 400);
  const name = text(b.name, 60), phone = usPhone(b.phone), note = text(b.note, 200);
  if (!name) return json({ error: 'name' }, 400);
  if (!phone) return json({ error: 'phone' }, 400);

  // an earlier page of the same buyer (they went back and changed the vase). One page at a time, so two can't both be paid: no new one until the old one is really gone
  if (isToken(b.replaces)) {
    const old = await db<Order | null>('fb_find', { p_token: b.replaces });
    if (old && old.attempt !== b.attempt && old.state !== 'closed' && old.state !== 'refunded') {
      const { order: now, pending } = old.state === 'waiting' ? await closeOrder(old) : { order: old, pending: false };
      if (now.state === 'waiting' && !pending) return json({ error: 'still_open' }, 502); // Square didn't take it down
      if (now.state !== 'closed') return json({ error: 'already_paid', token: now.token }, 409); // paid, or the bank is still busy with it: the page shows them that order
    }
  }

  const priced = priceOrder(shop, b);
  if ('error' in priced) return json({ error: priced.error }, 409);
  if (Number(b.total) !== priced.total) return json({ error: 'price_changed', total: priced.total }, 409); // never charge something else than what the page showed
  const pick = (b.pickup ?? {}) as { date?: unknown; time?: unknown }, date = String(pick.date ?? ''), time = String(pick.time ?? '');
  if (!pickupDays(shop.settings ?? {}).some((d) => d.date === date && d.times.includes(time))) return json({ error: 'time_gone' }, 409);
  const pickup = bostonTime(date, time).toISOString(), live = isLive();
  const sig = await scramble(JSON.stringify([priced.lines, priced.total, pickup, name, phone, note, live]));

  const from = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
  const made = await db<{ order?: Order; fresh?: boolean; error?: string }>('fb_start', {
    p: { attempt: b.attempt, sig, test: !live, items: priced.lines, total_cents: priced.total, tax_cents: priced.tax, name, phone, note, pickup_at: pickup },
    p_src: await scramble(`${from} ${shop.test_key} ${bostonDate(new Date())}`),
  });
  if (made.error || !made.order) return json({ error: made.error ?? 'try_again' }, made.error === 'too_many' ? 429 : 500);
  const o = made.order;
  if (o.sig !== sig) return json({ error: 'bad_order' }, 409); // the same press of Pay can't become another order
  if (o.state !== 'waiting') return json({ error: o.state === 'closed' ? 'closed' : 'already_paid', token: o.token }, 409); // closed: the page presses Pay again as a new order
  if (o.pay_url) return json({ url: o.pay_url, token: o.token }); // a double tap: the same page again

  const usd = (amount: number) => ({ amount, currency: 'USD' }), tax = taxPercent(shop.settings ?? {}), lead = Math.max(1, Math.round(Number(shop.settings?.lead ?? 0)));
  const vase = priced.lines.find((l) => l.kind === 'vase');
  const r = await square('POST', '/v2/online-checkout/payment-links', {
    idempotency_key: o.id, // asked twice, Square makes one page
    order: {
      location_id: env('SQUARE_LOCATION_ID'), reference_id: `F${o.no}`,
      line_items: priced.lines.filter((l: Line) => l.cents > 0).map((l: Line) => ({ name: l.name, quantity: String(l.n), base_price_money: usd(l.cents) })),
      ...(tax ? { taxes: [{ name: 'Sales tax', percentage: String(tax), type: 'ADDITIVE', scope: 'ORDER' }] } : {}),
      fulfillments: [{
        type: 'PICKUP', state: 'PROPOSED',
        pickup_details: {
          schedule_type: 'SCHEDULED', pickup_at: pickup, pickup_window_duration: 'PT30M', prep_time_duration: `PT${lead}M`,
          note: [`F${o.no}.`, vase ? `In a vase: ${vase.name}.` : 'WRAPPED, no vase.', note && `Buyer’s note: ${note}`].filter(Boolean).join(' ').slice(0, 500), // what the stand reads
          recipient: { display_name: name, phone_number: phone },
        },
      }],
    },
    checkout_options: {
      redirect_url: `${shop.page}?order=${o.token}`, ask_for_shipping_address: false,
      allow_tipping: false, enable_coupon: false, enable_loyalty: false, // nothing on Square's page may change the total
      accepted_payment_methods: { apple_pay: true, google_pay: true, cash_app_pay: false, afterpay_clearpay: false, bank_account: false }, // a bank transfer takes days to clear, a pickup doesn't
    },
    pre_populated_data: { buyer_phone_number: phone },
    payment_note: `Florabella F${o.no} · pickup ${say(pickup)}`.slice(0, 500),
  });
  const link = r.data?.payment_link, total = Number(r.data?.related_resources?.orders?.[0]?.total_money?.amount);
  const usable = r.ok && !!link?.id && !!link?.url && !!link?.order_id;
  // Square adds it up itself. With sales tax it may round a cent differently, and its own page shows that total before anyone pays; anything more is a mistake, so nobody gets to pay it.
  const right = tax ? Math.abs(total - priced.total) <= priced.lines.length : total === priced.total;
  if (!usable || !right) {
    if (usable) console.error('square total', total, 'ours', priced.total);
    if (link?.id) { // an error or a wrong total, and a page all the same: this press of Pay is over, and that page comes down before anyone sees it
      await db('fb_settle', { p_id: o.id, p_state: 'closed' });
      await square('DELETE', `/v2/online-checkout/payment-links/${encodeURIComponent(link.id)}`);
    }
    return r.errors.some((e) => e.code === 'INVALID_PHONE_NUMBER') ? json({ error: 'phone' }, 400) : json({ error: 'square' }, 502); // phone: ten digits, but Square knows no such number
  }
  const saved = await db<Order | null>('fb_link', { p_id: o.id, p_link: link.id, p_order: link.order_id, p_url: link.url, p_total: total, p_tax: priced.tax + total - priced.total });
  return saved ? json({ url: saved.pay_url, token: saved.token }) : json({ error: 'try_again' }, 409);
}

/** Closes pages nobody finished, a few at a time, without making anyone wait for it. */
function sweep(): void {
  const work = (async () => {
    for (const o of await db<Order[]>('fb_stale')) await closeOrder(o).catch((e) => console.error('sweep', e instanceof Error ? e.message : '')); // one that won't close doesn't hold up the others
  })().catch((e) => console.error('sweep', e instanceof Error ? e.message : ''));
  // deno-lint-ignore no-explicit-any
  (globalThis as any).EdgeRuntime?.waitUntil?.(work);
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'post_only' }, 405);
  let b: Record<string, unknown>;
  try {
    const raw = await req.text(); if (raw.length > 20_000) throw new Error('long');
    b = JSON.parse(raw); if (!b || typeof b !== 'object' || Array.isArray(b)) throw new Error('shape');
  } catch { return json({ error: 'bad_order' }, 400); }
  try {
    if (b.do === 'status') {
      const o = isToken(b.order) ? await db<Order | null>('fb_find', { p_token: b.order }) : null;
      if (!o) return json({ error: 'no_order' }, 404);
      if (o.state !== 'waiting') return json(show(o));
      const now = await settle(o);
      return json(show(now.order, { pending: now.pending }));
    }
    const shop = await db<Shop | null>('fb_shop');
    if (!shop) return json({ error: 'ordering_off' }, 403);
    if (b.do === 'open') {
      const ordering = door(shop, b.test), open = ordering === 'on' || ordering === 'test';
      const mine = isToken(b.order) && !!(await db<Order | null>('fb_find', { p_token: b.order }));
      if (open) sweep();
      return json({ ordering, door: open || mine, practice: ordering === 'test' && !isLive(), days: open ? pickupDays(shop.settings ?? {}) : [], tax: taxPercent(shop.settings ?? {}) });
    }
    if (b.do === 'start') return await start(shop, b, req);
    return json({ error: 'bad_order' }, 400);
  } catch (e) {
    console.error(String(b.do), e instanceof Error ? e.message : 'failed'); // what broke, never who was buying
    return json({ error: 'try_again' }, 500);
  }
});
