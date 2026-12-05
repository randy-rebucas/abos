/**
 * Registers the POS service worker (public/sw.js) so the sell page opens without a connection, and
 * hands it the scripts and styles this page loaded (they were fetched before it took control).
 * Production builds only: the development server's files change on every edit.
 */
export function registerSellWorker(): void {
  if (process.env.NODE_ENV !== 'production') return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => {
      const assets = new Set<string>();
      for (const e of performance.getEntriesByType('resource')) {
        if (e.name.includes('/_next/static/')) assets.add(e.name);
      }
      document.querySelectorAll<HTMLScriptElement>('script[src]').forEach((s) => {
        if (s.src.includes('/_next/static/')) assets.add(s.src);
      });
      document.querySelectorAll<HTMLLinkElement>('link[href]').forEach((l) => {
        if (l.href.includes('/_next/static/')) assets.add(l.href);
      });
      reg.active?.postMessage({ type: 'cache-sell-page', assets: [...assets] });
    })
    .catch(() => {
      // Without the worker the page still works online; it just cannot open offline.
    });
}
