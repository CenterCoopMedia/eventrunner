### Fixed

- Sponsorship packages take as many columns as their own section's width
  holds, up to three. In a reading-width section each package was squeezed
  into a third of the narrow column, and its price overflowed (#1419).
- A term and its description (prices, facts) sit side by side only when
  their own list is wide enough, and stack in a narrow column or card
  (#1419).
- Opening a section in the page editor no longer raises a ResizeObserver
  loop error from its layout preview (#1419).
