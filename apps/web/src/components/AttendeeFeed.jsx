// The private attendee feed on the directory page (issue #788, the
// attendee half of #507; backend #506), with the root composer (#511).
//
// WHO SEES IT, AND WHOSE DATA. hooks/useSocialFeed.js decides when the
// feed may be asked for, and keys every piece of state to the reader and
// access session it was read for. This component renders only what matches
// the current key. The composer appears only for a reader who may post
// (an approved or speaker account, never a staff grant alone). It is a lazy
// chunk keyed to the reader, so it loads only for such a reader and an
// account switch drops its draft.
//
// AUTHORS AND REPORTS. Names come only from users_public, read from the
// server (useAuthorNames). Each post has a Report action with a
// confirmation step that sends only the post id (useSocialReports,
// components/SocialPostEntry.jsx).
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { own, useAuthorNames, useSocialAccess, useSocialReports } from '../hooks/useSocialFeed.js';
import { FEED_PAGE_SIZE, fetchOlderPage, subscribeRootFeed } from '../lib/socialFeedSource.js';
import { FEED_ACCESS_REFUSED } from '../lib/ticketAccess.js';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import EmptyState from './EmptyState.jsx';
import LoadingState from './LoadingState.jsx';
import SocialPostEntry from './SocialPostEntry.jsx';
import SectionHead from './editorial/SectionHead.jsx';
import { quietActionClass } from './controlClasses.js';

const PostComposer = lazy(() => import('./PostComposer.jsx'));

const NO_OLDER = Object.freeze({ through: null, more: false, loading: false, failed: false });
const NO_FEED = Object.freeze({ posts: null, last: null, size: 0, range: null, failed: false, denied: false });

/** Beside the lazy form inside its Suspense, so it mounts when the form does. */
function FormReady({ onReady }) {
  useLayoutEffect(() => { onReady(true); }, [onReady]);
  return null;
}

/**
 * @param {{ onFailedChange?: (failed: boolean) => void, onWaitingChange?: (waiting: boolean) => void,
 *           onOpenChange?: (open: boolean) => void }} props
 *   `onWaitingChange` says whether the feed still waits for the reader's
 *   access, its first posts or its form (#2385); `onOpenChange` whether this
 *   reader may read it.
 */
export default function AttendeeFeed({ onFailedChange, onWaitingChange, onOpenChange }) {
  const { text } = usePublicLanguage();
  const { access, resolving, compose, feedKey, user, activeKey } = useSocialAccess();
  const [formReady, setFormReady] = useState(false);

  // How far back the feed is loaded: `through` is the oldest loaded document
  // (null = the newest page only), `more` whether the last older fetch was
  // a full page, `loading` and `failed` the state of "Show older posts".
  const [older, setOlder] = useState({ key: null, value: NO_OLDER });
  const [snapshot, setSnapshot] = useState({ key: null, value: NO_FEED });
  const [feedRead, setFeedRead] = useState(0);
  const loaded = own(older, feedKey, NO_OLDER);
  const through = loaded.through;
  const feed = own(snapshot, feedKey, NO_FEED);
  // The page's route result counts the feed: a failed feed is not a finished
  // load. A layout effect, so the page updates its result before the route
  // settles in a microtask.
  const feedFailed = access !== 'closed' && access !== 'checking' && access !== 'denied' && feed.failed;
  useLayoutEffect(() => {
    if (!feedFailed || !onFailedChange) return undefined;
    onFailedChange(true);
    return () => onFailedChange(false);
  }, [onFailedChange, feedFailed]);

  const waiting = access === 'closed' ? resolving
    : access === 'checking' || (access === 'open' && !feed.failed && (feed.posts === null || (compose && !formReady)));
  useLayoutEffect(() => {
    onWaitingChange?.(waiting);
  }, [onWaitingChange, waiting]);
  const open = access === 'open';
  useLayoutEffect(() => {
    onOpenChange?.(open);
  }, [onOpenChange, open]);

  useEffect(() => {
    if (feedKey === null) return undefined;
    let current = true;
    const unsubscribe = subscribeRootFeed(
      { through },
      (posts, page) => {
        if (current) {
          setSnapshot({ key: feedKey, value: { posts, last: page.last, size: page.size, range: through, failed: false, denied: false } });
        }
      },
      (error) => {
        if (!current) return;
        setSnapshot((prev) => ({
          key: feedKey,
          value: { ...NO_FEED, failed: true, denied: error?.code === 'permission-denied' || own(prev, feedKey, NO_FEED).denied },
        }));
      },
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, [feedKey, through, feedRead]);

  // The composer's draft for this reader and access session (#1006): kept in
  // memory across a read refusal, never across a key change or navigation.
  const kept = useRef({ key: null, value: null });
  if (kept.current.key !== feedKey) kept.current = { key: feedKey, value: { text: '', keys: null } };

  const posts = feed.posts;
  const authorMap = useAuthorNames(feedKey, activeKey, posts);
  const reports = useSocialReports(feedKey, activeKey, user);

  // One bounded fetch past the oldest loaded post; the listener then
  // re-attaches through the new oldest post, so every loaded post stays live.
  async function loadOlder() {
    const key = feedKey;
    // An empty loaded range (every post in it removed) pages on from the
    // retained cursor.
    // The listener's own oldest document only once it reports the current
    // range: right after a fetch the old range's snapshot is still shown,
    // and paging from it would fetch the same page again.
    const after = (feed.range === through ? feed.last : null) ?? through;
    if (key === null || !after || loaded.loading) return;
    const base = { ...loaded, loading: false, failed: false };
    setOlder({ key, value: { ...base, loading: true } });
    const result = await fetchOlderPage(after);
    if (activeKey.current !== key) return;
    if (!result.ok) {
      setOlder({ key, value: { ...base, failed: true } });
    } else if (!result.last) {
      setOlder({ key, value: { ...base, through: through ?? after, more: false } });
    } else {
      setOlder({ key, value: { through: result.last, more: result.size >= FEED_PAGE_SIZE, loading: false, failed: false } });
    }
  }

  if (access === 'closed') return null;

  let body;
  if (access === 'checking') {
    body = <LoadingState pageLoad shape="rows" label={text('Loading the attendee feed…', 'Cargando el muro…')} />;
  } else if (access === 'denied') {
    body = (
      <p className="text-body text-text-secondary">
        {text('The attendee feed is open to approved attendees and speakers. It opens for you once your registration is approved.',
          'El muro está abierto a asistentes con inscripción aprobada y a ponentes. Se abrirá para ti cuando se apruebe tu inscripción.')}
      </p>
    );
  } else if (feed.denied) {
    // The account qualifies, so the rules refused the ticket grant (#1006).
    // The listener keeps retrying and reopens the feed when the grant allows it.
    body = <p className="text-body text-text-secondary">{text(...FEED_ACCESS_REFUSED)}</p>;
  } else if (feed.failed) {
    body = (
      <EmptyState
        title={text('The feed is unavailable right now', 'El muro no está disponible en este momento')}
        description={text('This is usually temporary. The page keeps trying in the background.', 'Suele ser temporal. La página sigue intentándolo.')}
      />
    );
  } else if (posts === null) {
    body = <LoadingState pageLoad key={feedKey} shape="rows" label={text('Loading the attendee feed…', 'Cargando el muro…')} recover onRetry={() => setFeedRead((value) => value + 1)} />;
  } else if (posts.length === 0 && !(through !== null && loaded.more)) {
    body = <EmptyState title={text('No posts yet', 'Aún no hay publicaciones')} description={text('Posts from attendees appear here.', 'Las publicaciones de los asistentes aparecerán aquí.')} />;
  } else {
    const more = through === null ? feed.size >= FEED_PAGE_SIZE : loaded.more;
    body = (
      <>
        <ul>
          {posts.map((post) => (
            <SocialPostEntry
              key={post.id}
              post={post}
              author={post.authorUid ? authorMap[post.authorUid] : null}
              report={reports.reports[post.id]}
              threadHref={`/attendees/posts/${encodeURIComponent(post.id)}`}
              onReport={() => reports.ask(post.id)}
              onConfirm={() => reports.send(post.id)}
              onCancel={() => reports.cancel(post.id)}
            />
          ))}
        </ul>
        {loaded.failed ? (
          <p role="alert" className="mt-sm text-caption text-danger">
            {text('Older posts could not be loaded. Try again.', 'No se pudieron cargar las publicaciones anteriores. Inténtalo de nuevo.')}
          </p>
        ) : null}
        {more ? (
          <button
            type="button"
            className={`${quietActionClass} mt-sm`}
            disabled={loaded.loading}
            aria-busy={loaded.loading || undefined}
            onClick={loadOlder}
          >
            {loaded.loading ? text('Loading older posts…', 'Cargando publicaciones anteriores…') : text('Show older posts', 'Ver publicaciones anteriores')}
          </button>
        ) : null}
      </>
    );
  }

  return (
    <section aria-labelledby="attendee-feed-title" className="mt-lg">
      <SectionHead id="attendee-feed-title" title={text('Attendee feed', 'Muro de asistentes')} level={2} rule="hairline" />
      {compose && !feed.denied && feedKey !== null ? (
        <div className="mt-sm">
          <Suspense fallback={<LoadingState label={text('Loading the post form…', 'Cargando el formulario…')} />}>
            <PostComposer key={feedKey} user={user} kept={kept.current.value} />
            <FormReady onReady={setFormReady} />
          </Suspense>
        </div>
      ) : null}
      <div className="mt-sm">{body}</div>
    </section>
  );
}
