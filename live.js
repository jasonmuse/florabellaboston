// Starts the vase builder with Florabella's list as it is now: the flowers, specials, vase sizes and hours Dr Phil keeps on admin.html.
// The last copy opens the page at once, so nobody waits twice. When the newer one differs, FLORABELLA_REFRESH (in the builder) changes the page over to it smoothly.
// No sample prices here: with no copy and no connection, FLORABELLA_NOLIST says so.
(() => {
  const C = window.FLORABELLA_DB || {}, KEEP = 'florabella.shop';
  let started = false, shown = ''; // shown: the list on the page right now
  const sig = () => JSON.stringify([window.FLORABELLA_FLOWERS, window.FLORABELLA_SPECIALS, window.FLORABELLA_SETTINGS]);
  const use = (r) => {
    if (!r || !Array.isArray(r.flowers) || !r.flowers.length) return false;
    window.FLORABELLA_FLOWERS = r.flowers; window.FLORABELLA_SPECIALS = Array.isArray(r.specials) ? r.specials : []; window.FLORABELLA_SETTINGS = r.settings && typeof r.settings === 'object' ? r.settings : {};
    return true;
  };
  const go = () => { started = true; shown = sig(); window.FLORABELLA_START(); };
  const load = () => fetch(String(C.url || '').replace(/\/$/, '') + '/rest/v1/shop_state?select=flowers,specials,settings&id=eq.' + encodeURIComponent(C.shop || 'florabella'), { headers: { apikey: C.key || '' }, cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((rows) => {
      if (!use(rows && rows[0])) throw new Error('no list');
      try { localStorage.setItem(KEEP, JSON.stringify(rows[0])); } catch (e) {}
      if (!started) go(); else if (sig() !== shown) { shown = sig(); window.FLORABELLA_REFRESH(); }
    });
  window.FLORABELLA_RELOAD = () => load().catch(() => {}); // the checkout asks for this when a price or a flower just changed
  let last = null; try { last = JSON.parse(localStorage.getItem(KEEP)); } catch (e) {}
  if (use(last)) go();
  load().catch(() => { if (!started) window.FLORABELLA_NOLIST(); });
})();
