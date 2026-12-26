// ShareSchedule — the owner's consent panel for their shared schedule
// (issue #172).
//
// THE CHOICE IS SEPARATE FROM THE PROFILE'S. The profile's visibility
// choice says who can read the profile; this panel says who can read the
// saved sessions, and the two are asked separately on purpose — a public
// profile must never silently start carrying a public schedule, so the
// schedule ships private and widens only when the owner says so.
//
// WIDENING ASKS TWICE. Narrowing (or staying put) applies straight away,
// because it only shrinks who can read. Widening shows what the wider
// world would see and waits for a second press, because that is the one
// direction that can surprise the owner later.
//
// THE COPY LINK IS HONEST. It is offered at every level — a private
// schedule's link never shows the sessions — so the control never
// disappears and never lies about what a visitor would receive.
//
// WITHOUT ACCESS THERE IS NOTHING TO SHARE. Sessions then stay on the device
// and the server refuses a wider choice, so the panel is not drawn. An account
// that shared before it lost access keeps the panel, to end the sharing.
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext.jsx';
import { isUnconfirmedError, noConnection } from '../../lib/authedWrite.js';
import {
  SCHEDULE_VISIBILITIES,
  setScheduleVisibility,
  subscribeOwnScheduleShare,
} from '../../lib/scheduleShareSource.js';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import ShareLink from '../ShareLink.jsx';
import { quietActionClass } from '../controlClasses.js';
import { Radio } from '../forms/Choice.jsx';

const RANK = Object.freeze({ private: 0, attendees_only: 1, public: 2 });

// [English, Spanish].
const LEVEL_COPY = Object.freeze({
  private: {
    label: ['Nobody', 'Nadie'],
    description: ['Only you can see your saved sessions. A shared link does not show them.', 'Solo tú puedes ver tus sesiones guardadas. El enlace compartido no las muestra.'],
  },
  attendees_only: {
    label: ['Attendees', 'Asistentes'],
    description: ['Signed-in attendees with access can see your saved sessions.', 'Quienes asisten al evento y tienen acceso pueden ver tus sesiones guardadas después de iniciar sesión.'],
  },
  public: {
    label: ['Anyone', 'Cualquier persona'],
    description: ['Anyone with your link can see your saved sessions.', 'Cualquier persona con tu enlace puede ver tus sesiones guardadas.'],
  },
});

/**
 * @param {{ uid: string, access: boolean }} props
 */
export default function ShareSchedule({ uid, access }) {
  const { user } = useAuth();
  const { text } = usePublicLanguage();
  const [share, setShare] = useState(null); // null = never saved anything
  const [shared, setShared] = useState(false); // stays true after the owner ends the sharing here
  const [pending, setPending] = useState(null); // a wider choice awaiting its second press
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null); // [English, Spanish]
  const confirmRef = useRef(null);

  useEffect(
    () =>
      subscribeOwnScheduleShare(uid, (next) => {
        setShare(next);
        if (RANK[next?.scheduleVisibility] > 0) setShared(true);
      }),
    [uid],
  );

  const current = RANK[share?.scheduleVisibility] !== undefined ? share.scheduleVisibility : 'private';

  async function choose(next) {
    if (next === current) {
      setPending(null);
      return;
    }
    // Widening waits for the second press; narrowing applies at once.
    if (RANK[next] > RANK[current]) {
      setPending(next);
      requestAnimationFrame(() => confirmRef.current?.focus());
      return;
    }
    await apply(next);
  }

  async function apply(next) {
    setPending(null);
    if (!access && next !== 'private') return;
    setSaving(true);
    setError(null);
    try {
      const result = await setScheduleVisibility({ user, visibility: next });
      setShare((was) => ({
        sessionIds: was?.sessionIds ?? result?.sessionIds ?? [],
        scheduleVisibility: result?.scheduleVisibility ?? next,
      }));
    } catch (err) {
      setError(noConnection(err) ?? [
        err.message || 'The schedule visibility could not be saved. Try again.',
        isUnconfirmedError(err)
          ? 'El servidor no confirmó quién puede ver tu programa. Es posible que el cambio esté guardado. La opción muestra lo que está guardado.'
          : 'No se pudo guardar quién puede ver tu programa. Inténtalo de nuevo.',
      ]);
    } finally {
      setSaving(false);
    }
  }

  if (!access && !shared) return null;
  return (
    <section aria-labelledby="share-schedule-heading" className="mt-xl">
      <h2 id="share-schedule-heading" className="font-heading text-h3 font-semibold text-text-primary">
        {text('Share your schedule', 'Comparte tu programa')}
      </h2>
      <p className="mt-2xs text-body text-text-secondary">
        {text('Your saved sessions have their own visibility, separate from your profile.', 'Tú decides quién ve tus sesiones guardadas, aparte de quién ve tu perfil.')}
      </p>

      <fieldset className="mt-sm">
        <legend className="font-data text-caption font-semibold text-text-primary">
          {text('Who can see your saved sessions', 'Quién puede ver tus sesiones guardadas')}
        </legend>
        <div className="mt-xs space-y-xs">
          {SCHEDULE_VISIBILITIES.map((value) => (
            <Radio
              key={value}
              name="scheduleVisibility"
              value={value}
              label={text(...LEVEL_COPY[value].label)}
              description={text(...LEVEL_COPY[value].description)}
              checked={access && pending ? pending === value : current === value}
              onChange={() => choose(value)}
              disabled={saving || (!access && value !== 'private')}
            />
          ))}
        </div>
      </fieldset>

      {access && pending ? (
        <div role="group" aria-label={text('Confirm widening', 'Confirma que más personas podrán ver tu programa')} className="mt-sm border-t-hairline border-t-rule-hairline pt-sm">
          <p className="text-body text-text-primary">
            {pending === 'public'
              ? text('Anyone with your link will be able to see your saved sessions.', 'Cualquier persona con tu enlace podrá ver tus sesiones guardadas.')
              : text('Signed-in attendees will be able to see your saved sessions.', 'Quienes asisten al evento podrán ver tus sesiones guardadas después de iniciar sesión.')}
          </p>
          <div className="mt-xs flex flex-wrap gap-xs">
            <button
              ref={confirmRef}
              type="button"
              disabled={saving}
              onClick={() => apply(pending)}
              className={quietActionClass}
            >
              {pending === 'public' ? text('Share with anyone', 'Compartir con cualquier persona') : text('Share with attendees', 'Compartir con asistentes')}
            </button>
            <button type="button" disabled={saving} onClick={() => setPending(null)} className={quietActionClass}>
              {text('Keep it as it is', 'Dejarlo como está')}
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="mt-sm font-data text-caption text-danger">
          {text(...error)}
        </p>
      ) : null}

      {access ? <ShareLink
        className="mt-sm"
        path={`/schedule/user/${encodeURIComponent(uid)}`}
        title={text('My schedule', 'Mi programa')}
        shareLabel={text('Share your schedule link', 'Compartir el enlace de tu programa')}
        copyLabel={text('Copy your schedule link', 'Copiar el enlace de tu programa')}
      /> : null}
    </section>
  );
}
