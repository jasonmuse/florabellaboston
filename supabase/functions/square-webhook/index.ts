// Square tells this when a payment or a refund happens. Deploy it with verify_jwt off: Square has no account here, its signature is the proof.
// A message is only a nudge. After the signature checks out, this asks Square about the order itself and writes down the answer, so messages may come twice, late, or in the wrong order.
// Sales at the stand's own register send the same messages: anything that isn't one of our online orders is thanked and forgotten.
import { db, env, type Order, settle, square } from '../_shared/florabella.ts';

const answer = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** The exact address typed into Square's webhook page: it is part of what Square signs. */
const address = (): string => env('SQUARE_WEBHOOK_URL') || `${env('SUPABASE_URL')}/functions/v1/square-webhook`;

async function signed(key: string, url: string, body: string, given: string): Promise<boolean> {
  const bytes = new TextEncoder(), k = await crypto.subtle.importKey('raw', bytes.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', k, bytes.encode(url + body)))));
  let x = want.length ^ given.length;
  for (let i = 0; i < want.length; i++) x |= want.charCodeAt(i) ^ (given.charCodeAt(i) || 0); // takes as long for a near miss as for a wild guess
  return x === 0;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== 'POST') return answer({ error: 'post_only' }, 405);
  const key = env('SQUARE_WEBHOOK_KEY'), body = await req.text();
  if (!key) return answer({ error: 'not_connected' }, 503); // Square tries again for a day
  if (body.length > 500_000 || !(await signed(key, address(), body, req.headers.get('x-square-hmacsha256-signature') ?? ''))) return answer({ error: 'signature' }, 403);
  // deno-lint-ignore no-explicit-any
  let e: any; try { e = JSON.parse(body); } catch { return answer({ error: 'not_json' }, 400); }
  const kind = String(e?.type ?? ''), id = String(e?.event_id ?? '');
  if (!/^(payment|refund)\.(created|updated)$/.test(kind) || !id) return answer({ ok: true, ours: false });
  try {
    if (await db<boolean>('fb_seen', { p_event: id })) return answer({ ok: true, again: true });
    let so = e.data?.object?.payment?.order_id;
    if (kind.startsWith('refund')) { // a refund names its payment, and the payment names the order
      const p = await square('GET', `/v2/payments/${encodeURIComponent(String(e.data?.object?.refund?.payment_id ?? ''))}`);
      if (!p.ok && p.status !== 404) throw new Error(`square: payment answered ${p.status}`);
      so = p.data?.payment?.order_id;
    }
    const o = so ? await db<Order | null>('fb_find', { p_square: String(so) }) : null;
    if (!o) return answer({ ok: true, ours: false });
    const now = await settle(o, { id, kind });
    return answer({ ok: true, ours: true, state: now.order.state, ...(now.order.again ? { again: true } : {}) });
  } catch (x) {
    console.error('webhook', kind, x instanceof Error ? x.message : 'failed');
    return answer({ error: 'try_again' }, 500); // Square sends it again, a minute later and then for a day
  }
});
