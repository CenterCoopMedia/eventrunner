### Fixed

- Sponsorship packages take as many columns as their own section's width
  holds, up to three. In a reading-width section each package was squeezed
  into a third of the narrow column, and its price overflowed (#1419).
- A term and its description (prices, facts) sit side by side only when
  their own list is wide enough, and stack in a narrow column or card.
- Client error reports skip the browser's ResizeObserver loop notice, which
  the section layout preview raised in the page editor (#1419).
