import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { controlStateClass, quietActionClass } from './controlClasses.js';

export const languageLabels = { en: 'English', es: 'Español' };
const shortNames = { en: 'EN, English', es: 'ES, español' };

// `short` is the header's own (#2055), beside or under the ticket button: EN and ES in one
// segmented control, so the pair is one outline with a hairline inside. The
// name read aloud starts with the letters shown, so voice control finds the button
// by what is on it, and then says the language in its own words.
export default function LanguageChoice({ short = false }) {
  const { language, available, select, text } = usePublicLanguage();
  if (available.length < 2) return null;
  return (
    <div className={short ? undefined : 'flex flex-wrap items-center gap-x-sm'}>
      <div role="group" aria-label={text('Site language', 'Idioma del sitio')} className={short ? 'segmented w-full' : 'flex flex-wrap gap-x-2xs'}>
        {available.map((option) => (
          <button
            key={option}
            type="button"
            lang={option}
            aria-pressed={language === option}
            aria-label={short ? shortNames[option] : undefined}
            className={short ? `${controlStateClass} segmented__option touch-target font-data text-caption aria-pressed:font-semibold aria-pressed:underline` : `${quietActionClass} aria-pressed:font-semibold aria-pressed:underline`}
            onClick={() => select(option)}
          >
            {short ? option.toUpperCase() : languageLabels[option]}
          </button>
        ))}
      </div>
      {/* The note takes the width left beside the buttons: two caption lines
          fit in the height the header holds for this row. It wraps below
          them only at large text sizes. */}
      {!short && language === 'es' ? <p className="flex-1 text-caption text-text-secondary">Puede haber textos en inglés.</p> : null}
    </div>
  );
}
