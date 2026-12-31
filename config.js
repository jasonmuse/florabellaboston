// Florabella's database (Supabase). Both values are public by design: the shop page needs them to read the list,
// and the database only lets Florabella's owners change it. Empty = the mockup (sample list, edits stay on one phone).
window.FLORABELLA_DB = { url: 'https://fjbjmmzapoorjxgdvyzp.supabase.co', key: 'sb_publishable_MRYRXbQgqJ6JEdwYAdzUvA_W55cCRJs', shop: 'florabella' };
// Online orders. 'off' = the vase builder sends everyone to the homepage. 'on' = it's open to everyone.
// This is only the front door. The server has its own switch, also off, and refuses every order until that one is on too (supabase/README.md, "Switch it on").
// builder-off.html asks for this file as config.js?v=off. Change that word along with this one, so a fresh copy of that page never reads an old copy of this file.
window.FLORABELLA_ORDERING = 'off';
