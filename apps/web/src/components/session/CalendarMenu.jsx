// CalendarMenu — one control that adds one session to a calendar.
//
// Was CalendarPill, which was not one control at all: it printed the words
// "Add to calendar:" and then three bordered buttons beside them — .ics,
// Google, Outlook — under every session on the page. Three targets for one
// intention, repeated down the whole programme, and the reader has to
// decide which calendar they use before they can decide whether they want
// the session.
//
// So the intention is the control and the three destinations are its
// contents: one disclosure reading "Add to calendar", one list underneath
// once it is open.
//
// THE LIST OPENS IN FLOW, NOT OVER THE PAGE. A row lives inside a list that
// scrolls, and on a narrow screen a floating panel is a clipping bug
// waiting to happen. Opening in flow pushes the rows below it down, which
// is honest, needs no z-index, and reads the same at 320px as at 1440px.
// It is the same disclosure CallingPoints.jsx already uses.
//
// Escape closes it and returns focus to the control (lib/useMenu.js).
import {
  buildGoogleCalendarUrl,
  buildIcsCalendar,
  buildOutlookCalendarUrl,
  downloadIcs,
  icsFileName,
} from '../../utils/calendar.js';
import { rowActionClass } from './sessionActionClass.js';
import ExternalLink from '../ExternalLink.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { useMenu } from '../../lib/useMenu.js';
import ActionIcon, { iconActionClass } from './ActionIcon.jsx';

/**
 * `iconOnly` draws the disclosure as a calendar icon (#2055); its name and
 * tooltip keep the words.
 *
 * @param {{ eventConfig: object, session: object, iconOnly?: boolean }} props
 */
export default function CalendarMenu({ eventConfig, session, iconOnly = false }) {
  const googleUrl = buildGoogleCalendarUrl(eventConfig, session);
  const outlookUrl = buildOutlookCalendarUrl(eventConfig, session);

  // The session's time could not be resolved (spec: fail soft) — nothing to
  // add to a calendar, so there is no control either.
  if (!googleUrl && !outlookUrl) return null;

  return (
    <CalendarChoices id={session.id} title={session.title} googleUrl={googleUrl} outlookUrl={outlookUrl}
      ics={() => buildIcsCalendar(eventConfig, [session])} iconOnly={iconOnly} />
  );
}

/**
 * The disclosure and its choices, for a session or a small event.
 *
 * @param {{ id: string, title: string, googleUrl: string|null, outlookUrl: string|null,
 *           ics: () => string, iconOnly?: boolean, buttonClass?: string }} props
 */
export function CalendarChoices({ id, title, googleUrl, outlookUrl, ics, iconOnly = false, buttonClass = rowActionClass }) {
  const { text } = usePublicLanguage();
  const { open, setOpen, triggerRef, close, onKeyDown } = useMenu();
  const listId = `calendar-choices-${id}`;

  const onDownload = () => {
    downloadIcs(icsFileName(title), ics());
    close();
  };

  return (
    <span
      className="session-actions__menu inline-flex flex-col items-start"
      onKeyDown={onKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((was) => !was)}
        className={iconOnly ? iconActionClass : buttonClass}
        title={iconOnly ? text('Add to calendar', 'Agregar al calendario') : undefined}
      >
        {iconOnly ? (
          <>
            <ActionIcon name="calendar" />
            <span className="sr-only">{text('Add to calendar', 'Agregar al calendario')}</span>
          </>
        ) : text('Add to calendar', 'Agregar al calendario')}
      </button>
      {open ? (
        <ul
          id={listId}
          aria-label={text(`Add ${title} to a calendar`, `Agregar ${title} al calendario`)}
          className="motion-enter mt-2xs flex flex-col items-start gap-2xs ps-sm"
        >
          <li>
            <button type="button" className={rowActionClass} onClick={onDownload}>
              {text('Calendar file (.ics)', 'Archivo de calendario (.ics)')}
            </button>
          </li>
          {googleUrl ? (
            <li>
              <ExternalLink href={googleUrl} className={rowActionClass}>
                Google Calendar
              </ExternalLink>
            </li>
          ) : null}
          {outlookUrl ? (
            <li>
              <ExternalLink href={outlookUrl} className={rowActionClass}>
                Outlook
              </ExternalLink>
            </li>
          ) : null}
        </ul>
      ) : null}
    </span>
  );
}
