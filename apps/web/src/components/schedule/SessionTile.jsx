// One session as a card on the session-card schedule (#2055), as the
// approved design sets it: the format chip, the title with the bookmark
// at its right, the speakers' faces,
// the session's own words with "Show more", when and where, and the same
// actions the ruled row has. The card surface is the site's card style
// (`.site-card`, components/siteStyle.css), so sketch, soft shadow or ruled
// is the organizer's choice, not this file's.
//
// A parent session with child sessions (lightning talks, a pitch block) is
// one card that lists its talks: the reader sees the whole block at once,
// which is how such a block is planned and announced.
import { useId, useState } from 'react';
import { useLocation } from 'react-router';
import { PublicLink as Link } from '../PublicLink.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { formatSessionStart, formatSessionTimeRange } from '../../lib/sessionTime.js';
import { sessionMovement, sessionRoom } from 'shared/venue';
import TransferLine from '../TransferLine.jsx';
import { resolveTracks } from '../../lib/scheduleTracks.js';
import AssetImage from '../media/AssetImage.jsx';
import Avatar from '../editorial/Avatar.jsx';
import SavedCount from '../session/SavedCount.jsx';
import SessionActions from '../session/SessionActions.jsx';
import BookmarkAction from '../session/BookmarkAction.jsx';
import ActionIcon from '../session/ActionIcon.jsx';
import SessionState from '../session/SessionState.jsx';
import SessionTitle from '../session/SessionTitle.jsx';
import CancelledWord from '../session/CancelledWord.jsx';
import { SpeakerNames, useSessionSpeakerNames } from '../SessionCard.jsx';
import SessionTypeChip from './SessionTypeChip.jsx';

/** Faces drawn before the rest are counted ("+3"). */
const FACES = 5;
/**
 * A description longer than this gets "Show more". The choice is made from
 * the text, before layout, so the button is there on first paint and its
 * arrival never moves the card (layout shift 0). Three lines of the card's
 * body text at its narrowest hold about this many characters.
 */
const CLAMP_CHARACTERS = 160;

function Faces({ speakers }) {
  if (speakers.length === 0) return null;
  const shown = speakers.slice(0, FACES);
  const rest = speakers.length - shown.length;
  // Decorative: the names are printed right beside the faces.
  return (
    <span className="session-tile__faces" aria-hidden="true">
      {shown.map((speaker) => (
        <span key={speaker.id} className="session-tile__face">
          {speaker.headshotPath ? (
            <AssetImage path={speaker.headshotPath} alt="" decorative sizes="2.5rem" />
          ) : (
            <Avatar name={speaker.displayName} size="sm" />
          )}
        </span>
      ))}
      {rest > 0 ? <span className="session-tile__face session-tile__face--more">+{rest}</span> : null}
    </span>
  );
}

// One talk inside its block, as a calling point does it (CallingPoints.jsx):
// its own start, the recorded move from the block's room when there is one,
// the relationship in words, and the talk's id as the page's fragment target
// (/schedule#talk-id), so a link to a talk lands on it.
function Talk({ talk, parent, eventConfig, features, search, language, text }) {
  const speakers = useSessionSpeakerNames(talk.speakerIds);
  const start = formatSessionStart(eventConfig, talk, language);
  const movement = sessionMovement(eventConfig, parent, talk);
  return (
    <li id={talk.id} tabIndex={-1} className="session-tile__talk">
      <p className="font-data text-caption text-text-secondary">
        {start ? <time dateTime={start.startIso}>{start.startLabel}</time> : text('Time to be announced', 'Hora por confirmar')}
      </p>
      <p>
        <Link to={{ pathname: `/schedule/${talk.id}`, search }} lang={talk.publicLanguage} className="font-semibold text-text-primary hover:underline">
          <SessionTitle session={talk} />
        </Link>
        <CancelledWord session={talk} />
        <span className="sr-only">{text(` — part of ${parent.title}`, ` — parte de ${parent.title}`)}</span>
      </p>
      <SpeakerNames speakers={speakers} features={features} className="text-caption text-text-secondary" />
      <TransferLine movement={movement} />
    </li>
  );
}

/** "hasta" before an end time: "hasta la 1:00", "hasta las 9:30", and "hasta sáb 1:00" for an end on another day. */
function untilWord(label) {
  if (!/^\d/.test(label)) return 'hasta';
  return /^0?1\D/.test(label) ? 'hasta la' : 'hasta las';
}

/**
 * @param {{ session: object, eventConfig: object, features?: object,
 *           bookmarked?: boolean, backIssue?: boolean, talks?: object[],
 *           savedCount?: number, state?: 'running' | 'finished' | 'cancelled' | null,
 *           typeSlot?: number, titleLevel?: 3 | 4, room?: string|null,
 *           parent?: object, lead?: import('react').ReactNode, underStart?: boolean, credit?: boolean,
 *           style?: object }} props
 *   `room` is the room whose heading the card is under, so the card names
 *   its place only where that says more. `parent` is the session it is a
 *   part of, when that one is in another room. `lead` stands above the card's
 *   first line. `underStart` is for a card whose start time stands large over
 *   it: the card's own line then shows the end only. `credit` sets
 *   that line beside the title, for a style that draws the day as a program.
 */
export default function SessionTile({
  session,
  eventConfig,
  features = {},
  bookmarked = false,
  backIssue = false,
  talks = [],
  savedCount,
  state = null,
  typeSlot = 1,
  titleLevel = 3,
  room: headRoom = null,
  parent = null,
  lead = null,
  underStart = false,
  credit = false,
  style,
}) {
  const Title = `h${titleLevel}`;
  const { language, text } = usePublicLanguage();
  const speakers = useSessionSpeakerNames(session.speakerIds);
  const range = formatSessionTimeRange(eventConfig, session, language);
  const room = sessionRoom(eventConfig, session);
  const { search } = useLocation();
  const [expanded, setExpanded] = useState(false);
  const textId = useId();
  const long = typeof session.description === 'string' && session.description.length > CLAMP_CHARACTERS;
  const track = resolveTracks(eventConfig).find(
    (column) => column.letter === String(session.track ?? '').trim().toUpperCase(),
  );

  const whenAndWhere = (
    <>
      {range ? (
        <span className="session-tile__fact">
          <ActionIcon name="clock" />
          {underStart && range.endLabel ? (
            <span>
              <span className="sr-only"><time dateTime={range.startIso}>{range.startLabel}</time> </span>
              {text('to', untilWord(range.endLabel))} <time dateTime={range.endIso}>{range.endLabel}</time>
            </span>
          ) : <span>
            <time dateTime={range.startIso}>{range.startLabel}</time>
            {range.endLabel ? <>–<time dateTime={range.endIso}>{range.endLabel}</time></> : null}
            {range.zone ? ` ${range.zone}` : null}
          </span>}
        </span>
      ) : (
        <span className="session-tile__fact">
          <ActionIcon name="clock" />
          <span>{text('Time to be announced', 'Hora por confirmar')}</span>
        </span>
      )}
      {room && room !== headRoom ? (
        <span className="session-tile__fact"><ActionIcon name="pin" /><span>{room}</span></span>
      ) : null}
    </>
  );

  return (
    <li className="session-tile site-card" data-type-slot={typeSlot} style={style}>
      <article>
        {lead}
        {/* The format chip is data, named as the format, not an eyebrow
            label; the title under it is the card's heading. A session with
            neither a format nor a state has no such row, so its card
            starts with the title. */}
        {session.type || state ? (
          <div className="session-tile__head">
            <SessionTypeChip format={session.type} slot={typeSlot} named />
            <SessionState state={state} />
          </div>
        ) : null}
        <div className="session-tile__lead">
          <Title id={session.id} lang={session.publicLanguage} className="session-tile__title wrap-anywhere font-heading font-semibold text-text-primary">
            <Link to={{ pathname: `/schedule/${session.id}`, search }} className="hover:underline">
              <SessionTitle session={session} />
            </Link>
          </Title>
          {credit ? <p className="session-tile__credit font-data text-text-secondary">{whenAndWhere}</p> : null}
          {!backIssue && features.sessionBookmarks ? (
            <span className="session-tile__keep"><BookmarkAction session={session} bookmarked={bookmarked} iconOnly /></span>
          ) : null}
        </div>
        {parent ? (
          <div className="text-caption text-text-secondary">
            <p>{text(`Part of ${parent.title}`, `Parte de ${parent.title}`)}</p>
            <TransferLine movement={sessionMovement(eventConfig, parent, session)} />
          </div>
        ) : null}
        {speakers.length > 0 ? (
          <div className="session-tile__people">
            <Faces speakers={speakers} />
            <SpeakerNames speakers={speakers} features={features} className="text-caption text-text-secondary" />
          </div>
        ) : null}
        {session.description ? (
          <>
            <p
              id={textId}
              lang={session.publicLanguage}
              className={`session-tile__text text-text-secondary text-pretty${long && !expanded ? ' line-clamp-3' : ''}`}
            >
              {session.description}
            </p>
            {long ? (
              <button
                type="button"
                className="session-tile__more touch-target font-data text-caption text-text-primary hover:underline"
                aria-expanded={expanded}
                aria-controls={textId}
                onClick={() => setExpanded((open) => !open)}
              >
                {expanded ? text('Show less', 'Mostrar menos') : text('Show more', 'Mostrar más')}
              </button>
            ) : null}
          </>
        ) : null}
        {talks.length > 0 ? (
          <ul className="session-tile__talks" aria-label={text(`Talks in ${session.title}`, `Charlas de ${session.title}`)}>
            {talks.map((talk) => (
              <Talk key={talk.id} talk={talk} parent={session} eventConfig={eventConfig} features={features} search={search} language={language} text={text} />
            ))}
          </ul>
        ) : null}
        {/* The foot, on its own thin rule: when, where and which track on
            one line, and the quiet icon actions at its end. It sits at the
            card's foot, so cards side by side end on one line. */}
        <div className="session-tile__foot">
          <div className="session-tile__meta font-data text-caption text-text-secondary">
            {credit ? null : whenAndWhere}
            {track ? (
              <span className="session-tile__fact"><ActionIcon name="track" /><span>{text('Track', 'Tema')} {track.letter} · {track.name}</span></span>
            ) : null}
            <SavedCount
              count={savedCount}
              title={text('How many attendees bookmarked this session', 'Cuántas personas guardaron esta sesión')}
            />
          </div>
          <SessionActions
            surface="row"
            session={session}
            eventConfig={eventConfig}
            features={features}
            bookmarked={bookmarked}
            backIssue={backIssue}
            iconOnly
            withBookmark={false}
          />
        </div>
      </article>
    </li>
  );
}
