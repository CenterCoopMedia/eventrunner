import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { quietActionClass } from './controlClasses.js';
import './savedNotice.css';
import { publicSubscriptionsForRoute } from '../lib/publicSubscriptions.js';
import { stopKeptSchedule } from '../lib/keptSchedule.js';
import { confirmations, readSavedPublicBuild } from '../lib/savedPublicBuild.js';
import { hasStalePublicReads } from '../lib/stalePublicReads.js';

const TYPES = {
  document: 'public-offline-document',
  check: 'public-offline-check',
  update: 'public-offline-use-update',
};

// With a signal, each page opens from the saved copy and then hears from the
// server. The data counts as old only when that takes longer than this.
const STALE_WAIT_MS = 15_000;

function displayTime(value, language) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toLocaleString(language, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : null;
}

async function fetchPolicy(base) {
  const response = await fetch(new URL('offline-policy.json', base), {
    credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Offline policy is unavailable');
  }
  return response.json();
}

function start(service, base) {
  return service.register(new URL('sw.js', base), { scope: base, updateViaCache: 'none' });
}

export default function SavedPublicNotice() {
  const { pathname, search } = useLocation();
  const saved = readSavedPublicBuild();
  const savedId = saved?.id;
  const [waiting, setWaiting] = useState(null);
  const [failed, setFailed] = useState(false);
  const [, setTick] = useState(0);
  const staleSince = useRef(null);
  const reloadTimer = useRef(null);
  const saveData = navigator.connection?.saveData === true;
  const service = navigator.serviceWorker;
  const base = new URL(import.meta.env.BASE_URL, location.origin).href;
  const route = pathname.replace(/\/$/, '') || '/';

  useEffect(() => {
    let live = true;
    let observed;
    let installing;
    const refresh = () => {
      if (live) setWaiting(observed?.active ? observed.waiting : null);
    };
    const track = () => {
      installing?.removeEventListener('statechange', refresh);
      installing = observed?.installing;
      installing?.addEventListener('statechange', refresh);
      refresh();
    };
    const watch = (next) => {
      if (!live || !next || next.scope !== base || observed === next) return;
      observed?.removeEventListener('updatefound', track);
      observed = next;
      observed.addEventListener('updatefound', track);
      track();
    };
    const scriptUrl = new URL('sw.js', base).href;
    const describe = () => {
      if (service.controller?.scriptURL === scriptUrl) {
        service.controller.postMessage({ type: TYPES.document, id: savedId ?? null });
      }
    };
    const check = () => observed?.active?.postMessage({ type: TYPES.check });
    // Without a saved copy no page opens with no signal, so no list stays.
    if (saveData) stopKeptSchedule();
    const readPolicy = async () => {
      const policy = await fetchPolicy(base);
      if (policy.enabled !== true) stopKeptSchedule();
      return policy;
    };
    const online = () => {
      check();
      // A page opened with no signal has not read the policy yet.
      readPolicy().catch(() => {});
    };
    service.addEventListener('controllerchange', describe);
    globalThis.addEventListener('online', online);
    describe();
    service.getRegistration(base).then(async (existing) => {
      watch(existing);
      const policy = await readPolicy();
      if (!live) return;
      const publicPage = policy.routes?.includes(route) && !new URLSearchParams(search).has('preview');
      if (policy.enabled === true && publicPage && !observed && !saveData) watch(await start(service, base));
      check();
    }).catch(() => {
      // With no answer the saved copy stays as it is.
    });
    return () => {
      live = false;
      installing?.removeEventListener('statechange', refresh);
      observed?.removeEventListener('updatefound', track);
      service.removeEventListener('controllerchange', describe);
      globalThis.removeEventListener('online', online);
    };
  }, [base, route, saveData, savedId, search, service]);

  useEffect(() => {
    if (!savedId) return undefined;
    const refresh = () => setTick((tick) => tick + 1);
    const timer = setInterval(refresh, 1000);
    globalThis.addEventListener('offline', refresh);
    globalThis.addEventListener('online', refresh);
    return () => {
      clearInterval(timer);
      globalThis.removeEventListener('offline', refresh);
      globalThis.removeEventListener('online', refresh);
    };
  }, [savedId]);

  useEffect(() => () => reloadTimer.current?.(), []);

  function useUpdate() {
    reloadTimer.current?.();
    setFailed(false);
    const oldController = service.controller;
    const channel = new MessageChannel();
    let keepRoute;
    const cleanup = () => {
      clearTimeout(timeout);
      service.removeEventListener('controllerchange', reload);
      channel.port1.close();
    };
    const reload = () => {
      if (service.controller === oldController || typeof keepRoute !== 'boolean') return;
      cleanup();
      if (keepRoute) location.reload();
      else location.assign(base);
    };
    channel.port1.onmessage = ({ data }) => {
      keepRoute = data?.keepRoute;
      reload();
    };
    const timeout = setTimeout(() => {
      cleanup();
      setFailed(true);
    }, 10_000);
    reloadTimer.current = cleanup;
    service.addEventListener('controllerchange', reload);
    waiting.postMessage({ type: TYPES.update }, [channel.port2]);
  }

  if (!saved) return null;
  const offline = navigator.onLine === false;
  const datasets = [
    'config/event', 'config/features', 'config/theme',
    ...publicSubscriptionsForRoute(pathname, search).filter((name) => name !== 'badges'),
    // A home page with figures also shows these two (HomeFigures.jsx). It
    // follows them only while the schedule is on, so only one that answered
    // once can be old.
    ...(document.querySelector('[data-home-look]') ? ['cmsSchedule', 'speakers_public'].filter((name) => confirmations.has(name)) : []),
  ];
  if (!hasStalePublicReads(datasets)) staleSince.current = null;
  else staleSince.current ??= Date.now();
  const old = offline || (staleSince.current !== null && Date.now() - staleSince.current >= STALE_WAIT_MS);
  if (!old && !waiting) return null;
  // A new version comes first: it is on the device, so it opens with no signal
  // too, and it then says how old its own data is.

  // This sits outside the public language provider, which puts the language of
  // the page on the document.
  const language = document.documentElement.lang === 'es' ? 'es' : 'en';
  const text = (en, es) => (language === 'es' ? es : en);
  const time = displayTime(saved.generatedAt, language) ?? displayTime(saved.savedAt, language);
  return (
    <div className="notice-bar saved-notice no-print" role="status" lang={language}>
      <div className="stage flex items-center justify-between gap-sm text-caption">
        {waiting ? <>
          <p>{failed
            ? text('The new version did not open. Try again.', 'La versión nueva no se abrió. Inténtelo de nuevo.')
            : text('There is a new version of this page.', 'Hay una versión nueva de esta página.')}</p>
          <button type="button" className={`${quietActionClass} shrink-0`} onClick={useUpdate}>{text('Reload', 'Recargar')}</button>
        </> : (
          <p>{text(`Saved copy from ${time}. Check times and places with event staff.`,
            `Copia guardada del ${time}. Confirme horas y lugares con el personal.`)}</p>
        )}
      </div>
    </div>
  );
}
