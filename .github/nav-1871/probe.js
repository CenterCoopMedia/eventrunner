// Temporary (#1871): inlined first in every page server.mjs serves. Logs
// time-stamped page events by beacon and drives the round from the server's
// state. Classic script, so its listeners run before the app's.
(() => {
  const query = new URLSearchParams(location.search);
  const r = query.get('r');
  const run = query.get('run') || (r ? r.split('.')[0] : '');
  const nav = performance.getEntriesByType('navigation')[0];
  // seq orders events of one page that share a millisecond.
  let seq = 0;
  const page = Math.random().toString(36).slice(2, 8);
  const send = (ev, extra = {}) => navigator.sendBeacon('/log', JSON.stringify({
    r, ev, t: Date.now(), seq: seq++, page, path: location.pathname, search: location.search, ...extra,
  }));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const state = async () => (await fetch(`/state?r=${encodeURIComponent(r)}`, { cache: 'no-store' })).json();

  addEventListener('beforeunload', () => send('beforeunload'));
  addEventListener('pagehide', (event) => send('pagehide', { persisted: event.persisted }));
  addEventListener('visibilitychange', () => send('visibilitychange', { state: document.visibilityState }));
  addEventListener('unhandledrejection', (event) => send('rejection', { reason: String(event.reason?.message || event.reason).slice(0, 300) }));
  addEventListener('error', (event) => send('error', { message: String(event.message).slice(0, 300) }));
  addEventListener('pointerdown', (event) => send('pointerdown', { target: event.target?.id || event.target?.tagName }), true);
  addEventListener('click', (event) => send('click', { target: event.target?.id || event.target?.tagName }), true);

  let settled = false;
  async function landing(persisted) {
    if (settled) return;
    settled = true;
    send('landing', { navType: nav?.type, persisted });
    await sleep(4000);
    await fetch(`/end?r=${encodeURIComponent(r)}`, { cache: 'no-store' });
    location.assign(`http://127.0.0.1:8701/go?run=${encodeURIComponent(run)}`);
  }
  addEventListener('pageshow', (event) => {
    send('pageshow', { persisted: event.persisted, navType: nav?.type });
    if (event.persisted && r) void landing(true);
  });

  async function act(mode) {
    if (mode === 'assign') { send('act'); location.assign(`/working?r=${encodeURIComponent(r)}`); return; }
    if (mode === 'back') { send('act'); history.back(); return; }
    const link = document.createElement('a');
    link.id = 'nav1871-link';
    link.href = `/working?r=${encodeURIComponent(r)}`;
    link.textContent = 'Go to the working page';
    link.style.cssText = 'position:fixed;left:0;right:0;top:20vh;height:60vh;display:flex;align-items:center;justify-content:center;background:#ffd;color:#000;font:24px sans-serif;z-index:99999';
    document.body.append(link);
    send('act');
    // The driver taps within a few seconds; without one, a scripted click.
    for (let i = 0; i < 80; i += 1) {
      await sleep(100);
      if (!(await state()).tapWanted) return;
    }
    send('scripted-click');
    await fetch(`/tapped?r=${encodeURIComponent(r)}&how=scripted`, { cache: 'no-store' });
    link.click();
  }

  async function main() {
    if (location.pathname === '/go') {
      const next = await (await fetch(`/next?run=${encodeURIComponent(run)}`, { cache: 'no-store' })).json();
      if (next.done) { send('done', { run }); document.body.textContent = `done ${run}`; return; }
      location.assign(next.url);
      return;
    }
    if (!r) return;
    const current = await state();
    send('load', { navType: nav?.type, acted: current.acted });
    if (current.acted) { await landing(false); return; }
    if (location.pathname === '/start') {
      try { sessionStorage.clear(); } catch { /* none */ }
      location.assign(`/import-in-effect?r=${encodeURIComponent(r)}`);
      return;
    }
    if (location.pathname !== '/import-in-effect') return;
    for (let i = 0; i < 80 && !(await state()).importHeld; i += 1) await sleep(100);
    send('import-held', { held: (await state()).importHeld });
    await sleep(300);
    await fetch(`/act?r=${encodeURIComponent(r)}`, { cache: 'no-store' });
    await act(current.mode);
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', () => void main());
  else void main();
})();
