# Bundled font sets

Self-hosted `woff2` only. No font CDN request at runtime, and a client never
supplies a font URL (ADR 0001, decision 10; design brief §4). Every file here is a Latin
subset, and every face clears the four tests in brief §9:

1. It carries the SIL Open Font Licence or an equivalent libre licence.
2. It subsets to a Latin `woff2` under 60KB.
3. It stays legible at nameplate size and at `--text-h3`.
4. It holds contrast in both modes.

The generated stylesheet declares all bundled families so a published
theme can switch to any of them without a rebuild. The browser can begin
requesting the snapshot's heading, body and data faces from the HTML head.
Other bundled faces load when the page uses them. Admin uses Source Sans 3
and IBM Plex Mono for its fixed typography.

## Local fallbacks

The public font stacks try a local adjusted face after each bundled family.
The stylesheet uses only local font names for these faces. If none are
available, the rest of the stack supplies the fallback. The adjusted faces
cover Latin letters and punctuation shared with the bundled faces so other
glyphs keep their existing fallback after the web font loads.

`scripts/lib/font-fallbacks.cjs` records measurements for each family's
regular and bold faces where supplied. Measure variable fonts at weights 400
and 700. The 600-weight static IBM Plex Mono uses local bold. Size adjustment
divides the bundled font's sample advance width by that of its local
counterpart, in ems. The sample
reads “Welcome to the community conference. Find sessions, speakers, and
events for June 12 at 9:30 AM. Bienvenidos a la conferencia. Consulta las
sesiones y actividades del día.” Monospaced faces use the width of 0.
The other percentages use the bundled font's ascender, descender and line
gap, divided by its em size and the size adjustment ratio. Read the
`OS/2` typographic values when `USE_TYPO_METRICS` is set and `hhea` otherwise.
Use Liberation 2 for Arial, Times New Roman and Courier New, with compatible
metrics. For the narrow faces, use Liberation Sans Narrow Regular and Arial
Narrow Bold. Use Z003 Medium Italic for Caveat.

A bold face lists the local full names first, such as `Times New Roman
Bold`, and then the family names, such as `Times New Roman`. Chromium and
Safari on macOS match the full names. Safari on iOS matches none of the
`Bold` full names, but loads the true bold for a family name in a bold face.
Chromium loads the regular face for a family name, so the family names must
stay last.

## The faces

`Set id` is what `config/theme.fonts.<role>` names and what a preset's type map
and heading options point at. `Weights` is what the emitted `@font-face`
declares.

| File | Family | Weights | Set id | Size | Licence |
| --- | --- | --- | --- | --- | --- |
| `source-serif-4-latin.woff2` | Source Serif 4 | 400–700 var | `serif-editorial` | 50 KB | SIL OFL 1.1 |
| `source-sans-3-latin.woff2` | Source Sans 3 | 400–700 var | `sans-humanist` | 29 KB | SIL OFL 1.1 |
| `caveat-latin.woff2` | Caveat | 400 | `script-casual` | 48 KB | SIL OFL 1.1 |
| `libre-caslon-display-latin.woff2` | Libre Caslon Display | 400 | `caslon-display` | 24 KB | SIL OFL 1.1 |
| `libre-caslon-text-400-latin.woff2`, `libre-caslon-text-700-latin.woff2` | Libre Caslon Text | 400, 700 | `caslon-text` | 25 KB + 25 KB | SIL OFL 1.1 |
| `libre-baskerville-latin.woff2` | Libre Baskerville | 400–700 var | `baskerville` | 33 KB | SIL OFL 1.1 |
| `spectral-600-latin.woff2` | Spectral | 600 | `spectral` | 22 KB | SIL OFL 1.1 |
| `fraunces-latin.woff2` | Fraunces | 400–700 var | `fraunces` | 32 KB | SIL OFL 1.1 |
| `newsreader-latin.woff2` | Newsreader | 400–700 var | `newsreader` | 40 KB | SIL OFL 1.1 |
| `ibm-plex-sans-latin.woff2` | IBM Plex Sans | 400–700 var | `plex-sans` | 35 KB | SIL OFL 1.1 |
| `ibm-plex-mono-400-latin.woff2`, `ibm-plex-mono-600-latin.woff2` | IBM Plex Mono | 400, 600 | `plex-mono` | 14 KB + 15 KB | SIL OFL 1.1 |
| `archivo-condensed-latin.woff2` | Archivo (width 75) | 400–700 var | `archivo-condensed` | 33 KB | SIL OFL 1.1 |
| `merriweather-400-latin.woff2`, `merriweather-700-latin.woff2` | Merriweather | 400, 700 | `merriweather` | 47 KB + 46 KB | SIL OFL 1.1 |
| `public-sans-latin.woff2` | Public Sans | 400–700 var | `public-sans` | 24 KB | SIL OFL 1.1 |
| `cabin-latin.woff2` | Cabin | 400–700 var | `cabin` | 28 KB | SIL OFL 1.1; `OFL-cabin.txt` |
| `karrik-latin.woff2` | Karrik | 400 | `karrik` | 16 KB | SIL OFL 1.1 |
| `bagnard-latin.woff2` | Bagnard | 400 | `bagnard` | 7 KB | SIL OFL 1.1 |
| `avara-latin.woff2` | Avara | 700 | `avara` | 6 KB | SIL OFL 1.1 |
| `fragment-mono-latin.woff2` | Fragment Mono | 400 | `fragment-mono` | 17 KB | SIL OFL 1.1 |
| `besley-latin.woff2` | Besley | 400–700 var | `besley` | 33 KB | SIL OFL 1.1 |
| `vollkorn-latin.woff2` | Vollkorn | 400–700 var | `vollkorn` | 42 KB | SIL OFL 1.1 |
| `overpass-latin.woff2` | Overpass | 400–700 var | `overpass` | 28 KB | SIL OFL 1.1 |
| `overpass-mono-latin.woff2` | Overpass Mono | 400–700 var | `overpass-mono` | 21 KB | SIL OFL 1.1 |
| `libre-franklin-latin.woff2` | Libre Franklin | 400–700 var | `libre-franklin` | 27 KB | SIL OFL 1.1 |
| `young-serif-latin.woff2` | Young Serif | 400 700 (one 400 file) | `young-serif` | 18 KB | SIL OFL 1.1 |
| `playfair-display-600-latin.woff2` | Playfair Display | 600 | `playfair` | 23 KB | SIL OFL 1.1 |

## Who drew them, and where they came from

Every face is licensed under the **SIL Open Font License, Version 1.1**
(<https://openfontlicense.org>). Four of them are not on Google Fonts, so their
licence text travels with the binary in `licenses/`. Young Serif was subset
from its upstream TTF, so its licence text travels in `licenses/` too. The rest
carry the same OFL 1.1 text in their upstream Google Fonts repository.

| Family | Designer / foundry | Upstream |
| --- | --- | --- |
| Source Serif 4, Source Sans 3 | Frank Grießhammer, Paul D. Hunt (Adobe) | Google Fonts |
| Caveat | Pablo Impallari | Google Fonts |
| Libre Caslon Display, Libre Caslon Text, Libre Baskerville, Libre Franklin | Impallari Type / Pablo Impallari, Rodrigo Fuenzalida | Google Fonts |
| Spectral | Production Type | Google Fonts |
| Fraunces | Undercase Type — Phaedra Charles, Flavia Zimbardi | Google Fonts |
| Newsreader | Production Type | Google Fonts |
| IBM Plex Sans, IBM Plex Mono | Mike Abbink, Bold Monday (IBM) | Google Fonts |
| Archivo | Omnibus-Type | Google Fonts |
| Merriweather | Sorkin Type / Eben Sorkin | Google Fonts |
| Public Sans | USWDS, after Libre Franklin | Google Fonts |
| Cabin | The Cabin Project Authors | Google Fonts; `OFL-cabin.txt` |
| Besley | Indestructible Type / Owen Earl | Google Fonts |
| Vollkorn | Friedrich Althausen | Google Fonts |
| Overpass, Overpass Mono | Delve Withrington, Dave Bailey, Thomas Jockin (Red Hat) | Google Fonts |
| Karrik | Jean-Baptiste Morizot, Lucas Le Bihan (Velvetyne) | `licenses/karrik-OFL.txt` |
| Bagnard | Sébastien Sanfilippo (Love Letters) | `licenses/bagnard-OFL.txt` |
| Avara | Raphaël Bastide (Velvetyne) | `licenses/avara-OFL.txt` |
| Fragment Mono | Wei Huang | `licenses/fragment-mono-OFL.txt` |
| Young Serif | The Young Serif Project Authors (noirblancrouge) | <https://github.com/noirblancrouge/YoungSerif>; `licenses/young-serif-OFL.txt` |
| Playfair Display | The Playfair Display Project Authors (Claus Eggers Sørensen) | Google Fonts latin file, unmodified; `licenses/playfair-display-OFL.txt` |

## How a face was prepared

- **From Google Fonts.** Each file is the `latin` slice Google itself serves —
  fetched from the `fonts.googleapis.com/css2` stylesheet with a modern
  browser user agent, and taken from the block whose `unicode-range` is the
  Latin one. No re-subsetting was needed.
- **Cabin.** The NC Local addition uses Google Fonts v35's normal Latin
  slice for weights 400–700, with width fixed at 100%. Source:
  <https://fonts.gstatic.com/s/cabin/v35/u-4i0qWljRw-PfU81xCKCpdpbgZJl6Xvqdns.woff2>.
  It is 28,320 bytes, below the existing 60 KB limit.
- **Weight range.** A variable face has its `wght` axis clipped to 400–700 with
  `fonttools varLib.instancer`, so the emitted `font-weight: 400 700` is the
  truth and the file carries no weights the system can reach. Any second axis
  (optical size, width) is instanced to one value: Archivo is pinned to
  `wdth=75`, the condensed cut the map-label option asks for.
- **Static families.** Where the family has no `wght` axis, each weight the
  system uses ships as its own file, and `@font-face` declares that exact
  weight. Merriweather ships as two statics rather than one variable: Its
  variable Latin subset is 94 KB, over the 60 KB bar, and two 47 KB statics
  clear it.
- **Not on Google Fonts.** Karrik, Bagnard, Avara, and Fragment Mono were
  subset from the foundry's own `woff2` with
  `pyftsubset --flavor=woff2 --layout-features='*' --no-hinting --desubroutinize`
  over the standard Latin unicode range.
- **Young Serif.** Subset from the upstream static `YoungSerif-Regular.ttf`
  with the same `pyftsubset` options, over the Latin range Google Fonts
  serves. It has one static weight, 400. Its `@font-face` declares
  `400 700` so a bold heading uses the real glyphs, not a synthesized bold.
  Its one local fallback covers `400 700` with the regular metrics.

## Adding a face

Adding a font set is a deliberate, reviewable pull request:

1. Add the `woff2` here, Latin-subset and under 60 KB.
2. Add the row above, with the designer, the licence, and how it was prepared.
3. Add the set id to `THEME_FONT_SET_IDS` (the allowlist the server
   validates against) and its stack to `THEME_FONT_STACKS`, both in
   `packages/shared/src/theme.cjs`; the site generator, the browser runtime
   and email headings read that stack. Add the family and the faces to emit
   to `FONT_SETS` in `scripts/lib/theme.cjs`. `themeRuntime.parity.test.js`
   fails if the generator's set ids drift from the shared ones.
4. Add the measured local fallbacks and restrict their glyph range to the
   intersection of the bundled faces in the set.
5. Point a preset's type map or one of its heading options at the set id.
