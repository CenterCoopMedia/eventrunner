import { pageHeading } from 'shared/page';

// Each page's h1 text, read by the page and by its loading shape
// (components/PageShape.jsx), so the two always show the same words. The
// client's title shows in both languages; the page record holds the English
// title and its Spanish variant (#1900).
export const scheduleTitle = (page, text) => pageHeading(page) || text('Schedule', 'Programa');
export const speakersTitle = (page, text) => pageHeading(page) || text('Speakers', 'Ponentes');
export const updatesTitle = (page, text) => pageHeading(page) || text('Updates', 'Novedades');
