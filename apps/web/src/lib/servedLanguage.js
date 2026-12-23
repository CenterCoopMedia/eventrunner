// The server served this document in Spanish (functions/src/public/og.cjs).
// A page whose record text stays English says `lang="en"` and names the
// language of its own words in `data-page-language`.
export function servedInSpanish() {
  const root = globalThis.document?.documentElement;
  return root?.lang === 'es' || root?.dataset.pageLanguage === 'es';
}
