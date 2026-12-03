import { useMemo } from 'react';
import { secondaryButtonText } from 'shared/theme';
import { useEventConfig } from '../contexts/EventConfigContext.jsx';

/**
 * The label on a button in the site's secondary color, measured on the
 * theme the page has applied (issue #1668), so the label changes with the
 * rendered palette. `textColor` is null when no label reads at 4.5:1 in
 * both modes.
 */
export function useSecondaryButtonText() {
  const { appliedTheme, publicTheme, theme } = useEventConfig();
  const source = appliedTheme ?? publicTheme ?? theme ?? null;
  return useMemo(() => secondaryButtonText(source), [source]);
}
