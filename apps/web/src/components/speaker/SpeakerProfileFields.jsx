// The fields of each speaker profile step (ADR 0008 §3). The page
// (pages/SpeakerProfile.jsx) owns the state, the saves and the step moves;
// this file only draws a step's controls and the review summary.
import SpeakerPhotoField from '../media/SpeakerPhotoField.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';
import { inputClass } from '../controlClasses.js';
import { capitalsFor } from '../forms/publicForm.jsx';

export const SPEAKER_STEPS = Object.freeze([
  { slug: 'about', title: 'About you', titleEs: 'Sobre ti' },
  { slug: 'bio', title: 'Bio and photo', titleEs: 'Biografía y foto' },
  { slug: 'links', title: 'Links', titleEs: 'Enlaces' },
  { slug: 'logistics', title: 'Logistics', titleEs: 'Logística' },
  { slug: 'review', title: 'Review', titleEs: 'Revisión' },
]);

const labelClass = 'block font-semibold text-text-primary';
const hintClass = 'mt-3xs text-caption text-text-secondary';

function TextInput({ id, label, value, onChange, hint, inputRef, invalid, describedBy, autoComplete, maxLength }) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      {hint ? <p id={hintId} className={hintClass}>{hint}</p> : null}
      <input
        id={id}
        ref={inputRef}
        className={`mt-2xs ${inputClass}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid ? 'true' : undefined}
        aria-describedby={[hintId, describedBy].filter(Boolean).join(' ') || undefined}
        autoComplete={autoComplete}
        autoCapitalize={capitalsFor(autoComplete)}
        maxLength={maxLength}
      />
    </div>
  );
}

function TextArea({ id, label, value, onChange, hint, rows = 4, maxLength }) {
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      {hint ? <p id={hintId} className={hintClass}>{hint}</p> : null}
      <textarea
        id={id}
        rows={rows}
        className={`mt-2xs ${inputClass}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={hintId}
        maxLength={maxLength}
      />
    </div>
  );
}

function AboutFields({ form, setField, nameError, nameRef }) {
  const { text } = usePublicLanguage();
  const describedBy = nameError ? 'speaker-name-error' : undefined;
  return (
    <>
      <div className="grid gap-lg sm:grid-cols-2">
        <TextInput id="firstName" label={text('First name', 'Nombre')} value={form.firstName} onChange={(v) => setField('firstName', v)} inputRef={nameRef} invalid={Boolean(nameError)} describedBy={describedBy} autoComplete="given-name" />
        <TextInput id="lastName" label={text('Last name', 'Apellido')} value={form.lastName} onChange={(v) => setField('lastName', v)} invalid={Boolean(nameError)} describedBy={describedBy} autoComplete="family-name" />
      </div>
      {nameError ? <p id="speaker-name-error" role="alert" className="font-data text-caption text-danger">{text(...nameError)}</p> : null}
      <TextInput id="pronouns" label={text('Pronouns (optional)', 'Pronombres (opcional)')} hint={text('Shown with your name, for example she/her or they/them.', 'Aparecen junto a tu nombre, por ejemplo ella o elle.')} value={form.pronouns} onChange={(v) => setField('pronouns', v)} maxLength={80} />
      <div className="grid gap-lg sm:grid-cols-2">
        <TextInput id="jobTitle" label={text('Role', 'Cargo')} value={form.jobTitle} onChange={(v) => setField('jobTitle', v)} autoComplete="organization-title" />
        <TextInput id="organization" label={text('Organization', 'Organización')} value={form.organization} onChange={(v) => setField('organization', v)} autoComplete="organization" />
      </div>
    </>
  );
}

function BioFields({ form, setField, user, speakerId }) {
  const { text } = usePublicLanguage();
  return (
    <>
      <TextArea id="bio" label={text('Biography', 'Biografía')} hint={text('A few sentences in the third person, as it should appear on the programme.', 'Unas frases en tercera persona, como deben aparecer en el programa.')} rows={6} value={form.bio} onChange={(v) => setField('bio', v)} />
      <SpeakerPhotoField user={user} speakerId={speakerId} value={form.headshotPath} onChange={(path) => setField('headshotPath', path)} />
    </>
  );
}

function LinksFields({ form, setSocialRow, addSocialRow, removeSocialRow, linkError }) {
  const { text } = usePublicLanguage();
  const errorProps = (index, field) => (linkError?.index === index && linkError.field === field
    ? { 'aria-invalid': 'true', 'aria-describedby': 'speaker-link-error' } : {});
  return (
    <fieldset>
      <legend className="font-semibold text-text-primary">{text('Social links', 'Enlaces a redes')}</legend>
      <p className={hintClass}>{text('Optional. Each link needs a platform and a handle or full address.', 'Opcional. Cada enlace necesita una plataforma y un usuario o una dirección completa.')}</p>
      <div className="mt-xs space-y-xs">
        {form.socialRows.map((row, index) => (
          <div key={index} className="flex flex-wrap items-center gap-xs">
            <label className="sr-only" htmlFor={`social-label-${index}`}>{text('Platform', 'Plataforma')}</label>
            <input id={`social-label-${index}`} className={`${inputClass} w-32`} placeholder={text('Platform, e.g. twitter', 'Plataforma, p. ej., twitter')} value={row.label} onChange={(e) => setSocialRow(index, 'label', e.target.value)} {...errorProps(index, 'label')} />
            <label className="sr-only" htmlFor={`social-handle-${index}`}>{text('Handle or URL', 'Usuario o dirección')}</label>
            <input id={`social-handle-${index}`} className={`${inputClass} flex-1`} placeholder={text('@you or a full URL', '@usuario o una dirección completa')} value={row.handle} onChange={(e) => setSocialRow(index, 'handle', e.target.value)} {...errorProps(index, 'handle')} />
            <button type="button" className="touch-target rounded-brand px-sm py-xs font-data text-caption text-text-secondary underline hover:bg-surface-alt" onClick={() => removeSocialRow(index)}>{text('Remove', 'Quitar')}</button>
            {linkError?.index === index ? <p id="speaker-link-error" role="alert" className="w-full font-data text-caption text-danger">{text(...linkError.words)}</p> : null}
          </div>
        ))}
      </div>
      <button type="button" className="touch-target mt-xs inline-flex items-center rounded-brand border-hairline border-rule-hairline px-sm py-xs font-data text-caption font-semibold text-text-primary hover:bg-surface-alt" onClick={addSocialRow}>
        {text('+ Add another link', '+ Agregar otro enlace')}
      </button>
    </fieldset>
  );
}

function LogisticsFields({ logistics, setLogistics }) {
  const { text } = usePublicLanguage();
  return (
    <>
      <p className="border-hairline border-rule-hairline bg-surface px-sm py-xs text-caption text-text-secondary">
        {text('Only the organizers see these answers. They are never on the public programme.', 'Solo el equipo del evento ve estas respuestas. Nunca aparecen en el programa público.')}
      </p>
      <TextArea id="travel" label={text('Travel (optional)', 'Viaje (opcional)')} hint={text('How you plan to arrive, and anything the organizers should arrange.', 'Cómo piensas llegar y qué debe organizar el equipo del evento.')} value={logistics.travel} onChange={(v) => setLogistics('travel', v)} maxLength={1000} />
      <TextArea id="accessNeeds" label={text('Accessibility needs (optional)', 'Necesidades de accesibilidad (opcional)')} hint={text('For example step-free access, a seat on stage, or a quiet room.', 'Por ejemplo, acceso sin escalones, un asiento en el escenario o una sala tranquila.')} value={logistics.accessNeeds} onChange={(v) => setLogistics('accessNeeds', v)} maxLength={1000} />
      <TextArea id="avNeeds" label={text('Audio and video needs (optional)', 'Necesidades de audio y video (opcional)')} hint={text('For example slides from your laptop, a handheld microphone, or captions.', 'Por ejemplo, diapositivas desde tu computadora, un micrófono de mano o subtítulos.')} value={logistics.avNeeds} onChange={(v) => setLogistics('avNeeds', v)} maxLength={1000} />
    </>
  );
}

function Row({ term, value }) {
  const { text } = usePublicLanguage();
  return (
    <div className="grid gap-3xs border-b-hairline border-rule-hairline py-xs sm:grid-cols-[12rem_minmax(0,1fr)]">
      <dt className="font-semibold text-text-primary">{term}</dt>
      <dd className="whitespace-pre-line text-text-secondary [overflow-wrap:anywhere]">{value || text('Not given', 'Sin respuesta')}</dd>
    </div>
  );
}

function ReviewSummary({ form, logistics, socialHandles }) {
  const { text } = usePublicLanguage();
  const links = Object.entries(socialHandles).map(([label, handle]) => `${label}: ${handle}`).join('\n');
  return (
    <dl aria-label={text('Your answers', 'Tus respuestas')}>
      <Row term={text('Name', 'Nombre')} value={`${form.firstName} ${form.lastName}`.trim()} />
      <Row term={text('Pronouns', 'Pronombres')} value={form.pronouns} />
      <Row term={text('Role', 'Cargo')} value={form.jobTitle} />
      <Row term={text('Organization', 'Organización')} value={form.organization} />
      <Row term={text('Biography', 'Biografía')} value={form.bio} />
      <Row term={text('Photo', 'Foto')} value={form.headshotPath ? text('Added', 'Agregada') : ''} />
      <Row term={text('Links', 'Enlaces')} value={links} />
      <Row term={text('Travel (organizers only)', 'Viaje (solo para el equipo)')} value={logistics.travel} />
      <Row term={text('Accessibility needs (organizers only)', 'Accesibilidad (solo para el equipo)')} value={logistics.accessNeeds} />
      <Row term={text('Audio and video (organizers only)', 'Audio y video (solo para el equipo)')} value={logistics.avNeeds} />
    </dl>
  );
}

/** The controls of one step. */
export default function SpeakerProfileFields({ slug, ...props }) {
  if (slug === 'about') return <AboutFields {...props} />;
  if (slug === 'bio') return <BioFields {...props} />;
  if (slug === 'links') return <LinksFields {...props} />;
  if (slug === 'logistics') return <LogisticsFields {...props} />;
  return <ReviewSummary {...props} />;
}
