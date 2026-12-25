// UpdateDetail — one published update at /updates/:id (issue #27 follow-up).
// This is the route updatesMeta's self-fetched SSR OG meta describes when a
// specific post id is requested — the OG card's link target has to actually
// resolve, not fall through to the ContentPage catch-all -> NotFound.
// Feature-gated by config/features.updates, same direct-navigation gate as
// SessionDetail.jsx. An id that does not resolve to a visible cmsUpdates doc
// 404s here (never a leaked draft), matching the SSR side's own
// visible === true requirement (functions/src/public/og.cjs).
//
// Editorial base restyle (design brief §2.1): the same back-link, header,
// and body treatment SessionDetail.jsx gives its own detail page.
import { useParams } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import ShareLink from '../components/ShareLink.jsx';
import { useContent } from '../contexts/ContentContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import UpdateContent, { UpdateImage } from '../components/UpdateContent.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { Dateline } from '../components/editorial/Byline.jsx';
import { publishDateLabel, toPublishDate } from '../lib/updateDates.js';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { primaryActionClass } from '../components/controlClasses.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { useRouteResult } from '../lib/routeResult.js';
import { useContentWait } from '../components/useContentWait.jsx';

function NotFoundState() {
  const { text } = usePublicLanguage();
  return (
    <EmptyState
      page
      title={text('This update is not available', 'Esta novedad no está disponible')}
      description={text('It may not be published yet, or the link may be out of date.', 'Puede que todavía no se haya publicado o que el enlace sea antiguo.')}
      action={
        <Link to="/updates" className={primaryActionClass}>
          {text('Back to updates', 'Volver a novedades')}
        </Link>
      }
    />
  );
}

export default function UpdateDetail() {
  const { language, text } = usePublicLanguage();
  const { id } = useParams();
  const { features, eventConfig } = useEventConfig();
  const { updates } = useContent();

  // Looked up ahead of the early returns so useDocumentTitle (a hook) runs
  // on every render. Gated on the feature too: with updates off this route
  // renders "not available", and the tab must not name a post over it.
  const update = updates.find((u) => u.id === id && u.visible !== false);
  useDocumentTitle(features.updates ? update?.title : null);

  useRouteResult(features.updates && Boolean(update));
  const waiting = useContentWait('cmsUpdates');

  if (!features.updates) {
    return (
      <EmptyState
        page
        title={text('This event doesn’t have public updates', 'Este evento no tiene novedades públicas')}
        description={text('Everything else about the event is on the home page.', 'Encontrarás todo lo demás del evento en la página de inicio.')}
        action={
          <Link to="/" className={primaryActionClass}>
            {text('Go to the home page', 'Ir a la página de inicio')}
          </Link>
        }
      />
    );
  }

  if (!update && waiting) return waiting;
  if (!update) return <NotFoundState />;

  // On the event's clock (design record §3.1), never the reader's.
  const dateLabel = publishDateLabel(update.publishAt, eventConfig?.timezone, language);
  const dateInstant = toPublishDate(update.publishAt);

  return (
    <article className="reading-page">
      <p className="mb-md">
        <Link to="/updates" className="font-data text-caption font-semibold text-text-secondary hover:text-text-primary hover:underline">
          {text('← Back to updates', '← Volver a novedades')}
        </Link>
      </p>
      <header className="reading-head">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{update.title}</h1>
        {/* The dateline device: the day the update was published, under
            the title and never above it. */}
        {dateLabel ? (
          <Dateline className="mt-2xs" dateTime={dateInstant.toISOString()} label={dateLabel} />
        ) : null}
        <ShareLink
          className="mt-sm"
          path={`/updates/${encodeURIComponent(update.id)}`}
          title={update.title}
          shareLabel={text('Share update', 'Compartir novedad')}
          copyLabel={text('Copy update link', 'Copiar enlace a la novedad')}
        />
      </header>
      {update.featuredImage ? <div className="mt-lg"><UpdateImage image={update.featuredImage} /></div> : null}
      {update.body ? (
        <p className="mt-lg whitespace-pre-wrap text-body text-text-secondary text-pretty">
          {update.body}
        </p>
      ) : null}
      <UpdateContent key={update.id} content={update.content} />
    </article>
  );
}
