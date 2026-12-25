// A representative's own organization (issue #334), /profile/organization.
//
// Staff give an account access to one organization. This page edits the
// three fields a representative may change: the short description, the
// longer text about the organization, and the website. A save does not
// change the public page: it goes to the event team for review, and the
// public page changes when they publish it
// (functions/src/cms/organizationRepresentatives.cjs).
//
// The page asks the server for "my organization" and never names one, so
// there is nothing here to point at another organization. The name, the
// logo, the tier and the order are the event team's, and the page shows
// the name and the logo for orientation only.
import { useCallback, useEffect, useRef, useState } from 'react';
import { PublicLink as Link } from '../components/PublicLink.jsx';
import { useAuth } from '../contexts/AuthContext.jsx';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useToast } from '../contexts/ToastContext.jsx';
import AssetImage from '../components/media/AssetImage.jsx';
import EmptyState from '../components/EmptyState.jsx';
import { PageWait } from '../components/routeFrames.jsx';
import SignInPanel from '../components/SignInPanel.jsx';
import { inputClass, primaryActionClass } from '../components/controlClasses.js';
import { useDocumentTitle } from '../lib/useDocumentTitle.js';
import { getOwnOrganization, submitOrganizationEdit } from '../lib/organizationProfileApi.js';
import {
  REPRESENTATIVE_LIMITS,
  representativeFields,
  validateRepresentativeForm,
} from '../lib/organizationProfileForm.js';
import { organizationFieldWords, organizationRefusalWords } from '../lib/organizationSpanish.js';
import BusyLabel from '../components/BusyLabel.jsx';
import { useRouteResult } from '../lib/routeResult.js';
import { imageBoxStyle, storedImageSize } from '../lib/storedImageSize.js';

// Labels and hints are [English, Spanish].
const FIELDS = [
  {
    id: 'description',
    label: ['Short description', 'Descripción breve'],
    hint: ['One or two sentences. They show under your name on the sponsors page and on your own page.', 'Una o dos frases. Aparecen debajo de tu nombre en la página de patrocinadores y en tu propia página.'],
    rows: 3,
  },
  {
    id: 'bio',
    label: ['About your organization', 'Sobre tu organización'],
    hint: ['A longer introduction for your own page. Leave a blank line between paragraphs.', 'Una presentación más larga para tu propia página. Deja una línea en blanco entre párrafos.'],
    rows: 8,
  },
  { id: 'url', label: ['Website', 'Sitio web'], hint: ['Starts with http:// or https://.', 'Empieza por http:// o https://.'], type: 'url' },
];

const PENDING_NOTE = [
  'Your changes are waiting for review. Your public page shows the earlier text until the event team publishes them.',
  'Tus cambios esperan revisión. Tu página pública muestra el texto anterior hasta que el equipo del evento los publique.',
];

const plain = (value) => (typeof value === 'string' ? value : '');

function formFrom(view) {
  const effective = { ...(view.organization ?? {}), ...(view.pending?.fields ?? {}) };
  return { description: plain(effective.description), bio: plain(effective.bio), url: plain(effective.url) };
}

export default function OrganizationProfile() {
  const { user } = useAuth();
  const { text } = usePublicLanguage();
  const { showToast } = useToast();
  const [load, setLoad] = useState({ status: 'loading', view: null, error: null });
  const [form, setForm] = useState(null);
  const [errors, setErrors] = useState(() => new Map());
  const [serverError, setServerError] = useState(null);
  const [saving, setSaving] = useState(false);
  const formRef = useRef(null);
  const alertRef = useRef(null);
  // A response applies only while it is still the newest request, so a
  // sign-out and a different sign-in on the same page never mix.
  const requestIdRef = useRef(0);
  useDocumentTitle(text('Your organization', 'Tu organización'));

  const loadOrganization = useCallback(() => {
    if (!user) return;
    const requestId = ++requestIdRef.current;
    setLoad({ status: 'loading', view: null, error: null });
    getOwnOrganization({ user })
      .then((view) => {
        if (requestIdRef.current !== requestId) return;
        setLoad({ status: 'ready', view, error: null });
        setForm(formFrom(view));
      })
      .catch((err) => {
        if (requestIdRef.current !== requestId) return;
        setLoad({ status: err?.code === 'not-representative' ? 'denied' : 'error', view: null, error: err });
      });
  }, [user]);

  useEffect(() => {
    loadOrganization();
  }, [loadOrganization]);

  useEffect(() => {
    if (serverError) alertRef.current?.focus();
  }, [serverError]);

  // An organization not yet on the site is a refusal and says nothing.
  useRouteResult(Boolean(user) && load.status === 'ready' && Boolean(load.view?.organization) && Boolean(form));

  if (!user) {
    return (
      <article className="mx-auto max-w-md">
        <h1 className="font-heading text-h1 font-semibold text-text-primary">{text('Sign in to edit your organization', 'Inicia sesión para editar tu organización')}</h1>
        <p className="mt-xs text-body text-text-secondary text-pretty">
          {text('Use the address the event team gave access to.', 'Usa la dirección a la que el equipo del evento dio acceso.')}
        </p>
        <div className="mt-lg">
          <SignInPanel />
        </div>
      </article>
    );
  }

  if (load.status === 'denied') {
    return (
      <EmptyState
        page
        title={text('This account does not represent an organization', 'Esta cuenta no representa a una organización')}
        description={text('The event team gives access to one account for each organization. Ask them to add the address you signed in with.', 'El equipo del evento da acceso a una cuenta por organización. Pídeles que agreguen la dirección con la que iniciaste sesión.')}
        action={<Link to="/profile" className={primaryActionClass}>{text('Go to your account', 'Ir a tu cuenta')}</Link>}
      />
    );
  }

  if (load.status === 'error') {
    return (
      <EmptyState
        page
        title={text('Your organization could not be loaded', 'No se pudo cargar tu organización')}
        description={text(...organizationRefusalWords(load.error, 'load'))}
        action={<button type="button" onClick={loadOrganization} className={primaryActionClass}>{text('Try again', 'Intentar de nuevo')}</button>}
      />
    );
  }

  if (load.status === 'loading' || !form) {
    return (
      <PageWait label={text('Loading your organization…', 'Cargando tu organización…')} />
    );
  }

  const { organizationId, organization, pending, otherPending } = load.view;
  if (!organization) {
    return (
      <EmptyState
        page
        title={text('Your organization is not on the site yet', 'Tu organización todavía no está en el sitio')}
        description={text('You can edit its profile once the event team publishes it.', 'Podrás editar su perfil cuando el equipo del evento la publique.')}
        action={<Link to="/profile" className={primaryActionClass}>{text('Go to your account', 'Ir a tu cuenta')}</Link>}
      />
    );
  }

  const setField = (field, value) => {
    setForm((current) => ({ ...current, [field]: value }));
    if (errors.has(field)) {
      setErrors((current) => {
        const next = new Map(current);
        next.delete(field);
        return next;
      });
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (saving) return;
    const found = validateRepresentativeForm(form);
    setErrors(found);
    if (found.size > 0) {
      const first = FIELDS.find((field) => found.has(field.id));
      formRef.current?.querySelector(`#organization-${first.id}`)?.focus();
      return;
    }
    setSaving(true);
    setServerError(null);
    try {
      const result = await submitOrganizationEdit({ user, fields: representativeFields(form) });
      setLoad((current) => ({ ...current, view: { ...current.view, pending: result?.pending ?? null } }));
      showToast(result?.pending
        ? text('Changes sent. The event team reviews them before they appear.', 'Cambios enviados. El equipo del evento los revisa antes de que aparezcan.')
        : text('No changes to send. Your public page already shows this text.', 'No hay cambios que enviar. Tu página pública ya muestra este texto.'));
    } catch (err) {
      setServerError(err);
      const marked = new Map();
      for (const entry of err?.fieldErrors ?? []) {
        if (FIELDS.some((field) => field.id === entry.field) && !marked.has(entry.field)) {
          marked.set(entry.field, entry.message);
        }
      }
      if (marked.size > 0) setErrors(marked);
    } finally {
      setSaving(false);
    }
  };

  // An error that names no field still has one entry, with a null field.
  const refusedFields = (serverError?.fieldErrors ?? []).filter((entry) => entry.field);
  const serverMessages = serverError
    ? (refusedFields.length
      ? serverError.fieldErrors.map((entry) => text(...organizationFieldWords(entry.field, entry.message)))
      : [text(...organizationRefusalWords(serverError))])
    : [];

  return (
    <article className="w-full">
      {organization.logoPath ? (
        <div className="mb-lg max-w-xs">
          <AssetImage path={organization.logoPath} alt="" decorative style={imageBoxStyle(storedImageSize(organization.logoPath), '6rem')} className="sponsor-logo max-h-24 w-auto object-contain" />
        </div>
      ) : null}
      <h1 className="font-heading text-h1 font-semibold text-text-primary">{organization.name || organizationId}</h1>
      <p className="mt-xs text-body text-text-secondary">
        {text('You represent this organization. The event team reviews your changes before they appear on your public page. They keep the name, the logo, and the place on the sponsors page.',
          'Representas a esta organización. El equipo del evento revisa tus cambios antes de que aparezcan en tu página pública. El nombre, el logotipo y el lugar en la página de patrocinadores los decide el equipo.')}
      </p>
      <p className="mt-xs">
        <Link to={`/sponsors/${encodeURIComponent(organizationId)}`} className="font-data text-caption text-text-primary underline">
          {text('See your public page', 'Ver tu página pública')}
        </Link>
      </p>
      {pending ? (
        <p role="status" className="mt-md border-hairline border-warning/40 bg-warning/10 px-sm py-xs font-data text-caption text-warning">
          {text(...PENDING_NOTE)}
        </p>
      ) : null}
      {otherPending ? (
        <p role="status" className="mt-md border-hairline border-rule-hairline bg-surface-alt px-sm py-xs font-data text-caption text-text-primary">
          {text('Another representative of your organization has an edit waiting for review. You can send yours after the event team reviews it.', 'Otra persona que representa a tu organización tiene un cambio en revisión. Podrás enviar el tuyo cuando el equipo del evento lo revise.')}
        </p>
      ) : null}
      {serverMessages.length > 0 ? (
        <div
          ref={alertRef}
          role="alert"
          tabIndex={-1}
          className="mt-md border-hairline border-danger/40 bg-danger/10 px-sm py-xs font-data text-caption text-danger"
        >
          {serverMessages.map((message) => <p key={message}>{message}</p>)}
        </div>
      ) : null}

      <form ref={formRef} className="mt-xl space-y-lg" onSubmit={handleSubmit} noValidate>
        {FIELDS.map((field) => {
          const id = `organization-${field.id}`;
          const error = errors.get(field.id);
          const describedBy = [`${id}-hint`, error ? `${id}-error` : null].filter(Boolean).join(' ');
          const shared = {
            id,
            className: `mt-2xs ${inputClass}`,
            value: form[field.id],
            onChange: (event) => setField(field.id, event.target.value),
            'aria-invalid': error ? 'true' : undefined,
            'aria-describedby': describedBy,
          };
          return (
            <div key={field.id}>
              <label htmlFor={id} className="block font-semibold text-text-primary">{text(...field.label)}</label>
              <p id={`${id}-hint`} className="mt-3xs font-data text-caption text-text-secondary">
                {text(...field.hint)} {text(`Up to ${REPRESENTATIVE_LIMITS[field.id]} characters.`, `Hasta ${REPRESENTATIVE_LIMITS[field.id]} caracteres.`)}
              </p>
              {field.rows ? (
                <textarea {...shared} rows={field.rows} />
              ) : (
                <input {...shared} type={field.type} inputMode="url" autoComplete="url" spellCheck={false} />
              )}
              {error ? (
                <p id={`${id}-error`} className="mt-3xs font-data text-caption text-danger">{text(...organizationFieldWords(field.id, error))}</p>
              ) : null}
            </div>
          );
        })}
        <button type="submit" className={primaryActionClass} aria-busy={saving || undefined}>
          <BusyLabel busy={saving} pending={text('Sending your changes for review…', 'Enviando tus cambios a revisión…')}>{text('Send for review', 'Enviar a revisión')}</BusyLabel>
        </button>
      </form>
    </article>
  );
}
