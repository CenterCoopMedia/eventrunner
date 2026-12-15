// One session as a card on the session-card schedule (#2055), after the
// 2026 Summit's program: the format chip, the title, the speakers' faces,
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
import { formatSessionTimeRange } from '../../lib/sessionTime.js';
import { resolveTracks } from '../../lib/scheduleGrid.js';
import AssetImage from '../media/AssetImage.jsx';
import Avatar from '../editorial/Avatar.jsx';
import SavedCount from '../session/SavedCount.jsx';
import SessionActions from '../session/SessionActions.jsx';
import SessionState from '../session/SessionState.jsx';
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
            <AssetImage path={speaker.headshotPath} alt="" sizes="2.5rem" />
          ) : (
            <Avatar name={speaker.displayName} size="sm" />
          )}
        </span>
      ))}
      {rest > 0 ? <span className="session-tile__face session-tile__face--more">+{rest}</span> : null}
    </span>
  );
}

function Talk({ talk, features, search }) {
  const speakers = useSessionSpeakerNames(talk.speakerIds);
  return (
    <li className="session-tile__talk">
      <Link to={{ pathname: `/schedule/${talk.id}`, search }} lang={talk.publicLanguage} className="font-semibold text-text-primary hover:underline">
        {talk.title}
      </Link>
      <SpeakerNames speakers={speakers} features={features} className="text-caption text-text-secondary" />
    </li>
  );
}

/**
 * @param {{ session: object, eventConfig: object, features?: object,
 *           bookmarked?: boolean, backIssue?: boolean, talks?: object[],
 *           savedCount?: number, state?: 'running' | 'finished' | null,
 *           typeSlot?: number }} props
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
}) {
  const { language, text } = usePublicLanguage();
  const speakers = useSessionSpeakerNames(session.speakerIds);
  const range = formatSessionTimeRange(eventConfig, session, language);
  const { search } = useLocation();
  const [expanded, setExpanded] = useState(false);
  const textId = useId();
  const long = typeof session.description === 'string' && session.description.length > CLAMP_CHARACTERS;
  const track = resolveTracks(eventConfig).find(
    (column) => column.letter === String(session.track ?? '').trim().toUpperCase(),
  );

  return (
    <li className="session-tile site-card" data-type-slot={typeSlot}>
      <article>
        <div className="session-tile__head">
          <SessionTypeChip format={session.type} slot={typeSlot} />
          <SessionState state={state} />
          <SavedCount count={savedCount} className="session-tile__saved" />
        </div>
        <h3 id={session.id} lang={session.publicLanguage} className="session-tile__title font-heading font-semibold text-text-primary">
          <Link to={{ pathname: `/schedule/${session.id}`, search }} className="hover:underline">
            {session.title}
          </Link>
        </h3>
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
            {talks.map((talk) => <Talk key={talk.id} talk={talk} features={features} search={search} />)}
          </ul>
        ) : null}
        <p className="session-tile__meta font-data text-caption text-text-secondary">
          {range ? (
            <span>
              <time dateTime={range.startIso}>{range.startLabel}</time>
              {range.endLabel ? <>–<time dateTime={range.endIso}>{range.endLabel}</time></> : null}
              {range.zone ? ` ${range.zone}` : null}
            </span>
          ) : (
            <span>{text('Time to be announced', 'Hora por confirmar')}</span>
          )}
          {session.location ? <span>{session.location}</span> : null}
          {track ? <span>{text('Track', 'Tema')} {track.letter} · {track.name}</span> : null}
        </p>
        <div className="session-tile__actions">
          <SessionActions
            surface="row"
            session={session}
            eventConfig={eventConfig}
            features={features}
            bookmarked={bookmarked}
            backIssue={backIssue}
          />
        </div>
      </article>
    </li>
  );
}
