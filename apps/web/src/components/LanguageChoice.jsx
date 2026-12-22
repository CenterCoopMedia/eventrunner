import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { quietActionClass } from './controlClasses.js';

export const languageLabels = { en: 'English', es: 'Español' };

export default function LanguageChoice() {
  const { language, available, select, text } = usePublicLanguage();
  if (available.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-sm">
      <div role="group" aria-label={text('Site language', 'Idioma del sitio')} className="flex flex-wrap gap-x-2xs">
        {available.map((option) => (
          <button
            key={option}
            type="button"
            lang={option}
            aria-pressed={language === option}
            className={`${quietActionClass} aria-pressed:font-semibold aria-pressed:underline`}
            onClick={() => select(option)}
          >
            {languageLabels[option]}
          </button>
        ))}
      </div>
      {/* The note takes the width left beside the buttons: two caption lines
          fit in the height the header holds for this row. It wraps below
          them only at large text sizes. */}
      {language === 'es' ? <p className="flex-1 text-caption text-text-secondary">Puede haber textos en inglés.</p> : null}
    </div>
  );
}
