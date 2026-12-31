# Online orders for Florabella

Someone builds a vase, picks a pickup time and pays on Square's page. The order lands in the stand's Square app. Everything here is **built and tested, not switched on**: nothing in this folder has been run or deployed.

## Switch it on, once Phil has given access

Access means Phil adds the developer to his Square team with both permissions: *Access all developer tools* and *Create and view personal access tokens*. Minutes are for a person doing it for the first time.

**1. Copy three things from Square, 10 min.** At [developer.squareup.com/apps](https://developer.squareup.com/apps), signed in with that access: make an app called `Florabella website`, open it, and switch it from Sandbox to **Production**. Paste each value in [Supabase › Edge Functions › Secrets](https://supabase.com/dashboard/project/fjbjmmzapoorjxgdvyzp/functions/secrets) and nowhere else. The access token opens the whole Square account, so treat it like a password.

| Copy | Where it is in Square | Name in Supabase |
|---|---|---|
| Access token | *Credentials* › Production access token › Show | `SQUARE_ACCESS_TOKEN` |
| Location ID | *Locations* › the stand | `SQUARE_LOCATION_ID` |
| Webhook signature key | *Webhooks* › *Subscriptions* › Add subscription, save, open it, Signature key › Show | `SQUARE_WEBHOOK_KEY` |

The subscription: URL exactly `https://fjbjmmzapoorjxgdvyzp.supabase.co/functions/v1/square-webhook`, API version `2026-11-18`, events `payment.created`, `payment.updated`, `refund.created`, `refund.updated`.

**2. The database and the page, 5 min.** Supabase › SQL Editor: paste `sql/1-orders.sql`, Run. It first tries to change the shop as a signed-in stranger; if that works, or can't be tried, it stops with an error and adds nothing. Merge the pull request. Nothing opens: the page still sends everyone home, and `admin.html` gets two new tabs, Extras and Hours.

**3. Prices and hours with Phil, 10 min.** If his Dec 15 prices still hold, run `sql/2-phil-prices.sql` and read him the list it prints. On `admin.html` he sets his hours, closing dates, time to get ready, prices for the extras, and sales tax if his register adds it.

**4. Put the two functions up, 5 min.** Then turn on the private test link:

```
npx supabase functions deploy square-checkout square-webhook --no-verify-jwt --use-api --project-ref fjbjmmzapoorjxgdvyzp
```
```sql
update public.fb_config set ordering = 'test';
select page || '?test=' || test_key as private_test_link from public.fb_config;
```

**5. One real order, 10 min.** Open that link and buy one stem with a real card. It has to end on thank you, and show up in Phil's Square app as a pickup. Refund it there.

**6. Open it, 2 min.** `update public.fb_config set ordering = 'on';`. Then change `off` to `on` in two places, in one commit: `FLORABELLA_ORDERING` in `config.js`, and `config.js?v=off` near the top of `builder-off.html`. That way a fresh copy of the page never reads an old switch. A browser that was on it in the last ten minutes still goes to the homepage until its own copy runs out. Link the builder from the homepage, and take its `noindex` line out when it should be found.

**To stop:** `update public.fb_config set ordering = 'off';` ends new orders at once. Phil can also pause them himself on `admin.html` › Hours. Orders already paid stay in Square.

### Practise first, without Phil's access (15 min)

Any free Square developer account has a sandbox. Do steps 1 to 4 with the *Sandbox* side's own access token, location ID and signature key, plus a fourth secret, `SQUARE_API_BASE` = `https://connect.squareupsandbox.com`. Card `4111 1111 1111 1111`, CVV `111` has to end on thank you. Card `4000 0000 0000 0002` has to be refused, with no thank you. Afterwards step 1 is only swapping the three values and deleting `SQUARE_API_BASE`.

Two cautions: deploy only these two functions, by name, and never run `supabase config push` or `db push` here. The same project also runs I Love Boston and the sign-in for `admin.html`.

## The three locks (all shut)

- **The page:** `FLORABELLA_ORDERING = 'off'` in `config.js` sends everyone to the homepage.
- **The server:** `fb_config.ordering` is `off`, `test` (only with the private test link) or `on`. While it's connected to Square's sandbox, `on` counts as off, so a test card can never buy real flowers.
- **The stand:** no hours or no "time to get ready" set on `admin.html` means there are no pickup times, so nobody can order.

Wine is refused by the server and by `admin.html`, whatever the list says, until there's a license.

## How it works

1. `builder-off.html` asks `square-checkout` if ordering is open and which pickup times there are.
2. The buyer presses Pay. The page sends only *which* flowers, *how many* and *when*. The server prices it from the shop's own list and asks Square for a payment page. If the page showed a different total, nobody is charged and the page shows the new one.
   If they come back and change the vase, their old payment page is closed before a new one opens. When Square doesn't close it, or a payment on it is still on its way, no second page opens.
3. The buyer pays on Square's page and comes back. The page asks the server if it's paid, and the server asks Square. Only then does it say thank you.
4. Square also tells `square-webhook`, signed, so an order counts as paid even if the buyer closed the tab. The same message twice is one payment.

| File | What it is |
|---|---|
| `functions/square-checkout` | Open or not, the price, the payment page, paid or not |
| `functions/square-webhook` | Square's signed messages about payments and refunds |
| `functions/_shared/florabella.ts` | Prices, pickup times and what counts as paid, for both |
| `sql/1-orders.sql` | The settings the shop edits, the switch, the orders |
| `sql/2-phil-prices.sql` | Phil's Dec 15 prices |
| `../check/orders.cjs` | The test: all of the above against a pretend Square |

## Good to know

- Paid orders show up in Square's Orders with the items, the time, the name and the phone number. Phil marks them picked up there; Square doesn't do that by itself. Refunds are made in Square too.
- An order nobody pays is closed after three hours, or once its pickup time has passed. That happens when the next person opens the shop.
- `fb_orders.state = 'check'` means money came in but the amount or the shop wasn't what we asked for. The buyer is told to call, never "thank you".
- A flower or an extra at $0 counts as having no price yet: the shop doesn't show it and the server refuses it. Only a vase size and the wrap can be free.
- Names, phone numbers and notes are kept in `fb_orders`. No page can read that table, not even signed in.

## Test it

```
npm i --prefix ../florabella-tools playwright-core @electric-sql/pglite @supabase/supabase-js@2.49.4
NODE_PATH=../florabella-tools/node_modules node check/orders.cjs pictures
```

It needs Node 22.18 or newer and Chrome. It calls nothing online, except the page's fonts when you ask for pictures.
