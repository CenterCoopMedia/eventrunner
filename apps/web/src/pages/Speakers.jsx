// Speakers page — the public directory, rendered from the `speakers_public`
// projection (ADR 0001, decision 8). Every field here is one the projection carries;
// the canonical `speakers/{id}` record (email, uid, inviteToken, pipeline
// status) is server-only and never reaches this bundle, and a speaker who
// is not `approved` has no projection at all — which is why there is no
// visibility filter to apply.
// Each card links to /speakers/:slug (SpeakerDetail.jsx, issue #22) — the
// slug is stored on the projection itself (buildPublicSpeaker always
// derives one), so no extra lookup is needed to build the link.
// Feature-gated by config/features.speakers — the nav link already hides
// when the feature is off, but the route itself must gate too, since direct
// navigation bypasses the nav (matches the Schedule.jsx pattern).
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { speakersTitle } from '../lib/pageTitles.js';
import { usePublicContent as useContent } from '../contexts/PublicLanguageProvider.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import EmptyState from '../components/EmptyState.jsx';
import SystemPage from '../components/SystemPage.jsx';
import SpecimenLabel from '../components/editorial/SpecimenLabel.jsx';
import AssetImage from '../components/media/AssetImage.jsx';
import { PersonArt, initialsOf, useAvatarStyle } from '../components/editorial/Avatar.jsx';

// The portrait's slot width, for the display sizes (issue #333). From `sm`
// the shelf runs two, three and four across, and the reading list sets the
// portrait in a 14rem column. On a phone both draw it 6rem wide.
// From 80rem the stage is at its 72rem cap, so four plates are about 16rem
// each, not a quarter of the viewport (#1938: 258px drawn at 1440).
const SHELF_PORTRAIT_SIZES = '(min-width: 80rem) 17rem, (min-width: 64rem) 33vw, (min-width: 40rem) 50vw, 6rem';
const LIST_PORTRAIT_SIZES = '(min-width: 40rem) 14rem, 6rem';
// A card's round photo (siteLook.css), at every width.
const CARD_PORTRAIT_SIZES = '6rem';
import { primaryActionClass } from '../components/controlClasses.js';
import { useRouteResult } from '../lib/routeResult.js';
import { useContentPending } from '../components/useContentWait.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { shelfClass } from '../components/PageShape.jsx';
import { usePageLook } from '../components/homeLook.js';

export default function Speakers() {
  const { text } = usePublicLanguage();
  const { features } = useEventConfig();
  // A drawn face stands in for a missing headshot when the site picks one (#1830).
  const drawsFaces = useAvatarStyle() !== 'none';
  const { speakers, getPage } = useContent();
  const page = getPage?.('speakers');
  const look = usePageLook();

  useRouteResult(features.speakers);
  const { pending: waiting, onRetry } = useContentPending('speakers_public');
  // The first photo on the shelf is usually the page's largest paint (#1938).
  const firstPhotoId = speakers.find((speaker) => typeof speaker.headshotPath === 'string' && speaker.headshotPath.length > 0)?.id;
  // Once one speaker has a photo, every plate draws the frame, so the rows
  // stay even (#1737). With no photos at all, the shelf is names and credits.
  const framesAll = drawsFaces || firstPhotoId !== undefined;

  if (!features.speakers) {
    return (
      <EmptyState
        page
        title={text('This event doesn’t have a public speaker directory', 'Este evento no tiene un directorio público de ponentes')}
        description={text('Everything else about the event is on the home page.', 'Encontrarás todo lo demás del evento en la página de inicio.')}
        action={
          <Link to="/" className={primaryActionClass}>
            {text('Go to the home page', 'Ir a la página de inicio')}
          </Link>
        }
      />
    );
  }

  return (
    <SystemPage pageId="speakers" data-page-look={look}>
      {({ arrangement }) => (
        <>
          <h1 lang={page?.publicLanguage} className="font-heading text-h1 font-semibold text-text-primary">
            {speakersTitle(page, text)}
          </h1>
          {speakers.length === 0 && waiting ? (
            <div className="mt-lg">
              <LoadingState pageLoad label={text('Loading speakers…', 'Cargando…')} recover onRetry={onRetry} />
            </div>
          ) : speakers.length === 0 ? (
            <div className={look === 'centered' ? 'mt-lg text-center text-balance [--motif-side:center]' : 'mt-lg'}>
              <EmptyState
                title={text('Speakers have not been announced yet', 'Todavía no se anunciaron ponentes')}
                description={text('Speaker profiles appear here once they are published.', 'Los perfiles aparecerán aquí cuando se publiquen.')}
              />
            </div>
          ) : (
            // A SHELF OF PORTRAITS (design brief §5.1; this review).
            //
            // The headshot used to be a 40px thumbnail beside the name,
            // which is not a picture of anyone — at that size a face is a
            // bullet. This page's job is recognition: a reader is looking
            // for someone they half remember, or working out who is worth
            // an hour of their day. So a real headshot leads, at a size a
            // face survives, in a frame on the alternate ground. A speaker
            // with no headshot has their initials in the same frame, or a
            // drawn face when the site picks one. On a shelf with no
            // headshots at all, no frame is drawn.
            //
            // Still not a card. The frame holds the picture and nothing
            // else: no border boxes the entry, the name and the credit sit
            // on the open page under a hairline, and the ink and radius are
            // the house's.
            //
            // `arrangement` (brief §6.1) chooses the shelf's shape and
            // never what it is: `grid` runs the plates in columns, which is
            // what a shelf normally looks like, and `list` gives each
            // portrait its own row with the bio running beside it — the
            // reading a long-form speaker page wants. On a phone both set
            // the portrait small beside the name and the credit, with the
            // bio below, so a long list stays short (#1737).
            //
            // THE SHELF AND THE LIST ARE SET ON THE STAGE (2026-09-10
            // vocabulary expansion; issue #1469). Three plates across at
            // `lg` and four at `xl` leave a face about 200px wide at the
            // narrower of the two, which is a size a face survives.
            <ul
              className={shelfClass(framesAll, arrangement)}
            >
              {speakers.map((speaker, index) => {
                // jobTitle and organization are separate canonical fields, not
                // the one free-text "Role, Organization" string the old
                // name-joined store carried. Either may be blank.
                const affiliation = [speaker.jobTitle, speaker.organization]
                  .filter(Boolean)
                  .join(', ');
                const href = `/speakers/${typeof speaker.slug === 'string' && speaker.slug ? speaker.slug : speaker.id}`;
                const hasHeadshot = typeof speaker.headshotPath === 'string' && speaker.headshotPath.length > 0;
                return (
                  <li
                    key={speaker.id}
                    className={look ? 'portrait-shelf__plate site-card' : 'portrait-shelf__plate'}
                  >
                    {/* The portrait is decorative here: the name is right
                        under it and links to the same place, so alt text
                        would be the name said twice to a screen reader. */}
                    {hasHeadshot ? (
                      <div className="portrait-shelf__frame">
                        <AssetImage
                          path={speaker.headshotPath}
                          alt=""
                          className="speaker-photo h-full w-full object-cover"
                          sizes={look ? CARD_PORTRAIT_SIZES : arrangement === 'grid' ? SHELF_PORTRAIT_SIZES : LIST_PORTRAIT_SIZES}
                          priority={speaker.id === firstPhotoId}
                        />
                      </div>
                    ) : drawsFaces ? (
                      <div className="portrait-shelf__frame">
                        <PersonArt name={speaker.displayName} />
                      </div>
                    ) : framesAll ? (
                      <div aria-hidden="true" className="portrait-shelf__frame">
                        {/* SVG text scales with the frame, so the initials fit every column width. */}
                        <svg viewBox="0 0 100 100" className="block h-full w-full font-heading font-semibold text-text-secondary">
                          <text x="50" y="50" fontSize="30" textAnchor="middle" dominantBaseline="central" fill="currentColor">{initialsOf(speaker)}</text>
                        </svg>
                      </div>
                    ) : null}
                    <div className={framesAll ? '' : 'mt-xs'}>
                      <h2 className="break-words font-heading text-h3 font-semibold text-text-primary">
                        <Link to={href} className="hover:underline">
                          {speaker.displayName}
                        </Link>
                      </h2>
                      {typeof speaker.pronouns === 'string' && speaker.pronouns.trim() ? (
                        <p className="mt-3xs text-caption text-text-secondary">{speaker.pronouns.trim()}</p>
                      ) : null}
                      {/* The credit line as a specimen label (visual story,
                          Field Guide, moment 2): the shelf reads as the
                          plates of a collection rather than a grid of
                          profile cards. The pencil line goes under the
                          FIRST entry only — "at most one per page" — and it
                          is off until a client turns marginalia on. */}
                      <SpecimenLabel
                        className="mt-2xs"
                        pencil={index === 0}
                        fields={[{ key: text('Affiliation', 'Organización'), value: affiliation }]}
                      />
                    </div>
                    {speaker.bio ? (
                      <p className={`${framesAll ? '' : 'mt-xs '}text-body text-text-secondary text-pretty`}>
                        {speaker.bio}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </SystemPage>
  );
}
