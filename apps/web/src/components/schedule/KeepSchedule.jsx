// The question whether this device keeps My schedule for times with no signal,
// and then the answer with a way to change it (ADR 0009). It stands below the
// sessions, and never in front of them.
import { useRef } from 'react';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { chooseKeptSchedule } from '../../lib/keptSchedule.js';
import { quietActionClass } from '../controlClasses.js';

/**
 * `keep` is absent until the reader answers. `onDevice`: the list is stored; a
 * yes with no signal stores it only after the server's next answer. `full`:
 * the browser had no room for it, or for a yes.
 *
 * @param {{ account: string, keep?: boolean, onDevice?: boolean, full?: boolean }} props
 */
export default function KeepSchedule({ account, keep, onDevice = false, full = false }) {
  const { text } = usePublicLanguage();
  const firstRef = useRef(null);
  const choose = (next) => {
    chooseKeptSchedule(account, next);
    // The first button stays and takes the focus of the one that goes.
    firstRef.current?.focus();
  };
  const asking = keep === undefined;
  return (
    <section aria-labelledby="keep-schedule" className="mt-xl border-t-hairline border-rule-hairline pt-sm">
      <p id="keep-schedule" role="status" className="text-body text-text-primary">
        {asking ? text('Keep my schedule on this device, so it opens without a signal?', '¿Guardar mi programa en este dispositivo para abrirlo sin señal?')
          : full && !onDevice ? text('This browser has no room to keep your schedule on this device.', 'Este navegador no tiene espacio para guardar tu programa en este dispositivo.')
          : keep && !onDevice ? text('Your schedule is not on this device yet. It is saved when the signal is back.', 'Tu programa todavía no está en este dispositivo. Se guardará cuando vuelva la señal.')
          : keep ? text('Your schedule is kept on this device, so it opens without a signal.', 'Tu programa está guardado en este dispositivo y se abre sin señal.')
            : text('Your schedule is not kept on this device.', 'Tu programa no está guardado en este dispositivo.')}
      </p>
      <div className="mt-xs flex flex-wrap gap-xs">
        <button ref={firstRef} type="button" className={quietActionClass} onClick={() => choose(!keep)}>
          {asking ? text('Yes', 'Sí') : keep && !onDevice ? text('Do not keep it', 'No guardarlo') : keep ? text('Remove it from this device', 'Quitarlo de este dispositivo') : text('Keep it on this device', 'Guardarlo en este dispositivo')}
        </button>
        {asking ? <button type="button" className={quietActionClass} onClick={() => choose(false)}>No</button> : null}
      </div>
    </section>
  );
}
