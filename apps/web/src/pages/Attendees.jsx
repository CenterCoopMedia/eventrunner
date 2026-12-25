// Attendee directory (issue #17).
//
// Feature-gated by config/features.attendeeDirectory — the route gates too,
// not just the nav link, since direct navigation bypasses the nav (matches
// the Schedule/Speakers pattern).
//
// Privacy here is a rules outcome, not a UI one: firestore.rules grant
// `attendees_only` profiles only to a requester whose OWN users doc shows
// approved/speaker/admin. This page asks for the narrower query when it
// believes it lacks that access, because a Firestore list fails outright if
// any returned document is unreadable — guessing wrong costs a query, never
// a leak. The page also drops the list it already rendered when access or
// sign-in changes, before the next snapshot arrives.
//
// AN INDEX, NOT A DIRECTORY OF PROFILES (design brief §5.1; this review).
//
// The other directories are read; this one is SEARCHED. A reader here has a
// name in mind — their own, or the person they met at lunch — and they are
// scanning hundreds of entries for it. Every affordance follows from that:
//
//   • one compact line per person, so more of the list is on screen at once
//     and the eye can run down a single column of names;
//   • LETTER GROUPS, because that is how a person looks a name up in a long
//     alphabetical list, and without them the scroll bar is the only
//     navigation;
//   • the letter head STICKS while its group is on screen, so the reader
//     always knows which letter they are in.
//
// The affiliation and the badges stay — they are how you tell two people
// with the same name apart — but they sit on the same line, in the data
// face, rather than claiming a column of their own. Nothing is boxed, and
// the letter heads are the same folio-on-a-rule standing head the schedule
// gives a day.
//
// WHAT COMES FIRST is the organizer's choice (config/theme.attendeesPage,
// #2745). People first: the index leads, and the private feed is beside it
// under the reader's own card, or after both on a narrow screen, where a link
// beside the title leads to it. Feed first is the page of a site that never
// chose: the feed stands over the index in the one column.
//
// Custom badge reports (ADR 0011 section 6, issue #1534): as on a profile,
// a signed-in viewer gets a "Report" control after each custom badge of
// someone else's entry when a report there is stored, and the run-time
// report address shows once above the index.
import { memo, useContext, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { canStoreCustomBadgeReport, validateCustomBadges } from 'shared/badges';
import { resolveSiteStyle } from 'shared/themeAppearance';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useProfile } from '../contexts/ProfileContext.jsx';
import { subscribeDirectory } from '../lib/profileSource.js';
import { IS_DEMO } from '../lib/demoMode.js';
import { badgeLabel, visibleBadgeIds } from '../lib/badgeDisplay.js';
import { DIRECTORY_REFUSED } from '../lib/ticketAccess.js';
import { collectOrganizations, directorySearchText, matchesDirectoryFilters } from '../lib/directoryView.js';
import { eventStorageKey } from '../lib/eventBrowserState.js';
import AttendeeFeed from '../components/AttendeeFeed.jsx';
import EmptyState from '../components/EmptyState.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { IndexShape } from '../components/PageShape.jsx';
import ProfileSidebar from '../components/ProfileSidebar.jsx';
import SystemPage from '../components/SystemPage.jsx';
import ProfilePhoto from '../components/media/ProfilePhoto.jsx';
import Avatar from '../components/editorial/Avatar.jsx';
import SearchField from '../components/forms/SearchField.jsx';
import FilterGroup from '../components/forms/FilterGroup.jsx';
import SectionHead from '../components/editorial/SectionHead.jsx';
import Tag from '../components/editorial/Tag.jsx';
import { primaryActionClass, quietActionClass, textControlStateClass } from '../components/controlClasses.js';
import { rowActionClass } from '../components/session/sessionActionClass.js';
import AuthContext from '../contexts/AuthContext.jsx';
import CustomBadgeReportPanel from '../components/CustomBadgeReportPanel.jsx';
import { badgeReportContact } from '../lib/badgeReportContact.js';
import { useRouteResult, useRouteSignIn } from '../lib/routeResult.js';
import './attendees.css';

/**
 * Render only strings. The rules type-check these fields and the projection
 * coerces them, but a directory that hands React a map crashes for every
 * visitor at once — the cheapest place to be sure is the render itself.
 */
function plain(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * The letter a name files under, or `#`.
 *
 * `#` is a real group and not a failure: a name beginning with a digit, a
 * symbol, or a script this alphabet does not cover still has to appear
 * somewhere a reader can find it, and dropping it into "A" would file it
 * under a letter it does not start with. An accent is dropped (É files under
 * E), because the list's `localeCompare` sort puts Édouard between Eaa and
 * Ezra: the raw character would cut the E group in two.
 *
 * @param {string} displayName
 * @returns {string}
 */
function indexLetter(displayName) {
  const first = (displayName ?? '').trim().slice(0, 1).toLocaleUpperCase();
  if (!/\p{Letter}/u.test(first)) return '#';
  return first.normalize('NFD').replace(/\p{Mark}/gu, '') || first;
}

function sameBaseLetter(a, b) {
  return a === b || (a !== '#' && b !== '#' && a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0);
}

/**
 * The sorted profiles cut into letter groups, in the list's own order.
 *
 * Takes an ALREADY SORTED list and never re-sorts it: one ordering rule for
 * the page, so a group can never contain a name the sort would have put
 * somewhere else.
 *
 * @param {Array<object>} sorted
 * @returns {Array<{ letter: string, members: object[] }>}
 */
export function groupByLetter(sorted) {
  const groups = [];
  for (const profile of sorted) {
    const letter = indexLetter(profile.displayName);
    const last = groups[groups.length - 1];
    // A letter with no accent to drop (Ł, Ø) still sorts with its base letter,
    // so the sort's own base comparison decides where a group ends.
    if (last && sameBaseLetter(last.letter, letter)) last.members.push(profile);
    else groups.push({ letter, members: [profile] });
  }
  return groups;
}

/** The render may run before the effect. A snapshot from another query is hidden. */
export function visibleDirectorySnapshot(snapshot, directoryKey) {
  if (snapshot.key !== directoryKey) return { profiles: null, failed: false };
  return { profiles: snapshot.profiles, failed: snapshot.failed, refused: snapshot.refused };
}

const directoryFilterKey = eventStorageKey('eventrunner.directoryFilters');

function readDirectoryFilters(scope) {
  if (scope !== null) {
    try {
      const stored = JSON.parse(sessionStorage.getItem(directoryFilterKey));
      if (stored?.scope === scope && typeof stored.query === 'string' &&
          Array.isArray(stored.organizations) && stored.organizations.every((value) => typeof value === 'string')) {
        return stored;
      }
    } catch { /* A blocked or invalid storage entry leaves the controls usable. */ }
  }
  return { scope, query: '', organizations: [] };
}

function useDirectoryFilters(scope) {
  const [filters, setFilters] = useState(() => readDirectoryFilters(scope));
  if (filters.scope !== scope) setFilters(readDirectoryFilters(scope));

  function updateFilters(changes) {
    const next = { ...filters, ...changes };
    setFilters(next);
    try {
      if (scope !== null) sessionStorage.setItem(directoryFilterKey, JSON.stringify(next));
    } catch { /* Keep the edit in memory when browser storage is unavailable. */ }
  }

  return [filters, updateFilters];
}

/** The longest the profile card waits for the list on a narrow screen. */
const CARD_WAIT_MS = 10_000;
/** The longest one of the directory and the feed waits for the other (#2385). */
const PAIR_WAIT_MS = 3_000;

/**
 * `reporter` is the signed-in viewer ({ user, uid }) who may report, or null.
 */
const DirectoryEntry = memo(function DirectoryEntry({ profile, badgesConfig, showBadges, showCustomBadges, reporter }) {
  const { text } = usePublicLanguage();
  const [selected, setSelected] = useState(null);
  const reportTriggers = useRef(new Map());
  const badges = showBadges
    ? visibleBadgeIds(profile.badges, badgesConfig)
    : [];
  const customBadges = showCustomBadges
    ? validateCustomBadges(profile.customBadges, {
        blockList: badgesConfig?.customBadgeBlockList,
      }).valid
    : [];
  const canReport = Boolean(reporter)
    && canStoreCustomBadgeReport(profile, { targetUid: profile.id, reporterUid: reporter.uid });

  // The report belongs to the account that opened it and the badge it saw.
  const reporting = canReport && selected?.uid === reporter.uid && customBadges.includes(selected?.badge)
    ? selected.badge : null;
  if (selected !== null && reporting === null) setSelected(null);

  function closeReport() {
    const badge = reporting;
    setSelected(null);
    // Hand focus back to the control the report came from.
    requestAnimationFrame(() => reportTriggers.current.get(badge)?.focus());
  }

  const affiliation = [plain(profile.jobTitle), plain(profile.organization)]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="attendee-index__entry flex flex-wrap items-baseline gap-x-sm gap-y-3xs">
      {/* The index's own size: one line per person, so
          a card-sized frame would set the row height and
          undo the compactness this page is for. */}
      {profile.photoPath ? (
        <ProfilePhoto
          size="sm"
          uid={profile.id}
          photoPath={profile.photoPath}
          displayName={profile.displayName}
          className="self-center"
        />
      ) : (
        <Avatar name={profile.displayName} size="sm" className="self-center" />
      )}
      <h3 className="font-heading text-body font-semibold text-text-primary">
        <Link to={`/attendees/${profile.id}`} className="hover:underline">
          {profile.displayName}
        </Link>
      </h3>
      {plain(profile.pronouns) ? (
        <span className="font-data text-caption text-text-secondary">
          {plain(profile.pronouns)}
        </span>
      ) : null}
      {/* How you tell two people with the same name
          apart — so it stays, on the same line, in the
          data face rather than in a column of its own. */}
      {affiliation ? (
        <span className="min-w-0 font-data text-caption text-text-secondary">
          {affiliation}
        </span>
      ) : null}
      {profile.speakerId || badges.length > 0 || customBadges.length > 0 ? (
        <ul className="flex flex-wrap gap-2xs">
          {profile.speakerId ? (
            <li>
              <Tag>{text('Speaker', 'Ponente')}</Tag>
            </li>
          ) : null}
          {badges.map((badgeId) => (
            <li key={badgeId}>
              <Tag>{badgeLabel(badgesConfig, badgeId)}</Tag>
            </li>
          ))}
          {customBadges.map((badge) => (
            <li key={`custom-${badge}`} className="inline-flex items-center gap-2xs">
              <Tag>{badge}</Tag>
              {canReport ? (
                <button
                  ref={(node) => {
                    if (node) reportTriggers.current.set(badge, node);
                    else reportTriggers.current.delete(badge);
                  }}
                  type="button"
                  className={`${textControlStateClass} touch-target inline-flex items-center font-data text-caption text-text-secondary underline underline-offset-4 aria-disabled:cursor-not-allowed aria-disabled:no-underline`}
                  // Two attendees can share a badge, so the name says whose it is.
                  aria-label={text(`Report ${profile.displayName}’s badge “${badge}”`, `Reportar la insignia “${badge}” de ${profile.displayName}`)}
                  aria-expanded={reporting === badge}
                  // Open only: closing or switching here would unmount a report mid-send and
                  // lose its answer. The panel closes itself (Cancel, Escape, Done).
                  aria-disabled={(reporting !== null && reporting !== badge) || undefined}
                  onClick={() => setSelected({ uid: reporter.uid, badge: reporting ?? badge })}
                >
                  {text('Report', 'Reportar')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {reporting ? (
        <div role="group" aria-label={text(`Report about ${profile.displayName}`, `Reporte sobre ${profile.displayName}`)} className="basis-full">
          <CustomBadgeReportPanel key={reporting} uid={profile.id} badge={reporting} user={reporter.user} onClose={closeReport} />
        </div>
      ) : null}
    </li>
  );
});

const DirectoryIndex = memo(function DirectoryIndex({ profiles, badgesConfig, showBadges, showCustomBadges, reporter }) {
  const { text } = usePublicLanguage();
  return (
    <div className="attendee-index mt-lg">
      {groupByLetter(profiles).map((group) => (
        <section
          key={group.letter}
          aria-labelledby={`attendee-letter-${group.letter}`}
          className="attendee-index__group mt-lg first:mt-0"
          style={{ '--attendee-group-rows': group.members.length }}
        >
          {/* The letter as a standing head, sticking while its group
              is on screen. `#` files the names this alphabet does not
              cover, and it says so rather than pretending. */}
          <SectionHead
            className="attendee-index__letter"
            variant="folio"
            level={2}
            id={`attendee-letter-${group.letter}`}
            title={group.letter}
            rule="hairline"
            folio={group.members.length === 1 ? text('1 person', '1 persona') : text(`${group.members.length} people`, `${group.members.length} personas`)}
          />
          <ul>
            {group.members.map((profile) => (
              <DirectoryEntry
                key={profile.id}
                profile={profile}
                badgesConfig={badgesConfig}
                showBadges={showBadges}
                showCustomBadges={showCustomBadges}
                reporter={reporter}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
});

/**
 * A filter that a phone folds behind one line with its value, so the first
 * names stay on the first screen. From 640px on it stands open as it is.
 */
function PhoneFold({ folds, label, value, children }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!folds) return <div className="flex-1">{children}</div>;
  return (
    <div className="w-full sm:w-auto sm:flex-1">
      <button type="button" className={`${quietActionClass} w-full sm:hidden`} aria-expanded={open} aria-controls={id} onClick={() => setOpen((shown) => !shown)}>
        <span className="line-clamp-2 min-w-0 flex-1 text-start [overflow-wrap:anywhere]">{label}: {value}</span>
        <svg className={`h-[1em] w-[1em] flex-none${open ? ' rotate-180' : ''}`} aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {/* The line above names the group on a phone, so its own name is for a screen reader there. */}
      <div id={id} className={`max-sm:[&>fieldset]:border-t-0 max-sm:[&_legend]:sr-only ${open ? 'motion-enter' : 'max-sm:hidden'}`}>{children}</div>
    </div>
  );
}

export default function Attendees() {
  const { text } = usePublicLanguage();
  const { search } = useLocation();
  const { features, badges: badgesConfig, eventConfig, theme } = useEventConfig();
  const peopleFirst = resolveSiteStyle(theme).attendeesPage === 'people-first';
  const { uid, status, attendeeAccess } = useProfile();
  // Outside an AuthProvider (isolated tests) there is no reporter.
  const authUser = useContext(AuthContext)?.user ?? null;
  const reporter = useMemo(
    () => (authUser && status !== 'signed-out' && uid ? { user: authUser, uid } : null),
    [authUser, status, uid],
  );
  const [snapshot, setSnapshot] = useState({ key: null, profiles: null, failed: false });
  const [readAttempt, setReadAttempt] = useState(0);
  // On a stalled connection a reader still gets their card.
  const [holdCard, setHoldCard] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setHoldCard(false), CARD_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  // A failed attendee feed keeps the route from saying it finished loading.
  const [feedFailed, setFeedFailed] = useState(false);
  const [feedWaiting, setFeedWaiting] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  // Once the page has drawn, a later access change never hides it again.
  const [drawn, setDrawn] = useState(false);

  const directoryEnabled = features.attendeeDirectory;
  // A signed-out visitor at an event with no public profiles has nothing to
  // query for — they get the sign-in state below, so skip the listener
  // rather than running a query whose result is known to be empty.
  const signedOutWithNothingToSee =
    !IS_DEMO && status === 'signed-out' && !features.publicAttendeeProfiles;
  const directoryOpen = directoryEnabled && !signedOutWithNothingToSee;
  // Each account or access change gets its own snapshot identity, including
  // a return to the same access level before the current listener has read.
  const directoryScope = useMemo(() => ({
    uid, open: directoryOpen, includeAttendeesOnly: attendeeAccess,
  }), [uid, directoryOpen, attendeeAccess]);
  const visible = visibleDirectorySnapshot(snapshot, directoryScope);
  const profiles = visible.profiles;
  const failed = visible.failed;

  useEffect(() => {
    setSnapshot({ key: directoryScope, profiles: null, failed: false });
    if (!directoryScope.open) return undefined;
    let current = true;
    const unsubscribe = subscribeDirectory(
      { includeAttendeesOnly: directoryScope.includeAttendeesOnly },
      (docs, refused) => {
        if (!current) return;
        setSnapshot({ key: directoryScope, profiles: docs, failed: false, refused });
      },
      () => {
        if (!current) return;
        setSnapshot({ key: directoryScope, profiles: null, failed: true });
      },
    );
    return () => {
      current = false;
      unsubscribe();
    };
  }, [directoryScope, readAttempt]);

  const sorted = useMemo(
    () =>
      (profiles ?? [])
        .filter((p) => typeof p.displayName === 'string' && p.displayName.trim().length > 0)
        .slice()
        .sort((a, b) => a.displayName.localeCompare(b.displayName)),
    [profiles],
  );

  // Tab storage keeps lookup terms off the URL and scopes them to the viewer's access.
  const filterScope = directoryOpen ? JSON.stringify([uid ?? null, attendeeAccess]) : null;
  const [filters, updateFilters] = useDirectoryFilters(filterScope);
  const { query } = filters;
  // Only the text can lag. Every render filters its current authorized
  // snapshot, including removals, using that render's committed query.
  const queryForScope = useMemo(() => ({ scope: filterScope, query }), [filterScope, query]);
  const deferredQuery = useDeferredValue(queryForScope);
  const resultQuery = (deferredQuery.scope === filterScope ? deferredQuery.query : query).trim();
  const organizationOptions = useMemo(() => collectOrganizations(sorted), [sorted]);
  // The report address shows once, when anyone in the directory shows a custom badge.
  const showCustomBadges = features.customBadges === true;
  const anyCustomBadge = useMemo(
    () => showCustomBadges && sorted.some((profile) => validateCustomBadges(profile.customBadges, {
      blockList: badgesConfig?.customBadgeBlockList,
    }).valid.length > 0),
    [showCustomBadges, sorted, badgesConfig],
  );
  const reportContact = anyCustomBadge ? badgeReportContact(eventConfig?.legal) : null;
  // A saved selection may refer to a group that has since disappeared.
  // One organization is no choice, so the filter starts at two.
  const filtersOrganizations = organizationOptions.length > 1;
  const organizations = useMemo(
    () => (filtersOrganizations ? filters.organizations.filter((value) => organizationOptions.some((option) => option.value === value)) : []),
    [filters.organizations, filtersOrganizations, organizationOptions],
  );
  const organizationsOn = organizations.length === 0 ? text('all', 'todas')
    : organizations.length === 1 ? organizationOptions.find((option) => option.value === organizations[0]).label
      : text(`${organizations.length} on`, `${organizations.length} activas`);
  // The folded search text, rebuilt only when the directory changes — not
  // per keystroke.
  const searchIndex = useMemo(() => {
    const index = new Map();
    for (const profile of sorted) index.set(profile.id, directorySearchText(profile));
    return index;
  }, [sorted]);
  const filtered = useMemo(() => {
    if (resultQuery === '' && organizations.length === 0) return sorted;
    const selection = { q: resultQuery, organizations, searchIndex };
    const matches = sorted.filter((profile) => matchesDirectoryFilters(profile, selection));
    return matches.length === sorted.length ? sorted : matches;
  }, [sorted, resultQuery, organizations, searchIndex]);
  const narrowed = resultQuery.length > 0 || organizations.length > 0;
  // null = no snapshot has arrived yet; [] = the directory really is empty.
  // Conflating them tells a visitor nobody signed up while the query is
  // still in flight.
  const loading = profiles === null && !failed;
  // A feed above the directory is drawn together with it: a feed that came
  // later would push down the names a reader is about to select. Beside or
  // after the directory it moves nothing, so the names never wait for it.
  const holdForFeed = !peopleFirst && !drawn && feedWaiting;
  useEffect(() => {
    if (drawn || (loading && feedWaiting)) return undefined;
    if (!loading && !feedWaiting) {
      setDrawn(true);
      return undefined;
    }
    // One of the two is here: it waits for the other, but not for long.
    const timer = setTimeout(() => setDrawn(true), PAIR_WAIT_MS);
    return () => clearTimeout(timer);
  }, [loading, drawn, feedWaiting]);

  useRouteResult(directoryEnabled && !signedOutWithNothingToSee && !failed && !feedFailed);
  useRouteSignIn(directoryEnabled && signedOutWithNothingToSee, text('Sign in to see who’s attending.', 'Inicia sesión para ver quién asiste.'));

  const title = <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Attendees', 'Asistentes')}</h1>;

  if (!directoryEnabled) {
    return (
      <>
      {title}
      <EmptyState
        title={text('This event doesn’t have an attendee directory', 'Este evento no tiene un directorio de asistentes')}
        description={text('Everything else about the event is on the home page.', 'Encontrarás todo lo demás del evento en la página de inicio.')}
        action={<Link to="/" className={primaryActionClass}>{text('Go to the home page', 'Ir a la página de inicio')}</Link>}
      />
      </>
    );
  }

  if (signedOutWithNothingToSee) {
    return (
      <>
      {title}
      <EmptyState
        title={text('Sign in to see who’s attending', 'Inicia sesión para ver quién asiste')}
        description={text('The attendee directory is open to registered attendees and speakers.', 'El directorio está abierto a asistentes con inscripción y a ponentes.')}
        action={
          <Link to="/signin" className={primaryActionClass}>
            {text('Go to sign in', 'Ir a iniciar sesión')}
          </Link>
        }
      />
      </>
    );
  }

  // The private feed (issue #788). It renders nothing, and asks for nothing,
  // unless the feature is live and this reader has a current grant; the
  // directory is unchanged either way. While the drawn directory waits for it,
  // it marks the page as loading, so the footer stays back (index.css).
  const feedHeld = !drawn && (feedWaiting || (loading && !peopleFirst));
  const holdsFooter = feedHeld && !loading;
  const feed = (
    <div hidden={feedHeld} data-page-load={holdsFooter ? '' : undefined} data-loading-stage={holdsFooter ? 'initial' : undefined}>
      <AttendeeFeed onFailedChange={setFeedFailed} onWaitingChange={setFeedWaiting} onOpenChange={setFeedOpen} />
    </div>
  );
  // On a narrow screen the card, and a feed after it, sit below the list, and
  // the loading rows are shorter than most lists: shown early, they would move.
  // `hidden`, so a link to the feed lands once the feed has its place too
  // (ScrollReset waits for a target that is not drawn).
  const holdBelow = holdCard && (loading || holdForFeed) ? 'max-lg:hidden' : '';

  return (
    <div className="grid gap-xl lg:grid-cols-[2fr_1fr]">
      <SystemPage pageId="attendees">
        {/* The link's box is higher than its words. It gives that height back,
            so the title's line is as high with the link as without it. */}
        {peopleFirst ? (
          <div className="flex flex-wrap items-baseline justify-between gap-x-md">
            {title}
            {feedOpen ? (
              <Link to={{ search, hash: '#attendee-feed-title' }} className={`${rowActionClass} no-print -mb-md -mt-sm underline lg:hidden`}>
                {text('Attendee feed', 'Ir al muro')}
              </Link>
            ) : null}
          </div>
        ) : title}
        {IS_DEMO ? (
          <p className="mt-xs text-body text-text-secondary">
            {text('A sample of fictional attendees. These profiles show how the directory works.', 'Una muestra de asistentes ficticios. Estos perfiles muestran cómo funciona el directorio.')}
          </p>
        ) : null}
        {status === 'ready' && !attendeeAccess ? (
          <p className="mt-xs text-body text-text-secondary">
            {text('You can see attendees with public profiles. The full directory opens up once your registration is approved.',
              'Puedes ver a los asistentes con perfil público. El directorio completo se abrirá cuando se apruebe tu inscripción.')}
          </p>
        ) : null}
        {visible.refused ? <p role="status" className="mt-xs text-body text-text-secondary">{text(...DIRECTORY_REFUSED)}</p> : null}

        {peopleFirst ? null : feed}

        {loading || holdForFeed ? (
          // The route's loading frame drew this same index (PageShape.jsx).
          <IndexShape status={(
            <LoadingState pageLoad inline rows={0} label={text('Loading the attendee directory…', 'Cargando el directorio…')} phase={directoryScope}
              recover onRetry={() => setReadAttempt((value) => value + 1)} />
          )} />
        ) : failed ? (
          <div className="mt-lg">
            <EmptyState
              title={text('The directory is unavailable right now', 'El directorio no está disponible en este momento')}
              description={text('This is usually temporary. The page keeps trying in the background.', 'Suele ser temporal. La página sigue intentándolo.')}
            />
          </div>
        ) : sorted.length === 0 ? (
          <div className="mt-lg">
            {visible.refused ? <EmptyState title={text('No public profiles', 'No hay perfiles públicos')} /> : <EmptyState
              title={text('No attendee profiles yet', 'Aún no hay perfiles de asistentes')}
              description={text('Profiles appear here as attendees complete them.', 'Los perfiles aparecerán aquí a medida que los asistentes los completen.')}
            />}
          </div>
        ) : (
          <>
            {/* The controls that narrow the index (issue #174). They sit
                above the letter groups, and the groups are derived from the
                narrowed list, so the index is always in step with them. */}
            <div className={`no-print mt-lg flex flex-wrap items-start gap-lg${peopleFirst ? ' max-sm:gap-xs' : ''}`}>
              <div className="w-full max-w-md lg:w-auto lg:flex-1">
                <SearchField
                  label={text('Search the directory', 'Buscar en el directorio')}
                  value={query}
                  onChange={(nextQuery) => updateFilters({ query: nextQuery, organizations })}
                  status={
                    resultQuery
                      ? text(`${filtered.length} ${filtered.length === 1 ? 'attendee matches' : 'attendees match'} “${resultQuery}”`,
                        `${filtered.length} ${filtered.length === 1 ? 'asistente coincide' : 'asistentes coinciden'} con “${resultQuery}”`)
                      : undefined
                  }
                  placeholder={text('Name, organization, role…', 'Nombre, organización, cargo…')}
                />
              </div>
              {filtersOrganizations ? (
                <PhoneFold folds={peopleFirst} label={text('Organization', 'Organización')} value={organizationsOn}>
                  <FilterGroup
                    legend={text('Organization', 'Organización')}
                    options={organizationOptions}
                    selected={organizations}
                    onChange={(nextOrganizations) => updateFilters({ organizations: nextOrganizations })}
                    clearLabel={text('Clear organization filter', 'Quitar el filtro de organización')}
                  />
                </PhoneFold>
              ) : null}
            </div>
            {reportContact ? (
              <p className="mt-sm text-caption text-text-secondary">
                {reporter ? text('To report a custom badge, use Report next to it where shown, or write to', 'Para reportar una insignia personalizada, usa Reportar junto a ella si aparece, o escribe a')
                  : text('To report a custom badge, write to', 'Para reportar una insignia personalizada, escribe a')}{' '}
                <a className="underline underline-offset-2" href={`mailto:${reportContact}`}>{reportContact}</a>.
              </p>
            ) : null}
            {narrowed && filtered.length === 0 ? (
              // An empty result states what was searched, so an empty page
              // is never mistaken for an empty directory.
              <div className="mt-lg">
                <EmptyState
                  title={text('No attendees match', 'Ningún asistente coincide')}
                  description={text(
                    `Nothing in the directory matches ${resultQuery ? `“${resultQuery}”` : 'that organization filter'}. Clear the search or the filter to see everybody.`,
                    `Nada en el directorio coincide con ${resultQuery ? `“${resultQuery}”` : 'ese filtro de organización'}. Borra la búsqueda o quita el filtro para ver a todos.`,
                  )}
                />
              </div>
            ) : (
              // The index: letter groups, compact entries, nothing boxed —
              // derived from the narrowed list, so a letter nobody survives
              // into has no group at all.
              <DirectoryIndex
                profiles={filtered}
                badgesConfig={badgesConfig}
                showBadges={features.badges}
                showCustomBadges={showCustomBadges}
                reporter={reporter}
              />
            )}
          </>
        )}
      </SystemPage>
      <div className={`min-w-0 ${holdBelow}`}>
        <ProfileSidebar />
        {peopleFirst ? feed : null}
      </div>
    </div>
  );
}
