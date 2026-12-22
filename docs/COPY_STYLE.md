# Copy style

Use direct, operational English in every current user-facing surface.

This guide follows the main principles of ASD-STE100 Simplified Technical English. It is not a claim of formal ASD-STE100 certification.

## Write the action or fact first

Tell the reader what to do, what happened, what is required, or what a control changes.

Prefer:

- Select a site style.
- Save the page as a draft.
- The demo is read-only.
- This option reduces the schedule row height.

Do not introduce an instruction with sales language, a rhetorical question, or a general claim.

Error messages follow [the interface writing rule](interface-guidelines.md#error-messages): State the failure and the next action, preserve typed input, and avoid blame, apology filler and "Oops".

## Name the work in a busy control

A busy control names the work it is doing, from the press: "Saving the session…", "Sending the invoice…", "Loading more tickets…". Do not use a bare "Saving…", "Uploading…", "Checking…" or any other one-word verb. Start with the verb, name the object, and end with one ellipsis character. `npm run check:copy` blocks a one-word busy verb in `apps/web/src`. One exception: The state word in a list of sent files ("Sending…", "Sent", "Failed") sits beside the file name, which names the work.

If the work is still running at ten seconds, the control shows "Still" and the verb on one line: "Still saving…". Where even that would wrap in a narrow control, it shows "Waiting…". The control never grows. A screen reader hears the full words, once: "Still saving the session. This is taking longer than usual." Do not blame the reader, the network or the server, and do not apologize. A control whose work states its own count, such as an announcement send, keeps its pending words; its count line reports a stall instead.

A **Try again** control appears beside a late control only where a repeat is safe: a read, or a write that reuses a stored request id. A late send, charge or invoice with no such id keeps its words; its confirmation says where to check, such as the Email log. `components/BusyLabel.jsx` holds the rule.

## Use one term for one concept

Use the same term in the interface, documentation, email, and support text.

- Use **site style** for a complete public-site design preset.
- Use **display mode** for light or dark mode.
- Use **admin panel** for the staff editing interface.
- Use **client deployment** for one client's Firebase project and event site.
- Use **organizer** for whoever runs the events. On an organization site, "the organizer" is the organization that the public profile describes. "An organizer" is one person on its team.
- Use **organization** only for a sponsor or partner on an event site, and for the client's account in the console.

Do not switch between near-synonyms to make the text sound varied.

## The admin's words

These words are the standard for the admin redesign approved on December 2, 2026. A screen adopts them when it moves to the redesign (interface-guidelines.md, The admin surface); until then its current labels stand, including **Find work** and the reason a full section gives for refusing another item.

Admin labels use the organizer's words, not the system's. A rail item takes the name the public site's menu gives the same thing. Write the label so it needs no hint; add a hint under the field only when it cannot.

| Write | Not |
|---|---|
| Web address | Path, slug, URL path |
| Replies go to | Reply-to |
| Rooms | Places |
| Going public | Phase, Phase now |
| Main session (for a session another session sits under) | Parent session |
| The page's own name (Schedule, Speakers) | Built-in page, system page |
| Sections can be moved | Is reorderable |
| (no label: the redesign removes authoring limits from the client's view) | Max blocks, Section 1 max blocks |
| Find anything | Docket, Find work |
| Hidden from site | Not visible, visible: false |

Developer terms never reach an organizer: no field names, collection names, ids or schema words in a label, hint, badge or message. Keep the code face for codes, file names and web addresses; names, dates, times and counts are written in the interface face. Write times on the 12-hour clock (2:14 PM) and name the event's time zone once per screen.

### Errors the admin shows

This standard was set on December 2, 2026. It covers every error, warning and "try again" message in the admin panel.

1. Show an error only when something the organizer tried to do went wrong, or when they cannot reach their goal.
2. Say what went wrong in plain words. Where it matters, say what did not happen or what is still safe. Give the cause or the impact in a few words, and one next step that helps: wait for a fix, press **Report a problem**, or try again in a minute.
3. When nothing blocks the organizer's goal, show nothing. Report our own background failures with `reportClientError` (`lib/clientErrorReport.js`) so that we can fix them. A list that stops refreshing while its rows are on screen uses `admin/useListenerFailureReport.js`.
4. Do not show codes, system terms or "Something went wrong" on its own. Do not offer "try again" where a repeat cannot help. When the fix is ours, give a **Report a problem** button (the `report` prop on `Notice` and `ServerErrorSummary`), not only the words.

Claim only what the code knows:

- Write "was not saved", "nothing changed" or "is still on the site" only when the server answered with a refusal. A lost answer, a timeout, or a 5xx with no reason can mean that the change was stored. Write "We could not tell if this was saved" (or sent, or deleted) and say how to check.
- Never say the team was told, is being told, or knows. Whether a report arrives is not known when the words appear. Offer Report a problem instead.

`admin/userMessage.js` turns an error into these words. Use it instead of a new copy of the same rules.

## Keep sentences short

Use one main instruction or fact in each sentence. Split a sentence when it contains several conditions, results, or exceptions.

Use lists only when the reader must compare or complete several items.

## Use active verbs

Prefer:

- Select **Save draft**.
- Event Runner creates the page.
- The client owns the event data.

Avoid passive constructions when the actor matters.

## Describe design choices directly

State the visible change and its purpose.

Prefer:

- Uses condensed headings to fit long titles in less space.
- Adds a hairline rule below the header.
- Reduces row padding so more sessions fit on one page.

Do not describe a design as a character, story, voice, journey, or object that acts like a person.

## Remove unsupported promotion

Do not use broad claims about quality, ease, innovation, or business value. Replace them with a supported fact.

Prefer:

- Staff can edit the schedule without changing code.
- Each client uses a separate Firebase project.
- The demo includes six site styles.

## Use simple punctuation

Use full stops for separate facts. Use a colon before an explanation or list. Use parentheses only for brief supporting information.

Do not use a long dash when a full stop, comma, colon, or parentheses is clearer.

## Keep necessary technical terms

Use a technical term only when the reader must identify a setting, file, service, or result. Define it at first use when the audience may not know it.

Do not replace a precise product or platform term with vague wording.

## Scope of the automated check

Run:

```sh
npm run check:copy
```

The check covers current hand-maintained UI, product, demo, email, print, setup, and operator copy. It does not scan tests, generated files, historical plans, architecture records, licenses, legal text, or issue history.

The check blocks a small set of high-confidence promotional phrases, assistant process language, rhetorical frames, design metaphors, and filler words. It parses JavaScript and JSX, ignores comments and code examples, and scans only the preset fields that users can read. Punctuation and sentence structure still require human review. A passing check does not replace editing.
