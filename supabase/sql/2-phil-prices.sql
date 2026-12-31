-- Phil's prices from Dec 15, 2026. NOT APPLIED: run it after 1-orders.sql, once Phil says they still hold (supabase/README.md, step 5).
--   a stem: field flowers $5, roses $7, tulips $6, sunflowers $7, lilies $10, hydrangeas $10, peonies $10
--   vases: small $10, medium $25, large $35. Paper wrap and ribbon: free.
-- What he hasn't priced stays off with no price: daisies, carnations, eucalyptus, baby's breath, teddy bear, candy, chocolate. He sets those on admin.html.
-- Field flowers and peonies have his price but no picture yet, so they start off too. Wine is not here at all: no license, no wine.
-- Hours, closing dates and how long an order takes are empty on purpose. Until he sets them there are no pickup times, so nobody can order.
-- Phil's own changes win: a price here only replaces the old sample price. Safe to run again.
do $$
declare
  st public.shop_state; fl jsonb; sp jsonb;
  his jsonb := '{"rose_red": [4, 7], "rose_pink": [4, 7], "rose_white": [4, 7], "rose_yellow": [4, 7], "tulip_red": [3, 6], "tulip_pink": [3, 6], "tulip_purple": [3, 6],
                 "sunflower": [5, 7], "lily_pink": [6, 10], "lily_white": [6, 10], "hydrangea": [8, 10]}';               -- flower: [the sample price, his price]
  none jsonb := '{"daisy_orange": 3, "daisy_coral": 3, "carnation": 2, "eucalyptus": 2, "babys": 2}';                     -- flower: the sample price that goes away
  samples text[] := array['sunny', 'dozen', 'blush', 'garden', 'bright', 'spring'];                                      -- the ready-made bouquets we made up
begin
  select * into st from public.shop_state where id = 'florabella' for update;
  if not found then raise exception 'no florabella row in shop_state'; end if;

  select coalesce(jsonb_agg(case
      when his ? (f ->> 'id') and (f ->> 'price')::numeric = (his -> (f ->> 'id') ->> 0)::numeric then f || jsonb_build_object('price', his -> (f ->> 'id') -> 1)
      when none ? (f ->> 'id') and (f ->> 'price')::numeric = (none ->> (f ->> 'id'))::numeric then f || '{"price": null, "inStock": false}'::jsonb
      else f end order by n), '[]'::jsonb)
    into fl from jsonb_array_elements(st.flowers) with ordinality as t(f, n);
  select fl || coalesce(jsonb_agg(x), '[]'::jsonb) into fl
    from jsonb_array_elements('[{"id": "field", "name": "Field flowers", "price": 5, "photo": "", "inStock": false}, {"id": "peony", "name": "Peony", "price": 10, "photo": "", "inStock": false}]'::jsonb) x
    where not exists (select 1 from jsonb_array_elements(fl) f where f ->> 'id' = x ->> 'id');

  -- the made-up bouquets keep only flowers he priced, lose the made-up tags, and one with almost nothing left goes off
  select coalesce(jsonb_agg(case when not (r ->> 'id') = any (samples) then r else
      r || jsonb_build_object('s', k.s, 'note', case when r ->> 'note' in ('Our bestseller', 'This week only') then '' else coalesce(r ->> 'note', '') end,
                              'on', coalesce((r ->> 'on')::boolean, true) and k.stems >= 3) end order by n), '[]'::jsonb)
    into sp from jsonb_array_elements(st.specials) with ordinality as t(r, n)
    cross join lateral (
      select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) s, coalesce(sum(e.value::int), 0) stems from jsonb_each_text(r -> 's') as e0(key, v)
      cross join lateral (select e0.key, to_jsonb(e0.v::int) as value) e
      where exists (select 1 from jsonb_array_elements(fl) f where f ->> 'id' = e.key and coalesce((f ->> 'price')::numeric, 0) > 0)) k;

  update public.shop_state set flowers = fl, specials = sp,
    settings = case when settings <> '{}'::jsonb then settings else '{
      "vases": [{"id": "small", "name": "Small vase", "price": 10, "on": true}, {"id": "medium", "name": "Medium vase", "price": 25, "on": true}, {"id": "large", "name": "Large vase", "price": 35, "on": true}],
      "wrap": {"name": "Paper wrap", "price": 0, "on": true},
      "addons": [{"id": "bear", "name": "Teddy bear", "price": null, "on": false}, {"id": "candy", "name": "Candy", "price": null, "on": false}, {"id": "chocolate", "name": "Chocolate", "price": null, "on": false}],
      "hours": {}, "closed": [], "lead": null, "tax": null, "paused": false}'::jsonb end
  where id = 'florabella';
end $$;

-- the list to read back to Phil
select f ->> 'name' as flower, f ->> 'price' as price, f ->> 'inStock' as for_sale from public.shop_state s, jsonb_array_elements(s.flowers) f where s.id = 'florabella';
