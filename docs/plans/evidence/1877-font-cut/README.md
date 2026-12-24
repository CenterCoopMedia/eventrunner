# Evidence: smaller theme fonts (#1877)

These checks compared the demo build (`VITE_DEMO_MODE=1`) with the fonts first
committed here against the same build with the fonts `scripts/fonts/build-fonts.py`
makes. They ran in light mode at scale 1, in headless Chromium. The screenshots
are kept outside the repository.

- **First screen:** the home page's first screen for `nclocal` (Merriweather
  and Cabin), `broadsheet` (Libre Caslon and Source Serif 4) and `zine`
  (Karrik, Source Sans 3 and Fragment Mono), at 390 and 1440 px wide. No pixel
  differs, except 3 in `broadsheet` at 1440.
- **Line breaks:** every text node of the specimen book was compared in all 8 styles at 390 and 1440 px.
  - Each node has the same number of lines, at the same height, with the same width, before and after.
  - The only changes were in the loading animation's `&` (`aria-hidden`, with animated letter spacing), not in text.
- **Hinting on Windows:** 14 px text in headless Chrome 159 on Windows (a4000,
  fleet account, scale 100%), zoomed 5x, hinted and unhinted, for Libre Caslon
  Text, IBM Plex Sans and Spectral. The unhinted text is a little softer, so
  every file keeps its hinting.
- **Bench** (rehearsal settings: 150 ms, 1.6 Mbps, no CPU slowdown, 390×844 at
  DPR 3; 5 alternated runs per arm, medians): LCP on `/` went from 2294 to
  2160 ms and on `/schedule` from 2338 to 2190 ms. CLS was 0 in every run.
