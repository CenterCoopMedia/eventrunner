import { inferredHttpsDestination } from './contentDoc.js';
import { DEFAULT_LATEST_UPDATES_COUNT, MAX_LATEST_UPDATES_COUNT } from 'shared/update';

/**
 * What to write in each part of the stat contract (design brief §2.1.1),
 * available from that field’s help tooltip in the block editor. The server enforces the same
 * parts and rejects a write that misses one (functions/src/cms/blockTypes.cjs
 * statContractErrors); contentFieldHelp.test.js pins the two field sets together,
 * so the editor can never prompt for a part the server ignores, or stay
 * silent about one it demands.
 */
export const STAT_CONTRACT_HINTS = Object.freeze({
  value: 'The figure itself, as it should read. “420”, “2×”, “68%”.',
  label: 'Caption the figure in a few words. “Attendees expected”.',
  takeaway: 'State the finding in words. “Two thirds of sessions are workshops”, not “Session types”.',
  description: 'Say what the number counts, and over what period.',
  source: 'Name where the number came from, and the date you read it.',
  alt: 'Describe the finding for a screen reader. Do not describe the shape of the chart.',
});

/**
 * What to write in each part of a fact (#234), available from the field’s help tooltip in the
 * block editor. The type is not enforced on write beyond its required
 * fields; the hints exist because `label` and `value` are the registry's
 * names and "the term" and "the description" are the operator's.
 */
export const FACT_HINTS = Object.freeze({
  label: 'The term. “Where”, “Who”, “Format”.',
  value: 'The fact itself. “The main hall”, “Local newsroom staff”.',
  note: 'One line under the fact, if it needs one. An address, a way to get there.',
});

/**
 * What to write in each part of a sponsor package (#193), available from
 * the field’s help tooltip in the block editor. The package draws on the sponsors page, in
 * the section the seed names Sponsorship packages.
 */
export const SPONSOR_PACKAGE_HINTS = Object.freeze({
  name: 'The package’s name. “Presenting”, “Coffee break”.',
  price: 'As it should read, with its currency. Leave it empty to show no price.',
  limit: 'How many sponsors can take this package. Leave it empty for no limit.',
});

const destinationHelp = {
  text: 'Enter a web address such as example.org, or a page on this site such as /travel.',
  warningForValue(value) {
    const destination = inferredHttpsDestination(value);
    return destination ? `Saves as ${destination}` : '';
  },
};

const FIELD_HINTS = Object.freeze({
  text: { value: 'Write the text attendees should see in this part of the page.' },
  richtext: { value: 'Write the page text and use the toolbar to add headings, lists or links.' },
  image: {
    url: 'Choose or upload the picture for this content block.',
    darkUrl: 'Shown in place of the image when the site is dark, under the same alt text. Leave it empty to use the image in both modes.',
    alt: 'Describe the picture for people who cannot see it.',
    caption: 'Leave this blank to use the caption from the media library.',
    credit: 'Name the photographer or source here. Leave this blank to use the credit from the media library.',
    captionMode: 'Choose how the caption is shown here. Touch screens always show captions set to hover or focus. The credit stays below the image.',
    captionAlign: 'Align the caption and credit at this placement.',
    focalX: 'Choose the part of the picture to keep across a crop: 0 is the left edge and 100 is the right.',
    focalY: 'Choose the part of the picture to keep down a crop: 0 is the top edge and 100 is the bottom.',
    size: 'Set how wide the image can appear. It can shrink to fit the page on a smaller screen.',
    alignment: 'Position the image and its caption within the available space.',
  },
  map: {
    useEventVenue: 'Use the venue name, address and map link saved in Event settings.',
    embedUrl: 'In Google Maps, choose Share, then Embed a map. Paste the copied HTML or its embed link.',
    label: 'Describe what the map shows, such as “Map of the convention center”.',
    address: 'Show a street address below the map. A map that uses the event venue shows its saved address when this is blank.',
  },
  gallery: {
    images: 'Choose pictures from the media library. Each picture needs alt text. Captions and credits from the library appear below the pictures. Drag a picture or use the arrows to change the order.',
    layout: 'Grid shows every picture at once. Carousel shows several in a row that readers scroll. Slideshow shows one picture at a time.',
    label: 'Name the gallery for screen readers, such as “Photos from last year”. Leave it empty to use “Photo gallery”.',
  },
  cta: {
    label: 'Write the short action phrase shown on the button or link.',
    url: destinationHelp,
    external: 'Open this link in a new tab when it leads away from the event site.',
    size: 'Standard matches the site’s other buttons. Use Large for the one action a page is for.',
    corners: 'Site default follows the theme. Rounded softens the corners; a button never becomes a pill.',
    color: 'Colors come from the site’s theme, so the button follows light and dark mode.',
    textColor: 'Only colors that stay readable on the chosen button color are offered.',
  },
  banner: {
    heading: 'The banner’s big line, such as “Join us this spring”. Keep it short.',
    text: 'One or two sentences under the heading.',
    background: 'Picture puts a picture from the media library beside the text, with the same shaded edge as the home page. Brand color, Brand gradient and Band put the text on the theme’s colors.',
    image: 'Choose a wide picture. On a phone it shows above the text, as on the home page.',
    alt: 'Describe the picture for people who cannot see it.',
    gradient: 'Turn this off to show the picture without the shaded edge beside the text.',
    imageSize: 'How much of the banner’s width the picture takes. Site default keeps the site style’s width. On a phone the picture is always full width above the text.',
    imageSide: 'Which side of the text the picture sits on. On a phone the picture is always above the text.',
    buttonLabel: 'Optional. Add both the button text and its destination, or neither.',
    buttonUrl: destinationHelp,
  },
  stat: STAT_CONTRACT_HINTS,
  fact: FACT_HINTS,
  quote: { text: 'Use the speaker’s exact words, without quotation marks.', attribution: 'Who said it, and in what role.' },
  sponsor_package: { ...SPONSOR_PACKAGE_HINTS, benefits: 'Describe what sponsors receive with this package. Use the toolbar for a list of benefits.' },
  list_item: { text: 'Write one entry in this page’s list.' },
  latest_updates: {
    label: 'Add a heading above the links.',
    count: `Choose 1 to ${MAX_LATEST_UPDATES_COUNT} posts. The default is ${DEFAULT_LATEST_UPDATES_COUNT}.`,
  },
  faq_item: {
    question: 'Write the question attendees are likely to ask.',
    answer: 'Answer the question in plain language. Use the toolbar for links or lists.',
  },
  link_group: {
    group: 'Name the group this link belongs under.',
    label: 'Write the text attendees should select to open the link.',
    url: destinationHelp,
  },
});

export function contentFieldHelp(blockTypeId, fieldId) {
  return FIELD_HINTS[blockTypeId]?.[fieldId];
}
