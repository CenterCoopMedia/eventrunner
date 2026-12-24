// A start time set large, its clock and its day period apart, or with `range`
// the start and the end ("9:00–9:45", "AM"). It is for the
// eye only: each session card says its own time in its last line.
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { formatSessionStart, formatSessionTimeRange } from '../../lib/sessionTime.js';

/**
 * A start label as its clock and its day period: "8:00 AM" → "8:00" and
 * "AM". formatSessionStart always carries the period (a range drops a
 * shared one), and a 24-hour language has none.
 */
export function startParts(label) {
  const text = String(label ?? '').trim();
  // Only a day period splits off ("AM", "p. m."); a 24-hour "13:30"
  // or "13:30–14:15" stays whole, so no figure drops into the period's place.
  const match = /^(.*\d)\s*([^\d\s:.,]\D*)$/.exec(text);
  return match ? { clock: match[1], period: match[2] } : { clock: text, period: '' };
}

export default function StartTime({ eventConfig, session, range = false, className = '', style }) {
  const { language, text } = usePublicLanguage();
  const shown = formatSessionStart(eventConfig, session, language);
  // A weekday stands with the day period, so the clock keeps its size.
  const whole = range && shown ? formatSessionTimeRange(eventConfig, session, language) : null;
  const start = whole?.endLabel ? startParts(`${whole.startLabel}–${whole.endLabel}`) : shown ? startParts(shown.startDay ? shown.startLabel.slice(shown.startDay.length + 1) : shown.startLabel) : null;
  return (
    <p className={`schedule-slot__time ${className}`.trim()} style={style} aria-hidden="true">
      {start ? (
        <>
          <span className="schedule-slot__clock">{start.clock}</span>
          {start.period || shown.startDay ? <span className="schedule-slot__meridiem">{[start.period, shown.startDay].filter(Boolean).join(' ')}</span> : null}
        </>
      ) : (
        <span className="schedule-slot__meridiem">{text('Time to be announced', 'Hora por confirmar')}</span>
      )}
    </p>
  );
}
