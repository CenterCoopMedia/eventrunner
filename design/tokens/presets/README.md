# The site style catalog

<!-- GENERATED FILE - do not edit by hand.
     Source: design/tokens/presets/*.json.
     Regenerate: node scripts/build-preset-catalog.cjs
     scripts/build-preset-catalog.test.cjs fails when this is stale. -->

This catalog lists each site style, its default configuration, and the options
staff can select. Runtime values are in `packages/shared/src/presetCatalog.cjs`
and `packages/shared/src/presetRemaps.cjs`.
Admin labels and explanations are in `apps/web/src/admin/presetCopy.js`.
All four outputs are generated from the same JSON source files.

The picker uses the order shown below. A new deployment starts with Institutional.
Each style includes one default configuration. Options marked *default* are selected
when staff choose the style.

Design rationale is in `docs/plans/2026-08-27-preset-visual-stories.md`.
Implementation requirements are in `docs/plans/2026-08-27-design-system-overhaul.md`.

## Institutional

`data-theme="civic"`

A formal, accessible layout with clear hierarchy, restrained decoration, and large control targets.

Use this style for universities, public agencies, and organizations with formal accessibility requirements.

| | |
|---|---|
| Headings | `merriweather` |
| Body | `public-sans` |
| Data | `public-sans` |
| Figures and code | `plex-mono` |
| Corners | small |
| Surface | flat |
| Density | comfortable |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale source: docs/plans/2026-08-27-preset-visual-stories.md, page 4.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately. Institutional uses the highest contrast targets among the six styles.

**first-class-note.** All six styles are complete and supported. Each has one default configuration. scripts/build-preset-catalog.cjs defines the picker order.

**default-note.** A new deployment starts with Institutional because it uses the simplest layout and the strongest accessibility defaults. Clients can select any other style.

**palette-words-light.** document off-white, statute near-black, restrained civic blue, form-grey rule, hearing-room slate, plain caution amber, plain confirm green, record grey

**palette-words-dark.** evening-office neutral, high-contrast bone text, retuned civic blue, lamp-grey rule, night slate, caution amber held bright, confirm green held bright, archive grey

**font-note.** Uses Merriweather for headings, Public Sans for body text and labels, and IBM Plex Mono for times, room codes, and identifiers.

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The schedule uses comfortable vertical padding and the data font for folio text. The definition list widens its term column for the long labels a public notice carries. The pull quote keeps the plain ruled form with a rule at its inline start, like a quoted minute. A table takes the full hairline grid, like a posted schedule. The timeline, the progress bar and the notice bar keep the contract defaults. The other wave 2 devices (the avatar, the dropzone, the repeater, the count, the legend, the state marker, the byline) keep the contract defaults: a public notice adds no treatment of its own. On a home page with cards the days are the rows of a posted agenda, the counts are in the value face, and the cards have a thin grey edge.

### Heading face: `headingFace`

Choose the heading typeface.

- **Merriweather** *(default)*: Uses the standard USWDS serif and sans pairing. It gives headings more weight while Public Sans keeps body text and controls clear.
- **Source Serif 4**: Uses a lighter serif for headings. It suits universities and cultural organizations that need a less formal tone.
- **Public Sans bold**: Uses one sans-serif family for headings, body text, labels, and data. This is the simplest type hierarchy.

### Header style: `nameplate`

Choose the site header layout.

- **Institutional letterhead** *(default)*: Places the event name first and the organization line below it. Use it for a formal single-organization event.
- **Two-part lockup**: Places the logo at the left and the event details at the right. A vertical rule separates the two parts.
- **Compact standing head**: Reduces the header size on content-heavy pages so the page title appears sooner.

### Schedule style: `component`

Choose the schedule layout.

- **Posted agenda** *(default)*: Uses fixed columns, hairline row rules, and tabular figures. It keeps the same order at each screen width.
- **Numbered agenda**: Adds plain sequence numbers to the schedule. The numbers are not zero-padded.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst**: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain** *(default)*: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Ruled minute** *(default)*: Sets the quote between two hairlines with a strong rule at its start, like a quoted minute.
- **Plain rules**: Sets the quote between two hairlines with no side rule.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Ruled entries** *(default)*: Sets square portraits and rules each entry at the hairline.
- **Portrait plates**: Sets taller portraits on the alternate ground and gives each index row more room.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio** *(default)*: Draws the section rule with the folio at the far end of the heading line.
- **Rule only**: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head**: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid** *(default)*: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Newsroom

`data-theme="newsroom"`

A modern editorial layout with strong section rules, compact data, and restrained color.

Use this style for publications, media conferences, and newsroom events.

| | |
|---|---|
| Headings | `fraunces` |
| Body | `newsreader` |
| Data | `plex-sans` |
| Figures and code | `plex-mono` |
| Corners | small |
| Surface | flat |
| Density | comfortable |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale source: docs/plans/2026-08-27-preset-visual-stories.md, page 2.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**first-class-note.** All six styles are complete and supported. Each has one default configuration.

**palette-words-light.** cool newsprint white, desk black, one saturated editorial accent, muted data slate, hairline silver, section-rule graphite, caption grey, archive fog

**palette-words-dark.** charcoal desk, screen-lit soft white, night-retuned editorial accent, dimmed data slate, graphite rule, ash grey, low-lamp caption grey, archive slate

**font-note.** Uses Fraunces for headings, Newsreader for body text, Plex Sans for labels and data, and Plex Mono for figures and identifiers.

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The style uses the data font for folio text and a strong rule below each section heading. The definition list keeps the data face for its terms in a wide column. The pull quote sits between strong rules with a large opening mark. An urgent notice takes the nameplate rule, and table heads are set in small capitals over a strong rule. The standfirst is set in the heading typeface at regular weight. On a home page with cards one strong rule opens each section, there are no boxes, and the numbers are in the value face.

### Heading face: `headingFace`

Choose the headline typeface.

- **Fraunces** *(default)*: Uses a distinctive soft-serif heading face. It separates headlines from Newsreader body text and Plex data text.
- **Newsreader at display weights**: Uses Newsreader for both headings and body text. This creates a quieter and more traditional publication style.
- **Archivo bold condensed**: Uses condensed sans-serif headlines. It fits longer titles in less vertical space and increases visual contrast.

### Header style: `nameplate`

Choose the masthead layout.

- **Rule-bounded bar** *(default)*: Places the event name at the left and dates at the right. A strong rule closes the header.
- **Stacked with a deck**: Places the event name above a short factual description. A hairline rule closes the header.
- **Section-aware bar**: Uses a smaller running header for inner pages and keeps the active section visible.

### Schedule style: `component`

Choose the schedule row style.

- **Hairline row** *(default)*: Uses one row for the title, time, track, and speaker. Hairline rules separate the rows.
- **Lead and rest**: Makes the first session larger than the remaining sessions. Use it when one session must lead the list.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst** *(default)*: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Ruled with an opening mark** *(default)*: Sets the quote between strong rules with a large opening mark in the heading typeface.
- **Side rule**: Sets the quote beside one strong rule with no rules above or below; the quotation marks sit inline around the sentence.
- **Opening mark only**: Sets the quote with the large opening mark and no rules.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Portrait shelf** *(default)*: Sets square portraits on the alternate ground, ruled at the hairline.
- **Tall portraits**: Sets portraits at three by four, like a profile picture in a print feature.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio** *(default)*: Draws the section rule with the folio at the far end of the heading line.
- **Rule only**: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head** *(default)*: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Broadsheet

`data-theme="broadsheet"`

A newspaper layout with large serif headings, strong rules, and dense programme listings.

Use this style for formal programmes, anniversary editions, and events that need a traditional newspaper layout.

| | |
|---|---|
| Headings | `caslon-display` |
| Body | `caslon-text` |
| Data | `serif-editorial` |
| Figures and code | `serif-editorial` |
| Corners | sharp |
| Surface | flat |
| Density | tight |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale source: docs/plans/2026-08-27-preset-visual-stories.md, page 1.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**first-class-note.** All six styles are complete and supported. Each has one default configuration.

**palette-words-light.** newsprint white, press black, deep ink-blue, warm rule grey, gutter grey, agate grey, margin white, archive grey

**palette-words-dark.** late-edition charcoal, warm bone type, lifted ink-blue, smoke-grey rule, banked ink, press-room grey, dim agate grey, muted archive grey

**font-note.** Uses serif type for headings, body text, programme data, and figures. The data roles use compact editorial type instead of a typewriter face.

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The schedule uses tight vertical padding and the data font for folio text. The definition list sets its terms in italic. The pull quote is centred between hairlines with a large opening mark and a small-capitals attribution. The timeline spine is a column rule at the strong width, the progress bar is a hairline-thin ink bar, the notice bar sits on the page ground, and tables take the full hairline grid with small-capitals heads. The avatar and the portraits take square corners with the initial in the full ink, the byline is set in small capitals, and the standfirst is italic.

### Heading face: `headingFace`

Choose the masthead typeface.

- **Libre Caslon Display** *(default)*: Uses a high-contrast display serif for the most traditional masthead.
- **Libre Baskerville**: Uses a more open serif with even letter shapes. It keeps a formal tone and improves clarity at smaller sizes.
- **Spectral semibold**: Uses a contemporary serif with strong screen rendering. It keeps the formal hierarchy without an antique appearance.

### Header style: `nameplate`

Choose the masthead layout.

- **Full measure** *(default)*: Runs the event name across the full content width. The edition line appears below the nameplate rule.
- **Centred with a double rule**: Centers the event name between two rules. Use it for a formal or commemorative edition.
- **Compact left with a standing edition line**: Uses a smaller left-aligned masthead and places the edition line beside it. Use it on inner pages.

### Schedule style: `component`

Choose the programme density.

- **Ruled programme** *(default)*: Uses hairline rows and a separate time column at the standard body leading.
- **Agate block**: Reduces type size, row leading, and vertical padding to fit more sessions on one page.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap** *(default)*: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst**: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Centred with an opening mark** *(default)*: Centres the quote between hairlines with a large opening mark and a small-capitals attribution.
- **Column rule**: Sets the quote beside one hairline, like a boxed paragraph in a column, with the quotation marks inline around the sentence.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Agate directory** *(default)*: Sets square portraits and tight index rows, like a newspaper directory.
- **Plate portraits**: Sets tall portraits between strong rules, like a photograph page.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio** *(default)*: Draws the section rule with the folio at the far end of the heading line.
- **Rule only**: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head**: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid** *(default)*: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Atlas

`data-theme="atlas"`

A navigation-focused layout with map grids, route marks, and compact schedule data.

Use this style for multi-venue events, city festivals, and events where visitors move between locations.

| | |
|---|---|
| Headings | `overpass` |
| Body | `libre-franklin` |
| Data | `overpass-mono` |
| Figures and code | `overpass-mono` |
| Corners | sharp |
| Surface | flat |
| Density | tight |
| Illustrations | cartographic |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale source: docs/plans/2026-08-27-preset-visual-stories.md, page 6.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**safety-note.** Each route uses a letter and a name. Color is an additional signal and is never the only identifier.

**first-class-note.** All six styles are complete and supported. Each has one default configuration.

**palette-words-light.** surveyor's paper, india ink, route red, contour grey, graticule pale blue, key-box white, platform slate, benchmark silver

**palette-words-dark.** deep slate ground, cool white ink, lit route marker, sunken contour grey, felt-grid blue, map-case grey, signal-white label, night platform blue

**font-note.** Uses Overpass for headings, Libre Franklin for body text, and Overpass Mono for schedule data, coordinates, and identifiers.

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The schedule trace connects entries vertically. The grid remains below hairline contrast. Other styles set the trace width to zero. The definition list sets its terms as a map key: the monospaced font in capitals in a narrow column. The pull quote takes a strong rule at its inline start, like a route line, and no rules above or below. The timeline draws a station stop on its spine, the progress bar is a thin route line, the notice word and table heads are set in the monospaced font in capitals, and tables take the departure board grid. The avatar takes a strong frame, the dropzone a solid rule, the legend, the state marker and the byline the monospaced font, and the standfirst the sign typeface at regular weight.

### Heading face: `headingFace`

Choose the sign typeface. Body text stays Libre Franklin. Data stays Overpass Mono.

**bar-note.** Each option must remain clear at masthead size, heading level three, and inside a route mark.

- **Overpass** *(default)*: Uses a road-sign typeface for headings, route marks, and location names.
- **Libre Franklin extrabold**: Uses the body typeface at a heavier weight for headings. This reduces the number of type families in the layout.
- **Archivo Condensed**: Uses condensed headings to fit long location and route names in limited space.

### Header style: `nameplate`

Choose the title-block layout.

- **Corner title block** *(default)*: Places the event name, city, and dates in a framed corner block with coordinate marks.
- **Sheet header with a scale line**: Uses an unframed header with a scale-line rule and puts the date range on the same line.
- **Departure board header**: Uses a strong header rule and stacked event details. Use it when schedule movement matters more than map detail.

### Schedule style: `component`

Choose the schedule map.

- **Departure board** *(default)*: Places times in the left column and keeps the coordinate grid behind the schedule.
- **Line diagram**: Removes the grid and links the day as one vertical route. Rows use more line spacing.
- **Gazetteer list**: Removes the grid and uses a compact place index. Use it when visitors choose a location before a time.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst**: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain** *(default)*: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Route line** *(default)*: Sets the quote beside one strong rule, like a route on the map, with the attribution in the monospaced font.
- **Boxed sign**: Sets the quote between strong rules above and below with the strong rule at its start, like a sign.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Gazetteer** *(default)*: Sets square portraits with tight index rows, like a place index.
- **Station index**: Sets tall portraits and rules each entry at the strong width, like a departure board.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio** *(default)*: Draws the section rule with the folio at the far end of the heading line.
- **Rule only**: Draws the section rule and hides the folio beside the heading.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head**: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid** *(default)*: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Field Guide

`data-theme="field-guide"`

A natural-history layout with serif type, line drawings, specimen labels, and optional paper texture.

Use this style for environmental events, science programs, and regional gatherings.

| | |
|---|---|
| Headings | `besley` |
| Body | `vollkorn` |
| Data | `plex-mono` |
| Figures and code | `plex-mono` |
| Corners | sharp |
| Surface | flat |
| Density | comfortable |
| Illustrations | botanical |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale source: docs/plans/2026-08-27-preset-visual-stories.md, page 5.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately. The neutral ground keeps the botanical line drawings clear.

**first-class-note.** All six styles are complete and supported. Each has one default configuration.

**palette-words-light.** near-neutral plate stock with a trace of warmth, soft bark ink, deep leaf green, muted clay, lichen-grey rule, herbarium cream, pressed archive, pencil grey

**palette-words-dark.** near-neutral night ground with a trace of warmth, bone-white text, lifted moss green, lifted clay, moth-grey rule, lantern warmth, nocturne slate, faded field-note grey

**ground-note.** The light and dark surfaces stay close to neutral so client logos do not compete with a brown ground. Leaf green and clay provide the main color accents.

**font-note.** Uses Besley for headings, Vollkorn for body text, and IBM Plex Mono for labels, data, and identifiers.

**shape-note.** Flat texture is the default. A client can enable the light paper texture in the advanced settings.

**motif-note.** Botanical line drawings are enabled by default. The site can show them in the masthead mark, masthead divider, and public empty state. A client logo replaces the masthead mark. Clients can select no illustrations or the fauna set.

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The style uses a hairline plate frame, visible specimen-label rules, visible field names, the data font for folio text, and no marginalia by default. The definition list sets its terms as label keys in the monospaced font. The pull quote takes a hairline at its inline start, like a field note, and no rules above or below. The timeline tick is longer, the progress fill is clay, the notice word and table heads are label keys in the monospaced font, and a table head is ruled at the hairline. The avatar takes square corners, the legend and the byline the monospaced font, and the standfirst is italic. On a home page with cards a day is a specimen label with its number in roman numerals and a thin single edge; the double rule stays with plates.

### Heading face: `headingFace`

Choose the plate-caption typeface. Body text stays Vollkorn. Data stays IBM Plex Mono.

- **Besley** *(default)*: Uses a heavy slab serif for headings and plate captions. It remains clear beside line drawings.
- **Vollkorn bold at display size**: Uses Vollkorn for both headings and body text. This reduces the number of type families and gives the layout a quieter tone.
- **Spectral semibold**: Uses a finer serif for headings. It suits research, museum, and academic events.

### Header style: `nameplate`

Choose the title-page layout.

**default-note.** The framed title page is the default on the home page. Inner pages use the compact header. Clients can select the unframed option for text-heavy events.

- **Framed title page** *(default)*: Centers the event name and dates inside a hairline frame. The selected illustration appears above the name.
- **Ruled title, no frame**: Left-aligns the event name and removes the frame. Use it for text-heavy pages.
- **Plate and label**: Pairs the title with a line drawing and a compact metadata row.

### Schedule style: `component`

Choose the session-label layout.

- **Specimen label** *(default)*: Uses a ruled block for the session name, date, and location.
- **Field notes column**: Uses tighter rows and more line spacing. Use it for a single-track schedule.

### Pencil line: `marginalia`

Show or hide the optional pencil mark.

- **Off** *(default)*: Does not show pencil marks.
- **On**: Shows one thin underline or note mark. It does not underline headings.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap** *(default)*: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst**: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Field note** *(default)*: Sets the quote beside one hairline, like a note in the margin of a field book.
- **Pressed page**: Centres the quote between hairlines with a large opening mark, like an epigraph.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Specimen plates** *(default)*: Sets tall portraits on the page ground with square corners, like mounted plates.
- **Field list**: Sets square portraits on the alternate ground with hairline rules.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio** *(default)*: Draws the section rule with the folio at the far end of the heading line.
- **Rule only**: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head** *(default)*: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Zine

`data-theme="zine"`

A high-contrast layout with bold display type, monospaced data, paper grain, and limited accent color.

Use this style for unconferences, community events, and student programs.

| | |
|---|---|
| Headings | `karrik` |
| Body | `sans-humanist` |
| Data | `fragment-mono` |
| Figures and code | `fragment-mono` |
| Corners | sharp |
| Surface | paper |
| Density | loose |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale source: docs/plans/2026-08-27-preset-visual-stories.md, page 3.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**first-class-note.** All six styles are complete and supported. Each has one default configuration.

**palette-words-light.** bright flyer paper, toner black, one hot accent, xerox grey, paper grain, staple silver, cut-edge white, faded archive grey

**palette-words-dark.** night toner black, paper-white ink, held-back hot accent, ghost grey, low-light grain, streetlight silver, matte rule black, sun-faded archive grey

**font-note.** Uses Karrik for headings, Source Sans 3 for body text, and Fragment Mono for data and identifiers. The sans-serif body face improves long-form reading while data keeps the monospaced treatment.

**component-fonts-note.** The callout font is a component token, not a fifth semantic font role. A client can point it at the heading font to remove the script face.

**shape-note.** Paper grain is enabled by default and appears only when data-texture is paper. A client can select Flat in the advanced settings. The optional stamped schedule remains off by default.

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The style uses strong rules, the monospaced font for folio text, a small callout angle, and no marginalia by default. The definition list sets its terms in the monospaced font in capitals between strong rules. The pull quote is the handwritten callout between strong rules. The timeline spine is a strong rule, the progress fill is toner black with square ends, the notice bar sits on the page ground between strong rules and doubles them for an urgent notice, and table heads are set in the monospaced font in capitals. The avatar, the dropzone and the repeater take strong rules with square corners (the dropzone doubles its rule while a file is held over it), the count figure the bold weight, the legend a struck rule above it, the state marker and the byline the monospaced font, and the standfirst a strong rule under it in the full ink.

### Heading face: `headingFace`

Choose the poster typeface.

- **Karrik** *(default)*: Uses irregular letter shapes for a cut-and-copy poster effect.
- **Bagnard**: Uses a heavier display face for shorter and louder headings.
- **Avara**: Uses angular serif shapes for a cut-paper effect.

### Header style: `nameplate`

Choose the poster header.

- **Full sheet** *(default)*: Runs the event name across the full width and allows it to wrap to several lines. A strong rule closes the header.
- **Stacked block**: Uses tighter line spacing so a long event name fills a compact block.
- **Boxed bill**: Places the event name and details inside a strong rectangular rule.

### Schedule style: `component`

Choose the session-block treatment.

**default-note.** Flat is the default. The stamped option is available for clients that want a visible second-print effect.

- **Flat block** *(default)*: Uses flat session blocks with strong rules and no print offset.
- **Stamped block**: Adds a small offset accent layer behind each session block to simulate a second print pass.
- **Struck folio**: Uses monospaced section labels and strong rules. It does not add a background layer.

### Pen marks: `marginalia`

Show or hide the optional pen marks.

- **Off** *(default)*: Does not show pen marks.
- **On**: Shows up to two small marks and one callout on a page. It does not mark headline words.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst**: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain** *(default)*: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Handwritten** *(default)*: Sets the quote in the script typeface at a small angle between strong rules.
- **Toner block**: Sets the quote in the poster typeface, level, between strong rules.
- **Cut-out**: Sets the quote in the script typeface beside one strong rule, with no rules above or below.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Contact sheet** *(default)*: Sets square portraits with square corners between strong rules.
- **Cut-outs**: Sets tall portraits on the page ground with square corners and hairline rules.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio** *(default)*: Draws the section rule with the folio at the far end of the heading line.
- **Rule only**: Draws the section rule and hides the folio beside the heading.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head** *(default)*: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Sketchbook

`data-theme="sketchbook"`

A warm paper page with a high-contrast serif, a handwritten accent, drawn cards and buttons that lift when pressed.

Use this style for community gatherings, member summits and festivals that should feel friendly and handmade.

| | |
|---|---|
| Headings | `playfair` |
| Body | `sans-humanist` |
| Data | `sans-humanist` |
| Figures and code | `sans-humanist` |
| Corners | soft |
| Surface | paper |
| Density | comfortable |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale: eventrunner #2055, a warm, handmade gathering look for community conferences.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**palette-words-light.** cream paper, parchment band, blue-grey ink, slate pencil, deep teal, pine shadow, sea-glass tint, brick red

**palette-words-dark.** warm charcoal, lamplit board, paper-white ink, chalk grey, sea-glass teal, pale mint, deep pine, ember red

**font-note.** Uses Playfair Display for headings, Source Sans 3 for body text and data, and IBM Plex Mono for identifiers. The handwritten accent is Caveat, set through the callout component font and the headline accent choice.

**component-fonts-note.** The callout font is a component token, not a fifth semantic font role. A client can point it at the heading font to remove the script face.

**shape-note.** Soft corners and paper grain by default. Paper appears only when data-texture is paper; a client can pick Flat, Parchment or Grid.

**site-style-note.** The public-site style choices of #2055 that a fresh pick of this style turns on. A launched site keeps what it stored.

**tokens-note.** Hairline rules, the data face for folios, a handwritten pull quote and centred section heads.

### Heading face: `headingFace`

Choose the heading typeface.

- **Playfair Display** *(default)*: Uses a high-contrast display serif with warm, rounded curves.
- **Fraunces**: Uses a softer serif with a little more weight for longer headings.
- **Young Serif**: Uses a chunky, friendly serif for short, bold headings.

### Header style: `nameplate`

Choose the header layout.

- **Centred sign** *(default)*: Centres the event name with the dates below it, like a sign over a door. A hairline rule closes the header.
- **Rule-bounded bar**: Places the event name at the left and dates at the right. A strong rule closes the header.
- **Stacked with a deck**: Places the event name above a short factual description. A hairline rule closes the header.

### Schedule style: `component`

Choose the schedule row style.

- **Hairline row** *(default)*: Uses one row for the title, time, track, and speaker. Hairline rules separate the rows.
- **Lead and rest**: Makes the first session larger than the remaining sessions. Use it when one session must lead the list.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst** *(default)*: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Handwritten** *(default)*: Sets the quote in the handwritten face at a small angle between hairline rules.
- **Ruled with an opening mark**: Sets the quote between strong rules with a large opening mark in the heading typeface.
- **Side rule**: Sets the quote beside one strong rule with no rules above or below; the quotation marks sit inline around the sentence.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Portrait shelf**: Sets square portraits on the alternate ground, ruled at the hairline.
- **Tall portraits** *(default)*: Sets portraits at three by four, like a profile picture in a print feature.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio** *(default)*: Draws the section rule with the folio at the far end of the heading line.
- **Rule only**: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head** *(default)*: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Gallery

`data-theme="gallery"`

A museum wall: One sans-serif at two weights, pale wall labels beside large pictures, and no lines or boxes.

Use this style for exhibitions, design conferences and museum programs.

| | |
|---|---|
| Headings | `libre-franklin` |
| Body | `libre-franklin` |
| Data | `libre-franklin` |
| Figures and code | `libre-franklin` |
| Corners | sharp |
| Surface | flat |
| Density | comfortable |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale: docs/plans/2026-09-10-design-vocabulary-expansion.md, section 6, and eventrunner #550.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**palette-words-light.** cool wall grey, skirting grey, vinyl black, label grey, floor-mark yellow, label white

**palette-words-dark.** closed-gallery blue-grey, skirting charcoal, vinyl white, dimmed label grey, floor-mark ochre

**font-note.** Uses Libre Franklin for every role: bold for names, regular for the rest. Times line up with its tabular figures.

**home-form-note.** The home page of this style has one arrangement of its own, for both card looks (siteLook.css).

**site-style-note.** Session cards, so that the schedule of this style is a floor plan: rooms side by side with the hours at the left (FloorPlan.jsx).

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The brand's light step is the floor mark under the open page. On a home page with cards the event name stands on the wall above the picture, the facts hang beside the picture as a wall label, each section has its name in the left column, and the figures are one sentence.

### Heading face: `headingFace`

Choose the headline typeface.

- **Libre Franklin** *(default)*: Uses the same grotesque as the text, in bold. One family at two weights is the voice of the style.
- **Public Sans**: Uses a plainer, slightly wider sans-serif for short names.
- **Archivo bold condensed**: Uses condensed sans-serif headlines. A long event name then fits on one line.

### Header style: `nameplate`

Choose the header layout.

- **Wall text** *(default)*: Places the event name at the left with no rule below the header.
- **Rule-bounded bar**: Places the event name at the left and dates at the right. A strong rule closes the header.
- **Stacked with a deck**: Places the event name above a short factual description. A hairline rule closes the header.

### Schedule style: `component`

Choose the schedule row style.

- **Hairline row** *(default)*: Uses one row for the title, time, track, and speaker. Hairline rules separate the rows.
- **Lead and rest**: Makes the first session larger than the remaining sessions. Use it when one session must lead the list.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst** *(default)*: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Ruled with an opening mark**: Sets the quote between strong rules with a large opening mark in the heading typeface.
- **Side rule**: Sets the quote beside one strong rule with no rules above or below; the quotation marks sit inline around the sentence.
- **Opening mark only** *(default)*: Sets the quote with the large opening mark and no rules.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Portrait shelf** *(default)*: Sets square portraits on the alternate ground, ruled at the hairline.
- **Tall portraits**: Sets portraits at three by four, like a profile picture in a print feature.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio**: Draws the section rule with the folio at the far end of the heading line.
- **Rule only** *(default)*: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows** *(default)*: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head**: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Listings

`data-theme="listings"`

A broadcast guide: Condensed bold headlines on solid plates, and every block set as a line with its label at the left.

Use this style for media events, broadcast conferences and public media gatherings.

| | |
|---|---|
| Headings | `archivo-condensed` |
| Body | `plex-sans` |
| Data | `plex-sans` |
| Figures and code | `plex-mono` |
| Corners | sharp |
| Surface | flat |
| Density | tight |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale: docs/plans/2026-09-10-design-vocabulary-expansion.md, section 6, and eventrunner #550.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**palette-words-light.** studio white, desk grey, control-room navy, tally orange, tube amber

**palette-words-dark.** control-room navy, monitor blue-black, phosphor white, tally amber

**font-note.** Archivo Condensed in bold for names, times and labels, as on a broadcast graphic. IBM Plex Sans for reading, with its figures in line.

**home-form-note.** The home page of this style has one arrangement of its own, for both card looks (siteLookListings.css).

**site-style-note.** Session cards, so that the schedule of this style is a listings grid: time across and one line for each room (ListingsGrid.jsx).

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The event name stands on a solid plate at the foot of the picture, the dates on a strip under it. Dates, history and rooms are lines: a solid label cell, then the program.

### Heading face: `headingFace`

Choose the headline typeface.

- **Archivo bold condensed** *(default)*: Uses the condensed sans-serif of broadcast graphics. A long name then fits on its plate.
- **IBM Plex Sans**: Uses the same sans-serif as the text, for a quieter guide.
- **Overpass**: Uses the wide sans-serif of road signs for short names.

### Header style: `nameplate`

Choose the header layout.

- **Rule-bounded bar** *(default)*: Places the event name at the left and dates at the right. A strong rule closes the header.
- **Open bar**: Places the event name at the left with no rule below the header.
- **Stacked with a deck**: Places the event name above a short factual description. A hairline rule closes the header.

### Schedule style: `component`

Choose the schedule row style.

- **Hairline row** *(default)*: Uses one row for the title, time, track, and speaker. Hairline rules separate the rows.
- **Lead and rest**: Makes the first session larger than the remaining sessions. Use it when one session must lead the list.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst** *(default)*: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Ruled with an opening mark**: Sets the quote between strong rules with a large opening mark in the heading typeface.
- **Side rule** *(default)*: Sets the quote beside one strong rule with no rules above or below; the quotation marks sit inline around the sentence.
- **Opening mark only**: Sets the quote with the large opening mark and no rules.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Portrait shelf** *(default)*: Sets square portraits on the alternate ground, ruled at the hairline.
- **Tall portraits**: Sets portraits at three by four, like a profile picture in a print feature.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio**: Draws the section rule with the folio at the far end of the heading line.
- **Rule only** *(default)*: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head** *(default)*: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Playbill

`data-theme="playbill"`

A theater program: A centered title page in a warm serif beside the picture, and the event as a running order with dotted lines.

Use this style for performing arts events, festivals, awards evenings and community celebrations.

| | |
|---|---|
| Headings | `young-serif` |
| Body | `serif-editorial` |
| Data | `serif-editorial` |
| Figures and code | `plex-mono` |
| Corners | sharp |
| Surface | flat |
| Density | airy |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale: docs/plans/2026-09-10-design-vocabulary-expansion.md, section 6, and eventrunner #550.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**palette-words-light.** rose program paper, velvet red, ink plum, brass, bottle green

**palette-words-dark.** house-lights-down plum, footlight gold, ivory, rose, pale brass

**font-note.** Young Serif for names and headings, as on a playhouse poster. Source Serif 4 for reading, with its figures in line.

**home-form-note.** The home page of this style has one arrangement of its own, for both card looks (siteLookPlaybill.css).

**site-style-note.** Session cards, so that the schedule of this style is a running order: the title, a dotted line, then the time and the room (siteLookPlaybill.css).

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The event name stands on a centered title page beside the picture. Days, facts and people are lines of a program: a name, a dotted line, then the detail.

### Heading face: `headingFace`

Choose the headline typeface.

- **Young Serif** *(default)*: Uses the heavy, warm serif of a playhouse poster.
- **Caslon display**: Uses a fine serif with strong contrast for a formal evening.
- **Baskerville**: Uses a wide, even serif for short names.

### Header style: `nameplate`

Choose the header layout.

- **Centered title** *(default)*: Centers the event name above its dates. A hairline rule closes the header.
- **Rule-bounded bar**: Places the event name at the left and dates at the right. A strong rule closes the header.
- **Open bar**: Places the event name at the left with no rule below the header.

### Schedule style: `component`

Choose the schedule row style.

- **Hairline row** *(default)*: Uses one row for the title, time, track, and speaker. Hairline rules separate the rows.
- **Lead and rest**: Makes the first session larger than the remaining sessions. Use it when one session must lead the list.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst** *(default)*: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Ruled with an opening mark**: Sets the quote between strong rules with a large opening mark in the heading typeface.
- **Side rule** *(default)*: Sets the quote beside one strong rule with no rules above or below; the quotation marks sit inline around the sentence.
- **Opening mark only**: Sets the quote with the large opening mark and no rules.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Portrait shelf** *(default)*: Sets square portraits on the alternate ground, ruled at the hairline.
- **Tall portraits**: Sets portraits at three by four, like a profile picture in a print feature.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio**: Draws the section rule with the folio at the far end of the heading line.
- **Rule only** *(default)*: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head** *(default)*: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## Mosaic

`data-theme="mosaic"`

A wall of flat color tiles drawn from the event's own colors, with condensed bold headlines and square corners.

Use this style for festivals, community events and build weeks, also when you have no photos.

| | |
|---|---|
| Headings | `archivo-condensed` |
| Body | `libre-franklin` |
| Data | `libre-franklin` |
| Figures and code | `libre-franklin` |
| Corners | sharp |
| Surface | flat |
| Density | comfortable |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** Design rationale: eventrunner #1903.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**palette-words-light.** chalk white, pale clay, deep bottle green, brick red, teal glaze, honey glaze

**palette-words-dark.** kiln green, slate green, chalk, coral glaze, honey glaze

**font-note.** Archivo Condensed in bold for names, days and figures. Libre Franklin for reading and for times.

**home-form-note.** The home page of this style has one arrangement of its own, for both card looks (siteLookMosaic.css).

**site-style-note.** Session cards, so that each session is a tile in the color of its format.

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. No outline and no shadow: a block is told from the page by its color. Every tile takes its color from the palette in siteLookMosaic.css.

### Heading face: `headingFace`

Choose the headline typeface.

- **Archivo bold condensed** *(default)*: Uses a condensed bold sans-serif. A long name then stays large beside the tiles.
- **Libre Franklin**: Uses the same sans-serif as the text, for a calmer page.
- **Overpass**: Uses the wide, round sans-serif of road signs for short names.

### Header style: `nameplate`

Choose the header layout.

- **Rule-bounded bar**: Places the event name at the left and dates at the right. A strong rule closes the header.
- **Open bar** *(default)*: Places the event name at the left with no rule below the header.
- **Stacked with a deck**: Places the event name above a short factual description. A hairline rule closes the header.

### Schedule style: `component`

Choose the schedule row style.

- **Hairline row** *(default)*: Uses one row for the title, time, track, and speaker. Hairline rules separate the rows.
- **Lead and rest**: Makes the first session larger than the remaining sessions. Use it when one session must lead the list.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst** *(default)*: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Ruled with an opening mark**: Sets the quote between strong rules with a large opening mark in the heading typeface.
- **Side rule** *(default)*: Sets the quote beside one strong rule with no rules above or below; the quotation marks sit inline around the sentence.
- **Opening mark only**: Sets the quote with the large opening mark and no rules.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Portrait shelf** *(default)*: Sets square portraits on the alternate ground, ruled at the hairline.
- **Tall portraits**: Sets portraits at three by four, like a profile picture in a print feature.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio**: Draws the section rule with the folio at the far end of the heading line.
- **Rule only** *(default)*: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head** *(default)*: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.

## NC Local

`data-theme="nclocal"`

NC Local's own look: deep teal, soft lavender, warm surfaces and broad serif headlines beside a large photo.

Built for the NC Local News & Information Summit.

| | |
|---|---|
| Headings | `merriweather` |
| Body | `merriweather` |
| Data | `cabin` |
| Figures and code | `plex-mono` |
| Corners | editorial |
| Surface | flat |
| Density | comfortable |
| Illustrations | none |

**schema-note.** Defines one complete site style. The file supplies two color palettes, four font roles, shape, texture, density, a default illustration set, and curated options.

**story.** The look from the NC Local demo (scripts/lib/nclocal-theme.json), offered as a style for the pilot. Removing this file and rerunning the generator withdraws it.

**palette-note.** Color channels use [r, g, b] numbers. The generator writes RGB triples. The dark palette is authored separately.

**first-class-note.** All six styles are complete and supported. Each has one default configuration.

**palette-words-light.** warm white page, warm stone band, near-black ink, deep NC Local teal, soft lavender

**palette-words-dark.** midnight teal page, deep teal band, warm white ink, soft lavender

**font-note.** Uses Merriweather for headings and body text, Cabin for labels and data, and Plex Mono for figures and identifiers.

**tokens-note.** Remaps existing tier 2 and tier 3 tokens. The style uses the data font for folio text and a strong rule below each section heading. The definition list keeps the data face for its terms in a wide column. The pull quote sits between strong rules with a large opening mark. An urgent notice takes the nameplate rule, and table heads are set in small capitals over a strong rule. The standfirst is set in the heading typeface at regular weight. On a home page with cards the cards are filled with the light brand color, sponsor logos stay on the plain card, and the numbers are in the headline face.

### Heading face: `headingFace`

Choose the headline typeface.

- **Merriweather** *(default)*: Uses the broad serif from the NC Local demo for headlines and body text.
- **Cabin**: Uses a humanist sans-serif for headlines. It sets them apart from the Merriweather body text.

### Header style: `nameplate`

Choose the masthead layout.

- **Rule-bounded bar** *(default)*: Places the event name at the left and dates at the right. A strong rule closes the header.
- **Stacked with a deck**: Places the event name above a short factual description. A hairline rule closes the header.
- **Section-aware bar**: Uses a smaller running header for inner pages and keeps the active section visible.

### Schedule style: `component`

Choose the schedule row style.

- **Hairline row** *(default)*: Uses one row for the title, time, track, and speaker. Hairline rules separate the rows.
- **Lead and rest**: Makes the first session larger than the remaining sessions. Use it when one session must lead the list.

### Long read opening: `longReadOpening`

Choose how the first paragraph of a Long read page opens.

- **Drop cap**: Enlarges the first letter of the first paragraph to the height of three lines, in the heading typeface.
- **Standfirst** *(default)*: Sets the first paragraph at the lead size, as a summary of the page.
- **Plain**: Keeps the first paragraph at body size with no drop cap.

### Quote device: `quote`

Choose how a quoted sentence is set.

- **Ruled with an opening mark** *(default)*: Sets the quote between strong rules with a large opening mark in the heading typeface.
- **Side rule**: Sets the quote beside one strong rule with no rules above or below; the quotation marks sit inline around the sentence.
- **Opening mark only**: Sets the quote with the large opening mark and no rules.

### Directory style: `directory`

Choose how the speaker shelf and the attendee index are set.

- **Portrait shelf** *(default)*: Sets square portraits on the alternate ground, ruled at the hairline.
- **Tall portraits**: Sets portraits at three by four, like a profile picture in a print feature.

### Section boundary: `sectionBoundary`

Choose how a section heading is ruled and labelled.

- **Rule and folio** *(default)*: Draws the section rule with the folio at the far end of the heading line.
- **Rule only**: Draws the section rule and hides the folio beside the heading.
- **Folio in the margin**: Places the folio where the margin column opens beside the text measure on wide screens. On narrow screens it returns to the end of the line.

### Table rules: `tableRules`

Choose how a table is ruled.

- **Hairline rows**: Rules the rows and the head at the hairline and draws no column rules.
- **Ruled head** *(default)*: Closes the head with a strong rule and rules the rows at the hairline, with no column rules.
- **Full grid**: Rules the rows and the columns at the hairline, with the head closed at the width the style sets.
