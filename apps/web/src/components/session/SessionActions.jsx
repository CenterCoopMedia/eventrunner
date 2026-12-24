// SessionActions — everything a reader can do with one session, and where.
//
// Was SessionPills, which rendered the same four control groups in both
// places it was used. Under a schedule row that came out as a shelf:
// bookmark, materials count, five reaction chips, and three calendar
// buttons — up to ten bordered rectangles under every session on a page
// that might list thirty. The programme stopped being a programme.
//
// THE TWO SURFACES ARE NOT THE SAME PAGE, so they no longer get the same
// controls:
//
//   row     the schedule list. One bookmark action, the materials count as
//           a link, one "Add to calendar" disclosure, and one clearly
//           labelled way into the session — "Session details". Nothing is
//           boxed; every control is text in the data face.
//
//   detail  the session's own page. The bookmark and the calendar, plus the
//           reactions, which live here and only here: reacting is an act on
//           a session you have already chosen. No "Session details" link,
//           because this IS the session details, and no materials link,
//           because the materials list itself is on the page.
//
// A back issue keeps every word and loses its live controls (brief §2.1).
// Bookmarking a session that has finished, reacting to it, or adding it to
// a calendar are all acts on an event that is not happening: the controls
// go out of the document rather than sitting there disabled. The materials
// a session left behind are content, so they stay, and so does its
// recording link — both surfaces get that one, on a live day and on a back
// issue, whenever the session record carries a link.
import { useLocation } from 'react-router';
import { sessionCancelled } from 'shared/sessionCancelled';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { PublicLink as Link } from '../PublicLink.jsx';
import BookmarkAction from './BookmarkAction.jsx';
import CalendarMenu from './CalendarMenu.jsx';
import MaterialsLink from './MaterialsLink.jsx';
import ReactionGroup from './ReactionGroup.jsx';
import RecordingLink, { sessionRecordingUrl } from './RecordingLink.jsx';
import { rowActionClass } from './sessionActionClass.js';
import ActionIcon, { iconActionClass } from './ActionIcon.jsx';

/**
 * The one link into a session, named so the reader knows where it goes.
 * The title above it is a link to the same place, which is the convention
 * every list follows; this is the labelled one, for a reader scanning the
 * actions rather than the headings.
 */
function DetailsLink({ session, iconOnly }) {
  const { text } = usePublicLanguage();
  const { search } = useLocation();
  const label = text('Session details', 'Detalles de la sesión');
  return (
    <Link
      to={{ pathname: `/schedule/${session.id}`, search }}
      className={iconOnly ? iconActionClass : rowActionClass}
      title={iconOnly ? label : undefined}
    >
      {iconOnly ? <><ActionIcon name="details" /><span className="sr-only">{label}</span></> : label}
    </Link>
  );
}

/**
 * The session-card schedule (#2055) draws the row's controls as icons
 * (`iconOnly`) and sets the bookmark in the card's head instead
 * (`withBookmark={false}`, SessionTile).
 *
 * A session's page in a style that puts Save at the top draws two parts:
 * `keep`, with Save as a button, beside the title's facts, and `react`,
 * the reactions, after the description.
 *
 * @param {{ session: object, eventConfig: object, features?: object,
 *           bookmarked?: boolean, backIssue?: boolean,
 *           surface?: 'row' | 'detail', iconOnly?: boolean,
 *           withBookmark?: boolean, readOnly?: boolean,
 *           part?: 'all' | 'keep' | 'react',
 *           onReactionsWaitingChange?: (waiting: boolean) => void }} props
 */
export default function SessionActions({
  session,
  eventConfig,
  features = {},
  bookmarked = false,
  backIssue = false,
  surface = 'row',
  iconOnly = false,
  withBookmark = true,
  readOnly = false,
  part = 'all',
  onReactionsWaitingChange,
}) {
  const onRow = surface === 'row';
  const keeps = part !== 'react';
  const live = !backIssue;
  // A cancelled session (#2274) takes nothing new, and the server refuses it.
  // The bookmark stays, because a reader who saved it can still remove it.
  // Their own reaction stays for the same reason.
  const cancelled = sessionCancelled(session);
  const open = live && !cancelled;
  const showBookmark = keeps && withBookmark && live && features.sessionBookmarks;
  const showCalendar = keeps && open && features.icsExport;
  const showMaterials = onRow && features.sessionMaterials;
  const showReactions = part !== 'keep' && !onRow && live && features.sessionReactions;
  // A recording survives the back issue and needs no feature flag: it is a
  // link an operator typed onto this session, on both surfaces or on
  // neither. `live` deliberately does not gate it — see RecordingLink.
  const showRecording = keeps && Boolean(sessionRecordingUrl(session));

  // On a row the details link is unconditional — a session always has a
  // detail page — so the row always has at least one control and the
  // wrapper always renders. On the detail page every control is optional,
  // and a deployment with all of them off must add no empty box.
  if (!onRow && !showBookmark && !showCalendar && !showReactions && !showRecording) return null;

  return (
    <div className={`session-actions flex flex-wrap ${part === 'keep' ? 'items-center' : 'items-start'} ${iconOnly ? 'gap-x-2xs' : 'gap-x-md'} gap-y-2xs`}>
      {showBookmark ? <BookmarkAction session={session} bookmarked={bookmarked} boxed={part === 'keep'} readOnly={readOnly} /> : null}
      {showRecording ? <RecordingLink session={session} /> : null}
      {showCalendar ? <CalendarMenu eventConfig={eventConfig} session={session} iconOnly={iconOnly} /> : null}
      {showReactions ? <ReactionGroup session={session} removeOnly={cancelled} onWaitingChange={onReactionsWaitingChange} /> : null}
      {onRow ? <DetailsLink session={session} iconOnly={iconOnly} /> : null}
      {/* Last, because its count arrives late and must not push another control. */}
      {showMaterials ? <MaterialsLink session={session} /> : null}
    </div>
  );
}
