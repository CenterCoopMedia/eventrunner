// The words an organizer writes for one email (#2356), in each language of the
// site. A blank field sends the shipped words, which it shows as its placeholder.
import { useId } from 'react';
import { contentLanguages } from 'shared/contentLanguages';
import { EMAIL_WORDS, emailWordKey } from 'shared/emailDesign';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { TextAreaField, TextField, fieldHintClass } from './formControls.jsx';

const EMAILS = {
  signup: { title: 'Words of the sign-up email', names: 'the title of the small event', facts: 'The date, the place and the links', closingRows: 3 },
  order: { title: 'Words of the ticket order email', names: 'the name of your event', facts: 'The order, the total and the links', closingRows: 5 },
};
const LANGUAGES = { en: 'In English', es: 'In Spanish' };

/**
 * @param {{ kind: 'signup'|'order', email: object, blank?: object, errors: Record<string, string>,
 *   disabled: boolean, onChange: (fields: object, language: string) => void }} props
 *   `blank` holds what a blank field sends, by language
 */
export default function EmailWordsFields({ kind, email, blank, errors, disabled, onChange }) {
  const headingId = useId();
  const { available } = contentLanguages(useEventConfig().eventConfig);
  const { title, names, facts, closingRows } = EMAILS[kind];
  return (
    <fieldset disabled={disabled} aria-labelledby={headingId} className="m-0 flex min-w-0 flex-col gap-md border-0 p-0">
      <div>
        <h3 id={headingId} className="text-admin-base font-semibold text-admin-ink">{title}</h3>
        <p className={fieldHintClass}>
          {`A blank field sends the words you see in it. ${facts} are always in the email. Write {{${EMAIL_WORDS[kind]}}} to show ${names}.`}
        </p>
        {blank?.earlier ? (
          <p className={fieldHintClass}>This email has its own text, saved earlier. It sends that text while the opening and closing words are blank. Words that you write there replace it.</p>
        ) : null}
      </div>
      {available.map((language) => {
        const field = (name) => {
          const key = emailWordKey(kind, language, name);
          return {
            value: email[key] ?? '', error: errors[key], placeholder: blank?.[language][name] ?? '',
            onChange: (value) => onChange({ [key]: value }, language),
          };
        };
        const fields = (
          <>
            <TextField {...field('subject')} label="Subject" />
            <TextAreaField {...field('opening')} label="Opening words" rows={3} />
            <TextAreaField {...field('closing')} label="Closing words" rows={closingRows} />
          </>
        );
        return available.length > 1 ? (
          <fieldset key={language} className="m-0 flex min-w-0 flex-col gap-sm border-0 p-0">
            <legend className="mb-2xs p-0 text-admin-sm font-semibold text-admin-ink">{LANGUAGES[language]}</legend>
            {fields}
          </fieldset>
        ) : <div key={language} className="flex min-w-0 flex-col gap-sm">{fields}</div>;
      })}
    </fieldset>
  );
}
