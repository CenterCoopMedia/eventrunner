import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { quietActionClass } from './controlClasses.js';

export const languageLabels = { en: 'English', es: 'Español' };

export default function LanguageChoice() {
  const { language, available, select, text } = usePublicLanguage();
  if (available.length < 2) return null;
  return (
    <div className="flex items-center gap-x-sm">
      <div role="group" aria-label={text('Site language', 'Idioma del sitio')} className="flex shrink-0 gap-x-2xs">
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
      {/* Beside the buttons at every width: two caption lines fit in the
          height the header holds for this row. */}
      {language === 'es' ? <p className="text-caption text-text-secondary">Puede haber textos en inglés.</p> : null}
    </div>
  );
}
