# Interface guidelines

Foundational rules for every `apps/web` surface — attendee pages, admin panel, speaker wizard. Adapted from [interfaces.dev/cheat-sheet](https://interfaces.dev/cheat-sheet) and bound to this repo's own machinery where the two meet (theme tokens, the hex sweep, the a11y bar in CONTRIBUTING). PRs that touch UI are reviewed against this document.

## How this connects to the rest of the repo

- **Colors are theme tokens, never literals.** The ESLint hex sweep (ADR 0001, decision 10) enforces the mechanical half; this document covers the design half. Every color you use must be a custom property from `config/theme` with a role-based name.
- **Tokens come from `design/tokens/`.** The design system's three tiers, the motif layer, and every scale live in JSON there (design brief §3.5). `scripts/lib/tokens.cjs` turns that JSON into the custom properties `apps/web/src/generated/theme.css` carries, and `tailwind.config.js` maps the utilities onto them. Change a token by editing the JSON and regenerating. Never hand-edit the generated stylesheet.
- **Accessibility is a merge requirement, not a nicety.** CONTRIBUTING already requires a keyboard path and visible focus for UI changes; the Accessibility section below is the working checklist behind that line.
- **Event-neutrality applies to design too.** No hardcoded brand color, font stack "for this event," or copy that assumes one venue or city. If a design decision varies per client, it belongs in `config/theme` or CMS content.
- **The reference is the other half.** [`design-reference.md`](design-reference.md) documents what the system contains — every site style, option, illustration set, layout axis, token, and extension point. This document is the rules a review applies; that one is the material those rules apply to.
- **The design brief binds.** [`plans/2026-08-27-design-system-overhaul.md`](plans/2026-08-27-design-system-overhaul.md) is the design contract; this document is the standing rulebook that carries it into review. Where the two disagree, the brief wins and this document gets fixed in the same pull request.

## Color and motion direction (November 6, 2026)

The owner approved relaxing the earlier limits on animation and color. Use both to clarify hierarchy, acknowledge actions, explain progress, and add restrained character. This direction applies to the public site, admin panel, and client console. It supersedes earlier blanket restrictions in the design records. The token system, accessible contrast, clear state labels, and reduced-motion support remain requirements.

The [research and implementation record](plans/2026-11-06-interface-experience.md) maps the current improvements and remaining checks to primary sources and existing issues.

Client console page titles use the shared `PageHeading`: one semantic `h1`
with its existing id and focus target, a still decorative Badger, and wrapping
text. Keep the drawing in the heading's flow, hidden from assistive technology,
within 48px on desktop and 36px on phones. Keep adjacent close/refresh controls
in their owning heading group. Waiting indicators retain their separate motion
behavior; the masthead brand keeps its own mark.

## Vocabulary: The words staff see

Staff meet this system through words, not through token names. One term per flow (Writing, below), and the staff term is the one that ships in every operator-facing surface: Admin labels and hints, `docs/ADMIN_GUIDE.md`, the handbook, and any message a person reads.

| What staff see | What the code calls it |
|---|---|
| Site style | preset — `config/theme.preset`, `data-theme` |
| Main brand colour | `config/theme.brandColor`, and the steps derived from it |
| Header style | the nameplate option group — `optionPicks.nameplate`; `config/theme.header`; `cmsPages.layout.header`; `resolveHeader` |
| Schedule style | the component option group — `optionPicks.component` |
| Page template | `cmsPages.template`, resolved by `pageTemplates.js` |
| Illustrations | motif set — `config/theme.motifSet`, `data-motif-set` |
| Page preview | the proof — `ThemeProof`, `--admin-ground-proof` |
| Advanced colour settings | raw per-mode token override — `config/theme.tokens` |
| Admin colours | `config/theme.adminScheme`, resolved by `resolveAdminScheme` into the `admin-action-*` and `admin-rail-*` tokens |

**The left-hand column is spelled the way the control is spelled.** These are the labels the admin renders, so a guide that quotes them matches what a staff member is looking at, down to the spelling of "colour".

**The right-hand column is internal.** Those are component names, token names, attribute values, and stored document fields. Use them freely in this document, in `docs/adr/0001-event-platform-v1.md`, in code, and in commit messages: That is architecture, and renaming it would break the thing it names. Where one appears below beside a staff word, it is marked. What must never happen is one of those words reaching a person using the product.

## Editorial devices

Typography, spacing, and rules establish structure. Use the brand and semantic color roles to distinguish actions, selection, progress, and results. Color supplements readable labels and symbols. Each device below has one job: Use it where its job applies, and never as decoration. The shared implementations live in `apps/web/src/components/editorial/`, and each one resolves through its tier-3 token contract, so a preset retunes a device by remapping tokens rather than by changing a component.

| Device | Component | What it is | The rule |
|---|---|---|---|
| Site header | `Header` | The site identity plus the navigation, in one of four treatments: `standard`, `masthead`, `compact`, `minimal` (internal values; staff pick a **Header style** — Vocabulary above). | See Headers below. The theme names the default and a page may override it. Compact identity and navigation. Page-owned EventHero is separate from this repeated header. The identity repeats on every page, so it is NEVER a heading: Each page owns its own `h1`. An unrecognized value renders the base rather than no header at all. |
| Masthead nameplate | `Nameplate` | The rule-bounded title block: Event name, dates, edition line. | The device the header treatments draw: `compact` is the compact header; the full device remains available to editorial compositions. It is no longer the shell's only header, and its shape is unchanged. A theme chooses it; it is never mandatory. |
| Lead image | `LeadImage` | One optional picture beside the opening copy, or below it at narrow viewports. | Alt text is required or the image does not render. The crop is fixed by token and the editor states the focal point. Text never sits over it. One per page. |
| Folio | `Folio` | A small-caps plain-text label sitting on a hairline rule. | Text plus rule. Never a chip, never a pill, never a colored badge. **Never directly above a heading** — see the eyebrow ban below. |
| Rule | `Rule` | A standalone hairline, strong, or nameplate rule. | A rule replaces a card border. A rule never carries brand color and reads only the `--rule-*` tokens. Where the rule belongs to a row that already exists, put the border on that row instead of adding a node. |
| Section boundary | `SectionHead` | One strong rule, then the section heading with the folio beside it on a hairline. | Reach for this instead of composing a folio and a heading by hand. Its `folio` variant makes the folio itself the heading, which is what a schedule day head needs. Its `action` slot holds one control that belongs to the section, such as the admin's **Edit section** link. The slot is drawn last in the head row, after the folio, and never above the heading. |
| Stat and chart anatomy | `StatBlock` | A number the site presents as evidence. | Four parts, and all four are required (design brief §2.1.1). A large number with a small caption under it is not a stat block. |
| Grid schedule | `ScheduleGrid` | A two-axis schedule: Time down the left, lettered tracks across the head. | Wide viewports only. It is a real `<table>` — times are row headers, tracks are column headers — and it degrades to the time-ordered list, which is the accessible baseline and not a lesser view. |
| Back issue | the `.back-issue` treatment | The archival state of a past day or a past event. | Reduce the palette to the archive tokens, add the "Back issue" folio, remove the live controls. **Never hide the content.** |
| Print view | `SchedulePrint` | The programme a desk hands out. | Its own view, not the screen with the controls hidden. It is `display: none` outside print media, so it never reaches the accessibility tree twice. |

**Every stat carries four parts, and the write path enforces it.** A stat block states the finding in words (`takeaway`), says what the number counts and over what period (`description`), names where the number came from and the date it was read (`source`), and describes the finding for a screen reader (`alt`). The block editor asks for all four and refuses to save without them, and `cmsCreateContent` / `cmsUpdateContent` reject a stat block that misses one, naming the part. A block already stored in the older `{ value, label }` shape keeps rendering and keeps publishing — what stops is writing one that way.

**The schedule reads twice, and both readings are first-class.** At wide viewports the day is a grid: Time down the left in the data face, the event's lettered lines across the head in `config/event.tracks` order. A session on no line spans the width, which is what a plenary is. Everywhere else the day is a time-ordered list with a fixed column order and tabular figures. Exactly one of the two is in the document at a time, so nobody meets a session twice, and the list is what a viewport that cannot be measured gets. A parent session's children are calling points in both: Under the parent, inside its time, never rows of their own, with the relationship stated in words rather than carried by the indent alone.

**Four directories, four compositions — on one token system.** Speakers, attendees, sponsors and updates are not the same kind of list, and reading each of them is a different job, so each gets the shape its job needs rather than one ruled row under four different headings. **Speakers** is a shelf of portraits: The headshot leads at a size a face survives, framed on the alternate ground, so a speaker with no photo is an empty frame holding its place rather than a hole in the shelf. **Attendees** is an index, not a list of profiles — one compact line per person under sticky letter heads, because a reader here is searching for a name they already know; a name this alphabet does not cover files under `#`, never under `A`. **Sponsors** is a tiered logo wall whose mark size carries the tier's weight, and standing comes from the operator's own ordering, never from ranking the words they typed. **Updates** is a chronological feed with a spine: A hairline down the leading edge, a tick per entry, and standing heads for Pinned (which is not a date), each month, and Undated. Every one is built from the same spacing scale, rules, ink, radius and density remaps, and none of them is a card.

**A movement is stated only from a record, and only where the reader stated the journey.** Walking between two rooms is a fact about a building, so it lives with the building: `config/event.venue.places[]` names the rooms a session points at by `placeId`, and `config/event.venue.movements[]` records one move — `from`, `to`, `walkingMinutes`, and optionally `accessibleRoute` in the operator's own words (`shared/venue.cjs`, validated by `validateEventConfig`; a session's `placeId` is checked against the venue's places the way its track letter is checked against the event's tracks). A movement is **one-way** and is never reversed, chained, or estimated; a recorded `0` means "across the corridor" and reads as "under a minute"; an absent `accessibleRoute` is silence, never "there isn't one". A room label in `location` is never matched against a place name — that is the string comparison the whole model exists to remove.

**And the record says what a move costs, never that this reader is making it.** So `TransferLine` renders in exactly two places, both carrying a stated sequence: Between two sessions the reader bookmarked (my schedule), and from a parent session to a calling point inside it in another place. Never between two consecutive rows of the full programme — that reader skipped a session, or is following one line out of five. The line is not preset-gated: A surveyed walking time is a fact, and a fact five presets hide is a fact withheld from the reader who needed it most.

**A back issue keeps every word.** A day whose last minute has passed on the event's clock, and every day of an event the operator archived, drops to the archive tokens. The device reduces a palette rather than introducing one: Inside a back issue the accents resolve to the archive ink, while the ink, the rules, and the grounds are untouched, so nothing reads at less than the contrast it had. The live controls leave the document rather than sitting there disabled — bookmarking a session that has finished is an act on nothing — and the materials it left behind stay, because those are content.

**The eyebrow ban is absolute.** No text sits directly above a heading. Not an eyebrow label, not a chip, not a small line of description copy, and not a plain small-caps folio — a folio stacked above a headline is still an eyebrow, and a reviewer rejects it. The rule holds at every size, on every surface, in every preset. A folio lives beside a rule at a section boundary, in a margin, or in a running header. Where a label must sit near a title, put it below the title or beside it.

Three things are **not** eyebrows and must never be "fixed" to satisfy this rule:

- Metadata inside the rule-bounded nameplate block. The dates and the edition line are the nameplate device, wherever they sit inside it.
- A form `<label>` above its own input. That is a control label.
- A meaningful image caption or credit inside the homepage hero's figure below 640px. It stays with its image before the title.

Cards, boxes, and chrome: A rule replaces a card border wherever a rule can do the job. Elevation is tint, not shadow — where a surface must sit above another, shift its tone with a low-opacity overlay of the theme's ink or accent. The admin's floating layers are the one exception (The admin surface, below).

## Headers

A public page renders one of four headers (design brief §2.5.1). `config/theme.header` names the deployment's default and a page may state its own; `standard` is the base, and a value outside the four resolves to it rather than to no header at all.

| Treatment | What it draws |
|---|---|
| `standard` | The event name at heading size, the dates and place beside it, the navigation under a hairline. The base. |
| `masthead` | A compact event identity beside the navigation. |
| `compact` | The nameplate device at running-header size: Short name and dates on one baseline. |
| `minimal` | The client's mark and the navigation, and nothing else. |

- Every treatment carries the site identity **and** the navigation. Dropping either fails review.
- The identity repeats on every page, so it is never a heading. Every page owns its own `<h1>`.
- `masthead` places a compact event name beside navigation. The home page keeps its visible h1 in its own hero.
- No treatment puts text over an image, and none of them is a hero banner.
- Header titles use one line with ellipsis when needed. At widths below 640px, a title beside an icon is screen-reader-only; the home link keeps its full accessible name. A header without a logo keeps its visible title. The organizer chooses what the header shows (`config/theme.headerLogo`): **Name only**, **Logo only** (the title is screen-reader-only at every width, so the home link is still named by the event), or **Logo and name** (the title stays visible, under the logo below 640px). A logo that is missing or fails to load leaves the visible title.
- Never make one treatment mandatory across every deployment.

## The base and the theme

The base is what a deployment renders before its theme states anything, and it is neutral. The theme is where the character lives (design brief §2.5).

- **Flat is the base.** The page ground paints no texture on its own. `config/theme.texture` opts into one, and only then. Keep texture where it builds atmosphere or separates one plane from another; never add it as decoration.
- **The seeded palette is grey.** Every brand slot in a fresh deployment is achromatic, so the first hue a reader sees is the client's own. Semantic slots keep their hues, because a status color that is grey states nothing.
- **The seeded type is one neutral face for every role.** A theme brings the pairing.
- **Client identity leads.** This system supplies type, spacing, rules, focus, and accessibility. It never makes a deployment read as Event Runner first and the client's event second.
- **Neutral is a default, not a ceiling.** A theme may be very expressive. The masthead, texture, folios, drop caps, and unusual typography stay fully developed choices, and a neutral fallback always exists beneath them. Control complexity with defaults and contracts, never by deleting a capability.

## User interface

- Apply concentric border radius across nested elements (inner radius = outer radius − padding).
- Prioritize optical alignment over geometric alignment.
- Add a `1px` outline to images, offset by `-1px`: Black at 8% opacity in light mode, white at 8% in dark mode.
- Portraits and avatars are square on the brand radius (`rounded-brand`), never a circle (`rounded-full`) — a circular crop is a generic-template tell.

## Steppers

A flow with three or more groups of work is a stepper, not one long page: setup, registration, checkout, a session pitch, a speaker profile ([ADR 0008](adr/0008-registration-and-pitch-steppers.md) §1). One form with one or two groups stays one form. Build it from `components/forms/Stepper.jsx`; do not draw a second stepper.

The isolated client console owns `setup/StepList.jsx` and follows the same list pattern and state words. Below 52rem its eight setup steps fold into a native disclosure; wider screens keep the sidebar. Changing the layout keeps the current step and draft. Opening another step closes the disclosure. Locked steps explain what must happen before they open. Inviting a second Owner is optional: the team step says **To do** until there are two Owners, stays open and never holds the setup. The Console uses server draft saves and keeps the Agreement after Review as a separate acceptance step.

- **One step per page, at its own address** (`/pitch/presenters`). Back, reload and a link from an email land on that step.
- **The step list** gives every step its number (a tick when done), its title and its state as a word: **Done**, **To do** or **Not started**. The open step carries `aria-current="step"`, the leading-edge marker and the bold weight, never colour alone. A step that cannot open yet is text, not a link. On a wide screen the list sits beside the step; on a narrow one it folds into one line, "Show all 5 steps", above the step; the step heading keeps "Step 2 of 5". Only one list is in the document.
- **The step heading** is an `h2` under the line "Step 2 of 5". A move to another step puts the focus on it; the first load does not move the focus.
- **Back and Next** sit under the step. Next names the step it opens ("Next: Presenters"). In a form, Next checks only the current step; a failed check stays on the step, lists the errors and focuses the first field. Next is never disabled for a validation state.
- **Review is the last step** of a form: every answer by step, each group with an **Edit** link to its step. Submit is only there.
- Answers save as the reader types (session storage when signed out, a server draft when signed in).

## Interaction states

Every control and every interactive row defines these ten states, in both modes, on both surfaces. A state is a word, an ink change, a weight change, or a rule change. **A state is never colour alone and never a pill.** The public shapes carry them through one shared class string (`components/controlClasses.js`); the admin carries them through `admin/components/formControls.jsx`. Neither imports the other.

| State | Public site | Admin |
|---|---|---|
| Rest | The style's own ink and ground | The desk's ink and ground |
| Hover | The control's own ink mixed into its own ground at `--state-hover-share`, inside `@media (hover: hover)`. A control set as text takes no tint: its hover is the ink and the underline | The same device, with the desk's tints |
| Focus-visible | The 3px ring in the accent, outside the element, never removed | The 3px action ring; the light ring on the rail |
| Active (pressed) | A small press response inside the no-preference query, plus the firmer tint at `--state-pressed-share`. Busy and unavailable controls do not move | A 1px press response and the pressed action ground. Destructive, busy, and unavailable controls stay still |
| Selected or current | Weight, plus one of: the tint at `--state-selected-share` on `aria-pressed`, the filled ground on `aria-checked`, the strong rule on `aria-selected`, `aria-current` on a link | The rail's four signals; a filled row marker elsewhere |
| Disabled | `disabled` where the control must not act; `aria-disabled="true"` where it must stay focusable to explain itself, and then its handler refuses every activation path. The disabled ink on the alternate ground, the pointer unchanged. Never a removed control | The same |
| Busy | `aria-busy="true"` and immediate words inside the control that name the work ("Saving the session…"). At ten seconds the words say the work is still going ([copy style](COPY_STYLE.md#name-the-work-in-a-busy-control)). Reject duplicate activation immediately. A decorative indicator may appear at one second if work is still pending | The same, and the result stays in place after |
| Error | `aria-invalid="true"`, the alarm rule, a message under the field named by `aria-describedby`, and focus moved to the first error on submit (`lib/focusFirstError.js`) | The same |
| Success | A stated line in place, in a `role="status"` region, that stays. After a confirmed eligible published deletion, the list offers Undo until the next navigation. Undo states its busy work, restores the last published version as a draft, then links to that draft for publishing. Focus moves to Undo, then to the draft link. A failed Undo states the reason and links to version history. No timer or motion. A toast may repeat a result, and a repeat carries no live role, so one result is announced once | The same |
| Empty | A sentence that names what was searched or filtered, plus one action | The desk's empty state |

**A submit control is never disabled for a validation state.** A disabled control announces nothing, so a person who presses it learns nothing. Keep it enabled until the request starts, mark the fields, and move focus to the first one that refused.

**A compact control may transition its color.** Use an explicit short transition on background, border, or text color. Keep text readable throughout. Large surfaces and dense table rows do not animate their color on every pointer movement. Never use `transition: all`.

**A tap is not a hover.** A touch screen reports a tap as a hover and holds it until the reader taps elsewhere, so an unguarded hover tint looks like a selection nobody made. Tailwind's `hoverOnlyWhenSupported` puts every `hover:` utility inside the query; a raw `:hover` rule in `index.css` carries `@media (hover: hover) and (pointer: fine)` by hand.

**A new tab says so.** A link with `target="_blank"` uses the shared `ExternalLink`, which puts "(opens in a new tab)" inside the link's own name, or composes its `NewTabNote` where the call site needs its own element. A note beside the link is read after the reader has already followed it.

**The radio is the one round shape the system draws.** Full rounding as decoration is refused everywhere else (design brief §2.4, and the refusal is a test). The one other full round is a compact chip in a listed file (see **Chips** under the admin rules), and `.control-choice--radio` keeps its `border-radius: 50%` because a circle is the radio's universal form and the reason a reader can tell "pick one" from "pick any" before reading a word.

**A field takes no hover tint.** The Hover row names one exception, the text register; a field is the second. `inputClass` and `.control-choice` compose none of the shared tint, so an input, a select, a checkbox, a radio, a search field and a filter group draw no hover state at all, and their only state changes are the focus ring and the error rule. The specimen book prints that register and its reason under every field it draws (`apps/web/src/pages/specimen/controls/states.js`).

**A dialog is a native `<dialog>` opened with `showModal()`.** That one call traps focus, makes the page behind it inert, sends Escape as `cancel`, and puts the dialog in the top layer. The component returns focus to the opener itself, because React removes the dialog on close and an element removed while it holds focus drops focus to the body. The scrim is tinted ink at low alpha, never a blur.

**The admin command menu is a shortcut over the rail.** Cmd+K on Mac or Ctrl+K elsewhere opens **Find work**, also available as a worded rail control. It searches the signed-in tier's sections and this account's recent publishable records in this browser, never attendee records or actions. The redesign renames it **Find anything** and widens it to settings and all records, in plain words. It opens without motion and leaves another open dialog alone. Choices are real links: close the command dialog before the existing unsaved-work warning handles navigation. The ordinary rail stays available.

### The shared controls

Each one is keyboard-first, reads the tier-2 tokens, and lives in `apps/web/src/components/forms/`.

| Control | One job | The rule |
|---|---|---|
| `Switch` | A setting that is on or off | `role="switch"`, `aria-checked`, the state as a word beside the label. The label names the ENABLED state. No sliding knob on the public site; the admin's switch is in The admin surface. |
| `SegmentedControl` | One choice from a short set | A `role="radiogroup"` set as one ruled row, with at least `--space-xs` (8px) between adjacent touch targets inside the group. The chosen word takes the filled ground and the bold weight. One tab stop; arrow keys, Home and End move inside it. Never a pill. |
| `Tabs` | One panel from a short set | The ARIA tab pattern with a roving tab index. Selection follows focus. The selected tab carries the strong rule. Never a pill, never a filled tab. |
| `Checkbox`, `Radio` | Pick any; pick one | A real input with `appearance: none`, redrawn from the tokens: the boundary in `--color-border-control`, the checked fill in the accent, the mark an inline SVG reading `currentColor`. The keyboard, the label and the group stay the platform's. |
| `SearchField` | Narrow a list by words | A labelled `type="search"` input, a stated clear control, and the result count in a `role="status"` line the caller feeds. |
| `SortControl` | Order a list | A labelled select. The label names what is being ordered. |
| `FilterGroup` | Narrow a list by a facet | A `<fieldset>` with a `<legend>`, the active count in the legend, and one clear control for the whole group. |
| `Dropzone` | Send a file | A ruled region around a real `type="file"` input, which stays the keyboard's; the region shows the focus ring while the input has focus and says it is busy while files go. A stated progress line with a `<progress>` element and a sent list with a state word per file, in one status region. A refusal draws the strong rule in the danger ink as well as its sentence. |
| `Repeater` | A short list of rows a person adds and removes | A `<fieldset>` with a `<legend>`, every row's fields labelled, one remove control per row that names its row, one add control under the list, which stays at the cap, unavailable, with the limit in its name. Focus follows the change: a new row's first field, or the row before a removed one. |

**An unavailable tab or segment stays in its row.** `Tab` and a `SegmentedControl` option take `disabled`: the control carries `aria-disabled="true"` rather than `disabled`, so the arrow keys can still land on it and a screen reader hears that it is unavailable and why (`hint` is read as part of its name), and its handler refuses every activation path — a click, Enter, Space, and the arrow keys, which move focus onto it without selecting it. A sighted reader sees the state too: The word takes a dashed rule in place of the strong rule or the filled ground, and the `hint` is drawn under the row while the word has focus or the pointer. The row's one tab stop follows focus, so Tab and Shift+Tab from an unavailable word leave the row rather than landing back inside it, and it returns to the selected word when focus leaves. `Tabs.test.jsx` and `SegmentedControl.test.jsx` prove all of it. A tab or a set with nothing behind it at all is not rendered; this state is for a panel or a choice that exists and cannot be taken yet.

## Animation

Motion communicates an action or a change. It may appear on public controls, admin controls, console controls, dialogs, feedback, disclosures, and loading indicators. It must never delay an available result, block input, or move the keyboard focus after a cosmetic delay.

- Use the existing `--motion-fast`, `--motion-base`, `--motion-slow`, and `--motion-ease` tokens. The usual range is 120–200ms for a compact interaction. The isolated console owns equivalent local values.
- Prefer `transform` and `opacity` for entrance and positional movement. A compact button may also transition `background-color`, `border-color`, and `color` at the fast step. Do not animate layout dimensions or use `transition: all`.
- Keep travel short. A pressed admin or console button moves 1px; a public button may scale slightly. Gate the transform itself, not just its transition, behind `prefers-reduced-motion: no-preference`.
- Apply press feedback only to an available action. Native disabled, `aria-disabled`, and busy controls do not move. Consequential confirmations remain stable while the person reads and chooses.
- Put every moving rule inside `@media (prefers-reduced-motion: no-preference)`. Reduced motion removes animation and transitions entirely while preserving the full, readable result. Do not substitute a near-zero animation duration.
- Hover needs a hover-capable pointer. Focus indicators appear immediately and remain visible while the control is focused.
- Use CSS transitions for interrupted state changes and keyframes for a finite entrance. Do not stagger essential content or animate the whole page on every refresh. Navigation and focus changes remain immediate.

### Waiting and progress

A waiting indicator is functional feedback. The public site, admin, and client console must follow these stages. State the operation immediately, including the busy words inside a pressed control. For a wait shorter than one second, show no decorative indicator. At one second, show an indicator if work is still pending. At ten seconds, say the wait is longer than expected. At sixty seconds, say that no result has arrived. Public reads with a recovery action replace the indicator and placeholder with a message and a Try again button. Other waits tell the person they can keep waiting. Announce only meaningful stage changes. Show determinate progress only when a real total or server-reported progress is available.

Under `prefers-reduced-motion: no-preference`, a waiting indicator may use a component-owned cycle outside the short transition timings. Keep it moving while it is visible. Remove it in the same render that shows the result, shows recovery or ends the wait, with no exit motion. Under reduced motion, the indicator stays static and the words change only at the stated stages. Hide the decorative indicator from assistive technology and keep the status words visible. Shimmer and other ambient animation remain banned.

Offer a retry only when the caller supplies a safe repeat of the operation. The shared loading component offers that retry at sixty seconds. Keep the read active so a late result can still render without a retry. Do not repeat an unresolved write, reload an editor, or delay an available result. Route changes remain immediate.

When completion cannot be measured, the public site shows the held-up figure: The active motif set's wait drawing, or the ampersand where the set has none (#1090). A busy public control shows the ampersand at 20px from one second, in its own text colour, in a slot it holds from the press so its width does not change. The admin uses the indeterminate ring. The existing console waiting character and active build indicator follow the same rules for pending work and reduced motion. Chunk failures keep their explicit recovery mechanism.

The public loading component supports rows, schedule, and directory placeholders. Still, token-tinted text bars, time markers, and portrait shapes make the expected structure recognizable. They do not shimmer, pretend to be loaded content, or promise a measured layout-shift score. The specimen book exposes the loading shapes and stages for review.

### Verification

`apps/web/src/lib/motionContract.test.js` discovers every stylesheet under `apps/web/src` except generated and test fixtures, and scans shipped class strings. It checks motion preference guards, transform/opacity keyframes, explicit transition properties, token durations, hover guards, flat paint, and scoped waiting loops. Compact shared controls retain their explicit paint transitions. `console/web/src/motionContract.test.js`, included in `npm run test:console`, checks every non-generated console stylesheet for motion guards, transform/opacity keyframes, and loops restricted to the existing waiting indicators. Hosted browser checks verify computed motion, focus, viewport fit, and static reduced-motion behavior.

Some admin actions display their ring immediately when they become busy. `components/BusyLabel.jsx` states the work from the press and the late words at ten seconds; `components/BusyLabel.test.jsx` proves both with a controlled clock.

These checks support source review; they do not prove screen-reader behavior, real-device usability, or all visual states. Verify consequential flows with keyboard input, narrow layouts, zoom, slow responses, and failure recovery.

## Client console

The isolated console uses Source Sans 3 from its own bundled WOFF2, with the
same civic colour values, 3px focus ring, disabled ink and control states as
the public system. Keep its stylesheet and assets within `console/`; its
palette check compares the restated colours with the civic source tokens.
Use words and rules for state labels, the base radius for step numbers, and
a leading rule for the current step. Put organization and hosting-team
captions below the page heading. A plain note has a full rule; danger and
success messages retain their named state and edge. The November 6 motion
direction above applies, including the guarded 1px console press.

## Typography

- Ship only `.woff2` — never TTF or OTF on the web. Fonts are self-hosted in `apps/web/public/fonts/` (ADR 0001, decision 10).
- **Declare every bundled set; download only what renders.** The design brief's "a deployed site loads only the faces its active preset and its picked options use" is a statement about downloads, and a downloaded face is not a declared one. An `@font-face` block is lazy by specification: The browser fetches the file only once a rendered element resolves to that family, so declaring a family nothing renders costs the CSS bytes of the block and not one request. `scripts/lib/tokens.cjs` therefore declares the whole of `FONT_SETS` plus the two fixed admin faces. It has to, because the type map is live: `config/theme` arrives over `onSnapshot`, a picked heading-face option remaps `--font-heading`, `config/theme.fonts` may name any bundled set outright, and the admin's page preview renders a candidate document in a frame. All four go through `buildRuntimeThemeCss`, which writes a `--font-*` stack — and a stack naming a family with no `@font-face` block renders the fallback. Declaring only the build-time preset's faces meant every one of those switches silently degraded to a system serif.
- Set type from the eight-step fluid scale: `text-nameplate`, `text-h1`, `text-h2`, `text-h3`, `text-lead`, `text-body`, `text-caption`, `text-folio` (design brief §3.7). Each step carries its own line height and tracking. Never pick a default Tailwind size instead.
- Public text fields and selects, including the demo's site-style selector, use `text-body` with its 1rem floor. Keep native zoom available.
- Name a font by its role, never by its family: `font-heading`, `font-body`, `font-data`, `font-mono` (design brief §3.2). There is no `font-accent`: PR2 removed the retired role. Zine's handwritten callout runs on the `--callout-font` component token, which is a component contract and not a fifth role.
- `font-variant-numeric: tabular-nums` on all dynamic values: Timers, counters, prices, schedule columns.
- `text-wrap: balance` on headings, `text-wrap: pretty` on descriptions, neither on long-form. Reach for the `text-balance` and `text-pretty` utilities, never an inline `style` — a class is what the scanner, the reviewer, and a preset can all see.
- `overflow-wrap: break-word` wherever long words, links, or IDs might overflow; `white-space: nowrap` for labels and badges.
- Set `-webkit-font-smoothing: antialiased` and `-moz-osx-font-smoothing: grayscale` once, on the root.
- Store copy in natural case; control presentation with `text-transform`. (Email templates follow the same rule: content and presentation stay separate.)
- Smart punctuation: Curly quotes, en dashes for ranges, em dashes for asides, the single ellipsis character.
- `text-underline-position: from-font` with `text-decoration-skip-ink: auto`.
- The full text of truncated content must be reachable by touch and keyboard through an expanded view or a link to the record. A tooltip may repeat the text, but must not be the only route to it.

**Editor action stability.** Content record editors keep Save and Publish in position when work starts or feedback appears. `AdminPageHeader` puts editor feedback in its own full-width row outside the action toolbar and top-aligns desktop actions beside the title. Feedback wraps normally and keeps its existing live-region behavior. `ActionLabel` reserves the width of both idle and pending wording while exposing only the active label. The Page, content-block, Update, Timeline, Session, Speaker and Organization editors and the content-section header use these owners; inline image-editor feedback stays with its image controls.

## Colors

- Every palette step must earn its place — no unused steps.
- Use semantic tokens (`--color-text-secondary`), never primitives (`blue-500`). This is the same rule the hex sweep enforces in code: Colors resolve through `config/theme` custom properties (ADR 0001, decision 10).
- Name tokens by role, never by appearance or first use. Reserve `accent` for the brand color so `primary` doesn't mean both brand and body text.
- **A client sets one color, and the supporting colors are derived from it**: The darker and lighter steps, the three rule weights and the control boundary (ink mixed into the ground at fixed shares), and the whole dark palette (authored from the light one, never inverted). Semantic colors come from the site style and are not part of the brand decision — a client's color does not get to redefine what "warning" means. A raw per-mode override is an EXCEPTIONAL control for a brand guide that names an exact value: Every use takes one token out of the derivation permanently, so it stops moving when the brand color moves. There is no second brand field: `adminAccent` is gone, and the admin's marker takes this same resolved colour rather than one of its own.
- Don't borrow a token from another role; when a role changes color, mint a new token.
- Measure contrast against the actual rendered background, not the page background.
- Dark mode is its own palette, not light mode reversed. Every color token is defined under both `:root[data-mode='light']` and `:root[data-mode='dark']`, and a token missing from either block is a bug (design brief §8.2).
- The mode comes from `data-mode` on the root element. `config/theme.mode` sets the policy — `light`, `dark`, or `system` — and `lib/modeRuntime.js` writes the attribute. Never add a `.dark` class of your own.
- The preset comes from `data-theme` on the root element, and its values are the seven preset ids (design brief §3.4). A theme remaps the same custom properties. It never introduces a property name and never introduces a class. `EventConfigProvider` writes the attribute from `config/theme.preset`.
- The motif set comes from `data-motif-set` on the root element (design brief §3.8). A custom property cannot rewrite the asset a second custom property points at, so the set switch is an attribute for the same reason the mode and the theme are. Render a motif as a `mask-image` painted with `--color-ink-motif`, or inline it as an SVG symbol reading `currentColor` — never as an `<img>`, never as a `url()` fill.
- The admin has its own palette: The `admin-*` tokens (design brief §5.2). The admin obeys `data-mode` and ignores `data-theme`, so the `admin-*` blocks are emitted once per mode and never once per theme. **There is no separate admin marker colour to set.** The `config/theme.adminAccent` field is gone; `--admin-client-accent` appears in exactly one place — the mark beside the page title — and it takes the resolved brand colour for the mode, which is the same value the site paints. A mark is non-text user interface, so it holds 3:1 against `--admin-ground-raised`, the title band it sits on; below that it falls back to `--admin-ink` and the editor says so in words. Nothing is clamped, and the site keeps painting the client's colour either way. The action family and the rail grounds are the one part of the palette that moves per deployment: `resolveAdminScheme` (`packages/shared/src/theme.cjs`) rewrites them from the main brand colour, or from the house scheme `config/theme.adminScheme` names, stepping every value to its bar in both modes. A component reads the tokens and never the seed.
- Every palette block matches a scoped element as well as `:root` (`scripts/lib/tokens.cjs`). That is what lets the page preview render the client's pages inside the admin: Its frame carries `data-theme`, `data-mode`, and `data-motif-set` (internal names — Vocabulary above) for the draft and resolves the whole set from its own declarations. The `admin-*` blocks stay root-only, because the admin never renders inside that frame.
- Use the rule tokens for rules: `--rule-hairline-*`, `--rule-strong-*`, `--rule-nameplate-*` (design brief §3.7). A rule never borrows an ink step and never carries brand color.
- A form control's boundary (`input`, `select`, `textarea`) uses `--color-border-control`, never `--rule-hairline`. WCAG 1.4.11 needs 3:1 against the ground it renders on; a rule is tuned for low-contrast structure and falls well short of that bar.
- Under `prefers-contrast: more`, public secondary ink, rules and control boundaries gain contrast through the same five existing tokens. Secondary text targets 7:1 and control boundaries target 4.5:1 on both public grounds. Hairline, strong and nameplate rules retain their order. The seven designed palettes already exceed 7:1 for primary body ink, which stays unchanged. Advanced grounds feed the derivation; an impossible pair keeps the better ink. The browser preference changes rendered values only. The admin, semantic state colours and print retain their current palettes.
- One theme mechanism, used consistently. This repo's choice: The `config/theme`-driven custom-property chain (ADR 0001, decision 10) — not ad-hoc `.dark` classes per component.
- Define gradient interpolation: `in oklab` for even brightness, `in oklch` for vivid midtones.

## The admin surface

The admin CMS is the seventh design surface and it is not a preset. The full spec is `docs/plans/2026-08-27-admin-identity-story.md` as amended by `docs/plans/2026-09-10-admin-editorial-desk.md`; these are the rules a review checks.

The redesign approved on December 2, 2026 set the rules below for the rail, page anatomy, lists, side panels, saving and publishing, Undo, type, controls, shadow and the page editor. They are the standard a new or changed screen is built to. Screens that predate them move over area by area on the `cms-redesign` branch; until a screen moves, its current behaviour stands, including its explicit Save, its confirmations, its item limits, its width and the Find work search of rail sections and recently visited records. Do not describe a screen to staff by these rules before it has moved.

A client can ask for the previous admin back after the switch, and going back means deploying `main` on the same data. So the redesign writes only data the admin on `main` can read: it never drops or renames a stored field, never changes a field's meaning or type, and never needs a one-way migration. New data goes in new, optional fields that `main` ignores. Private drafts and the one Publish per page are held to this most of all: a draft or publish the redesign writes must still load, edit and publish in the admin on `main`.

The redesign does not change the public pages. Every client's public pages look and work the same on `cms-redesign` as on `main`. A shared file (`theme.css`, `tailwind.config.js`, `theme.cjs`, `index.css`, `EventConfigContext`) may change only values the admin alone reads, and a change that touches one comes with a public-page comparison: the same pages at 390 and 1440px, light and dark, with no pixel different.

The redesign loses no feature. Every control, action, setting and workflow in the admin today has a named place in the redesign before the switch. One the approved direction does not place is a question for the product owner, never a quiet removal. Parity is the floor: a small addition that makes a task faster may come with a moved screen when it fits these rules and needs no new dependency or data shape.

The redesign is at least as fast as the admin it replaces. Loading the admin and the main tasks (editing page text, adding a speaker, publishing) are measured before and after, and the numbers go with the change.

- **It reads `admin-*` tokens only.** A `brand-*` utility, a `font-heading`, or a `rounded-brand` inside the admin shell is a bug: The room would restyle itself every time a client changed their palette. The public site's own controls live in `components/forms/publicForm.jsx` and the admin's in `admin/components/formControls.jsx`; neither imports the other.
- **Navigation is the rail:** A grouped standing list of words on the rail ground down the leading edge, in five groups — Website, Program, People and tickets, Communications, Settings — with group heads in sentence case. Each item is an 18px stroke icon beside its word. An item takes the name the public site gives the same thing: If the site's menu says "Partners", the rail says Partners. The Overview stands above the five groups, alone and with no group head, because it is the page the admin opens on and it reports on every group below it. The rail scrolls on its own, so a short window never hides an item behind the foot. The foot holds one account button with the person's name, which opens Help, Appearance and Sign out; no unlabelled icon stands in the foot. **Appearance** (System, Light, Dark) is each person's own choice, remembered for that person; the public site's display mode never sets it. Each group head is a button with `aria-expanded` and `aria-controls` that folds its list. The group that holds the current page opens on every navigation, and a closed group that holds it names the current page under its head. On a wide screen **Hide menu** narrows the rail to the job mark and a **Show menu** button: one control, which keeps the focus, with `aria-expanded` and `aria-controls`. The groups' open state and the hidden rail are remembered per browser (`admin/layoutPreference.js`), and nothing animates. On a phone the event mark and a native **Menu** disclosure form the top band; the disclosure names the current section and opens the same folding groups and the account button. An icon in the rail never stands without its word: no collapse to glyphs, no counts in bubbles. The groups and items are one list (`DOCKET` in `admin/AdminLayout.jsx`); a new section is one line in its group. The current item carries four signals, never color alone: The leading-edge marker, the bold weight, the filled action-blue ground, and `aria-current="page"`. The client's mark sits at the head of the rail on a small white tile.
- **Every page has the same anatomy on one grid** (`AdminPageHeader`): A breadcrumb, then the page's name at the title step with the page's actions at the end of the same row, then an optional status sentence, then the work area. All four run to the full content width. The mark in the client's colour sits beside the name, and the record's state badge beside the name or under it — never above it. No help icon sits on a title, and no identifier line in the code face runs under it. A screen has one filled action. Further actions go in a ⋯ menu at the end of the row, named "More actions" for assistive technology. The row holds the top of the viewport while the page scrolls from the 640px breakpoint upward. On a phone the primary actions sit in a fixed bar at the bottom of the screen and never wrap into ragged rows; the bar follows the bottom-bar rule in Layout.
- **A list of records is one component** (`RecordList`): In order, a search field, filter tabs with a count on each, a result sentence ("6 of 16 speakers still need something"), and the table. A row opens its record on a click anywhere in the row. Row actions show on hover and on keyboard focus, and always on a touch screen. Selecting rows raises the bulk-action bar (below). On a phone each row becomes a card. Speakers, sessions, partners, attendees, updates, invoices and the email log all use it; a list page does not build its own rows.
- **A record opens in a side panel over its list** (`SidePanel`), full screen on a phone, so the list keeps its place and scroll. Fields run in one column; two or three short related fields may share a row. Each field is sized to the answer it takes, so a year field is not as wide as a description. The panel ends with **Where this shows**: the pages and places on the public site that display this record.
- **The container follows the content.** A side panel holds a record or a review step with more than four fields or any scrolling. A dialog holds a short confirmation or a picker; on a phone it anchors to the bottom of the screen. A menu holds the actions on one item. A dialog title is set in the admin's face, never the site's.
- **Three state words, everywhere:** `Draft`, `Live`, and `Live with unpublished changes` (`admin/recordState.js`), each set as a word in a badge whose tinted ground and ink agree with it (`StatusBadge`; seven tones, never a pill). A record with a draft also sits on `--admin-ground-proof` (an internal token name — Vocabulary above), and a successful publish resolves that tint to the base ground over 160ms on `opacity` — instantly under `prefers-reduced-motion`. The tint is the second signal; the word is always present. In a list, a badge marks only the exception: One hidden speaker shows "Hidden from site", and the fifteen live ones show nothing.
- **Content saves itself to a private draft; each page has one Publish.** Pages, sessions, speakers, partners, updates, the site style and tickets share one model. As the person types, the draft saves, and one status in one place says so: "Saving…", "Draft saved 2:14 PM" or "Not saved. Retry". A block or a section carries no Save or Publish of its own. **Publish** opens the list of unpublished changes with who made each; another person's changes start unticked. A check runs next: yellow for advice, red only when the public page would break, and only red stops the publish. Every publish can be undone, and version history covers every one of those types.
- **Settings save when the person says so.** An edit raises one bar with **Discard** and **Save changes** (`SaveBar`), which stays in view until the edit is saved or discarded. A field shows its error only after a save attempt, beside the field and in a linked summary at the top of the form; an untouched new record shows no error.
- **One action colour.** `--admin-action` carries the filled primary button, the current rail item, the link ink, and the focus ring. It is authored navy and at runtime follows the main brand colour, worked to its bars, unless **Admin colours** names a house scheme; it is never the raw client accent, and a component never reads the brand colour to paint an admin control. One filled action per surface; the secondary control is white inside a strong rule, and the destructive control sits on the alarm ground and fills only under the pointer.
- **Controls hold one height per pointer.** A field and a button are `--admin-control-height` tall: 2.25rem (36px) with a fine pointer and 2.75rem (44px) with a coarse one, set at the base step of the admin scale. Editable text is at least 16px on coarse pointers to reduce mobile focus zoom; fine-pointer admin typography retains its own scale. A quiet in-row link may drop to the 24px minimum on a pointer surface and holds 44px on touch.
- **A bulk action sits in a row above its table:** A `role="status"` count of what is selected ("No files selected", "3 files selected"), the actions, and one **Clear selection** control. A row that can be selected carries a labelled checkbox with a 44px target; the tick is the first signal, and the soft action ground on the row is the second. The head checkbox selects every row shown and turns indeterminate part way. A change to a filter clears the selection, so an action never reaches a row that is not on screen. The action is never `disabled`: With nothing or too much selected it says why, and while it runs it carries `aria-busy` and `aria-disabled` and ignores a press. A sortable column head holds a button that states the order in words ("A to Z", "Newest first"), and the sorted head carries `aria-sort`.
- **Delete happens at once and offers Undo.** A deleted row gives way to the line "Deleted … Undo" in its place, which stays until the person leaves the page. Nothing asks first. Undo restores the whole record, with everything the delete removed alongside it; a delete that cannot be restored that way keeps a confirmation (next rule).
- **A confirmation remains only where Undo cannot reverse the action**, such as sending email or removing someone's access. It stands still and states what it costs (`DestructiveConfirm`): The alarm ground inside the alarm rule, a sentence naming what is removed and whether anything survives, and a confirm button beside Cancel that repeats the consequence at normal size. Nothing animates in a destructive moment.
- **Pending work follows [Waiting and progress](#waiting-and-progress).** State the action immediately. The admin can show a waiting indicator at one second, explain a longer wait at ten seconds and update the words at sixty seconds. Keep the indicator static under reduced motion and remove it with the result in the same render, with no exit motion. Offer a retry only when the caller supplies a safe repeat.
- **Two faces, fixed, on the admin's own scale:** Source Sans 3 carries everything a person reads as language, across its 400 to 700 weights, on the six-step `--admin-text-*` scale: 13, 14, 15, 17, 20 and 24px, base 15px, title 24px. Names, dates, times and counts are language and use Source Sans 3 with tabular figures. IBM Plex Mono is kept for codes, file names and web addresses: a value a person would copy, paste, or compare character by character.
- **Labels carry the meaning; no help icon.** A label uses the organizer's words (COPY_STYLE.md, The admin's words). A hint sits under a field only when the label cannot carry the meaning alone. No "?" icon sits on a label or a title. Times use the 12-hour clock, and the event's zone is named once per screen. A text field that takes formatting offers Bold, Italic and Link buttons; nobody types Markdown.
- **Icons are one 18px stroke set and stand beside a word.** An icon stands alone only in a toolbar, with a tooltip and an accessible name, and never on a destructive action.
- **Motion uses two durations on the existing ease-out curve.** Hover, press, switches and exits take `--motion-fast` (120ms). Disclosures, arriving rows, panels, menus and the save bar take `--motion-base` (160ms). Reordered rows slide to their place; a deleted row gives way to its Undo line; a changed section flashes once in the preview. Nothing loops or pulses except a waiting indicator, which follows Waiting and progress. With reduced motion every change is immediate.
- **One switch, with a knob and a word** (`Switch`): `role="switch"` and `aria-checked`, a sliding knob, and "On" or "Off" beside it, so off never reads as on. The label names the enabled state. A switch saves on the same terms as the form it sits in; it does not save by itself inside a form that has a Save.
- **The phone is for quick fixes.** Lists become cards, record panels go full screen, the page editor gets **Edit** and **Preview** tabs, and Save and Publish stay in a fixed bar. The page never scrolls sideways at 320px; a wide table that keeps its own named scroll region, such as the version comparison, still may.
- **A bar between two panes is a window splitter** (`admin/components/PaneSplitter.jsx`): A focusable `role="separator"` with `aria-orientation="vertical"`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax`, a value in words, and `aria-controls` on the leading pane. The Left and Right arrow keys move it, Shift moves it further, Home and End go to the limits, and Enter or a double-click resets it. A visible reset button sits beside the panes. The bar is a 24px target, and its grip widens and fills on focus, so the state is not colour alone. Limits keep each pane usable, and below the side-by-side width the panes stack and the bar is gone. It changes only the room each pane has: never a frame's CSS width, a draft, or a published value.
- **Unpublished changes have one count.** The banner above the stone and the Unpublished changes page read one source (`admin/PendingChangesContext.jsx`): The dirty drafts of every publishable collection, never the publish run rows. The banner is one sentence and one link, set in `--admin-ink` on `--admin-ground-proof` above the stone, with no live role, no dismiss control, and never a count on the rail.
- **The tour is a panel, not an overlay.** The editor tour (`admin/components/AdminTour.jsx`) is an `aside` at the head of the stone, on the panel ground inside a hairline rule. It has no scrim, no motion, and no anchored overlay, so the admin stays usable behind it. Its steps come from the docket the tier can reach. Each step's heading takes the focus, and the step line sits under the heading, never above it. **Back**, **Next** (**Finish tour** on the last step), **End tour** and the Escape key are the whole keyboard path. Ending it returns the focus to the account button when the rail is open, to **Show menu** when the wide rail is hidden, or to the visible **Menu** disclosure when the phone rail is closed.
- **Stored mail HTML renders only in the preview frame.** Stored email HTML reaches the screen only through `admin/emailPreview.js` `buildPreviewDoc`, as the `srcdoc` of an `<iframe>` with an empty `sandbox`. That document opens with a content policy that blocks script and every fetch, and its links show as their words only. The plain-text body renders only as a React text node. Neither one goes through `innerHTML`, and the frame never takes a sandbox token.
- **A date and time staff enter is on the event's clock.** `EventDateTimeField` (`admin/components/EventDateTimeField.jsx`) is a fieldset: The legend names the instant, a native **Date** and **Time** input sit under it, the event's zone is named in words, and a status line states the result with the zone and the UTC offset for the chosen date. It stores the RFC3339 instant the contract already takes (`lib/eventDateTime.js`). It never moves a time across a clock change: A skipped time is refused with the reason, and a repeated time asks which one, with two radios. Staff never type an offset or a UTC time.
- **The event's time zone is chosen, not typed.** `TimeZoneField` (`admin/components/TimeZoneField.jsx`) is the WAI-ARIA editable combobox with list autocomplete. Staff search by city, region, the zone's usual name, or a UTC offset, and each option shows the city, the region, the zone's name, and its current offset (`lib/timeZoneOptions.js`, from `Intl.supportedValuesOf('timeZone')` with a fixed fallback list). Focus stays in the field: Down and Up open and move the list, Page Down and Page Up move ten, Enter chooses, and Escape closes and puts the saved zone back. Leaving the field without a choice changes nothing. The saved zone is marked **Current** in words. The list sits in the flow under the field, so it wraps at any width and zoom. The stored value is still the IANA name, stated once under the field. A line under it names the offset on the event days, and names both offsets when the clocks change during the event.
- **A list of records has one add control and a remove control inside each record.** The add control sits in the panel heading as a plus and a word (**+ Add day**). Each record's heading carries its own **× Remove** control, whose name says which record it removes ("Remove day 2, Workshops"), so × never reaches an unrelated record. Both keep the full control height (`admin/components/listItemControls.jsx`). Focus follows the change: The new record's first field, or the remove control now in a removed record's place. A record that sessions point at says so under its fields, and its remove control opens a stated consequence first (`RemovalWarning`), with **Remove … anyway** and **Keep …**. Nothing goes until the form is saved. Until every list that can point at a record has loaded, and again while one of them is retrying after an error, the add and remove controls stay focusable but unavailable (`aria-disabled`), and the panel says why. A warning's consequence is the focused group's description, so it is read as focus lands. A record with several fields, such as an event day, stays a row; it never becomes a chip.
- **A stored id is not a field.** A new event day takes the next free `day-N` that no day and no live or draft session uses, when it is added. The id stays with the row through a refused save and a retry, and a saved day keeps its id for good (`admin/components/EventDaysEditor.jsx`).
- **Chips.** A compact chip is allowed for a list of short single values, such as tags. It is one value and its own remove button, named for the value ("Remove Practice", never a bare ×), at the full control height, so the shape never shrinks the target. It shows no state: selected, current, and error stay words and rules. A chip may take the full round. The file that draws it is listed in `CHIP_FILES` in `lib/motionContract.test.js`, with a test of its own beside it, and the contract test holds it to these rules. Decorative pills, status pills, and pill tabs stay refused.
- **A version list is newest first.** Each version names its number, its time on the event's clock with the zone, and the account that published it, then a what-changed table (field, before, after). The comparison keeps a readable column measure in its own named, keyboard-reachable horizontal scroll region on narrow screens. The page stays within the viewport; version headings and restore actions stay outside that region. Long words can break within a value. Stored content is rendered as text, with rich-text formatting removed; a stored URL is not a link.
- **A surface is ruled; a floating layer casts a shadow.** A panel is a white surface inside a hairline rule with the panel radius. Only a layer that floats over the work — a menu, a side panel, a toast, a dragged row — takes the one soft floating-layer shadow token. In dark mode the primary button holds enough contrast to read as available, and the rail stands apart from the page by its ground and a rule.
- **The page editor opens on the page.** A section outline on the left sits beside a live preview of the page; a click in the preview selects that section or block in the outline. Every block uses one frame: its type icon, a summary of its content, and one ⋯ menu with Edit, Duplicate and Delete. A section moves by its grip or by the arrow keys. **Add section** sits between sections and opens drawn templates. Every section and block can be duplicated, except a block the public page shows only once, such as the home hero's photo; its menu has no Duplicate. Structure settings sit behind **Section settings**, and authoring limits never reach the client: no item count blocks a hero photo. The Spanish text sits in a **Spanish version** disclosure on each block. Three radii: A control, a panel, and the small one a badge takes. A full round belongs to a listed chip only.

## The project site

`docs/` is the GitHub Pages surface — the landing page and every generated documentation page. It is not an `apps/web` surface, but it is Event Runner's own front door, so it is held to the same design language and reviewed against this document.

- **It mints no token.** `docs/tokens.css` is generated by `scripts/build-pages.cjs` from `design/tokens/`, through the same generator that writes `apps/web/src/generated/theme.css`, narrowed to the tokens the site uses. `build-pages --check` fails on a stale copy, so the site cannot drift from the product's palette. `docs/styles.css` is the handwritten half: The three faces the site serves from `docs/fonts/`, the device contracts it composes, and its measure. Never hand-declare a name the generated file owns.
- **Use the Running Badger mark beside the wordmark.** The inline SVG takes the page's ink and accent tokens. Keep it decorative when the adjacent text already names Event Runner. Marketing pages and generated guides use the same mark and navigation. The favicon and social preview remain separate assets. No stacked cards, no tinted panels, no drawing behind the name.
- **A boundary states its own weight, and only one device draws it.** A major boundary opens on the strong rule and takes more air above it than anything else on the page. A secondary one is the heading with a hairline running out beside it. A subsection heading takes no rule at all — the heading face, the step, and the space are the signal. Both devices stay in the vocabulary; what is banned is stacking them, because a strong rule with a second rule two lines under it is what turns a page of boundaries into ruling.
- **Where the layout already separates, nothing is drawn.** A row of entries takes one hairline across the row and lets the column gap do the rest; the hairline returns between the items only when the row stacks and the gap is gone.
- **The folio floor is caption size.** `--text-folio` bottoms out at 11px, which suits a running head a reader glances past. Every folio this site renders is a functional label somebody has to read — the docket's group heads, a table's column heads, the status words, the pager's direction labels — so `--folio-size` resolves to `--text-caption` here. The tracking, the leading, and the case stay the folio's.
- **No page scrolls sideways**, at 320px or at 200% zoom on a 1440px screen. Wide content — tables, code blocks — scrolls inside its own container. Header titles follow the ellipsis rule above; other text containers break a long word. Inside a flex row, breaking the word is not enough: `break-words` draws the break but leaves the row's minimum at the whole word, so the row still refuses to fit its box. Use `.wrap-anywhere` (`index.css`), which lowers the minimum as well and still breaks only a word that cannot fit.
- **Paper has no dark mode here either.** Print a documentation page from a dark screen and you get the light edition: `docs/tokens.css` re-points the ink, the ground, and the rules at the light values under print media, and no print rule asks what mode the screen was in. What prints is the document — the masthead, the breadcrumbs, the contents, the article. The docket, the site nav, and the previous/next pager are ways of reaching another page, and paper cannot follow a link, so they leave. Nothing scrolls on paper, so a table and a code block let their content out of the box instead of clipping it.
- **Comments state the local contract, not the philosophy.** The rules live in this document; a comment in `docs/styles.css` or a generator says what the code next to it must hold to and why that specific choice, and points here for the rest.

## Accessibility

- **Text resize and reflow.** On public pages, in the admin and in the console, keep text readable and controls reachable by keyboard and touch at 320 CSS pixels and at 200% browser zoom on a 1440px screen. Text and controls must stay visible without overlap or page-level horizontal scrolling. Give wide tables their own labelled, keyboard-reachable scroll region. Use `.wrap-anywhere` in the web app for long words and URLs that would force a column wider. Preserve native browser and pinch zoom.
- Check 320 and 720 CSS pixel viewports and an enlarged root font in hosted fixtures. Record actual 200% browser zoom separately, with the starting and resulting viewport widths. Record Safari page zoom and iOS and Android text settings separately, with the browser and OS versions and what text sizing actually changed.
- Semantically correct native elements: `button` for buttons, `a` for links.
- Style `:focus-visible`; never remove outlines without replacing them.
- Only `tabindex="0"` and `tabindex="-1"` — positive values break tab order.
- Icon-only buttons get a descriptive `aria-label`; never `aria-hidden="true"` on a focusable element.
- Alt text describes purpose ("Search", not "magnifying glass"); decorative images get `alt=""`.
- Every input has a real label, correct `type`, and `inputmode`. (The OTP input is the first test of this: `inputmode="numeric"`, `autocomplete="one-time-code"`.)
- Never block paste — especially not on the OTP code field.
- Tooltips on disabled controls don't open via keyboard or touch; use visible text or `aria-disabled="true"`.
- Keep submit buttons enabled until the request starts; validate on submit with `aria-invalid="true"` and move focus to the error.
- Hit areas: Meet the WCAG 2.2 24×24 CSS pixel minimum or its stated spacing exception. Use 44×44px on touch and for shared buttons. The public footer's link lists are the exception: each link keeps the 24px minimum on every pointer so a ten-page footer fits on a phone screen (`.footer-link`). Adjacent touch targets keep at least `--space-xs` (8px) between them and never overlap. Keep compact visual controls inside comfortable targets.
- `pointer-events: none` on decorative elements (glows, texture overlays).
- Wrap hover styles in `@media (hover: hover)`; wrap motion in `@media (prefers-reduced-motion: no-preference)`.
- `role="status"` for routine updates, `role="alert"` for urgent errors only.
- Never use color alone for a status: Pair it with an icon, label or underline. In forced colors, preserve current navigation, selected and checked states, errors, focus rings and status badge boundaries. Use system colors for repairs; meaningful icons must remain visible or have text equivalents.
- Skip-to-content link is the first focusable element; anchored headings get `scroll-margin-top`.

## Layout

**The public frame has a responsive maximum. Running text fills it.**

- **Page shells use the small viewport height.** Use `100svh` with a `100vh` fallback; dialogs use `dvh`. Add a sticky bottom bar or `viewport-fit=cover` only in the same change as bottom padding of `max(var(--space-md), env(safe-area-inset-bottom))`. Recheck every fixed bottom element in that change.
- **The stage** (`--stage-max`) is the public frame. The header, navigation, schedule grid, directories, logo wall, footer and section heads run to it. It centers within `min(95%, 72rem)`, with a gutter from the spacing scale.
- **Running text fills the stage.** Paragraphs, lists, rich text, descriptions, intros and answers run to the same width as the section rule above them. Public code sets no reading measure and no `max-w-prose`; `stageLayout.test.js` fails on either. The operator replaced the old 48ch measure on Nov. 30, 2026 (issue #1469): "I hate these arbitrary margins that we put on text blocks that make it look like they are in a two-column setup where only one of the columns is populated." A narrower public width needs a purpose stated at the line: a form control or form panel, a short centered notice, a map embed, or a display device such as the handwritten callout.
- **Admin pages fill the content width on one grid.** The page anatomy, lists, tables, dashboards and editors run to the full workspace. A record opens in a side panel rather than on a narrowed page. Introductions, panel descriptions, field hints, notices, empty-state copy and paragraphs fill their container: no reading measure and no text-width cap. A field is sized to its answer, not to the page.
- **Context belongs to its container.** Public descriptions, notices and empty-state copy fill their container. Narrative inputs and multi-step forms fill their workspace. Console context text fills its available content width; its frame uses 95 percent at desktop widths with responsive gutters. Task-specific surfaces can be narrower: Long-form agreement reading, a focused sign-in or identity handoff, a short date/code/email control, a compact table column, a tooltip, an authentic email preview or a bounded modal.
- **The stage split** uses one full-width track without an empty margin column. Folios, including margin-style folios, stay inside the stage at the end of the rule.
- **The page contract owns the width token.** `design/tokens/components.json` reads the tier-2 stage family. The public frame retains its responsive margin and gutter at narrow widths and uses its maximum at wide widths. Admin fills its workspace and sets no maximum.
- **The arrangement variant maps onto the stage.** `grid` gives a section the stage's columns; `list` runs it in one column across the stage. The section head and the text under it run to the stage either way, because a section boundary is the width of the page it opens.
- **The stage gutter holds every device drawn outside it.** The Atlas coordinate mark sits `--space-sm` plus `--space-xs` outside the title block, so the gutter is `--space-lg`. A narrower gutter pushes the mark past the viewport and the whole page scrolls sideways.
- The gap between groups is at least twice the gap inside one: 8px within, 16px+ between. Use the named spacing steps (`--space-3xs` through `--space-3xl`), which are built to that rule: `xs` pairs with `md`, `sm` with `lg`, `md` with `xl`.
- Logical properties (`margin-inline-start`, `padding-inline-end`), not directional values.
- No fixed widths or heights on text containers.
- A system page states its own shape in `cmsPages.layout`: `header` (`nameplate` or `nameplate-compact` — there is no headerless page), `arrangement`, and `density`. Nothing migrates: A page that states nothing keeps the shape it already had. That is why two variants read what the page STATES rather than what it resolves to — an unstated `header` keeps the shell's own rule (the home page opens with the full masthead, every other page takes the running header), and an unstated `density` keeps the active preset's, which the shell mirrors onto the document element.
- **The operator does not assemble that shape out of parts.** `cmsPages.template` names one of six tasks — Standard page, Feature first, Directory with introduction, Long read, Schedule, Landing page — and each resolves to a bundle of the three values above (`apps/web/src/lib/pageTemplates.js`, mirrored in `functions/src/cms/pageTemplates.cjs` and pinned by `pageDoc.test.js`). The layout object stays the storage format; the template records which task was meant. A template is never inferred from the values: A page whose three variants happen to match one has not chosen it. The individual axes stay reachable behind the editor's disclosure, and moving one clears the template, because a page that no longer matches its template should not go on claiming it.
- **Where the navigation sits is a SITE setting with a page-level exception.** The site's answer is `config/theme.navPlacement` (`top` or `side`) and it covers every page that says nothing: A reader who meets a top nav on the home page and a rail on the schedule *by accident* has been handed two sites. A page may overrule it with `layout.navPlacement`, offered in the page editor's Advanced disclosure, and the shell reads the page FIRST, then the site, then the default — an exception the site setting could overrule would not be an exception. Reading the page first is also what keeps deployments that set it per page, before the site setting existed, rendering what they rendered. `side` moves the same navigation to the leading edge at wide viewports: Same landmark, same items, same place in the document, and below `lg` it is the top nav again.
- `density` is a set of token remaps, never a set of raw values. Each step maps the page and session contracts onto the spacing scale, and the block nearest an element wins — which is how a page overrides the preset for its own subtree and nowhere else.
- Sections carry a `slot`. The order down a system page is nameplate, `above` sections, the page's own core content, `main` sections, `below` sections. A section with no slot is `main`, which is where it has always rendered. A custom page has no core content, so it ignores the slot.
- **The slot keys are storage, not words the operator reads.** The editor offers two insertion points — "Before the main feature" (`above`) and "After the main feature" (`main`) — because that is the choice being made: Where a section goes relative to the page's built-in feature. `below` is a third stored position with no third name; it renders after every `main`, the control reads it as "After the main feature", and a section stored that way keeps it unless the operator moves the control.

## Rejected patterns

The list the design brief settles in §2.4, recorded here so a review has one place to look. This is holistic guidance, not a checklist to game: A reviewer may reject a pattern this list does not name, and may accept a listed pattern only where the brief grants an exception.

- **Eyebrow furniture.** Nothing sits directly above a heading. See Editorial devices above for the full rule and its three non-exceptions.
- **Decorative gradients.** No gradient blobs, no purple-heavy gradients, no gradient as a background event. A Banner block's Brand gradient is the one allowed section background gradient: two brand tokens, text gated at 4.5:1 against every stop (design brief §2.4). An image caption overlay uses white text on a black gradient bar with at least 85% opacity at both stops. This keeps the caption readable over any image.
- **Glassmorphism.** No frosted panels, no blurred translucent overlays used as style.
- **Zero-padded decorative numbers.** No `01` / `02` / `03` motifs.
- **Headline tricks.** No italicized or underlined single word in a headline.
- **Carousels.** No sliding text carousels, no auto-advancing content.
- **The tan-canvas look.** No warm-tan canvas paired with an oversized primary action.
- **Colored card edges.** No arbitrary colored left edge on a card, button, or block. No decorative colored rule across the top of a card.
- **Tiny low-contrast subtext.** Body-adjacent text meets the contrast bar in both modes.
- **Pulse dots.** No glowing dots, no pulsing status dots.
- **Fake 3D stacking.** No box-behind-box layering, no pointless depth.
- **Generic SaaS framing.** No startup marketing voice, no self-justifying subheads, no insider-facing copy a visitor does not need.
- **Pill-shaped everything.** No fully rounded decoration across the interface. A listed compact chip is a control, not decoration (see **Chips**).
- **Default-typeface tells.** Never ship Inter alone, Space Grotesk, or Geist Mono as the design default. Never use the stereotypical AI-site serif treatment.
- **Dead calls to action.** Every action has a stated workflow behind it.
- **Sectionless scroll.** Every page has named, meaningful sections.
- **Pointless forms.** No newsletter slot without a real purpose and a real backend.
- **Inconsistent dark mode.** A half-applied mode is a bug, not a polish item.
- **Semantic color conflicts.** Never use a color against its familiar meaning, and never use color alone for status.
- **Corner errors.** Never let a rounded-box stroke shrink at the corner — apply the concentric radius rule.
- **Cursor and reveal effects.** No oversized cursor animations, no reveal-on-scroll.
- **Repetition.** No verbose sections, no repeated promotional copy.

The brief names exactly two exceptions, both narrow: A bento grid that passes all five tests in §2.4, and the Zine preset's off-register stamp. Nothing else gets one, and a preset may not grant itself one.

## Writing

- Button labels start with verbs: "Save draft", "Delete project".
- Confirmation buttons repeat the consequence: "Delete project" / "Cancel" — never "Yes" / "No".
- One term per flow: "Continue" or "Next", not both.
- Links describe their destination: "Read the schedule", never "Click here".
- Consistent capitalization everywhere; sentence case is the default.
- Capitalize the first word after a colon, wherever the colon falls — after a standing label ("Risk: What could break", "**Illustrations**: None") and inside a sentence alike ("the day reads twice: A grid and a list"). Code spans, paths, URLs, and token names keep their own case, so a colon that introduces one leaves it exactly as it is: `text-wrap: balance` is written the way the property is written.
- Toggles are labeled by their enabled state: "Send read receipts", not "Disable read receipts".
- Empty states orient the reader and offer exactly one next action.
- Address readers as "you", not "the user".

### Error messages

State what happened and what the person can do next. Name the operation and use the control's actual label when it helps. Keep what the person typed in place. Do not blame the person, add apology filler, or use "Oops".

Before: "Something went wrong."

After: "The materials archive could not be downloaded. Try again."

Preserve a server message's useful facts and recovery steps, including a result that could not be confirmed or a change that saved only in part. Do not say that nothing changed unless that is known. Keep field names and the `field: message` format so forms can still mark the input. For a server failure without a known recovery, keep the page open and direct the person to support for help.


### Event hero and demo preview

Home owns its h1 and configured hero actions in EventHero. From 640px up, its copy has a separate column and the artwork fills the rest; no live text sits on the photograph. The column reads `--hero-copy-min-inline-size`, the title reads `--hero-title-fit`, and copy keeps `--hero-inset-inline` at every width. A surface-color veil is allowed only over the leading edge of the artwork. Below 640px, artwork and caption precede Home's title, details and actions in visual and reading order.

Schedule uses a compact image-only band when artwork is available. It preserves the safe image URL, required alt text, focal point and caption without repeating the event name. Its page h1 and event dateline sit below the band with the shared xl spacing step. Without artwork there is no empty band. Public main content uses xl top padding for both navigation placements. Dense session controls retain their tighter spacing. See the [binding design brief](plans/2026-08-27-design-system-overhaul.md) for the component contracts.

Demo preview hides the disclosure and style controls until Exit preview or Escape. It preserves theme, mode, and route. Client builds have no preview controls. Uploaded client marks remain supported, with no fallback square for an absent mark.
