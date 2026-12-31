-- Florabella online orders. NOT APPLIED: paste it into Supabase › SQL Editor and press Run when Square is connected (supabase/README.md, step 2).
-- Safe to run again. It only adds: Florabella's own settings column, three switches and the order tables, all named fb_*.
-- It touches no I Love Boston (ilb_*) table or function, no sign-in setting, and it opens nothing: ordering starts switched off.

-- 0. Look before handing anything out. Step 1 lets signed-in people save one more column, and what keeps that to the shop's owners is a rule made earlier, with the shop's list.
-- So this tries to change the shop as a signed-in stranger, and takes the try back. If it would have worked, or if it can't be tried, everything stops here and nothing is added.
do $$
declare hit int := 0;
begin
  begin
    perform set_config('request.jwt.claims', '{"role": "authenticated", "email": "not-an-owner@example.com"}', true);
    set local role authenticated;
    begin
      update public.shop_state set flowers = flowers;
      get diagnostics hit = row_count;
    exception when insufficient_privilege then null;  -- not even allowed to try: good
    end;
    raise exception using errcode = 'FB000';  -- takes everything in this block back: the role, the pretend sign-in, any change
  exception when sqlstate 'FB000' then null;
  end;
  if hit > 0 then raise exception 'Stopped, nothing was added: someone who is not an owner can change the shop. Look at the policies on shop_state first.'; end if;
end $$;

-- 1. What the shop edits on admin.html next to the flowers: vase sizes, extras, hours, closing dates.
-- Anyone can read it (the vase builder needs it), only the shop's owners can change it (the rule that step 0 just tried out).
alter table public.shop_state add column if not exists settings jsonb not null default '{}'::jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'shop_state_settings_ok') then
    alter table public.shop_state add constraint shop_state_settings_ok check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) < 50000);
  end if;
end $$;
grant update (settings) on public.shop_state to authenticated;

-- 2. The switch. off = every order is refused. test = only someone with the test key. on = open to everyone (and only with the real Square, never its sandbox).
create table if not exists public.fb_config (
  id text primary key references public.shop_state(id) on delete cascade,
  ordering text not null default 'off' check (ordering in ('off', 'test', 'on')),
  test_key text not null default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  page text not null default 'https://florabellaboston.com/builder-off.html' check (page ~ '^https?://[^ ?#]+$')  -- where Square sends people back to
);
insert into public.fb_config (id) select id from public.shop_state where id = 'florabella' on conflict (id) do nothing;

-- 3. The orders
create sequence if not exists public.fb_order_no start 101;
create table if not exists public.fb_orders (
  id uuid primary key default gen_random_uuid(),
  no int not null unique default nextval('public.fb_order_no'),                                          -- F101, F102…: what the shop and the buyer call it
  token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), -- the buyer's own link back to this order
  attempt uuid not null unique,          -- one per press of Pay, so a double tap is one order
  sig text not null,                     -- what that press asked for
  state text not null default 'waiting' check (state in ('waiting', 'paid', 'refunded', 'closed', 'check')),
  test boolean not null,                 -- paid with Square's sandbox: not real money
  items jsonb not null,                  -- what was bought, with each price as it was at that moment
  total_cents int not null check (total_cents > 0),
  tax_cents int not null default 0 check (tax_cents >= 0),
  name text not null check (length(name) between 1 and 60),
  phone text not null check (phone ~ '^\+1[0-9]{10}$'),
  note text not null default '' check (length(note) <= 200),
  pickup_at timestamptz not null,
  square_link_id text unique,
  square_order_id text unique,
  pay_url text,
  payment_id text,
  paid_cents int not null default 0,
  refunded_cents int not null default 0,
  receipt_url text,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  changed_at timestamptz not null default now()
);
create index if not exists fb_orders_waiting on public.fb_orders (created_at) where state = 'waiting';
create table if not exists public.fb_events (id text primary key, kind text not null, order_id uuid references public.fb_orders(id) on delete cascade, at timestamptz not null default now()); -- each message from Square, once
create table if not exists public.fb_tries (src text not null, at timestamptz not null default now());  -- how often one place asks (src is scrambled, not an address)
create index if not exists fb_tries_at on public.fb_tries (at);

-- 4. Nobody reads or writes these from a page: no policies, no grants. Only the two functions (service_role) can.
alter table public.fb_config enable row level security;
alter table public.fb_orders enable row level security;
alter table public.fb_events enable row level security;
alter table public.fb_tries enable row level security;
revoke all on public.fb_config, public.fb_orders, public.fb_events, public.fb_tries from public, anon, authenticated;
revoke all on sequence public.fb_order_no from public, anon, authenticated;
grant select, insert, update, delete on public.fb_config, public.fb_orders, public.fb_events, public.fb_tries to service_role;
grant usage on sequence public.fb_order_no to service_role;

-- 5. What the two functions may do, one job each
create or replace function public.fb_shop() returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('flowers', s.flowers, 'settings', s.settings, 'ordering', c.ordering, 'test_key', c.test_key, 'page', c.page)
  from public.fb_config c join public.shop_state s on s.id = c.id where c.id = 'florabella';
$$;

create or replace function public.fb_find(p_token text default null, p_square text default null) returns jsonb language sql stable set search_path = '' as $$
  select to_jsonb(o) from public.fb_orders o where (p_token is not null and o.token = p_token) or (p_square is not null and o.square_order_id = p_square) limit 1;
$$;

-- a new order, or the one this same press of Pay already made
create or replace function public.fb_start(p jsonb, p_src text) returns jsonb language plpgsql set search_path = '' as $$
declare o public.fb_orders;
begin
  select * into o from public.fb_orders where attempt = (p ->> 'attempt')::uuid;
  if found then return jsonb_build_object('order', to_jsonb(o), 'fresh', false); end if;
  delete from public.fb_tries where at < now() - interval '1 day';
  if (select count(*) from public.fb_tries where src = p_src and at > now() - interval '10 minutes') >= 12
     or (select count(*) from public.fb_tries where at > now() - interval '1 hour') >= 300 then
    return jsonb_build_object('error', 'too_many');
  end if;
  insert into public.fb_tries (src) values (p_src);
  insert into public.fb_orders (attempt, sig, test, items, total_cents, tax_cents, name, phone, note, pickup_at)
  values ((p ->> 'attempt')::uuid, p ->> 'sig', (p ->> 'test')::boolean, p -> 'items', (p ->> 'total_cents')::int, (p ->> 'tax_cents')::int,
          p ->> 'name', p ->> 'phone', coalesce(p ->> 'note', ''), (p ->> 'pickup_at')::timestamptz)
  on conflict (attempt) do nothing returning * into o;
  if o.id is null then
    select * into o from public.fb_orders where attempt = (p ->> 'attempt')::uuid;
    return jsonb_build_object('order', to_jsonb(o), 'fresh', false);
  end if;
  return jsonb_build_object('order', to_jsonb(o), 'fresh', true);
end $$;

-- Square made the payment page: remember it (Square's total wins by a cent or two when there's tax to round)
create or replace function public.fb_link(p_id uuid, p_link text, p_order text, p_url text, p_total int, p_tax int) returns jsonb language sql set search_path = '' as $$
  update public.fb_orders o set square_link_id = p_link, square_order_id = p_order, pay_url = p_url, total_cents = p_total, tax_cents = p_tax, changed_at = now()
  where o.id = p_id and o.state = 'waiting' and (o.square_link_id is null or o.square_link_id = p_link) returning to_jsonb(o);
$$;

create or replace function public.fb_seen(p_event text) returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.fb_events where id = p_event);
$$;

-- What Square says about an order right now. A message counts once; money that came in is never forgotten because of an older or later message.
create or replace function public.fb_settle(p_id uuid, p_state text, p_payment text default null, p_paid int default 0, p_refunded int default 0, p_receipt text default null, p_event text default null, p_kind text default null)
returns jsonb language plpgsql set search_path = '' as $$
declare o public.fb_orders;
begin
  if p_event is not null then
    insert into public.fb_events (id, kind, order_id) values (p_event, coalesce(p_kind, ''), p_id) on conflict (id) do nothing;
    if not found then
      select * into o from public.fb_orders where id = p_id;
      return to_jsonb(o) || jsonb_build_object('again', true);
    end if;
  end if;
  update public.fb_orders x set
    state = case when p_state = 'waiting' then x.state                                                   -- nothing new
                 when p_state = 'closed' and x.state in ('paid', 'refunded', 'check') then x.state       -- it was paid after all
                 when p_state = 'paid' and x.state = 'refunded' then x.state                             -- an older answer that arrived late
                 when p_state = 'check' and x.state in ('paid', 'refunded') then x.state                 -- the shop changed the order in Square after it was paid
                 else p_state end,
    payment_id = coalesce(p_payment, x.payment_id),
    paid_cents = greatest(x.paid_cents, coalesce(p_paid, 0)),
    refunded_cents = greatest(x.refunded_cents, coalesce(p_refunded, 0)),
    receipt_url = coalesce(p_receipt, x.receipt_url),
    paid_at = case when p_state in ('paid', 'refunded', 'check') then coalesce(x.paid_at, now()) else x.paid_at end,
    changed_at = now()
  where x.id = p_id returning * into o;
  return to_jsonb(o);
end $$;

-- payment pages nobody finished: a Square link never runs out by itself, so the functions close these
create or replace function public.fb_stale() returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from (
    select * from public.fb_orders where state = 'waiting' and (created_at < now() - interval '3 hours' or pickup_at < now()) order by random() limit 3) s;
$$;

do $$ declare f regprocedure; begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname in ('fb_shop', 'fb_find', 'fb_start', 'fb_link', 'fb_seen', 'fb_settle', 'fb_stale') loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
