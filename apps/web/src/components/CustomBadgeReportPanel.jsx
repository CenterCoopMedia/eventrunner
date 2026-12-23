// The confirmation step for reporting one custom badge (ADR 0011 section 6,
// issue #1081). AttendeeProfile shows the trigger next to each custom badge
// and this panel under the badge list. The report sends only the attendee's
// id and the badge text. Staff and operators read it; the attendee it is
// about does not see who sent it.
//
// Focus stays with the report: on "Send report" when the panel opens and
// while the report sends (the control is aria-disabled, never disabled, so
// it keeps focus), on the confirmation once it is sent. A cancel hands
// focus back to the trigger (the parent's onClose does that).
import { useEffect, useId, useRef, useState } from 'react';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { badgeReportRefusalWords } from '../lib/badgeReportSpanish.js';
import BusyLabel from './BusyLabel.jsx';
import { primaryActionClass, secondaryActionClass } from './controlClasses.js';

/**
 * @param {object} props
 * @param {string} props.uid the attendee whose badge is reported
 * @param {string} props.badge the badge text as shown
 * @param {{ getIdToken: () => Promise<string> }|null} props.user the signed-in reporter
 * @param {() => void} props.onClose
 * @param {(args: object) => Promise<{ ok: boolean, error?: string }>} [props.send] test seam
 */
export default function CustomBadgeReportPanel({ uid, badge, user, onClose, send }) {
  const { text } = usePublicLanguage();
  const headId = useId();
  const [phase, setPhase] = useState('confirm');
  const [error, setError] = useState('');
  const confirmRef = useRef(null);
  const doneRef = useRef(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (phase === 'confirm') confirmRef.current?.focus();
    if (phase === 'done') doneRef.current?.focus();
  }, [phase]);

  async function submit() {
    if (phase === 'sending') return;
    setPhase('sending');
    setError('');
    let result;
    try {
      const report = send ?? (await import('../lib/customBadgeReportSource.js')).reportCustomBadge;
      result = await report({ user, uid, badge });
    } catch {
      // The report module did not load (a dropped chunk download, or an
      // updated site). Nothing was sent.
      result = { ok: false, error: 'The report could not be prepared. Check your connection and try again.' };
    }
    if (!mounted.current) return;
    if (result.ok) {
      setPhase('done');
    } else {
      setError(result.error || 'The report could not be sent. Try again.');
      setPhase('failed');
    }
  }

  if (phase === 'done') {
    return (
      <div className="mt-sm flex flex-col items-start gap-xs">
        <p ref={doneRef} tabIndex={-1} role="status" className="text-caption text-text-secondary">
          {text(`Report sent for “${badge}”. Event staff review reports within one business day, and the same day during the event.`,
            `Se envió el reporte sobre “${badge}”. El equipo del evento revisa los reportes en un día hábil, y el mismo día durante el evento.`)}
        </p>
        <button type="button" className={secondaryActionClass} onClick={onClose}>
          {text('Close', 'Cerrar')}
        </button>
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-labelledby={headId}
      className="mt-sm flex flex-col gap-xs"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && phase !== 'sending') onClose();
      }}
    >
      <p id={headId} className="text-caption text-text-secondary">
        {text(`Report the badge “${badge}” to the event staff? Staff review every report. The attendee does not see who reported it, and no message is sent to either of you.`,
          `¿Quieres reportar la insignia “${badge}” al equipo del evento? El equipo revisa todos los reportes. La persona no ve quién la reportó y nadie recibe un mensaje.`)}
      </p>
      {phase === 'failed' ? (
        <p role="alert" className="text-caption text-danger">
          {text(...badgeReportRefusalWords(error))}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-xs">
        <button
          ref={confirmRef}
          type="button"
          className={primaryActionClass}
          aria-disabled={phase === 'sending' || undefined}
          aria-busy={phase === 'sending' || undefined}
          onClick={submit}
        >
          <BusyLabel busy={phase === 'sending'} pending={text('Sending report…', 'Enviando reporte…')}>{phase === 'failed' ? text('Try again', 'Intentar de nuevo') : text('Send report', 'Enviar reporte')}</BusyLabel>
        </button>
        <button type="button" className={secondaryActionClass} disabled={phase === 'sending'} onClick={onClose}>
          {text('Cancel', 'Cancelar')}
        </button>
      </div>
    </div>
  );
}
