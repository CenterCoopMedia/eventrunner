// The live updates on the home page (#2643): the first update, and a button
// that opens the rest. Everything under it is on the page before the first
// answer. The server says in the page's head whether there are updates
// (functions/src/public/oldCopy.cjs). If there are, the part has its place from
// the start, and each state has the same height: the wait, no updates, no
// connection, and an update of any length. Only the reader's own press on the
// button changes it. If there are none, the part is drawn when one arrives.
import { lazy, Suspense, useCallback, useState } from 'react';
import SectionHead from './editorial/SectionHead.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';

const LiveUpdatesFeed = lazy(() => import('./LiveUpdatesFeed.jsx'));
const LatestUpdate = lazy(() => import('./LiveUpdatesFeed.jsx').then((feed) => ({ default: feed.LatestUpdate })));

const servedMark = () => Boolean(globalThis.document?.querySelector('meta[name="eventrunner-live-updates"]'));

/**
 * A sentence in the room of an update: its two lines, then its line of tags.
 * A longer sentence runs on into the empty room under it.
 */
function Sentence({ children }) {
  return (
    <div className="mt-sm py-sm">
      <p className="h-[2lh] text-body text-text-secondary">{children}</p>
      <div className="mt-2xs h-7" />
    </div>
  );
}

/** @param {{ updates: Array<object>, loading: boolean, failed: boolean }} props */
export default function BriefLiveUpdates({ updates, loading, failed }) {
  const { text } = usePublicLanguage();
  const [held, setHeld] = useState(servedMark);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  // The button that had the focus is gone, so the list it opened takes it.
  const focusList = useCallback((list) => list?.focus({ preventScroll: true }), []);
  const count = updates.length;
  // Once drawn, the part keeps its place, also through a sign-in or a sign-out.
  if (count > 0 && !held) setHeld(true);
  if (count === 0 && !held) return null;
  const wait = <Sentence>{text('Loading the updates…', 'Cargando las novedades…')}</Sentence>;

  if (open && count > 0) return <Suspense fallback={null}><LiveUpdatesFeed updates={updates} listRef={focusList} /></Suspense>;

  let body;
  if (loading) body = wait;
  else if (count > 0) body = <Suspense fallback={wait}><LatestUpdate updates={updates} onCut={setCut} /></Suspense>;
  else if (failed) {
    body = <Sentence>{text('The updates could not be loaded. They show here when the connection is back.', 'No se pudieron cargar las novedades. Aparecen aquí cuando vuelva la conexión.')}</Sentence>;
  } else body = <Sentence>{text('No updates yet.', 'Aún no hay novedades.')}</Sentence>;

  return (
    <section aria-labelledby="live-updates-title">
      <SectionHead level={2} id="live-updates-title" title={text('Live updates', 'Novedades en vivo')} />
      {body}
      <button
        type="button"
        className={`touch-target font-data text-caption text-text-primary underline${count > 1 || (count === 1 && cut) ? '' : ' invisible'}`}
        onClick={() => setOpen(true)}
      >
        {count > 1
          ? text(`Show all ${count} updates`, `Mostrar las ${count} novedades`)
          : text('Show the full update', 'Mostrar la novedad completa')}
      </button>
    </section>
  );
}
