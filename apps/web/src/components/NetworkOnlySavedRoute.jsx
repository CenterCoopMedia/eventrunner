import { useEffect, useRef } from 'react';
import { useOnline } from '../hooks/useOnline.js';
import { siteAnswers } from '../lib/chunkReload.js';
import { primaryActionClass } from './controlClasses.js';

/**
 * A page that the saved copy does not hold, such as the tickets. With a
 * connection it opens from the network. With none it says so, and opens when
 * the signal is back and the site answers.
 *
 * It stands outside the public language provider, so the address gives the
 * language. An effect sets it on the document: the provider restores the
 * document's language in its own effect when it leaves.
 */
export default function NetworkOnlySavedRoute({ search }) {
  const online = useOnline();
  const lostSignal = useRef(!online);
  const language = new URLSearchParams(search).get('lang') === 'es' ? 'es' : 'en';
  const text = (en, es) => (language === 'es' ? es : en);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  // A reload, because replacing an address that has a # part only scrolls.
  useEffect(() => {
    if (!online) { lostSignal.current = true; return undefined; }
    if (!lostSignal.current) { location.reload(); return undefined; }
    let shown = true;
    void siteAnswers().then((answers) => { if (shown && answers) location.reload(); });
    return () => { shown = false; };
  }, [online]);
  return (
    <main className="stage py-xl">
      <h1 className="font-heading text-h2">{text('This page needs a connection', 'Esta página necesita conexión')}</h1>
      {online
        ? <a href={location.href} className={primaryActionClass}>{text('Open this page', 'Abrir esta página')}</a>
        : <p className="mt-md text-body">{text('It opens when the signal is back.', 'Se abrirá cuando vuelva la señal.')}</p>}{' '}
      <a href={`${import.meta.env.BASE_URL}${language === 'es' ? '?lang=es' : ''}`} className={primaryActionClass}>{text('Open saved home', 'Abrir el inicio guardado')}</a>
    </main>
  );
}
