// The private calendar address (issue #2273): an attendee's saved sessions in
// any calendar app, with no Google sign-in.
//
// ONE PRESS MAKES THE ADDRESS OR SHOWS THE ONE THAT EXISTS. The page asks the
// server nothing until then, so most visits to My schedule cost no request.
//
// THE CARD TAKES ITS NEXT SHAPE AT THE PRESS, not at the answer, and an unseen
// copy of the answer's sentence holds its lines. A slow answer then moves
// nothing on the page.
import { useEffect, useRef, useState } from 'react';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { isUnconfirmedError, noConnection } from '../../lib/authedWrite.js';
import { calendarAppLinks, changeCalendarAddress } from '../../lib/calendarAddress.js';
import { copyTextToClipboard } from '../../lib/clipboard.js';
import ExternalLink from '../ExternalLink.jsx';
import { inputClass, primaryActionClass, quietActionClass } from '../controlClasses.js';

/** @param {{ user: import('firebase/auth').User }} props */
export default function CalendarAddressCard({ user }) {
  const { eventConfig } = useEventConfig();
  const { text } = usePublicLanguage();
  const [address, setAddress] = useState(null);
  const [busy, setBusy] = useState(null); // the action that is running
  const [asking, setAsking] = useState(null); // 'replace' or 'stop', waiting for its second press
  const [status, setStatus] = useState({ message: '', error: false });
  const running = useRef(false);
  const addressRef = useRef(null);
  const statusRef = useRef(null);
  const startRef = useRef(null);
  const confirmRef = useRef(null);
  const askRefs = { replace: useRef(null), stop: useRef(null) };
  const focusNext = useRef(null);

  // The pressed button can leave the page, so the next control takes focus.
  useEffect(() => {
    focusNext.current?.current?.focus();
    focusNext.current = null;
  });

  const answers = {
    create: text('Your address is ready.', 'Tu dirección está lista.'),
    replace: text('This is your new address. The old one stopped, so add this one to your calendar apps and remove the old calendar.', 'Esta es tu nueva dirección. La anterior dejó de funcionar: agrega esta a tus aplicaciones y quita el calendario anterior.'),
    stop: text('Your address is off. Remove the calendar from your calendar apps as well, because they may keep a copy.', 'Tu dirección está desactivada. Quita también el calendario de tus aplicaciones, porque pueden guardar una copia.'),
  };
  const waits = {
    create: text('Getting your address…', 'Obteniendo tu dirección…'),
    replace: text('Getting a new address…', 'Obteniendo una nueva dirección…'),
    stop: text('Turning off your address…', 'Desactivando tu dirección…'),
  };

  async function run(action) {
    if (running.current) return;
    running.current = true;
    setBusy(action);
    setAsking(null);
    setStatus({ message: '', error: false });
    focusNext.current = action === 'create' ? addressRef : statusRef;
    try {
      const next = await changeCalendarAddress({ user, action, replaces: action === 'replace' ? address : undefined });
      setAddress(next);
      // Another tab can turn the address off before a replace arrives.
      setStatus({ error: false, message: answers[next || action === 'create' ? action : 'stop'] });
    } catch (error) {
      if (action === 'create') focusNext.current = startRef;
      setStatus({ error: true, message: text(...(noConnection(error) ?? [
        error.message,
        isUnconfirmedError(error)
          ? 'El servidor no confirmó el cambio. Es posible que ya esté hecho. Puedes intentarlo de nuevo sin riesgo.'
          : 'No se pudo cambiar la dirección del calendario. Vuelve a intentarlo.',
      ])) });
    } finally {
      running.current = false;
      setBusy(null);
    }
  }

  function ask(action) {
    if (waiting) return;
    setStatus({ message: '', error: false });
    focusNext.current = confirmRef;
    setAsking(action);
  }

  function keep() {
    focusNext.current = askRefs[asking];
    setAsking(null);
  }

  async function copy() {
    const copied = await copyTextToClipboard(address);
    setStatus({ error: !copied, message: copied
      ? text('Address copied.', 'Dirección copiada.')
      : text('Copy did not work. Select the address and copy it.', 'No se pudo copiar. Selecciona la dirección y cópiala.') });
  }

  const open = busy === 'create' || (address !== null && busy !== 'stop');
  const waiting = busy || !address ? true : undefined;
  const links = !waiting ? calendarAppLinks(address, eventConfig.name ?? '') : {};

  return (
    <section aria-labelledby="calendar-address-heading" aria-busy={busy !== null} className="mt-xl border-t-hairline border-t-rule-hairline pt-sm">
      <h2 id="calendar-address-heading" className="font-heading text-h3 font-semibold text-text-primary">
        {text('Keep my calendar up to date', 'Mantener mi calendario al día')}
      </h2>
      <p className="mt-xs text-body text-text-secondary">
        {text(
          'Add a private address to your calendar app once, and the sessions you save here appear there. New times and rooms follow. Your app decides when it looks for changes, and that can take a day, so check this site for last-minute changes.',
          'Agrega una dirección privada a tu aplicación de calendario una sola vez y verás allí las sesiones que guardes aquí. Los cambios de hora y de sala también llegan. Tu aplicación decide cuándo busca cambios y puede tardar un día, así que consulta este sitio para ver los cambios de última hora.',
        )}
      </p>
      {open ? (
        <>
          <label className="mt-sm block font-data text-caption font-semibold text-text-primary">
            {text('Your private calendar address', 'Tu dirección privada de calendario')}
            <input ref={addressRef} className={`${inputClass} mt-2xs font-normal`} type="text" readOnly
              value={address ?? waits.create}
              onFocus={(event) => event.target.select()} />
          </label>
          <div className="mt-sm flex flex-wrap gap-xs">
            <button type="button" className={primaryActionClass} aria-disabled={waiting} onClick={waiting ? undefined : copy}>
              {text('Copy address', 'Copiar dirección')}
            </button>
            <a href={links.apple} aria-disabled={waiting} className={quietActionClass}>Apple Calendar</a>
            <ExternalLink href={links.google} aria-disabled={waiting} className={quietActionClass}>Google Calendar</ExternalLink>
            <ExternalLink href={links.outlook} aria-disabled={waiting} className={quietActionClass}>Outlook.com</ExternalLink>
            <ExternalLink href={links.microsoft365} aria-disabled={waiting} className={quietActionClass}>Microsoft 365</ExternalLink>
          </div>
          <p className="mt-sm text-body text-text-secondary">
            {text(
              'Google Calendar can add an address only in a web browser on a computer. After that, the calendar also shows in its phone app.',
              'Google Calendar solo puede agregar una dirección desde un navegador web en una computadora. Después, el calendario también aparece en su aplicación del teléfono.',
            )}
          </p>
          <p className="mt-xs text-body text-text-secondary">
            {text(
              'Anyone who has this address can see the sessions you saved, but not your name, email, ticket or notes. If you shared it by mistake, get a new one.',
              'Quien tenga esta dirección puede ver las sesiones que guardaste, pero no tu nombre, correo, entrada ni notas. Si la compartiste por error, obtén una nueva.',
            )}
          </p>
        </>
      ) : null}
      <p ref={statusRef} tabIndex={-1} role={status.error ? 'alert' : 'status'}
        className={`mt-sm min-h-[1lh] text-body ${status.error ? 'text-danger' : 'text-text-primary'}`}>
        {busy ? (
          <span className="grid">
            <span className="col-start-1 row-start-1">{busy === 'create' ? '' : waits[busy]}</span>
            <span aria-hidden="true" className="invisible col-start-1 row-start-1">{answers[busy]}</span>
          </span>
        ) : status.message}
      </p>
      {!open ? (
        <button ref={startRef} type="button" className={`${primaryActionClass} mt-xs`} aria-disabled={busy ? true : undefined} onClick={() => run('create')}>
          {text('Show my calendar address', 'Mostrar mi dirección de calendario')}
        </button>
      ) : asking ? (
        <div role="group" aria-labelledby="calendar-address-confirm" className="mt-xs">
          <p id="calendar-address-confirm" className="text-body text-text-primary">
            {asking === 'replace'
              ? text('The old address stops at once in every calendar app that uses it.', 'La dirección anterior dejará de funcionar de inmediato en todas tus aplicaciones de calendario.')
              : text('Every calendar app that uses this address stops getting changes.', 'Las aplicaciones de calendario que usan esta dirección dejarán de recibir cambios.')}
          </p>
          <div className="mt-xs flex flex-wrap gap-xs">
            <button ref={confirmRef} type="button" className={primaryActionClass} onClick={() => run(asking)}>
              {asking === 'replace' ? text('Replace my address', 'Reemplazar mi dirección') : text('Turn off my address', 'Desactivar mi dirección')}
            </button>
            <button type="button" className={quietActionClass} onClick={keep}>
              {text('Keep it', 'Conservarla')}
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-xs flex flex-wrap gap-xs">
          <button ref={askRefs.replace} type="button" className={quietActionClass} aria-disabled={waiting} onClick={() => ask('replace')}>
            {text('Get a new address', 'Obtener una nueva dirección')}
          </button>
          <button ref={askRefs.stop} type="button" className={quietActionClass} aria-disabled={waiting} onClick={() => ask('stop')}>
            {text('Turn off', 'Desactivar')}
          </button>
        </div>
      )}
    </section>
  );
}
