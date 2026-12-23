import { lazy, Suspense, useState } from 'react';
import { useHref, useLocation, useNavigate } from 'react-router';
import LoadingState from '../components/LoadingState.jsx';
import { useContent } from './ContentContext.jsx';
import { useEventConfig } from './EventConfigContext.jsx';
import { englishLanguage, isAdminRoute, LanguageContext, usePublicLanguage } from './PublicLanguageContext.jsx';

const spanishWait = { ...englishLanguage, language: 'es', text: (_en, es) => es };
const PublicLanguageRuntime = lazy(() => import('./PublicLanguageRuntime.jsx'));

// The loader only checks whether it might need the resolver. The runtime
// validates the complete event setting before it selects an available locale.
export function mayHaveSpanish(eventConfig) {
  const available = eventConfig?.contentLanguages?.available;
  return Array.isArray(available) && available.includes('es');
}

export function PublicLanguageProvider({ children }) {
  const { eventConfig } = useEventConfig();
  const { pathname, search } = useLocation();
  const rootHref = useHref('/');
  const navigate = useNavigate();
  const [published, setPublished] = useState(null);
  // The server served this document in Spanish (functions/src/public/og.cjs).
  // The page waits for its Spanish text, which loads apart from the first
  // script: drawn in English first, its rows wrap again and move (#2225).
  // A page whose record text stays English says so in `lang` and names its
  // own words' language apart. An account page comes from one English
  // shell, so there the address says it.
  const [opensInSpanish] = useState(() => [globalThis.document?.documentElement.lang,
    globalThis.document?.documentElement.dataset.pageLanguage].includes('es')
    || (mayHaveSpanish(eventConfig) && new URLSearchParams(search).get('lang') === 'es'));
  const isAdmin = isAdminRoute(pathname);
  const needsRuntime = published !== null || (!isAdmin
    && (opensInSpanish || mayHaveSpanish(eventConfig) || new URLSearchParams(search).has('lang')));
  const value = isAdmin ? englishLanguage : { ...(published ?? englishLanguage), rootHref, navigate };
  return (
    <LanguageContext.Provider value={value}>
      {opensInSpanish && needsRuntime && !published
        ? (
          <LanguageContext.Provider value={spanishWait}>
            <main className="stage py-xl"><LoadingState pageLoad rows={0} label="Cargando…" /></main>
          </LanguageContext.Provider>
        )
        : children}
      {needsRuntime ? (
        <Suspense fallback={null}><PublicLanguageRuntime onChange={setPublished} /></Suspense>
      ) : null}
    </LanguageContext.Provider>
  );
}

// Admin keeps the original getters. A new live record replaces any
// projection of its predecessor while the reader projects the new source.
export function usePublicContent() {
  const content = useContent();
  const { sourceContent, localizedContent } = usePublicLanguage();
  return sourceContent === content ? localizedContent : content;
}
