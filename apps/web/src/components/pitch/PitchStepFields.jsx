// The fields of each pitch step, and the Review step's summary (ADR 0008
// §2). The page (pages/SessionPitch.jsx) owns the draft, the checks and the
// moves between steps; this file only draws a step's fields from the draft
// and the errors it is given, so each step reads the same way.
//
// A choice field shows only when staff set its list on the call
// (config/pitch_call.formOptions). With no format list, Format stays the
// free-text field the one-page form had.
import { PublicLink as Link } from '../PublicLink.jsx';
import { SelectField, TextAreaField, TextField } from '../forms/publicForm.jsx';
import { Checkbox } from '../forms/Choice.jsx';
import Repeater from '../forms/Repeater.jsx';
import { audienceLevels, pitchWords } from '../../lib/pitchSpanish.js';
import { newRowId } from '../../lib/pitchDraft.js';

export const PITCH_STEPS = Object.freeze(['session', 'format', 'presenters', 'access', 'review']
  .map((slug) => Object.freeze({ slug })));

/** The steps with the site's own titles (shared/pitchForm PITCH_WORDING). */
export function pitchSteps(options, text) {
  return PITCH_STEPS.map((step) => ({ ...step, title: pitchWords(options, `${step.slug}Step`, text) }));
}

const choice = (list, none) => [{ value: '', label: none }, ...list];

function SessionFields({ draft, edit, errors, options, text }) {
  return (
    <>
      <TextField label={pitchWords(options, 'titleLabel', text)} hint={pitchWords(options, 'titleHelp', text) || undefined} required maxLength={160} value={draft.title} onChange={edit('title')} error={errors.title} />
      <TextField label={pitchWords(options, 'summaryLabel', text)} maxLength={300} value={draft.summary} onChange={edit('summary')} error={errors.summary} hint={pitchWords(options, 'summaryHelp', text)} />
      <TextAreaField label={pitchWords(options, 'descriptionLabel', text)} required maxLength={5000} rows={8} value={draft.description} onChange={edit('description')} error={errors.description} hint={pitchWords(options, 'descriptionHelp', text)} />
    </>
  );
}

function FormatFields({ draft, edit, errors, options, text }) {
  return (
    <>
      {options.formats.length ? (
        <SelectField label={pitchWords(options, 'formatLabel', text)} hint={pitchWords(options, 'formatHelp', text) || undefined} value={draft.format} onChange={edit('format')} error={errors.format} options={choice(options.formats.map((label) => ({ value: label, label })), text('Choose a format', 'Elige un formato'))} />
      ) : (
        <TextField label={`${pitchWords(options, 'formatLabel', text)} ${text('(optional)', '(opcional)')}`} maxLength={120} value={draft.format} onChange={edit('format')} error={errors.format} hint={pitchWords(options, 'formatHelp', text) || text('For example, panel or workshop.', 'Por ejemplo, panel o taller.')} />
      )}
      {options.lengths.length ? (
        <SelectField label={pitchWords(options, 'lengthMinutesLabel', text)} hint={pitchWords(options, 'lengthMinutesHelp', text) || undefined} value={String(draft.lengthMinutes)} onChange={(value) => edit('lengthMinutes')(value === '' ? '' : Number(value))} error={errors.lengthMinutes} options={choice(options.lengths.map((minutes) => ({ value: String(minutes), label: text(`${minutes} minutes`, `${minutes} minutos`) })), text('Choose a length', 'Elige una duración'))} />
      ) : null}
      {options.tracks.length ? (
        <SelectField label={pitchWords(options, 'trackLabel', text)} hint={pitchWords(options, 'trackHelp', text) || undefined} value={draft.track} onChange={edit('track')} error={errors.track} options={choice(options.tracks.map((label) => ({ value: label, label })), text('Choose a track', 'Elige un eje temático'))} />
      ) : null}
      <SelectField label={pitchWords(options, 'audienceLevelLabel', text)} hint={pitchWords(options, 'audienceLevelHelp', text) || undefined} value={draft.audienceLevel} onChange={edit('audienceLevel')} error={errors.audienceLevel} options={choice(audienceLevels(text).map((level) => ({ value: level.id, label: level.label })), text('Not sure yet', 'Todavía no lo sé'))} />
    </>
  );
}

function PresenterFields({ draft, edit, errors, options, text, email }) {
  const update = (id, patch) => edit('presenters')(draft.presenters.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  return (
    <>
      <fieldset className="space-y-md border-hairline border-rule-hairline p-md">
        <legend className="px-2xs font-semibold">{text('You, the lead presenter', 'Tú, ponente principal')}</legend>
        <p className="text-caption text-text-secondary">
          {email ? text(`The organizers contact you at ${email}, the address you signed in with.`, `Los organizadores te escriben a ${email}, el correo con el que iniciaste sesión.`) : text('The organizers contact you at the address you sign in with on the last step.', 'Los organizadores te escriben al correo con el que inicies sesión en el último paso.')}
        </p>
        <TextField label={pitchWords(options, 'leadNameLabel', text)} hint={pitchWords(options, 'leadNameHelp', text) || undefined} required maxLength={120} autoComplete="name" value={draft.leadName} onChange={edit('leadName')} error={errors.leadName} />
        <div className="grid gap-md sm:grid-cols-2">
          <TextField label={pitchWords(options, 'leadRoleLabel', text)} maxLength={120} autoComplete="organization-title" value={draft.leadRole} onChange={edit('leadRole')} error={errors.leadRole} hint={pitchWords(options, 'leadRoleHelp', text)} />
          <TextField label={pitchWords(options, 'organizationLabel', text)} hint={pitchWords(options, 'organizationHelp', text) || undefined} maxLength={200} autoComplete="organization" value={draft.organization} onChange={edit('organization')} error={errors.organization} />
        </div>
      </fieldset>
      {options.maxCoPresenters > 0 ? (
        <>
          <p className="text-caption text-text-secondary">{text('Co-presenters get no email now. If the organizers accept the pitch, each one is invited to the event.', 'Los demás ponentes no reciben ningún correo ahora. Si los organizadores aceptan la propuesta, cada ponente recibe una invitación al evento.')}</p>
          {errors.presenters ? <p className="text-caption text-danger">{errors.presenters}</p> : null}
          <Repeater
            text={text}
            legend={text('Co-presenters (optional)', 'Otros ponentes (opcional)')}
            rowName={text('co-presenter', 'ponente')}
            max={options.maxCoPresenters}
            addLabel={text('Add a co-presenter', 'Agregar ponente')}
            emptyLine={text('No co-presenters yet.', 'Todavía no hay otros ponentes.')}
            rows={draft.presenters}
            onAdd={() => edit('presenters')([...draft.presenters, { id: newRowId(), name: '', email: '', organization: '', role: '' }])}
            onRemove={(id) => edit('presenters')(draft.presenters.filter((row) => row.id !== id))}
            renderRow={(row, index) => (
              <div className="grid gap-md sm:grid-cols-2">
                <TextField label={text(`Co-presenter ${index + 1} name`, `Nombre de ponente ${index + 1}`)} required maxLength={120} value={row.name} onChange={(name) => update(row.id, { name })} error={errors[`presenters.${index}.name`]} />
                <TextField label={text(`Co-presenter ${index + 1} email`, `Correo electrónico de ponente ${index + 1}`)} required type="email" maxLength={254} value={row.email} onChange={(value) => update(row.id, { email: value })} error={errors[`presenters.${index}.email`]} />
                <TextField label={text(`Co-presenter ${index + 1} organization (optional)`, `Organización de ponente ${index + 1} (opcional)`)} maxLength={200} value={row.organization} onChange={(organization) => update(row.id, { organization })} />
                <TextField label={text(`Co-presenter ${index + 1} role (optional)`, `Cargo de ponente ${index + 1} (opcional)`)} maxLength={120} value={row.role} onChange={(role) => update(row.id, { role })} />
              </div>
            )}
          />
        </>
      ) : null}
    </>
  );
}

function AccessFields({ draft, edit, errors, options, text }) {
  return (
    <>
      <TextAreaField label={pitchWords(options, 'accessNeedsLabel', text)} maxLength={2000} rows={4} value={draft.accessNeeds} onChange={edit('accessNeeds')} error={errors.accessNeeds} hint={pitchWords(options, 'accessNeedsHelp', text)} />
      <TextAreaField label={pitchWords(options, 'notesLabel', text)} maxLength={2000} rows={4} value={draft.notes} onChange={edit('notes')} error={errors.notes} hint={pitchWords(options, 'notesHelp', text)} />
    </>
  );
}

function Answer({ term, value, text }) {
  return (
    <div className="grid gap-x-md gap-y-3xs sm:grid-cols-[minmax(9rem,14rem)_minmax(0,1fr)]">
      <dt className="font-semibold">{term}</dt>
      <dd className="whitespace-pre-wrap break-words text-text-secondary">{value || text('Not given', 'Sin respuesta')}</dd>
    </div>
  );
}

function ReviewGroup({ step, hrefFor, text, children }) {
  return (
    <section className="space-y-sm border-t-hairline border-rule-hairline pt-sm" aria-labelledby={`pitch-review-${step.slug}`}>
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <h3 id={`pitch-review-${step.slug}`} className="font-heading text-h3 font-semibold">{step.title}</h3>
        <Link to={hrefFor(step)} className="underline underline-offset-2">{text('Edit', 'Editar')}<span className="sr-only"> {step.title.toLowerCase()}</span></Link>
      </div>
      <dl className="space-y-xs">{children}</dl>
    </section>
  );
}

function ReviewFields({ draft, edit, errors, options, text, hrefFor, email }) {
  const [session, format, presenters, access] = pitchSteps(options, text);
  const level = audienceLevels(text).find((entry) => entry.id === draft.audienceLevel)?.label;
  return (
    <>
      <ReviewGroup text={text} step={session} hrefFor={hrefFor}>
        <Answer text={text} term={text('Title', 'Título')} value={draft.title} />
        <Answer text={text} term={text('Summary', 'Resumen')} value={draft.summary} />
        <Answer text={text} term={text('Description', 'Descripción')} value={draft.description} />
      </ReviewGroup>
      <ReviewGroup text={text} step={format} hrefFor={hrefFor}>
        {/* Their labels are plain nouns, so the summary names them as the form does. */}
        <Answer text={text} term={pitchWords(options, 'formatLabel', text)} value={draft.format} />
        {options.lengths.length ? <Answer text={text} term={pitchWords(options, 'lengthMinutesLabel', text)} value={draft.lengthMinutes ? text(`${draft.lengthMinutes} minutes`, `${draft.lengthMinutes} minutos`) : ''} /> : null}
        {options.tracks.length ? <Answer text={text} term={pitchWords(options, 'trackLabel', text)} value={draft.track} /> : null}
        <Answer text={text} term={text('Who it is for', 'Para quién es')} value={level} />
      </ReviewGroup>
      <ReviewGroup text={text} step={presenters} hrefFor={hrefFor}>
        <Answer text={text} term={text('Lead presenter', 'Ponente principal')} value={[draft.leadName, draft.leadRole, draft.organization, email].filter(Boolean).join(' · ')} />
        {draft.presenters.map((row, index) => (
          <Answer text={text} key={row.id} term={text(`Co-presenter ${index + 1}`, `Ponente ${index + 1}`)} value={[row.name, row.role, row.organization, row.email].filter(Boolean).join(' · ')} />
        ))}
      </ReviewGroup>
      <ReviewGroup text={text} step={access} hrefFor={hrefFor}>
        <Answer text={text} term={text('Accessibility needs', 'Necesidades de accesibilidad')} value={draft.accessNeeds} />
        <Answer text={text} term={text('Notes', 'Notas')} value={draft.notes} />
      </ReviewGroup>
      <Checkbox
        checked={draft.consent}
        onChange={(event) => edit('consent')(event.target.checked)}
        required
        error={errors.consent}
        // In English in each language until its Spanish is approved: this is what the person agrees to.
        label={<span lang="en">I agree that organizers may store my pitch and sign-in email to review this proposal and contact me about it.</span>}
        description={<span lang="en">Your proposal stays private until staff explicitly create, edit, and publish event content.</span>}
      />
    </>
  );
}

const BODIES = Object.freeze({
  session: SessionFields,
  format: FormatFields,
  presenters: PresenterFields,
  access: AccessFields,
  review: ReviewFields,
});

/**
 * One step's fields.
 *
 * @param {{ slug: string, draft: object, edit: (field: string) => (value: unknown) => void,
 *   errors: Record<string, string>, options: object, hrefFor: (step: object) => string,
 *   email: string|null, text: (english: string, spanish: string) => string }} props
 */
export default function PitchStepFields({ slug, ...props }) {
  const Body = BODIES[slug];
  return Body ? <Body {...props} /> : null;
}
