// Florabella: the page fades out before it leaves, and comes back unfaded from the back/forward cache.
(() => {
  const st = document.createElement('style');
  st.textContent = 'html.leaving body{opacity:0;transition:opacity .22s ease}html.tt *{transition:background-color .35s,color .35s,opacity .35s!important}@media (prefers-reduced-motion: reduce){html.leaving body{transition:none}}';
  document.head.appendChild(st);
  addEventListener('pageshow', () => document.documentElement.classList.remove('leaving'));
})();
