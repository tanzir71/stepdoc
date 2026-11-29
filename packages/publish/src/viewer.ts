/** Embedded classic script: also works from an extracted file:// ZIP, without fetch. */
export const viewerScript = `(() => {
  const one = (s) => document.querySelector(s);
  const all = (s) => Array.from(document.querySelectorAll(s));
  const say = (text) => { const el = one('[data-sd="site-feedback"]'); if (el) el.textContent = text; };
  const views = ['guide', 'text', 'json', 'md', 'playwright'];
  function show(forced) {
    const raw = forced || new URLSearchParams(location.search).get('view') || 'guide';
    const view = views.includes(raw) ? raw : 'guide';
    document.body.dataset.view = view;
    all('[data-site-panel]').forEach(el => { el.hidden = !el.dataset.sitePanel.split(' ').includes(view); });
    all('[data-site-view]').forEach(el => {
      if (el.dataset.siteView === view) el.setAttribute('aria-current', 'page');
      else el.removeAttribute('aria-current');
    });
  }
  all('[data-site-view]').forEach(link => link.addEventListener('click', e => {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); history.pushState(null, '', link.href); show();
  }));
  addEventListener('popstate', () => show());
  show();
  all('[data-site-copy]').forEach(button => button.addEventListener('click', async () => {
    const source = document.getElementById(button.dataset.siteCopy);
    try { await navigator.clipboard.writeText(source.textContent); say('Copied.'); }
    catch { say('Clipboard unavailable. Select the text or use its download link.'); }
  }));
  one('[data-sd="site-print"]')?.addEventListener('click', () => { show('guide'); window.print(); show(); });
  const search = one('[data-sd="site-search"]');
  if (search) {
    search.value = new URLSearchParams(location.search).get('q') || '';
    function filter() {
      const query = search.value.trim().toLocaleLowerCase();
      let count = 0;
      all('[data-site-search]').forEach(row => {
        row.hidden = !row.dataset.siteSearch.includes(query);
        if (!row.hidden) count++;
      });
      all('[data-site-collection]').forEach(card => { card.hidden = !card.querySelector('[data-site-search]:not([hidden])'); });
      const empty = one('[data-sd="site-empty"]'); if (empty) empty.hidden = count !== 0;
      say(count + (count === 1 ? ' guide' : ' guides'));
    }
    filter();
    search.addEventListener('input', () => {
      const url = new URL(location.href);
      if (search.value) url.searchParams.set('q', search.value); else url.searchParams.delete('q');
      history.replaceState(null, '', url.href); filter();
    });
    addEventListener('popstate', () => { search.value = new URLSearchParams(location.search).get('q') || ''; filter(); });
    addEventListener('keydown', e => {
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) { e.preventDefault(); search.focus(); }
      if (e.key === 'Escape' && document.activeElement === search) { search.value = ''; search.dispatchEvent(new Event('input')); }
    });
  }
})();`
