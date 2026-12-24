// The look of the home page below the hero (config/theme.homeLook, #2055).
// Home provides it, and the sections it draws read it, so each section has
// one component whose parts change with the look. Everywhere else the
// sections are plain. The styles are in siteLook.css under [data-home-look].
import { createContext, useContext } from 'react';

export const HomeLookContext = createContext('plain');

/** Whether the section is drawn in a look other than the plain one. */
export function useHomeLook() {
  return useContext(HomeLookContext) !== 'plain';
}
