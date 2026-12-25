// One thread of the private attendee feed: /attendees/posts/:postId
// (issue #511; backend #510). The root post, its replies oldest first, a
// Report action on every active entry, and the reply composer.
//
// GATE. The page asks for nothing until hooks/useSocialFeed.js opens the
// feed for the current reader, exactly as the feed on /attendees does. A
// deep link is not a way around it: startup shows a neutral loading state,
// and a confirmed-off feature or signed-out reader gets the ordinary
// "not found" page. Neither state reads or names the post.
//
// WHOSE DATA. Root, replies, how far they are loaded, author names and
// reports are stored with the reader's key, so an account switch, a
// sign-out, a revoked grant, or a flag turned off hides them in the same
// render, and a late callback for an old key is dropped.
//
// FAILURES. A listener error that is not a refusal keeps the last thread
// on screen with a notice while the listener retries, so the reply form and
// its draft stay mounted. A refusal (permission-denied) clears the thread.
//
// REMOVAL. A removed or missing root shows "Original post removed". Its
// replies stay readable and reportable, and the reply composer is gone. A
// removed reply is a placeholder with no text and no author.
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { resolveSiteStyle } from 'shared/themeAppearance';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import SocialPostEntry, { RemovedEntry } from '../components/SocialPostEntry.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import { primaryActionClass, quietActionClass, textControlStateClass } from '../components/controlClasses.js';
import { own, useAuthorNames, useSocialAccess, useSocialReports } from '../hooks/useSocialFeed.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { THREAD_PAGE_SIZE, isPostId, subscribeReplies, subscribeThreadRoot } from '../lib/socialThreadSource.js';
import NotFound from './NotFound.jsx';
import { FEED_ACCESS_REFUSED } from '../lib/ticketAccess.js';
import { useRouteResult } from '../lib/routeResult.js';

const PostComposer = lazy(() => import('../components/PostComposer.jsx'));

// `root`: undefined while loading, null when missing or removed.
const NO_ROOT = Object.freeze({ root: undefined, failed: false, denied: false });
// `pages`: the page count the shown entries were read for.
const NO_REPLIES = Object.freeze({ entries: null, size: 0, pages: 0, failed: false, denied: false });

/**
 * The state after a listener error. A refusal clears what was shown and
 * stays a refusal until a server-confirmed snapshot replaces it; any other
 * error keeps the previous value for `key` with the failure marked.
 */
function failedState(prev, key, empty, error) {
  if (error?.code === 'permission-denied') return { key, value: { ...empty, failed: true, denied: true } };
  const base = prev.key === key ? prev.value : empty;
  return { key, value: { ...base, failed: true } };
}

const backLinkClass =
  `${textControlStateClass} touch-target inline-flex items-center font-data text-caption font-medium text-text-primary underline underline-offset-4`;

/** The feed's address. Where people come first, it is the feed's heading: on a phone the names stand above it. */
function useFeedAddress() {
  const { theme } = useEventConfig();
  return resolveSiteStyle(theme).attendeesPage === 'people-first' ? '/attendees#attendee-feed-title' : '/attendees';
}

function BackToFeed() {
  const { text } = usePublicLanguage();
  return (
    <Link to={useFeedAddress()} className={backLinkClass}>
      {text('Back to the attendee feed', 'Volver al muro de asistentes')}
    </Link>
  );
}

export default function AttendeeThread() {
  const { text } = usePublicLanguage();
  const feedAddress = useFeedAddress();
  const { postId: rawId } = useParams();
  const postId = isPostId(rawId) ? rawId : null;
  const { access, resolving, compose, feedKey: readerKey, user } = useSocialAccess();
  // The thread is part of the key: a different post is a different thread.
  const feedKey = readerKey !== null && postId !== null ? `${readerKey}\u0000${postId}` : null;
  const activeKey = useRef(feedKey);
  useEffect(() => {
    activeKey.current = feedKey;
  }, [feedKey]);

  const [rootState, setRootState] = useState({ key: null, value: NO_ROOT });
  const [replyState, setReplyState] = useState({ key: null, value: NO_REPLIES });
  const [pageState, setPageState] = useState({ key: null, value: 1 });
  const [threadRead, setThreadRead] = useState(0);
  const root = own(rootState, feedKey, NO_ROOT);
  const thread = own(replyState, feedKey, NO_REPLIES);
  const pages = own(pageState, feedKey, 1);

  useDocumentTitle(access === 'closed' ? null : text('Attendee feed', 'Muro de asistentes'));

  useEffect(() => {
    if (feedKey === null) return undefined;
    let current = true;
    const unsubscribe = subscribeThreadRoot(
      postId,
      (entry) => {
        if (current) setRootState({ key: feedKey, value: { root: entry, failed: false, denied: false } });
      },
      (error) => {
        if (current) setRootState((prev) => failedState(prev, feedKey, NO_ROOT, error));
      },
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, [feedKey, postId, threadRead]);

  useEffect(() => {
    if (feedKey === null) return undefined;
    let current = true;
    const unsubscribe = subscribeReplies(
      { rootId: postId, pages },
      (entries, size) => {
        if (current) setReplyState({ key: feedKey, value: { entries, size, pages, failed: false, denied: false } });
      },
      (error) => {
        if (current) setReplyState((prev) => failedState(prev, feedKey, NO_REPLIES, error));
      },
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, [feedKey, postId, pages, threadRead]);

  // The reply draft for this reader, access session and thread (#1006): kept
  // in memory across a read refusal, never across a key change or navigation.
  const kept = useRef({ key: null, value: null });
  if (kept.current.key !== feedKey) kept.current = { key: feedKey, value: { text: '', keys: null } };

  const entries = thread.entries;
  const visible = root.root ? [root.root, ...(entries ?? [])] : entries;
  const authorMap = useAuthorNames(feedKey, activeKey, visible);
  const reports = useSocialReports(feedKey, activeKey, user);

  useRouteResult(!['closed', 'checking', 'denied'].includes(access) && !root.denied && !thread.denied && postId !== null
    && root.root !== undefined && entries !== null);

  if (access === 'closed') {
    if (resolving) return <PageWait label={text('Loading the page…', 'Cargando la página…')} />;
    return <NotFound />;
  }

  let content;
  if (access === 'checking') {
    content = <LoadingState pageLoad shape="rows" label={text('Loading the thread…', 'Cargando la conversación…')} />;
  } else if (access === 'denied') {
    content = (
      <p className="text-body text-text-secondary">
        {text('The attendee feed is open to approved attendees and speakers. It opens for you once your registration is approved.',
          'El muro está abierto a asistentes con inscripción aprobada y a ponentes. Se abrirá para ti cuando se apruebe tu inscripción.')}
      </p>
    );
  } else if (root.denied || thread.denied) {
    // The account qualifies, so the rules refused the ticket grant (#1006).
    content = <p className="text-body text-text-secondary">{text(...FEED_ACCESS_REFUSED)}</p>;
  } else if (postId === null) {
    content = (
      <EmptyState
        title={text('This post link is not valid', 'El enlace a esta publicación no es válido')}
        description={text('Go back to the attendee feed to find the post.', 'Vuelve al muro de asistentes para encontrarla.')}
        action={<Link to={feedAddress} className={primaryActionClass}>{text('Go to the attendee feed', 'Ir al muro de asistentes')}</Link>}
      />
    );
  } else if ((root.root === undefined && root.failed) || (entries === null && thread.failed)) {
    content = (
      <EmptyState
        title={text('The thread is unavailable right now', 'La conversación no está disponible en este momento')}
        description={text('This is usually temporary. The page keeps trying in the background.', 'Suele ser temporal. La página sigue intentándolo.')}
      />
    );
  } else if (root.root === undefined || entries === null) {
    content = <LoadingState pageLoad key={feedKey} shape="rows" label={text('Loading the thread…', 'Cargando la conversación…')} recover onRetry={() => setThreadRead((value) => value + 1)} />;
  } else {
    const rootActive = root.root !== null;
    // Full for the pages it was read for: there may be more.
    const more = thread.size >= thread.pages * THREAD_PAGE_SIZE;
    const loading = thread.pages !== pages;
    const entryProps = (entry) => ({
      post: entry,
      author: entry.authorUid ? authorMap[entry.authorUid] : null,
      report: reports.reports[entry.id],
      onReport: () => reports.ask(entry.id),
      onConfirm: () => reports.send(entry.id),
      onCancel: () => reports.cancel(entry.id),
    });
    content = (
      <>
        {root.failed || thread.failed ? (
          <p role="status" className="mb-sm text-caption text-text-secondary">
            {text('The thread stopped updating. The page keeps trying in the background.', 'La conversación dejó de actualizarse. La página sigue intentándolo.')}
          </p>
        ) : null}
        <ul aria-label={text('Original post', 'Publicación original')}>
          {root.root ? (
            <SocialPostEntry {...entryProps(root.root)} />
          ) : (
            <RemovedEntry>{root.failed ? text('Original post unavailable', 'La publicación original no está disponible') : text('Original post removed', 'Se eliminó la publicación original')}</RemovedEntry>
          )}
        </ul>
        <section aria-labelledby="thread-replies-title" className="mt-lg">
          <SectionHead id="thread-replies-title" title={text('Replies', 'Respuestas')} level={2} rule="hairline" />
          {entries.length === 0 ? (
            <p className="mt-sm text-body text-text-secondary">
              {rootActive ? text('No replies yet.', 'Aún no hay respuestas.') : text('There are no replies.', 'No hay respuestas.')}
            </p>
          ) : (
            <ul className="mt-sm">
              {entries.map((entry) =>
                entry.removed ? (
                  <RemovedEntry key={entry.id}>{text('Reply removed', 'Se eliminó la respuesta')}</RemovedEntry>
                ) : (
                  <SocialPostEntry key={entry.id} {...entryProps(entry)} />
                ),
              )}
            </ul>
          )}
          {more || loading ? (
            <button
              type="button"
              className={`${quietActionClass} mt-sm`}
              disabled={loading}
              aria-busy={loading || undefined}
              onClick={() => setPageState({ key: feedKey, value: pages + 1 })}
            >
              {loading ? text('Loading more replies…', 'Cargando más respuestas…') : text('Show more replies', 'Ver más respuestas')}
            </button>
          ) : null}
          <div className="mt-md">
            {!rootActive ? (
              <p className="text-body text-text-secondary">
                {root.failed ? text('Replies are closed right now.', 'Las respuestas están cerradas en este momento.')
                  : text('Replies are closed because the original post was removed.', 'Las respuestas están cerradas porque se eliminó la publicación original.')}
              </p>
            ) : compose ? (
              <Suspense fallback={<LoadingState pageLoad label={text('Loading the reply form…', 'Cargando el formulario…')} />}>
                <PostComposer
                  key={feedKey}
                  user={user}
                  parentPostId={postId}
                  kept={kept.current.value}
                  onUnavailable={() => setRootState((prev) => ({ key: feedKey, value: { ...own(prev, feedKey, NO_ROOT), root: null, failed: true } }))}
                />
              </Suspense>
            ) : (
              <p className="text-body text-text-secondary">
                {text('Replies are open to approved attendees and speakers.', 'Pueden responder los asistentes con inscripción aprobada y los ponentes.')}
              </p>
            )}
          </div>
        </section>
      </>
    );
  }

  return (
    <div className="grid gap-xl lg:grid-cols-[2fr_1fr]">
      <article>
        <BackToFeed />
        <h1 className="mt-sm font-heading text-h1 font-semibold text-text-primary">{text('Thread', 'Conversación')}</h1>
        <div className="mt-md">{content}</div>
      </article>
    </div>
  );
}
