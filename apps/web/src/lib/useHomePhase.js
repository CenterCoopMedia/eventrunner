// What the home page's first screen adds during and after the event (#1731):
// one line and at most one link, chosen by the event's own dates from the
// fields the organizer filled in (config/event.homePage). There is no line when
// there is nothing to add, so a site that set none of them stays as it was.
// `running` is true while the event runs, and `started` from the first day on,
// archived events included.
import { getEventPhase } from 'shared/config/lifecycle';
import { usePublicLanguage } from '../contexts/PublicLanguageContext.jsx';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';
import { useEventClock } from '../hooks/useEventClock.js';

// The shape CtaBlock draws, so a page on this site routes in the app, an
// outside address opens a new tab, and an unpublished page draws no link.
const cta = (url, label) => (url ? { blockType: 'cta', url, label, external: true } : null);

export function useHomePhase() {
  const { eventConfig } = useEventConfig();
  const { language, text } = usePublicLanguage();
  const phase = getEventPhase(eventConfig, useEventClock());
  const homePage = eventConfig?.homePage ?? {};
  const { liveUrl, recapUrl } = homePage;
  const own = (key) => (language === 'es' && homePage[`${key}Es`]) || homePage[key];
  const recapLabel = own('recapLabel');
  const nextDates = own('nextDates');
  if (phase === 'in_progress' && liveUrl) {
    return { started: true, running: true, line: text('Happening now', 'En curso ahora'), cta: cta(liveUrl, text('Watch live', 'Ver en vivo')) };
  }
  if ((phase === 'ended' || phase === 'archived') && (recapUrl || nextDates)) {
    const thanks = text('Thank you for joining us.', 'Gracias por acompañarnos.');
    return {
      started: true,
      line: nextDates ? `${thanks} ${text('Next event:', 'Próximo evento:')} ${nextDates}` : thanks,
      cta: cta(recapUrl, recapLabel || text('See the recap', 'Ver el resumen')),
    };
  }
  return { started: ['in_progress', 'ended', 'archived'].includes(phase), running: phase === 'in_progress' };
}
