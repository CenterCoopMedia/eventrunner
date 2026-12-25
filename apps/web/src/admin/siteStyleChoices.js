// The Branding choices for the public site's look and movement (#2055),
// each with a wireframe beside it (PictureChoice). The first choice of each
// is what a site that never chose shows. The preview frame beside the form
// draws the real site with the candidate choice.
// A page in the 64 by 40 frame: a headline and three lines of text.
const PAGE = [[8, 8, 30], [8, 16, 48], [8, 22, 44], [8, 28, 40]];
// Three cards in a row, as the drawing varies them.
const cards = (kind, offset = null) => [0, 1, 2].flatMap((i) => {
  const x = 5 + i * 19;
  return [
    ...(offset ? [[x + offset[0], 10 + offset[1], 16, 22, 'faint']] : []),
    [x, 10, 16, 22, kind],
    [x + 3, 15, 10],
    [x + 3, 21, 8],
  ];
});

const CHOICES = {
  movement: [
    { value: 'off', name: 'None', summary: 'The page appears as it is. Nothing moves.', shapes: PAGE },
    { value: 'gentle', name: 'Gentle', summary: 'Headlines and cards rise into place as they come into view. Numbers count up.', shapes: [[8, 8, 30], [8, 18, 48, 3, 'faint'], [8, 24, 44, 3, 'faint'], [30, 33, 4]] },
    { value: 'lively', name: 'Lively', summary: 'Gentle, with a little more travel, specks drifting behind the top of the homepage and a nudge to scroll.', shapes: [[8, 8, 30], [8, 18, 48, 3, 'faint'], [8, 26, 44, 3, 'faint'], [50, 6, 1, 0, 'dot'], [56, 12, 0.8, 0, 'dot'], [44, 4, 0.6, 0, 'dot'], [30, 34, 4]] },
  ],
  loadingScreen: [
    { value: 'off', name: 'None', summary: 'The page opens straight away.', shapes: PAGE },
    { value: 'logo', name: 'Your logo', summary: 'Your logo turns in with the event name on a reader’s first page, while it loads. A scroll, tap or key skips it.', shapes: [[32, 16, 6, 0, 'dot'], [20, 26, 24]] },
  ],
  cards: [
    { value: 'ruled', name: 'Ruled', summary: 'A thin line above each card, as now.', shapes: [0, 1, 2].flatMap((i) => [[5 + i * 19, 10, 16, 1], [5 + i * 19, 15, 12], [5 + i * 19, 21, 9]]) },
    { value: 'sketch', name: 'Sketch', summary: 'A drawn outline with rounded corners and a tinted block behind it.', shapes: cards('round', [-2, 2]) },
    { value: 'soft-shadow', name: 'Soft shadow', summary: 'A panel that floats a little above the page.', shapes: cards('outline', [0, 2]) },
  ],
  texture: [
    { value: 'flat', name: 'Flat', summary: 'A plain page color.', shapes: PAGE },
    { value: 'paper', name: 'Paper', summary: 'A faint dot grain behind the page.', shapes: [...PAGE, ...[12, 24, 36, 48].flatMap((x) => [[x, 34, 0.5, 0, 'dot'], [x + 6, 4, 0.5, 0, 'dot']])] },
    { value: 'parchment', name: 'Parchment', summary: 'A fine paper grain behind the page.', shapes: [[1, 1, 62, 38, 'faint'], ...PAGE] },
    { value: 'grid', name: 'Grid', summary: 'Light drafting lines behind the page.', shapes: [...[16, 32, 48].map((x) => [x, 1, 0.4, 38, 'faint']), ...[13, 26].map((y) => [1, y, 62, 0.4, 'faint']), ...PAGE] },
  ],
  buttons: [
    { value: 'flat', name: 'Flat', summary: 'Buttons sit on the page, as now.', shapes: [[8, 10, 30], [8, 22, 20, 8]] },
    { value: 'offset', name: 'Offset', summary: 'A solid shadow sits behind each button. It lifts under the pointer and presses in when clicked.', shapes: [[8, 10, 30], [10, 24, 20, 8, 'faint'], [8, 22, 20, 8]] },
  ],
  headlineAccent: [
    { value: 'none', name: 'None', summary: 'Headlines in your heading font only.', shapes: [[8, 12, 22, 5], [32, 12, 22, 5], [8, 24, 40]] },
    { value: 'handwritten', name: 'Handwritten', summary: 'Words of the homepage headline in a handwritten face, in your accent color. The last word, unless you name others.', shapes: [[8, 12, 22, 5], [32, 12, 22, 5, 'round'], [8, 24, 40]] },
  ],
  scheduleLayout: [
    { value: 'list', name: 'List', summary: 'One ruled line per session, with a time and track grid on wide screens, as now.', shapes: [[4, 8, 56, 1], [4, 11, 8], [16, 11, 36], [4, 20, 56, 1], [4, 23, 8], [16, 23, 30], [4, 32, 56, 1]] },
    { value: 'cards', name: 'Session cards', summary: 'Each session on a card with its format, speakers’ faces and a large start time beside it. Search, days and formats stay in one bar at the top.', shapes: [[4, 4, 56, 5, 'faint'], [4, 13, 12, 5], [20, 12, 40, 11, 'outline'], [4, 27, 12, 5], [20, 26, 40, 11, 'outline']] },
  ],
  sessionPage: [
    { value: 'save-last', name: 'Save after the description', summary: 'The link to copy stands under the title. Save, calendar and reactions follow the description, as now.', shapes: [[8, 5, 34, 5], [8, 13, 14, 5, 'outline'], [8, 22, 48], [8, 26, 44], [8, 32, 10], [22, 32, 10]] },
    { value: 'save-first', name: 'Save under the title', summary: 'Save is a button under the title, with the calendar and the link to copy beside it. Reactions follow the description.', shapes: [[8, 5, 34, 5], [8, 13, 14, 5, 'outline'], [26, 14, 10], [40, 14, 10], [8, 24, 48], [8, 28, 44], [8, 32, 40]] },
  ],
  attendeesPage: [
    { value: 'feed-first', name: 'Feed first', summary: 'The attendee feed is at the top, with the search and the names after it, as now.', shapes: [[4, 4, 36, 10, 'outline'], [4, 16, 10, 3], [4, 23, 36, 4, 'faint'], [4, 30, 30], [4, 34, 26], [46, 4, 14, 32, 'outline']] },
    { value: 'people-first', name: 'People first', summary: 'The search and the names are at the top. The attendee feed is beside them, or after them on a phone.', shapes: [[4, 4, 36, 4, 'faint'], [4, 12, 30], [4, 17, 26], [4, 22, 32], [4, 27, 24], [4, 32, 28], [46, 4, 14, 10, 'outline'], [46, 18, 14, 10, 'outline'], [46, 30, 7, 3]] },
  ],
};

/** Field → legend, in the order the form shows them. */
export const SITE_STYLE_LEGENDS = Object.freeze({
  movement: 'Movement',
  loadingScreen: 'Loading screen',
  cards: 'Cards',
  texture: 'Page background',
  buttons: 'Buttons',
  headlineAccent: 'Headline accent',
  scheduleLayout: 'Schedule layout',
  sessionPage: 'Session page',
  attendeesPage: 'Attendees page',
});

export const SITE_STYLE_CHOICES = Object.freeze(CHOICES);
