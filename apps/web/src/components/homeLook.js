// The look of the home page below the hero (config/theme.homeLook, #2055).
// Home provides it, and the sections it draws read it, so each section has
// one component whose parts change with the look. Everywhere else the
// sections are plain. The styles are in siteLook.css under [data-home-look].
import { createContext, useContext } from 'react';
import { resolveHomeLook } from 'shared/themeAppearance';
import { useOptionalTheme } from './editorial/Motif.jsx';

export const HomeLookContext = createContext('plain');

/** Whether the section is drawn in a look other than the plain one. */
export function useHomeLook() {
  return useContext(HomeLookContext) !== 'plain';
}

/**
 * The same look on Speakers, Sponsors, Travel and Tickets: 'centered',
 * 'left', or undefined for a site with the plain home look. The page writes
 * it on its article as data-page-look, and its blocks are cards (siteLook.css).
 */
export function usePageLook() {
  const look = resolveHomeLook(useOptionalTheme());
  return look === 'plain' ? undefined : look;
}

/** Provided by the page for the blocks that turn into a card on it (the map). */
export const PageLookContext = createContext(undefined);
