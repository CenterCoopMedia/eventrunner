import { pageHeading } from 'shared/page';

// Each page's h1 text, read by the page and by its loading shape
// (components/PageShape.jsx), so the two always show the same words. The
// client's title shows in both languages; the page record holds the English
// title and its Spanish variant (#1900).
export const scheduleTitle = (page, text) => pageHeading(page) || text('Schedule', 'Programa');
export const speakersTitle = (page, text) => pageHeading(page) || text('Speakers', 'Ponentes');
// The way back from a sponsor's page. The Spanish keeps the title's own case.
export const backToSponsors = (page, text) => {
  const title = pageHeading(page);
  return text(`Back to ${(title || 'Sponsors').toLowerCase()}`, `Volver a ${title || 'patrocinadores'}`);
};
export const updatesTitle = (page, text) => pageHeading(page) || text('Updates', 'Novedades');
