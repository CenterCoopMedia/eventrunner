import { pageHeading } from 'shared/page';

// Each page's h1 text, read by the page and by its loading shape
// (components/PageShape.jsx), so the two always show the same words.
export const scheduleTitle = (page, text) => pageHeading(page) || text('Schedule', 'Programa');

// The client's title shows in Spanish only (#1900).
export const speakersTitle = (page, text, language) => (language === 'es' && pageHeading(page)) || text('Speakers', 'Ponentes');
