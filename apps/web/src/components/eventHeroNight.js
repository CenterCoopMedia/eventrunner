// The hero picture made for dark (#2055) is no plate: on a dark page it
// loses the hairline edge and fades into the dark ground, softest toward
// the copy. EventHero renders these rules in a <style> only when it has a
// night picture, so they paint with the picture in the prerendered page
// and no other site downloads them. They sit in no cascade layer, so they
// win over the hero's layered rules. The full-image layout melts under its
// scrim. No character here is one the server render escapes, so the
// prerendered text and the client's match. The motion contract reads this
// stylesheet too (motionContract.test.js).
const DARK = ':root[data-mode=dark] .event-hero--night';
const SPLIT = `${DARK}:not(.event-hero--image, .event-hero--band) .event-hero__art`;
const TOP_AND_BOTTOM = 'linear-gradient(transparent, black 14%, black 86%, transparent)';
const mask = (value) => `-webkit-mask-image: ${value}; mask-image: ${value};`;

export const NIGHT_EDGE_CSS = [
  `${DARK} .event-hero__art { border: 0 }`,
  `${DARK}.event-hero--band .event-hero__art { ${mask(TOP_AND_BOTTOM)} }`,
  `${SPLIT} { ${mask(`linear-gradient(90deg, transparent, black 40%), ${TOP_AND_BOTTOM}`)} -webkit-mask-composite: source-in; mask-composite: intersect }`,
  // Above the copy on a phone, the split picture fades down into it.
  `@media (max-width: 639px) { ${SPLIT} { ${mask('linear-gradient(black 55%, transparent)')} } }`,
].join(' ');
