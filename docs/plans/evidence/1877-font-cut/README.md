# Evidence: smaller theme fonts (#1877)

These are captures of the demo build (`VITE_DEMO_MODE=1`). Each capture was taken twice:
once with the fonts first committed here, and once with the fonts
`scripts/fonts/build-fonts.py` makes. The captures are in light mode at scale 1, in headless Chromium.

- **`<style>--light--<width>--before-after.png`:** the home page's first screen.
  The image shows the old fonts on the left and the new fonts on the right, for
  `nclocal` (Merriweather and Cabin), `broadsheet` (Libre Caslon and Source
  Serif 4) and `zine` (Karrik, Source Sans 3 and Fragment Mono), at 390 and 1440
  px wide. No pixel differs, except 3 in `broadsheet` at 1440.
- **Line breaks:** every text node of the specimen book was compared in all 8 styles at 390 and 1440 px.
  - Each node has the same number of lines, at the same height, with the same width, before and after.
  - The only changes were in the loading animation's `&` (`aria-hidden`, with animated letter spacing), not in text.
- **`windows-hinting--14px--hinted-over-unhinted.png`:** 14 px text in headless Chrome 159 on Windows
  (a4000, fleet account, scale 100%), zoomed 5x.
  - Each pair shows the hinted file on top and the unhinted one below, for Libre Caslon Text, IBM Plex Sans and Spectral.
  - The unhinted text is a little softer, so every file keeps its hinting.
