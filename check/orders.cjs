// Florabella's online orders from end to end, on this computer only: no Square account, no real money, nothing online is touched or changed.
//   npm i --prefix <any empty folder> playwright-core @electric-sql/pglite @supabase/supabase-js@2.49.4
//   NODE_PATH=<that folder>/node_modules node check/orders.cjs [folder for pictures]        (Node 22.18 or newer, and Chrome)
// Real here: the SQL, both functions' own code, the pages. Pretend: Square, Supabase's address and the database server (check/stand-ins.cjs).
// So this proves our side. Square's own sandbox, then one real order, still come before opening (supabase/README.md).
const fs = require('fs'), path = require('path'), crypto = require('crypto'); const { pathToFileURL } = require('url');
const K = require('./stand-ins.cjs'), PICS = process.argv[2], { ENV } = K;
let bad = 0, good = 0; const flat = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x)); // the database keeps its own order of names
const is = (name, got, want = true) => { const ok = flat(got) === flat(want); if (ok) good++; else bad++; console.log(ok ? 'ok   ' : 'WRONG', name, ok ? '' : `: got ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`); };
const DAY = 864e5, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), uuid = () => crypto.randomUUID();
const ALLDAY = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, ['00:00', '23:59']]));

(async () => {
  const D = await K.database(), S = await K.square(), F = await K.functions(); S.hook = F['square-webhook'];
  const gate = K.offline(D, F, S); ENV.SQUARE_API_BASE = S.base;
  const quiet = console.error; let errors = []; console.error = (...a) => errors.push(a.join(' '));
  const ask = async (body, ip) => { const r = await gate('POST', `${K.SUPA}/functions/v1/square-checkout`, { 'content-type': 'application/json', apikey: K.PUBLIC_KEY, ...(ip ? { 'x-forwarded-for': ip } : {}) }, JSON.stringify(body)); return { status: r.status, ...JSON.parse(r.body) }; };
  const set = (o) => D.q(`update public.shop_state set settings = settings || $1::jsonb where id = 'florabella'`, [JSON.stringify(o)]);
  const flower = (id, o) => D.q(`update public.shop_state set flowers = (select jsonb_agg(case when f->>'id' = $1 then f || $2::jsonb else f end order by n) from jsonb_array_elements(flowers) with ordinality t(f, n))`, [id, JSON.stringify(o)]);
  const ordering = (v) => D.q('update public.fb_config set ordering = $1', [v]);
  const row = async (token) => (await D.q('select * from public.fb_orders where token = $1', [token]))[0];
  const refused = async (p) => { try { await p; return 'allowed'; } catch (e) { return /permission denied|row-level security/.test(e.message) ? 'refused' : e.message; } };
  const { bostonTime, pickupDays, priceOrder } = await import(pathToFileURL(path.join(K.ROOT, 'supabase/functions/_shared/florabella.ts')));

  // ---------- the pages, at 375 px ----------
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({ channel: 'chrome', headless: true }), SITE = 'http://127.0.0.1:4173', online = [];
  const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png', webmanifest: 'application/manifest+json' };
  const visit = async ({ on = false, email, dark, fresh } = {}) => {
    const c = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, timezoneId: 'America/Los_Angeles', colorScheme: dark ? 'dark' : 'light' }), oops = [];
    await c.route('**/*', async (r) => {
      const u = new URL(r.request().url()), q = r.request();
      if (u.origin === SITE) {
        const f = path.join(K.ROOT, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname)); if (!f.startsWith(K.ROOT) || !fs.existsSync(f)) return r.fulfill({ status: 404, body: '' });
        let body = fs.readFileSync(f); if (on && u.pathname === '/config.js') body = String(body).replace("FLORABELLA_ORDERING = 'off'", "FLORABELLA_ORDERING = 'on'");
        if (u.pathname === '/') body = '<!doctype html><title>Home</title><h1>The homepage</h1>'; // only where people land, not what's on it
        return r.fulfill({ status: 200, body, contentType: TYPES[f.split('.').pop()] || 'application/octet-stream' });
      }
      if (u.origin === K.SUPA) { if (c.cut) return r.abort(); const x = await gate(q.method(), q.url(), q.headers(), q.postData() || undefined); return r.fulfill({ status: x.status, body: x.body, headers: { ...x.headers, 'access-control-allow-origin': '*' } }); }
      if (u.origin === S.base) return r.continue();
      if (u.host === 'cdn.jsdelivr.net' && /supabase-js@2\.49\.4/.test(u.pathname)) return r.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(path.join(path.dirname(require.resolve('@supabase/supabase-js/package.json')), 'dist/umd/supabase.js')) });
      if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.host)) return PICS ? r.continue() : r.abort(); // the letters, for the pictures only
      online.push(u.host); return r.abort();
    });
    if (email) await c.addInitScript(([k, v]) => localStorage.setItem(k, v), [`sb-${new URL(K.SUPA).host.split('.')[0]}-auth-token`, JSON.stringify({ access_token: K.user(email), refresh_token: 'x', token_type: 'bearer', expires_in: 36000, expires_at: Math.floor(Date.now() / 1000) + 36000, user: { id: 'u', email, aud: 'authenticated', role: 'authenticated' } })]);
    const p = await c.newPage(); p.on('pageerror', (e) => oops.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) oops.push(m.text()); });
    p.oops = oops; p.ctx = c; return p;
  };
  const pic = async (p, name, o = {}) => { if (PICS) { await p.evaluate(() => scrollTo(0, 0)); await p.waitForFunction(() => !document.querySelector('.toast.show, .toast.on'), null, { timeout: 6000 }).catch(() => {}); await sleep(700); fs.mkdirSync(PICS, { recursive: true }); await p.screenshot({ path: path.join(PICS, name + '.png'), ...o }); } };
  const wide = (p) => p.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth);
  const seen = async (p, s) => p.locator(s).first().isVisible();

  console.log('\nToday, before any of this is switched on');
  {
    const p = await visit(); await p.goto(SITE + '/builder-off.html'); await p.waitForURL(SITE + '/'); is('the builder still sends everyone home', await p.title(), 'Home');
    await p.goto(SITE + '/builder-off.html?test=guess'); await p.waitForURL(SITE + '/'); is('a guessed test key goes home too, even before the functions exist', await p.title(), 'Home'); await p.ctx.close();
    const a = await visit({ email: 'owner@example.com' }); await a.goto(SITE + '/admin.html'); await a.waitForSelector('.row');
    is('admin.html works as before with today’s database: two tabs', await a.locator('.seg button:visible').allTextContents(), ['Flowers', 'Specials']);
    await a.locator('.row[data-id=rose_red] [data-edit=price]').fill('9'); await a.keyboard.press('Enter'); await a.waitForSelector('.saved.on');
    is('and saves a price', (await D.q(`select f->>'price' p from public.shop_state, jsonb_array_elements(flowers) f where f->>'id' = 'rose_red'`))[0].p, '9'); is('no errors on either page', [...p.oops, ...a.oops], []); await a.ctx.close();
  }

  console.log('\nThe database');
  await D.db.exec(`create table public.ilb_businesses (id int primary key, note text); insert into public.ilb_businesses values (1, 'I Love Boston'); create function public.ilb_guide() returns int language sql as 'select 1';`);
  const others = () => D.q(`select 'table' k, c.relname n, c.relacl::text a from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'public' and c.relname like 'ilb%' union all select 'function', p.proname, p.proacl::text from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = 'public' and p.proname like 'ilb%' union all select 'owners', s, (select count(*)::text from public.shop_owners) from (values ('shop_owners')) v(s) order by 1, 2`), before = await others();
  for (let i = 0; i < 2; i++) await D.db.exec(K.read('supabase/sql/1-orders.sql')); is('1-orders.sql runs, twice', true);
  const list = async () => Object.fromEntries((await D.q(`select f->>'id' id, f->>'price' p, f->>'inStock' s from public.shop_state, jsonb_array_elements(flowers) f`)).map((f) => [f.id, [f.p === null ? null : +f.p, f.s === 'true']]));
  is('it changes no price by itself', (await list()).tulip_red, [3, true]);
  for (let i = 0; i < 2; i++) await D.db.exec(K.read('supabase/sql/2-phil-prices.sql')); is('2-phil-prices.sql runs, twice', true);
  is('I Love Boston’s tables, functions and the owners list are untouched', await others(), before);
  const L = await list();
  is('Phil’s Dec 15 prices are in', ['rose_pink', 'tulip_red', 'sunflower', 'lily_white', 'hydrangea', 'field', 'peony'].map((i) => L[i][0]), [7, 6, 7, 10, 10, 5, 10]);
  is('a price he changed himself stays his', L.rose_red, [9, true]);
  is('what he hasn’t priced is off, with no price', ['daisy_orange', 'daisy_coral', 'carnation', 'eucalyptus', 'babys'].map((i) => L[i]), Array(5).fill([null, false]));
  is('field flowers and peonies wait for a picture', [L.field[1], L.peony[1]], [false, false]);
  const sp = Object.fromEntries((await D.q(`select r from public.shop_state, jsonb_array_elements(specials) r`)).map(({ r }) => [r.id, r]));
  is('ready-made bouquets keep only priced flowers and lose the made-up tags', [sp.sunny.s, sp.sunny.note, sp.dozen.s, sp.blush.note, sp.bright.on], [{ sunflower: 5 }, '', { rose_red: 12 }, '', false]);
  const st = (await D.q('select settings s from public.shop_state'))[0].s;
  is('vases $10, $25 and $35, a free wrap, extras without a price, no hours', [st.vases.map((v) => v.price), st.wrap.price, st.addons.map((a) => [a.name, a.price, a.on]), st.hours, st.lead], [[10, 25, 35], 0, [['Teddy bear', null, false], ['Candy', null, false], ['Chocolate', null, false]], {}, null]);
  await flower('rose_red', { price: 7 });
  is('ordering starts switched off', (await D.q('select ordering, page from public.fb_config'))[0], { ordering: 'off', page: 'https://florabellaboston.com/builder-off.html' });
  for (const t of ['fb_config', 'fb_orders', 'fb_events', 'fb_tries']) is(`a page can’t read ${t}, signed in or not`, [await refused(D.as('anon', null, `select * from public.${t}`)), await refused(D.as('authenticated', 'owner@example.com', `select * from public.${t}`))], ['refused', 'refused']);
  for (const f of ['fb_shop()', `fb_find('x')`, 'fb_stale()', `fb_settle(gen_random_uuid(), 'paid')`, `fb_seen('x')`, `fb_start('{}', 'x')`, `fb_link(gen_random_uuid(), 'a', 'b', 'c', 1, 0)`]) is(`or call ${f}`, [await refused(D.as('anon', null, `select public.${f}`)), await refused(D.as('authenticated', 'owner@example.com', `select public.${f}`))], ['refused', 'refused']);
  const edit = (email) => D.as(email ? 'authenticated' : 'anon', email, `update public.shop_state set settings = settings || '{"note": 1}' where id = 'florabella' returning id`);
  is('the owner can change the settings, a stranger and a visitor can’t', [(await edit('owner@example.com')).length, (await edit('stranger@example.com')).length, await refused(edit(null))], [1, 0, 'refused']);

  const key = (await D.q('select test_key k from public.fb_config'))[0].k; is('the test key is long and random', /^[0-9a-f]{64}$/.test(key));
  console.log('\nThe switch');
  const base = () => ({ do: 'start', test: key, attempt: uuid(), flowers: { rose_red: 5, tulip_red: 3 }, mode: 'vase', vase: 'medium', pickup: when, name: 'Ana Lee', phone: '(617) 555-0142', note: 'Happy birthday', total: 7800 }); let when = { date: '2099-01-01', time: '10:00' };
  is('off: closed, even with the test key', [(await ask({ do: 'open', test: key })).ordering, (await ask(base())).error], ['off', 'ordering_off']);
  await ordering('test'); is('test: closed for everyone else', [(await ask({ do: 'open' })).ordering, (await ask({ do: 'open', test: 'f'.repeat(64) })).ordering, (await ask({ ...base(), test: undefined })).error], ['off', 'off', 'ordering_off']);
  let o = await ask({ do: 'open', test: key }); is('test: open with the key', [o.ordering, o.door, o.practice], ['test', true, true]);
  await ordering('on'); is('on, but still connected to Square’s sandbox: closed, so a test card never buys flowers', [(await ask({ do: 'open' })).ordering, (await ask({ ...base(), test: undefined })).error], ['off', 'ordering_off']);
  await ordering('test'); { const t = ENV.SQUARE_ACCESS_TOKEN; ENV.SQUARE_ACCESS_TOKEN = ''; is('no Square token yet: closed', (await ask({ do: 'open', test: key })).ordering, 'off'); ENV.SQUARE_ACCESS_TOKEN = t; }
  is('so far Square was never asked for anything', S.asked.length, 0);

  console.log('\nPickup times');
  is('no hours set: no times, and an order is refused', [o.days, (await ask(base())).error], [[], 'time_gone']);
  await set({ hours: ALLDAY }); is('hours but no lead time: still none', (await ask({ do: 'open', test: key })).days, []);
  await set({ lead: 60 }); o = await ask({ do: 'open', test: key }); is('both set: two weeks to choose from', o.days.length >= 13);
  const sunday = Date.parse('2027-03-07T17:00:00Z'), W = { hours: { mon: ['09:00', '19:00'], tue: ['09:00', '19:00'], wed: null, thu: ['09:15', '12:00'], fri: ['19:00', '09:00'] }, lead: 60, closed: [{ from: '2027-03-15', to: '2027-03-16', note: 'Away' }] };
  is('only on days that are open, not on closing dates, not on a day set backwards', pickupDays(W, new Date(sunday)).map((d) => d.date), ['2027-03-08', '2027-03-09', '2027-03-11', '2027-03-18']);
  is('half hours from opening, the last one half an hour before closing', [pickupDays(W, new Date(sunday))[0].times.at(0), pickupDays(W, new Date(sunday))[0].times.at(-1), pickupDays(W, new Date(sunday))[2].times], ['09:00', '18:30', ['09:30', '10:00', '10:30', '11:00', '11:30']]);
  is('and never sooner than the shop needs', pickupDays(W, new Date('2027-03-08T18:10:00Z'))[0].times[0], '14:30');
  is('Boston’s clock, before and after it changes', ['2027-03-13', '2027-03-14', '2026-10-31', '2026-11-01'].map((d) => bostonTime(d, '09:30').toISOString().slice(11, 16)), ['14:30', '13:30', '13:30', '14:30']);
  when = { date: o.days[2].date, time: '10:30' };

  console.log('\nThe price is the server’s');
  const total = 5 * 700 + 3 * 600 + 2500; is('5 roses, 3 tulips and a medium vase are $78', total, 7800);
  let r = await ask({ ...base(), total: 100 }); is('a page that says $1 is refused, and told the real price', [r.status, r.error, r.total], [409, 'price_changed', 7800]);
  for (const [why, change, want] of [['a sold out flower', { flowers: { tulip_purple: 1 } }, 'sold_out'], ['a flower with no price', { flowers: { eucalyptus: 2 } }, 'sold_out'], ['a flower that isn’t on the list', { flowers: { orchid: 1 } }, 'sold_out'], ['no flowers', { flowers: {} }, 'empty'], ['25 of one', { flowers: { rose_red: 25 } }, 'bad_order'], ['minus one', { flowers: { rose_red: -1 } }, 'bad_order'], ['one and a half', { flowers: { rose_red: 1.5 } }, 'bad_order'], ['a vase size that isn’t there', { vase: 'giant' }, 'price_changed'], ['an extra with no price', { addons: { bear: 1 } }, 'extra_gone'], ['no name', { name: '  ' }, 'name'], ['a phone number that’s too short', { phone: '555-0142' }, 'phone'], ['a time outside the hours', { pickup: { date: when.date, time: '10:10' } }, 'time_gone'], ['a day two months out', { pickup: { date: new Date(Date.now() + 60 * DAY).toISOString().slice(0, 10), time: '10:30' } }, 'time_gone'], ['no attempt number', { attempt: 'x' }, 'bad_order']]) is(`refused: ${why}`, (await ask({ ...base(), ...change })).error, want);
  await set({ closed: [{ from: when.date, to: when.date, note: 'Closed for winter' }] }); is('refused: a closing date', (await ask(base())).error, 'time_gone'); await set({ closed: [] });
  await set({ addons: [{ id: 'bear', name: 'Teddy bear', price: 15, on: true }, { id: 'wine', name: 'Wine', price: 30, on: true }, { id: 'bub', name: 'Champagne toast', price: 40, on: true }] });
  is('refused: wine and champagne, even if someone puts them on the list', [(await ask({ ...base(), addons: { wine: 1 }, total: 10800 })).error, (await ask({ ...base(), addons: { bub: 1 }, total: 11800 })).error], ['extra_gone', 'extra_gone']);
  is('nothing refused ever reached Square or became an order', [S.asked.length, (await D.q('select count(*)::int n from public.fb_orders'))[0].n], [0, 0]);

  console.log('\nThe payment link');
  const first = base(), two = await Promise.all([ask(first), ask(first)]); r = await ask(first);
  is('a double tap and a third press are one order and one payment page', [new Set([...two, r].map((x) => x.url)).size, Object.keys(S.links).length, (await D.q('select count(*)::int n from public.fb_orders'))[0].n], [1, 1, 1]);
  is('the same press can’t become another order', (await ask({ ...first, name: 'Someone Else' })).error, 'bad_order');
  const sent = S.asked[0], token = r.token, so = Object.keys(S.orders)[0]; if (PICS) fs.mkdirSync(PICS, { recursive: true }), fs.writeFileSync(path.join(PICS, 'what-square-gets.json'), JSON.stringify(sent, null, 2));
  is('Square gets each thing by name, count and price', sent.order.line_items.map((l) => [l.name, l.quantity, l.base_price_money.amount]), [['Red rose', '5', 700], ['Red tulip', '3', 600], ['Medium vase', '1', 2500]]);
  is('and a pickup order at the time they chose, with their name, phone and note', [sent.order.fulfillments[0].type, sent.order.fulfillments[0].pickup_details.pickup_at, sent.order.fulfillments[0].pickup_details.recipient, sent.order.fulfillments[0].pickup_details.note], ['PICKUP', bostonTime(when.date, when.time).toISOString(), { display_name: 'Ana Lee', phone_number: '+16175550142' }, 'F101. In a vase: Medium vase. Buyer’s note: Happy birthday']);
  is('no tips, coupons, points or bank transfers that could change the total or take days', [sent.checkout_options.allow_tipping, sent.checkout_options.enable_coupon, sent.checkout_options.enable_loyalty, sent.checkout_options.accepted_payment_methods.bank_account], [false, false, false, false]);
  is('Square sends them back to their own order', sent.checkout_options.redirect_url, `https://florabellaboston.com/builder-off.html?order=${token}`);
  r = await ask({ do: 'status', order: token }); is('not paid yet, and it says so', [r.state, r.no, r.total], ['waiting', 'F101', 7800]); is('the answer has no phone number and no note in it', /555|birthday/.test(JSON.stringify(r)), false);
  is('a made-up order link gets nothing', [(await ask({ do: 'status', order: 'a'.repeat(64) })).status, (await ask({ do: 'status', order: "x' or 1=1" })).status], [404, 404]);

  console.log('\nA card that gets refused');
  await S.pay(so, { status: 'FAILED' }); is('Square’s message is taken', [S.sent.at(-1).status, S.sent.at(-1).state], [200, 'waiting']);
  r = await ask({ do: 'status', order: token }); is('still not paid, the same page still works', [r.state, r.url, (await row(token)).paid_cents], ['waiting', `${S.base}/pay/${so}`, 0]);

  console.log('\nPaid, and Square’s signed message');
  const pay = await S.pay(so, { say: false }), forged = await S.message('payment.updated', pay, { key: 'guess' });
  is('a message with a wrong signature is refused and changes nothing', [forged.status, (await row(token)).state], [403, 'waiting']);
  is('so is one with no signature, or signed for another address', [(await S.message('payment.updated', pay, { sign: '' })).status, (await S.message('payment.updated', pay, { url: 'https://elsewhere.example/hook' })).status], [403, 403]);
  const msg = await S.message('payment.updated', pay); is('the real one: paid', [msg.status, msg.state], [200, 'paid']);
  const again = await S.message('payment.updated', pay, { id: msg.id }), twin = await S.message('payment.created', pay); let x = await row(token);
  is('the same message again does nothing, and an older one doesn’t either', [again.again, twin.state, x.paid_cents, (await D.q('select count(*)::int n from public.fb_events where id = $1', [msg.id]))[0].n], [true, 'paid', 7800, 1]);
  is('two copies at the same moment count once', [...(await Promise.all([1, 2].map(() => S.message('payment.updated', pay, { id: 'twice' })))).map((m) => m.status), (await D.q(`select count(*)::int n from public.fb_events where id = 'twice'`))[0].n], [200, 200, 1]);
  S.orders[so].total_money.amount += 500; await S.message('payment.updated', pay); is('the stand changes the order in Square afterwards: still paid', (await row(token)).state, 'paid'); S.orders[so].total_money.amount -= 500;
  r = await ask({ do: 'status', order: token }); is('the buyer’s page hears paid', [r.state, r.name, r.total, r.test], ['paid', 'Ana', 7800, true]);
  is('a paid order can’t be paid or changed again', (await ask({ ...base(), replaces: token })).url !== undefined && (await row(token)).state, 'paid');
  { const [u, k] = [ENV.SQUARE_WEBHOOK_URL, ENV.SQUARE_WEBHOOK_KEY]; ENV.SQUARE_WEBHOOK_URL = 'https://example.com/webhook'; ENV.SQUARE_WEBHOOK_KEY = 'asdf1234';
    const doc = (sign) => S.message('x', {}, { raw: '{"hello":"world"}', sign }); // the example in Square's own documentation
    is('our signature check agrees with the example Square publishes', [(await doc('2kRE5qRU2tR+tBGlDwMEw2avJ7QM4ikPYD/PJ3bd9Og=')).status, (await doc('2kRE5qRU2tR+tBGlDwMEw2avJ7QM4ikPYD/PJ3bd9Oh=')).status], [200, 403]); ENV.SQUARE_WEBHOOK_URL = u; ENV.SQUARE_WEBHOOK_KEY = k; }
  is('a sale at the stand’s own register is not ours and leaves nothing behind', [(await S.message('payment.updated', { id: 'POS1', order_id: 'POSORDER', status: 'COMPLETED' }, { id: 'pos' })).ours, (await D.q(`select count(*)::int n from public.fb_events where id = 'pos'`))[0].n], [false, 0]);

  console.log('\nWhen things go sideways');
  const make = async (o = {}) => { const b = { ...base(), ...o }, y = await ask(b, `198.51.100.${1 + (S.n % 250)}`); if (!y.url) throw new Error('no link: ' + JSON.stringify(y)); return { ...y, so: y.url.split('/').pop(), b }; };
  let m = await make(); await S.pay(m.so, { say: false }); is('back before Square’s message: we ask Square, and it’s paid', (await ask({ do: 'status', order: m.token })).state, 'paid');
  m = await make(); is('coming back without paying is not paid', (await ask({ do: 'status', order: m.token })).state, 'waiting');
  await S.pay(m.so, { cents: 100 }); is('a dollar for a $78 order is not a thank you: a person looks at it', [(await row(m.token)).state, (await ask({ do: 'status', order: m.token })).state], ['check', 'check']);
  m = await make(); let py = await S.pay(m.so, { status: 'PENDING' }); r = await ask({ do: 'status', order: m.token }); is('a payment still on its way is not paid', [r.state, r.pending], ['waiting', true]); S.payments[py.id].status = 'COMPLETED'; await S.message('payment.updated', S.payments[py.id]); is('until it arrives', (await row(m.token)).state, 'paid');
  await S.refund(py.id, 1000); r = await ask({ do: 'status', order: m.token }); is('part of it refunded: still paid, and it shows how much', [r.state, r.back], ['paid', 1000]); await S.refund(py.id, 6800); is('all of it: refunded', (await ask({ do: 'status', order: m.token })).state, 'refunded');
  await S.message('payment.updated', { ...S.payments[py.id], refunded_money: { amount: 0, currency: 'USD' } }); is('and an old message can’t undo that', (await row(m.token)).state, 'refunded');
  m = await make(); py = await S.pay(m.so, { say: false }); S.down = true; const miss = await S.message('payment.updated', py); is('Square can’t be asked: the message is not taken, so Square sends it again', [miss.status, (await row(m.token)).state], [500, 'waiting']); r = await ask({ do: 'status', order: m.token }); is('and the page never says paid on a guess', r.error, 'try_again'); S.down = false; is('the second time works', (await S.message('payment.updated', py, { id: miss.id })).state, 'paid');
  r = await ask({ ...base(), phone: '200 555 0000' }, '198.51.100.248'); is('Square doesn’t take the phone number: the buyer is asked to check it', [r.status, r.error], [400, 'phone']);
  S.down = true; r = await ask(base(), '198.51.100.251'); is('Square is down when they press Pay: said plainly, no link', [r.status, r.error], [502, 'square']); S.down = false;
  const a = await make(), b = await make({ replaces: a.token, flowers: { rose_red: 1 }, total: 3200 }); is('they change the vase and pay again: the first page is closed', [(await row(a.token)).state, S.orders[a.so].state, await S.pay(a.so)], ['closed', 'CANCELED', null]);
  await S.pay(b.so, { say: false }); r = await ask({ ...base(), replaces: b.token }, '198.51.100.252'); is('but if that one was just paid, there’s no second bill', [r.error, r.token], ['already_paid', b.token]);
  m = await make(); await D.q(`update public.fb_orders set created_at = now() - interval '4 hours' where token = $1`, [m.token]); await ask({ do: 'open', test: key }); await sleep(250); is('a page nobody paid for hours gets closed', [(await row(m.token)).state, S.orders[m.so].state], ['closed', 'CANCELED']); is('and the same press of Pay says so, so the page can start over', (await ask(m.b, '198.51.100.249')).error, 'closed');
  let last; for (let i = 0; i < 13; i++) last = await ask(base(), '192.0.2.9'); is('thirteen orders in ten minutes from one place: enough', [last.status, last.error], [429, 'too_many']); is('no address is written down, only a scramble', (await D.q(`select count(*)::int n from public.fb_tries where src !~ '^[0-9a-f]{64}$'`))[0].n, 0);
  is('nothing private in the error log', errors.some((e) => /Ana|555|birthday|standin-token/.test(e)), false);

  console.log('\nSales tax, only if the shop sets it');
  await set({ tax: 6.25 }); r = await ask({ ...base(), total: 7800 }, '198.51.100.253'); is('6.25% on $78 is $82.88', [r.error, r.total], ['price_changed', 8288]);
  m = await make({ total: 8288 }); is('Square gets the rate and adds it up', [S.asked.at(-1).order.taxes[0].percentage, S.orders[m.so].total_money.amount], ['6.25', 8288]); if (PICS) fs.writeFileSync(path.join(PICS, 'what-square-gets-tax.json'), JSON.stringify(S.asked.at(-1), null, 2));
  S.skew = 1; m = await make({ total: 8288 }); await S.pay(m.so); is('Square rounds a cent the other way: its total counts', [(await row(m.token)).total_cents, (await row(m.token)).state], [8289, 'paid']);
  S.skew = 500; r = await ask({ ...base(), total: 8288 }, '198.51.100.254'); is('five dollars more is a mistake: no link, and the page comes down', [r.error, S.deleted.length > 0 && Object.values(S.links).at(-1).gone], ['square', true]); S.skew = 0; await set({ tax: null });

  console.log('\nOpen for real');
  const left = await make(); await D.q(`update public.fb_orders set created_at = now() - interval '4 hours' where token = $1`, [left.token]);
  ENV.SQUARE_API_BASE = ''; await ordering('on'); o = await ask({ do: 'open' }); is('on, with the real Square’s address: open to everyone, no key', [o.ordering, o.practice, o.days.length > 0], ['on', false, true]);
  await sleep(250); is('a practice order left over from the sandbox is closed without asking the real Square about it', [(await row(left.token)).state, S.orders[left.so].state], ['closed', 'DRAFT']);
  m = await make({ test: undefined }); await S.pay(m.so); r = await ask({ do: 'status', order: m.token }); is('an order goes all the way, and is not marked as practice', [r.state, r.test], ['paid', false]);
  await set({ paused: true }); is('the shop’s own pause stops new orders', [(await ask({ do: 'open' })).ordering, (await ask({ ...base(), test: undefined }, '198.51.100.250')).error], ['paused', 'paused']); is('and a paid order can still be looked up', (await ask({ do: 'status', order: m.token })).state, 'paid'); await set({ paused: false });
  await ordering('test'); o = await ask({ do: 'open', test: key }); m = await make(); const real = await S.pay(m.so); r = await ask({ do: 'status', order: m.token }); is('the step before opening: one real order through the private link, as real money', [o.ordering, o.practice, r.state, r.test], ['test', false, 'paid', false]);
  await S.refund(real.id, 7800); is('and its refund in Square', (await ask({ do: 'status', order: m.token })).state, 'refunded'); is('while everyone else still finds it closed', (await ask({ do: 'open' })).ordering, 'off');
  ENV.SQUARE_API_BASE = S.base; await ordering('test');

  console.log('\nThe builder on a phone, 375 px wide');
  await D.q('update public.fb_config set page = $1', [SITE + '/builder-off.html']); await set({ addons: [{ id: 'bear', name: 'Teddy bear', price: 15, on: true }, { id: 'candy', name: 'Candy', price: null, on: false }, { id: 'wine', name: 'Wine', price: 30, on: true }], hours: { ...ALLDAY, sun: null }, closed: [] });
  let p = await visit(); await p.goto(`${SITE}/builder-off.html?test=${'0'.repeat(64)}`); await p.waitForURL(SITE + '/'); is('a wrong test key goes home', await p.title(), 'Home');
  await p.goto(`${SITE}/builder-off.html?test=${key}`); await p.waitForSelector('.tile', { state: 'attached' }); await sleep(900);
  is('the right one opens it', await seen(p, '.vasebox')); is('nothing sticks out sideways', await wide(p), 0);
  is('sizes and prices from the shop', (await p.locator('.vs button').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['Small +$10', 'Medium +$25', 'Large +$35']);
  await p.click('[data-tab="1"]'); await sleep(300); is('only flowers with a price are there', [await p.locator('.tile[data-id=rose_red] .price').innerText(), await p.locator('.tile[data-id=eucalyptus]').count(), await p.locator('.tile[data-id=field]').count()], ['$7', 0, 0]);
  is('no made-up words left: sample, mockup, delivery, 20 minutes', /sample|mockup|deliver|20 minutes|\$10, close/i.test(await p.evaluate(() => document.body.innerText + document.querySelector('#sheet').textContent)), false);
  await p.click('[data-clear]'); await p.click('.tile[data-id=rose_red] .p'); await p.click('.tile[data-id=rose_red] .p'); await p.click('.vs [data-size=large]'); await sleep(700);
  is('two roses in a large vase', [await p.locator('[data-k=n]').innerText(), await p.locator('[data-k=t]').innerText()], ['2 stems', '$49']); await pic(p, '1-builder');
  await p.click('.ms [data-mode=wrap]'); await sleep(700); is('wrapped: $14, and the sizes slide away', [await p.locator('[data-k=t]').innerText(), await seen(p, '.vs button')], ['$14', false]); await p.click('.ms [data-mode=vase]'); await sleep(600);
  await p.click('[data-extras]'); await sleep(700); is('extras: the bear, never the wine', (await p.locator('.chips button').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')), ['+ Teddy bear $15']); is('“Medium” fits its button', await p.evaluate(() => [...document.querySelectorAll('.vs button')].every((b) => b.scrollWidth <= b.clientWidth)));
  await p.click('.chips button'); await sleep(200); is('the total goes up', await p.locator('[data-pay]').innerText(), 'Pay $64'); await p.click('.chips button');
  is('the day list leaves out Sundays', (await p.locator('#f-day option').allInnerTexts()).some((t) => /^Sun,/.test(t)), false);
  await p.click('[data-pay]'); is('no name: it asks, and stays', [await seen(p, '[data-k=w-name].bad'), await p.locator('[data-k=err] span').innerText()], [true, 'Which name is the order for?']);
  await p.fill('#f-name', 'Ana Lee'); await p.fill('#f-tel', '617 555'); await p.click('[data-pay]'); is('half a phone number: the same', await seen(p, '[data-k=w-phone].bad')); await p.fill('#f-tel', '200 555 0000'); await p.click('[data-pay]'); is('ten digits that Square won’t take: the same, not “Square didn’t answer”', [await p.waitForSelector('[data-k=w-phone].bad', { timeout: 8000 }).then(() => true, () => false), /Check the 10 digits/.test(await p.locator('[data-k=err]').innerText())], [true, true]); await p.fill('#f-tel', '617 555 0142'); await p.fill('#f-note', 'Happy birthday');
  await p.locator('#f-day').selectOption({ index: 1 }); is('nothing on the page says thank you yet', /thank you/i.test(await p.locator('#sheet').innerText()), false); is('the sheet fits', await wide(p), 0);
  await p.evaluate(() => { document.querySelector('.pb').scrollTop = 0; }); await pic(p, '2-checkout'); await p.evaluate(() => { document.querySelector('.pb').scrollTop = 9e3; }); await pic(p, '3-checkout-pay');
  await flower('rose_red', { price: 8 }); await p.click('[data-pay]'); await p.waitForSelector('[data-k=err].on'); await sleep(500); is('a price changed meanwhile: it says so and shows the new total, nothing charged', [await p.locator('[data-k=err] span').innerText(), await p.locator('[data-pay]').innerText()], ['A price just changed. Here’s the new total.', 'Pay $51']); await flower('rose_red', { price: 7 });
  await p.click('[data-pay]'); await p.waitForSelector('[data-k=err].on'); await sleep(400); await p.click('[data-pay]'); await p.waitForURL(S.base + '/pay/*'); is('Square’s page asks for the same total', await p.locator('#total').innerText(), '$49.00');
  await p.click('text=refused'); await p.waitForSelector('#note'); is('a refused card stays on Square’s page', /declined/.test(await p.locator('#note').innerText()));
  await p.goBack(); await p.goBack().catch(() => {}); await p.goto(SITE + '/builder-off.html'); await p.waitForSelector('.vasebox'); await sleep(900); is('they come back without paying: the vase and the size are still there, no thank you', [await p.locator('[data-k=n]').innerText(), await p.locator('[data-k=t]').innerText(), await p.locator('#sheet').isVisible()], ['2 stems', '$49', false]);
  await p.click('[data-checkout]'); await sleep(700); is('and so is the form', [await p.inputValue('#f-name'), await p.inputValue('#f-tel')], ['Ana Lee', '617 555 0142']); await p.locator('#f-day').selectOption({ index: 1 });
  const links = Object.keys(S.links).length; await p.click('[data-pay]'); await p.waitForURL(S.base + '/pay/*'); is('the same order again is the same page, not a second one', Object.keys(S.links).length, links);
  S.onPay = false; await p.click('button[value=good]'); await p.waitForSelector('[data-k=done-h]'); const h1 = await p.locator('[data-k=done-h]').innerText(); await p.waitForFunction(() => /thank you/i.test(document.querySelector('[data-k=done-h]').textContent), null, { timeout: 9000 }); S.onPay = true;
  is('back from Square: it checks first, then says thank you', [h1 === 'Checking your payment…' || /^Thank you/.test(h1), await p.locator('[data-k=done-h]').innerText()], [true, 'Thank you, Ana!']);
  is('with the number, the total and the pickup', /Order F\d+ is paid: \$49\.\s+Pick it up \w{3}, \w{3} \d+ at \d+:\d\d (AM|PM) at the stand, 445 Washington St\./.test(await p.locator('[data-k=done] p').first().innerText())); await pic(p, '4-paid'); is('that fits too', await wide(p), 0);
  await p.click('[data-again]'); await sleep(900); is('a new vase starts empty', await p.locator('[data-k=n]').innerText(), '0 stems'); is('no errors on the page', p.oops, []); await p.ctx.close();

  m = await make(); p = await visit(); await p.goto(`${SITE}/builder-off.html?order=${m.token}`); await p.waitForFunction(() => /not paid/i.test(document.querySelector('[data-k=done]').textContent), null, { timeout: 12000 });
  is('an order link that was never paid says not paid, with a way to finish', [await p.locator('[data-k=done-h]').innerText(), await p.locator('.dbtns a').getAttribute('href')], ['Not paid yet', m.url]); await pic(p, '5-not-paid'); await p.ctx.close();
  { const t = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()), end = new Date(Date.now() + 40 * DAY).toISOString().slice(0, 10); await set({ closed: [{ from: t, to: end, note: 'Winter break' }] }); p = await visit(); await p.goto(`${SITE}/builder-off.html?test=${key}`); await p.waitForSelector('.tile', { state: 'attached' }); await p.click('[data-checkout]'); await p.waitForFunction(() => /The stand is closed \w{3} \d+ to \w{3} \d+/.test(document.querySelector('[data-k=sorry]').textContent), null, { timeout: 5000 }).catch(() => {}); is('closed for the winter: it says until when, and Pay does nothing', [/^The stand is closed \w{3} \d+ to \w{3} \d+, so there are no pickup times yet\.$/.test(await p.locator('[data-k=sorry]').innerText()), await p.locator('[data-pay]').getAttribute('aria-disabled'), /\(Winter break\)/.test(await p.locator('[data-k=f-closed]').textContent())], [true, 'true', true]); await p.ctx.close(); await set({ closed: [] }); }
  p = await visit(); await p.goto(`${SITE}/builder-off.html?order=${'b'.repeat(64)}`); await p.waitForURL(SITE + '/'); is('a made-up order link goes home', await p.title(), 'Home'); await p.ctx.close();
  await ordering('off'); p = await visit({ on: true }); await p.goto(SITE + '/builder-off.html'); await p.waitForSelector('.tile', { state: 'attached' }); await sleep(600); await p.click('[data-checkout]'); await sleep(700); is('page opened but the server still off: it says not open yet, and Pay does nothing', [/aren’t open yet/.test(await p.locator('[data-k=sorry]').innerText()), await p.locator('[data-pay]').getAttribute('aria-disabled')], [true, 'true']); await pic(p, '6-not-open'); await p.ctx.close(); await ordering('test');
  p = await visit({ on: true }); p.ctx.cut = true; await p.goto(SITE + '/builder-off.html'); await p.waitForSelector('.nolist'); is('no connection to the shop: it says so, with no made-up prices', [/can’t reach the shop/.test(await p.locator('.nolist').innerText()), /\$\d/.test(await p.evaluate(() => document.body.innerText))], [true, false]); await p.ctx.close();
  p = await visit({ dark: true }); await p.goto(`${SITE}/builder-off.html?test=${key}`); await p.waitForSelector('.tile', { state: 'attached' }); await sleep(700); await pic(p, '7-builder-dark'); is('the dark look has no errors', p.oops, []); await p.ctx.close();

  console.log('\nThe shop’s own page, 375 px wide');
  p = await visit({ email: 'owner@example.com' }); await p.goto(SITE + '/admin.html'); await p.waitForSelector('.row'); await sleep(300);
  is('four tabs now', await p.locator('.seg button:visible').allTextContents(), ['Flowers', 'Specials', 'Extras', 'Hours']); is('nothing sticks out sideways', await wide(p), 0);
  is('a flower without a price says so', await p.locator('.row[data-id=eucalyptus] .st').innerText(), 'Needs a price'); await p.click('.row[data-id=eucalyptus] [data-stock]'); is('and can’t be put in stock without one', await p.locator('.row[data-id=eucalyptus] .sw').getAttribute('aria-checked'), 'false');
  const now = async () => (await D.q('select settings s from public.shop_state'))[0].s, saved = async () => { await p.waitForSelector('.saved.on'); await sleep(1400); };
  await p.click('[data-tab="2"]'); await sleep(400); await pic(p, '8-admin-extras'); is('extras fit', await wide(p), 0);
  await p.locator('.row[data-id=large] [data-item=price]').fill('38'); await p.keyboard.press('Enter'); await saved(); is('a vase price changes', (await now()).vases[2].price, 38);
  await p.locator('.row[data-id=candy] [data-item=price]').fill('6.50'); await p.keyboard.press('Enter'); await saved(); is('an extra goes on sale when it gets its price', (await now()).addons[1], { id: 'candy', name: 'Candy', price: 6.5, on: true });
  await p.click('[data-new=addon]'); await sleep(600); await p.fill('#ni-n', 'Red wine'); await p.fill('#ni-p', '20'); await p.click('[data-save-item]'); is('wine can’t be added', [/until there’s a license/.test(await p.locator('.toast').innerText()), (await now()).addons.some((q) => /red wine/i.test(q.name))], [true, false]); await p.fill('#ni-n', 'Balloon'); await p.click('[data-save-item]'); await saved(); is('a balloon can', (await now()).addons.at(-1).name, 'Balloon');
  await p.click('[data-tab="3"]'); await sleep(500); is('it says orders aren’t open yet, with no switch to press', [await p.locator('[data-k=online-say]').innerText(), await seen(p, '[data-pause]')], ['Not open yet. That comes after Square is connected.', false]); is('hours fit', await wide(p), 0);
  await p.locator('[data-day=mon] [data-hour="0"]').selectOption('09:00'); await p.locator('[data-day=mon] [data-hour="1"]').selectOption('19:00'); await saved(); await p.click('[data-day=sun] .sw'); await saved(); await p.click('[data-day=tue] .sw'); await saved(); is('Monday 9 to 7, Sunday on, Tuesday off', [(await now()).hours.mon, (await now()).hours.sun, (await now()).hours.tue], [['09:00', '19:00'], ['09:00', '19:00'], null]);
  await p.locator('[data-k=lead]').selectOption('120'); await saved(); await p.fill('[data-k=tax]', '6.25'); await p.keyboard.press('Enter'); await saved(); is('two hours to get ready, 6.25% tax', [(await now()).lead, (await now()).tax], [120, 6.25]); await pic(p, '9-admin-hours', { fullPage: true });
  await p.click('[data-new=closing]'); await sleep(600); await p.fill('#nc-a', '2027-01-01'); await p.fill('#nc-b', '2027-02-28'); await p.fill('#nc-n', 'Winter break'); await p.click('[data-save-closing]'); await saved(); is('closing dates are saved', (await now()).closed, [{ from: '2027-01-01', to: '2027-02-28', note: 'Winter break' }]);
  is('and the server follows them at once', (await ask({ do: 'open', test: key })).days.some((d) => d.date >= '2027-01-01' && d.date <= '2027-02-28'), false);
  await p.click('[data-closed-del]'); await sleep(500); await saved().catch(() => {}); is('and can be taken back', (await now()).closed, []); is('no errors on the page', p.oops, []); await p.ctx.close();
  ENV.SQUARE_API_BASE = ''; await ordering('on'); p = await visit({ email: 'owner@example.com' }); await p.goto(SITE + '/admin.html'); await p.waitForSelector('.row'); await p.click('[data-tab="3"]'); await p.waitForSelector('[data-pause]:visible'); await p.click('[data-pause]'); await saved(); is('once orders are open, the shop can pause them itself', [(await now()).paused, (await ask({ do: 'open' })).ordering], [true, 'paused']); await p.ctx.close(); ENV.SQUARE_API_BASE = S.base; await ordering('off');
  p = await visit({ email: 'stranger@example.com' }); await p.goto(SITE + '/admin.html'); await p.waitForSelector('.row'); await p.click('.row[data-id=rose_red] [data-stock]'); await p.waitForFunction(() => /can’t change the shop/.test(document.querySelector('.toast').textContent)); is('someone else’s email changes nothing', (await list()).rose_red, [7, true]); await p.ctx.close();

  is('nothing online was called', [...new Set(online)].filter((h) => !/cloudflareinsights/.test(h)), []);
  console.error = quiet; await browser.close(); S.stop(); await D.db.close();
  console.log(`\n${good} right, ${bad} wrong`); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('STOPPED', e); process.exit(1); });
