// A small event's title, summary, type and description in the reader's
// language (#2440). A Spanish field left empty shows the English text, and
// `lang` marks each field whose language is not the page's, so no field is
// ever blank and a screen reader reads each in its own language.
import { resolveEventText } from 'shared/contentLanguages';
import { useEventConfig } from '../../contexts/EventConfigContext.jsx';
import { usePublicLanguage } from '../../contexts/PublicLanguageContext.jsx';

/** @returns {(event: object) => { value: object, lang: (field: string) => string|undefined }} */
export function useEventText() {
  const { language } = usePublicLanguage();
  const { eventConfig } = useEventConfig();
  return (event) => {
    const { value, languages } = resolveEventText(event, language, eventConfig);
    return { value, lang: (field) => (languages[field] && languages[field] !== language ? languages[field] : undefined) };
  };
}
