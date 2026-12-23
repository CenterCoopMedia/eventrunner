# Public bundle budget

The budget measures the JavaScript graph required to render the first public snapshot. The Firebase runtime starts after that paint and has a separate ceiling. The report gives both costs and their combined first-visit download.

The read-only static demo also renders Home, Program and Speakers to HTML at build time, using the same React components and snapshot data. Its document includes compact, standard and wide layouts; a short inline selector installs the requested route and viewport before entry modules execute. Matching routes hydrate those nodes. Different preview styles, filtered Program URLs and other routes use the live renderer. Client deployments retain their runtime render.

The generated head preloads the hero source and any responsive candidates the rendered image offers. Heading, body and data fonts remain preloaded with `font-display: swap`; the Speakers paragraph can paint from the HTML without waiting for its route module. Hosted browser checks block the entry module at phone, tablet and desktop widths, then verify that normal hydration preserves the painted main and hero nodes.

## Measurement

- Build the normal deployment and the static demo.
- Record the raw and gzip size of the entry chunk and its static imports, then the automatic after-paint Firebase chunk separately. Report their combined first-visit download too.
- Report the largest modules in the initial graph before and after a split.
- Exclude lazy route chunks from the initial total, but give each lazy chunk its own ceiling.
- Keep the measurement script deterministic and run it in CI after the web build.

The first committed limits must be below the measured pre-change initial graph. Later changes can reduce a limit. They must not raise a limit without a written reason and new measurements.

Run these checks after each build:

```sh
node scripts/ci/bundle-budget.cjs --dist apps/web/dist
node scripts/ci/bundle-budget.cjs --dist docs/demo
```

`node scripts/build-demo.cjs --check` runs the demo budget on its own scratch build, so CI needs no committed `docs/demo/`.

The committed limits are:

- 430,900 raw bytes and 133,963 gzip bytes for the initial graph.
- 156,200 raw bytes and 26,700 gzip bytes for the stylesheets `index.html` names, which block first paint.
- 180,000 raw bytes and 49,945 gzip bytes for each deferred chunk.
- 560,000 raw bytes and 164,979 gzip bytes for the named `firebase-sdk` chunk. This exception covers the static dependencies of the deferred Firebase runtime. Storage, Firestore Lite and dynamic App Check remain outside that group and retain the ordinary deferred ceiling.

Every gzip figure is measured after each content hash in an emitted file name is replaced with fixed text of the same length. Raw figures are bytes as built.

Follow the approval and measurement rule in `scripts/ci/bundle-budget.json` when proposing a higher initial limit. The [bundle report](public-bundle-report.md) records the measurements for #1122.

### 2026-12-23: page frames leave the first load

A page other than home draws its own title and boxes while its code loads (`components/routeFrames.jsx`, `components/PageShape.jsx`). Home never draws them, but they were in the entry. They are now one chunk, `page-frames`. Home fetches it after its first paint. For any other page, `index.html` asks for it beside the entry, and the page's first render waits for it. In the demo the entry asks for it instead. The demo's HTML holds drawn pages, and in the Lighthouse check it is 14,568 bytes compressed. Above 14,600 it needs a second round trip, which adds 150 ms to the largest paint of home and Program: with the request in the HTML (14,647 bytes) it was 2,560 ms, over the 2,500 limit; without it, 2,404 ms.

| Build | Initial gzip before | Initial gzip after |
| --- | ---: | ---: |
| Normal | 139,713 | 133,199 |
| Demo | 139,586 | 133,196 |

The `page-frames` chunk is 24,160 raw / 7,284 gzip bytes, so a first visit to a page other than home downloads about 770 gzip bytes more than before, in parallel. The limits are unchanged.

### 2026-12-16: each site ships only its own style's palette blocks

The generated stylesheet carried a light, dark and more-contrast palette block for every site style, about 7 KB a style, on every site. A site now ships only the blocks for its own style. A site that changes its style before the next build gets the new style's palette from the runtime stylesheet, which is installed before the page's style attribute changes. The demo's style switch and Branding's preview take the same path.

| Build | Initial CSS before | Initial CSS after |
| --- | --- | --- |
| Public (`apps/web/dist`) | 194,940 raw, 28,582 gzip | 152,143 raw, 26,082 gzip |
| Demo (`docs/demo`) | 195,841 raw, 28,633 gzip | 153,044 raw, 26,132 gzip |

The stylesheet limit falls to the larger measurement plus 2%, rounded up to a multiple of 100 bytes, so the saving stays.

### 2026-12-12: gzip measured with hashes in file names fixed (#1870)

The initial chunk lists the file names of about 150 lazy chunks, each with an 8-character content hash. An edit to one lazy route renames many chunks, and the initial gzip size moves by tens of bytes with no change to first-paint code. #1862 left the merge queue over 21 bytes of this. The checker now replaces each hash with fixed text of the same length before gzip, only for file names in the build's own output. Raw sizes do not change, and a new lazy chunk still adds its name. The output prints both figures.

Measured with `node scripts/ci/bundle-budget.cjs` on local builds of `main` at `49f85fb7`:

| Build | Initial gzip as built | Initial gzip, hashes fixed | Old limit | New limit |
| --- | ---: | ---: | ---: | ---: |
| Normal | 135,430 | 133,831 | 135,800 | 133,963 |
| Demo | 135,789 | 133,952 | 135,800 | 133,963 |

The demo had 11 bytes left under the old limit and has 11 under the new one; the normal build's margin falls from 370 to 132 bytes. The initial stylesheet names no hashed file, so its two figures are equal and its limits are unchanged. Each deferred ceiling dropped by the hash share of the chunk nearest to it: the rich text editor chunk for the ordinary ceiling (55 bytes in the demo) and the SDK chunk for its own (21 bytes in the demo).

A demo build with one changed string in the Profile page renamed 208 files and measured 135,795 as built against 135,789 on `main`; with hashes fixed both are 133,952. A demo build with one character added to the Back to top label measured 1 raw byte and 3 fixed-hash gzip bytes more.

### 2026-11-19: held-up figure, initial and CSS limits raised (#1090)

A wait past one second shows the held-up figure. #1090 requires its drawings inlined as data URIs, because fetching a drawing during a stalled load defeats it, and the figure must render inside the route fallback, which is in the entry. The fleet coordinator approved both increases; a lazy figure would fail in the stalled load it exists for. The busy-control observer loads after first paint and stays out of the entry.

Measured with `node scripts/ci/bundle-budget.cjs` on local builds of `main` at `5b635a77` and of the change, with the same environment:

| Build | Initial raw | Initial gzip | Initial CSS raw | Initial CSS gzip |
| --- | ---: | ---: | ---: | ---: |
| Normal, `main` | 424,035 | 133,939 | 188,326 | 27,419 |
| Normal, with #1090 | 425,584 | 134,440 | 193,263 | 28,583 |
| Demo, `main` | 428,552 | 134,992 | 189,193 | 27,472 |
| Demo, with #1090 | 430,101 | 135,524 | 194,130 | 28,629 |

The JavaScript adds 1,549 raw / 532 gzip bytes: the figure component, the one-figure queue and the loading status's figure choice. The stylesheet adds 4,937 raw / 1,157 gzip bytes: about 2,040 raw bytes of inlined drawings, each inlined once in its `[data-motif-set]` block, about 420 of figure variables, and about 2,000 of figure and busy-control rules. On `main` the demo initial graph had 8 gzip bytes left. The new limits are the measured demo values plus about 500 bytes; the deferred and SDK ceilings are unchanged.

### 2026-11-12: Firebase starts after snapshot paint (#625)

The public snapshot needs neither Auth nor Firestore to render. Those clients now attach after a painted frame, with no timer or idle delay. Signed-in routes and a stored sign-in hint start the load immediately. The hint grants no authority; the existing Firebase user, rules and server-confirmation checks still decide access.

The owner approved a separately named SDK ceiling in #625. Hosted CI run [43343621985](https://github.com/CenterCoopMedia/eventrunner/actions/runs/43343621985), at `367809f5`, measured the normal initial graph at 412,245 raw / 129,479 gzip bytes and the demo at 416,582 / 130,440. The SDK chunk, including its runtime wrapper, is 548,017 / 160,309 in normal mode and 548,413 / 160,419 in demo mode. The ceilings above leave about three percent of headroom. No other deferred ceiling or CSS ceiling changes.

This changes when visitors fetch the SDK, rather than removing it from the first visit. The [bundle report](public-bundle-report.md) includes the combined bytes. A source-graph contract pins every Firebase package and `firebase.js` out of the entry, Schedule and Speakers graphs. Hosted browser checks block the SDK request and require the snapshot to remain readable without an automatic reload.

### 2026-11-10: initial gzip limit 292,000 to 293,550 (#788)

The attendee feed (#788) reads only server-confirmed data and pages with a stable cursor. Both came from fixes in its independent review. The feed route is lazy, but the Firestore SDK is in the initial chunk, so the four new SDK exports count there: `getDocFromServer`, `getDocsFromServer`, `startAfter` and `endAt`. The server-confirmation flags in the shared auth, profile and event config contexts also load with the first page.

Measured with `node scripts/build-demo.cjs --check`:

| Build | Initial raw bytes | Initial gzip bytes |
| --- | ---: | ---: |
| Demo, `main` at `51062a24` | 975,052 | 291,921 |
| Demo, with #788 | 979,318 | 293,051 |

The four SDK exports add about 670 gzip bytes and the context changes about 460. Without the SDK exports, the demo is still over the old limit, and main had only 79 bytes left. The new gzip limit is the measured value plus about 500 bytes. The raw limit is unchanged.

See [the current bundle report](public-bundle-report.md) for measured results.

## Split rules

- Split at route or feature boundaries that a visitor can understand.
- Keep the existing admin boundary lazy.
- Move rarely used public workflows behind route-level imports when their providers and shared shell do not require them.
- Keep each lazy route inside the current chunk error boundary and an accessible loading state.
- Prefetch only after clear user intent, such as focus, hover, or navigation preparation. The one exception is the pages for the venue (below). Do not download every route during the first paint.
- Do not duplicate Firebase or shared application state across chunks.
- Do not change caching or chunk names only to suppress Vite's warning.

## Route intent

The shell prepares a route's JavaScript and CSS after 100 ms of mouse hover, keyboard focus,
or a touch or pen press on an internal link. `src/routes.jsx` supplies both the router and the
intent matcher, including demo hash links. Route parameters and the CMS catch-all follow
React Router's path ranking. Downloads start only after intent, once per route module.
The page frames load after the first paint, so a link followed from home has its frame ready.
The route table stays in the entry bundle, so a direct link starts the matched page's import
without a separate registry download or an extra loading placeholder.
The optional intent handler loads on the first link interaction; a quick mouse sweep still
cancels the page download. Save-Data and 2G connections also skip that handler download.

Save-Data and slow-2g/2g connections skip prefetch. This prepares code only; page data,
images and fonts still load when the page renders. A failed prefetch stays silent and leaves
the tab's reload budget unchanged. Navigation can retry that import and retains the chunk
error boundary's recovery. A successful prefetch avoids the route loading placeholder.

## Pages for the venue

Venue networks fail between two taps, and a page whose code was never loaded cannot open
then. While the page is idle, a signed-in person with a ticket or a registration gets the
code of My schedule, a session and My tickets, the published program, their saved sessions
and their tickets. This starts 24 hours before the event and stops when it ends
(`src/components/VenuePages.jsx`, `src/lib/venueData.js`).

Measured on December 23, 2026, compressed: about 40 KB of code and 43 KB for a program of 200
sessions with 500-character descriptions (11 KB for 50 sessions). The build's list of speakers comes with the code and
grows with the event. Everybody else, and any connection that reports Save-Data or 2G,
downloads nothing early. A 3G connection does download it, and an iPhone reports no connection
type, so it always does.

## Acceptance

The public entry graph stays within its CI limit in both build modes. Direct navigation, client navigation, loading, chunk failure recovery, and demo hash routes continue to work.
