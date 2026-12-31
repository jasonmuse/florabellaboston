// The stand-ins for check/orders.cjs: a throwaway Postgres (PGlite, in memory), the part of Supabase's address the pages and functions use, and a pretend Square.
// What runs for real on top of them: supabase/sql/*.sql, both Square functions' own code, and the pages as they are in this folder.
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { pathToFileURL } = require('url');
const { PGlite } = require('@electric-sql/pglite');
const ROOT = path.resolve(__dirname, '..'), read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const cfg = {}; new Function('window', read('config.js'))(cfg);
const SUPA = cfg.FLORABELLA_DB.url, PUBLIC_KEY = cfg.FLORABELLA_DB.key, SECRET_KEY = 'sb_secret_standin';
const ENV = { SUPABASE_URL: SUPA, SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET_KEY }), SQUARE_ACCESS_TOKEN: 'standin-token', SQUARE_LOCATION_ID: 'LSTAND', SQUARE_WEBHOOK_KEY: 'standin-signature-key', SQUARE_API_BASE: '' };
const reply = (body, status = 200) => ({ status, body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });

// ---------- the database as it is today, with the roles and the open default grants every Supabase project has ----------
const TODAY = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  create schema auth; grant usage on schema auth to anon, authenticated, service_role;
  create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create table public.shop_state (id text primary key, flowers jsonb not null default '[]', specials jsonb not null default '[]', updated_at timestamptz not null default now());
  create table public.shop_owners (shop text not null references public.shop_state(id) on delete cascade, email text not null, primary key (shop, email));
  alter table public.shop_state enable row level security; alter table public.shop_owners enable row level security;
  create function public.is_shop_owner(s text) returns boolean language sql stable security definer set search_path = '' as $$
    select exists (select 1 from public.shop_owners o where o.shop = s and lower(o.email) = lower(coalesce(auth.jwt() ->> 'email', ''))) $$;
  revoke execute on function public.is_shop_owner(text) from public, anon; grant execute on function public.is_shop_owner(text) to authenticated;
  revoke all on public.shop_state, public.shop_owners from anon, authenticated;
  grant select on public.shop_state to anon, authenticated; grant update (flowers, specials) on public.shop_state to authenticated;
  create policy "anyone can read the shop" on public.shop_state for select to anon, authenticated using (true);
  create policy "owners change their shop" on public.shop_state for update to authenticated using (public.is_shop_owner(id)) with check (public.is_shop_owner(id));
  insert into public.shop_owners select 'florabella', 'owner@example.com' where false;`;
async function database() {
  const db = new PGlite(); await db.waitReady; await db.exec(TODAY);
  const w = {}; new Function('window', read('flowers.js'))(w); // the list that is in the database today: the samples
  await db.query('insert into public.shop_state (id, flowers, specials) values ($1, $2, $3)', ['florabella', JSON.stringify(w.FLORABELLA_FLOWERS), JSON.stringify(w.FLORABELLA_SPECIALS)]);
  await db.query(`insert into public.shop_owners values ('florabella', 'owner@example.com')`);
  const q = async (sql, v) => (await db.query(sql, v)).rows;
  /** Runs something the way a request does: as one of the page roles, for one signed-in email or none. */
  const as = (role, email, sql, v) => db.transaction(async (tx) => { await tx.exec(`set local role ${role}`); await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(email ? { email } : {})]); return (await tx.query(sql, v)).rows; });
  return { db, q, as };
}

// ---------- the part of Supabase's address the pages and the functions use ----------
const user = (email) => `standin.${Buffer.from(email).toString('hex')}.user`;
function gateway(D, functions) {
  const gate = async (method, url, headers, body) => {
    const u = new URL(url), h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])), key = h.apikey, bearer = (h.authorization || '').replace(/^Bearer /, ''), m = /^standin\.([0-9a-f]+)\.user$/.exec(bearer);
    if (method === 'OPTIONS') return reply({});
    const f = /^\/functions\/v1\/([\w-]+)$/.exec(u.pathname);
    if (f) { if (!functions[f[1]]) return reply({ code: 'NOT_FOUND' }, 404); const r = await functions[f[1]](new Request(url, { method, headers: { ...h, 'x-forwarded-for': h['x-forwarded-for'] || '203.0.113.7' }, body })); return { status: r.status, body: await r.text(), headers: Object.fromEntries(r.headers) }; }
    if (key !== PUBLIC_KEY && key !== SECRET_KEY) return reply({ message: 'No API key' }, 401);
    if (key === SECRET_KEY && bearer) return reply({ message: 'Invalid JWT' }, 401); // the newer secret keys are not accepted there
    const role = key === SECRET_KEY ? 'service_role' : m ? 'authenticated' : 'anon', email = m ? Buffer.from(m[1], 'hex').toString() : null, id = (u.searchParams.get('id') || '').replace(/^eq\./, '');
    try {
      const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(u.pathname);
      if (rpc) {
        if (gate.broken === rpc[1]) return reply({ message: 'pretend trouble' }, 500);
        const [p] = await D.q(`select p.proargnames as names, array(select format_type(t, null) from unnest(p.proargtypes) t) as types from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [rpc[1]]);
        if (!p) return reply({ code: 'PGRST202' }, 404);
        const given = JSON.parse(body || '{}'), args = Object.keys(given).map((k) => { const i = (p.names || []).indexOf(k); if (i < 0) throw new Error('no argument ' + k); return `${k} => ($1::jsonb ${p.types[i] === 'jsonb' ? '->' : '->>'} '${k}')::${p.types[i]}`; });
        const rows = await D.as(role, email, `select public.${rpc[1]}(${args.join(', ')}) as r${args.length ? '' : ' where $1::jsonb is not null'}`, [JSON.stringify(given)]);
        return reply(rows[0] ? rows[0].r : null);
      }
      if (u.pathname !== '/rest/v1/shop_state') return reply({ message: 'not here' }, 404);
      const cols = (u.searchParams.get('select') || '*').split(',').map((c) => c.replace(/[^\w*]/g, '')).join(', ');
      if (method === 'GET') return reply(await D.as(role, email, `select ${cols} from public.shop_state where id = $1`, [id]));
      if (method === 'PATCH') { const b = JSON.parse(body), k = Object.keys(b); return reply(await D.as(role, email, `update public.shop_state set ${k.map((c, i) => `${c.replace(/\W/g, '')} = $${i + 2}`).join(', ')} where id = $1 returning ${cols}`, [id, ...k.map((c) => JSON.stringify(b[c]))])); }
      return reply({}, 405);
    } catch (e) { return reply({ code: e.code, message: e.message }, /permission denied/.test(e.message) ? 401 : 400); }
  };
  gate.broken = ''; // the name of one database function that fails for now
  return gate;
}

// ---------- the pretend Square: payment pages, orders, payments, refunds and signed messages, in the shapes its documentation gives ----------
// Its bad days: down (answers nothing), skew (adds up cents of its own), stuck (won't take a payment page down), lost (takes it down, but the answer is an error),
// lag (it's down, and the order still reads as open), odd (an error code that comes along with a payment page)
async function square() {
  const S = { orders: {}, links: {}, payments: {}, byKey: {}, asked: [], deleted: [], sent: [], n: 0, down: false, skew: 0, stuck: false, lost: false, lag: false, odd: '', hook: null, onPay: true }, nid = (p) => `${p}${String(++S.n).padStart(4, '0')}${crypto.randomBytes(4).toString('hex')}`;
  const usd = (amount) => ({ amount, currency: 'USD' }), err = (status, code, field) => [status, { errors: [{ category: status === 401 ? 'AUTHENTICATION_ERROR' : 'INVALID_REQUEST_ERROR', code, field }] }];
  S.message = async (type, object, { key = ENV.SQUARE_WEBHOOK_KEY, url = `${SUPA}/functions/v1/square-webhook`, id = crypto.randomUUID(), sign, raw } = {}) => {
    const kind = type.split('.')[0], text = raw || JSON.stringify({ merchant_id: 'MSTAND', type, event_id: id, created_at: new Date().toISOString(), data: { type: kind, id: object.id, object: { [kind]: object } } });
    const r = await S.hook(new Request(url, { method: 'POST', body: text, headers: { 'content-type': 'application/json', 'x-square-hmacsha256-signature': sign ?? crypto.createHmac('sha256', key).update(url + text).digest('base64') } }));
    const o = { status: r.status, id, text, ...(await r.json()) }; S.sent.push(o); return o;
  };
  /** Someone types a card on Square's page. A refused card leaves the page open and the order unpaid. */
  S.pay = async (orderId, { status = 'COMPLETED', cents, say = S.onPay } = {}) => {
    const o = S.orders[orderId], l = Object.values(S.links).find((x) => x.order_id === orderId); if (!l || l.gone || o.state !== 'DRAFT') return null;
    const p = { id: nid('P'), status, order_id: orderId, location_id: o.location_id, amount_money: usd(cents ?? o.total_money.amount), total_money: usd(cents ?? o.total_money.amount), refunded_money: usd(0), receipt_url: 'https://squareupsandbox.com/receipt/preview/standin', source_type: 'CARD' };
    S.payments[p.id] = p; if (status !== 'FAILED') { o.state = 'OPEN'; o.tenders = [...(o.tenders || []), { id: p.id, payment_id: p.id, type: 'CARD', amount_money: p.total_money }]; o.net_amount_due_money = usd(Math.max(0, o.total_money.amount - p.total_money.amount)); }
    if (say) await S.message('payment.updated', p); return p;
  };
  S.refund = async (paymentId, cents, say = true) => { const p = S.payments[paymentId]; p.refunded_money = usd(p.refunded_money.amount + cents); const r = { id: nid('R'), status: 'COMPLETED', payment_id: paymentId, order_id: nid('RETURN'), amount_money: usd(cents) }; return say ? S.message('refund.updated', r) : r; };
  const api = (method, p, h, b) => {
    if (S.down) return err(503, 'SERVICE_UNAVAILABLE');
    if (h.authorization !== `Bearer ${ENV.SQUARE_ACCESS_TOKEN}`) return err(401, 'UNAUTHORIZED');
    if (!/^20\d\d-\d\d-\d\d$/.test(h['square-version'] || '')) return err(400, 'BAD_REQUEST', 'square-version');
    let m;
    if (method === 'POST' && p === '/v2/online-checkout/payment-links') {
      S.asked.push(b); if (b.idempotency_key && S.byKey[b.idempotency_key]) return [200, S.byKey[b.idempotency_key]];
      const o = b.order || {}, d = o.fulfillments?.[0]?.pickup_details || {}, c = b.checkout_options || {};
      if (o.location_id !== ENV.SQUARE_LOCATION_ID) return err(400, 'NOT_FOUND', 'order.location_id');
      if (b.pre_populated_data?.buyer_phone_number === '+12005550000') return err(400, 'INVALID_PHONE_NUMBER', 'pre_populated_data.buyer_phone_number');
      if (!o.line_items?.length || o.line_items.some((l) => !l.name || !/^[1-9]\d*$/.test(l.quantity) || typeof l.quantity !== 'string' || !Number.isInteger(l.base_price_money?.amount) || l.base_price_money.currency !== 'USD')) return err(400, 'INVALID_VALUE', 'order.line_items');
      if (o.fulfillments?.length !== 1 || o.fulfillments[0].type !== 'PICKUP' || d.schedule_type !== 'SCHEDULED' || !(Date.parse(d.pickup_at) > Date.now()) || !d.recipient?.display_name || !/^PT\d+M$/.test(d.prep_time_duration) || (d.note || '').length > 500) return err(400, 'INVALID_VALUE', 'order.fulfillments');
      if ((o.reference_id || '').length > 40 || (b.payment_note || '').length > 500 || !/^https?:\/\//.test(c.redirect_url) || (b.pre_populated_data?.buyer_phone_number || '').length > 17) return err(400, 'VALUE_TOO_LONG');
      const sum = o.line_items.reduce((t, l) => t + l.base_price_money.amount * l.quantity, 0), pc = Number(o.taxes?.[0]?.percentage || 0), tax = pc ? Math.round(sum * pc / 100) + S.skew : S.skew;
      const id = nid('O'), link = { id: nid('L'), version: 1, order_id: id, url: `${S.base}/pay/${id}`, long_url: `${S.base}/pay/${id}`, created_at: new Date().toISOString() };
      S.orders[id] = { ...structuredClone(o), id, state: 'DRAFT', version: 1, total_tax_money: usd(tax), total_money: usd(sum + tax), net_amount_due_money: usd(sum + tax) };
      S.links[link.id] = { ...link, back: c.redirect_url, options: c };
      const out = { payment_link: link, related_resources: { orders: [S.orders[id]] }, ...(S.odd ? { errors: [{ category: 'INVALID_REQUEST_ERROR', code: S.odd }] } : {}) }; if (b.idempotency_key) S.byKey[b.idempotency_key] = structuredClone(out); return [200, out];
    }
    if (method === 'DELETE' && (m = p.match(/^\/v2\/online-checkout\/payment-links\/(\w+)$/))) {
      const l = S.links[m[1]]; if (!l || l.gone) return err(404, 'NOT_FOUND'); if (S.stuck) return err(500, 'INTERNAL_SERVER_ERROR');
      l.gone = true; S.deleted.push(m[1]); const o = S.orders[l.order_id], open = o.state === 'DRAFT'; if (open && !S.lag) o.state = 'CANCELED';
      return S.lost ? err(500, 'INTERNAL_SERVER_ERROR') : [200, { id: l.id, ...(open ? { cancelled_order_id: o.id } : {}) }];
    }
    if (method === 'GET' && (m = p.match(/^\/v2\/orders\/(\w+)$/))) return S.orders[m[1]] ? [200, { order: S.orders[m[1]] }] : err(404, 'NOT_FOUND');
    if (method === 'GET' && (m = p.match(/^\/v2\/payments\/(\w+)$/))) return S.payments[m[1]] ? [200, { payment: S.payments[m[1]] }] : err(404, 'NOT_FOUND');
    return err(404, 'NOT_FOUND');
  };
  const page = (id, note) => { const o = S.orders[id], l = Object.values(S.links).find((x) => x.order_id === id); return `<!doctype html><meta name=viewport content="width=device-width"><title>Pretend Square</title><body style="font:17px system-ui;margin:28px;color:#222"><h1 style="font-size:22px">Pretend Square</h1>${!l || l.gone || o.state !== 'DRAFT' ? '<p id=gone>This page is closed.</p>' : `<p>Total <b id=total>$${(o.total_money.amount / 100).toFixed(2)}</b></p><p id=note>${note || ''}</p><form method=post><button name=card value=good style="font-size:17px;padding:12px 22px">Pay</button> <button name=card value=bad style="font-size:17px;padding:12px 22px">Pay with a card that gets refused</button></form>`}`; };
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', async () => {
      const m = req.url.match(/^\/pay\/(\w+)$/);
      if (m && S.orders[m[1]]) {
        if (req.method === 'POST') { const bad = /card=bad/.test(raw), p = await S.pay(m[1], { status: bad ? 'FAILED' : 'COMPLETED' }); if (p && !bad) { res.writeHead(303, { location: Object.values(S.links).find((x) => x.order_id === m[1]).back }); return res.end(); } res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page(m[1], 'That card was declined. Try another one.')); }
        res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page(m[1]));
      }
      const [status, body] = api(req.method, req.url, req.headers, raw ? JSON.parse(raw) : null); res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); S.base = `http://127.0.0.1:${server.address().port}`; S.stop = () => { server.closeAllConnections(); server.close(); };
  return S;
}

// ---------- the two functions, their own code, on Node instead of Supabase's servers ----------
async function functions() {
  const out = {}; let now = '';
  globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (f) => { out[now] = f; } };
  for (now of ['square-checkout', 'square-webhook']) await import(pathToFileURL(path.join(ROOT, 'supabase/functions', now, 'index.ts')));
  return out;
}
/** From here on nothing this check runs can reach the internet: only the stand-ins above answer. */
function offline(D, F, S) {
  const real = globalThis.fetch, gate = gateway(D, F);
  globalThis.fetch = async (u, o = {}) => {
    u = String(u);
    if (u.startsWith(SUPA)) { const r = await gate(o.method || 'GET', u, o.headers || {}, o.body); return new Response(r.body, { status: r.status, headers: r.headers }); }
    if (u.startsWith('https://connect.squareup.com/')) return real(u.replace('https://connect.squareup.com', S.base), o); // the real address, answered by the pretend Square
    if (u.startsWith(S.base)) return real(u, o);
    throw new Error('this check calls nothing online: ' + u);
  };
  return gate;
}
module.exports = { ROOT, SUPA, PUBLIC_KEY, ENV, read, database, square, functions, offline, user };
