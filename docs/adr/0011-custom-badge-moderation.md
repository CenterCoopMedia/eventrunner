# ADR 0011: Custom badge moderation and the new-site default

**Date:** 2026-12-01  
**Status:** Proposed. Awaiting the product owner's acceptance or amendments on [#1079](https://github.com/CenterCoopMedia/eventrunner/issues/1079).  
**Issue:** [#1079](https://github.com/CenterCoopMedia/eventrunner/issues/1079). Parent: [#338](https://github.com/CenterCoopMedia/eventrunner/issues/338). Implementation belongs to [#1080](https://github.com/CenterCoopMedia/eventrunner/issues/1080) (server saves and removals) and [#1081](https://github.com/CenterCoopMedia/eventrunner/issues/1081) (reports and acceptance).  
**Scope:** The moderation contract for attendee-entered custom badges. This record changes no live event, default, feature flag, policy, stored data, provider or deployment.

## How to read this record

Each point that needs the owner's choice is marked **Owner decision**. It gives a recommended answer and the alternative. The owner can accept the recommendation, pick the alternative or write an amendment on #1079. Points marked **UNVERIFIED** come from reading source; no browser, emulator or deployed check confirmed them.

The examples below are synthetic. The owner's accepted examples become the expected values for #1080 and #1081. Current code output is not the expected value. Where current code differs from the proposed rule, the difference is listed as a gap for #1080.

## Current behavior

Source read at main `5aa12cacacb9e1d59bde201cc38313d501c8bc40` on December 1, 2026. Line numbers refer to that commit. #338 and #1079 cite the earlier audit at `ac8baabc`; some line numbers have moved since then.

- **New-site default.** `DEFAULT_ON_FEATURES` includes `customBadges` (`packages/shared/src/answers.cjs:54`). `buildFeatures` writes those defaults first and then applies explicit setup answers (`answers.cjs:272-287`). Commit `d28579a2a` made this change on November 5, 2026. The Admin guide states it (`docs/ADMIN_GUIDE.md:1186`, `:1200`).
- **Existing sites.** The rules treat a missing flag or a missing features document as off (`firestore.rules:280-283`). The public projection also drops custom badges unless the flag is exactly `true` (`packages/shared/src/profile.cjs:263-268`). The October 30 handoff on #338 says new events default off; that statement predates `d28579a2a`.
- **Validator.** `validateCustomBadges` allows three labels of 24 JavaScript string units (`packages/shared/src/badges.cjs:45-46`). Labels may contain letters, numbers, space, apostrophe, hyphen and period (`badges.cjs:59`). It trims, collapses spaces and lowercases (`badges.cjs:90-91`). It rejects a label that contains any blocked term as a substring (`badges.cjs:97`). The blocked terms are twelve role words (`badges.cjs:53-56`) plus `config/badges.customBadgeBlockList` (`badges.cjs:79-82`). The role words protect against role impersonation. They do not cover offensive language.
- **List shape.** [PR #580](https://github.com/CenterCoopMedia/eventrunner/pull/580) requires the configured list to be an array of strings (`packages/shared/src/config/schema.cjs:1061-1067`). It does not select a policy.
- **Who edits the list.** The list lives in `config/badges` with the badge catalogue. Staff and operators can both write that document (`functions/src/admin/config.cjs:293-298`). Only operators can write `config/features`, which holds the `customBadges` switch.
- **Save path.** The profile form validates labels in the browser (`apps/web/src/pages/Profile.jsx:241-270`). It then writes to Firestore directly (`apps/web/src/lib/profileSource.js:97-99`). The rules check only the flag, list type, count and exact duplicates (`firestore.rules:286-294`). The public projection runs the validator again and drops failing labels (`profile.cjs:263-266`).
- **Refresh.** A write to `config/badges`, or a change to the `customBadges` flag, refreshes every public profile (`functions/src/users/projection.cjs:265-286`).
- **Staff removal.** Staff and operators can remove one label (`functions/src/admin/customBadges.cjs:87`). The removal deletes matching text in a transaction (`customBadges.cjs:54-77`). The `admin_logs` row records action, document path, actor and time (`functions/src/cms/store.cjs:603-610`). It records no label, reason or policy version. Nothing stops the attendee from saving the same label again.
- **Reporting.** No badge-specific report path exists. The generic feedback form appears only when `feedbackInbox` is on (`apps/web/src/components/Layout.jsx:752-754`, `functions/src/admin/feedback.cjs:276`). It has no badge or attendee target.
- **Export.** Account exports include custom badge text (`functions/src/users/export.cjs:151`).

## 1. New sites and already enabled sites

#338 asks to keep free-text badges off until an event selects a reviewed policy. `d28579a2a` later turned the feature on for new sites. The two rules conflict for every site created after November 5.

**Owner decision: new sites.**

- **Recommended:** New sites start with `customBadges` off. An operator turns it on after the event owner accepts a policy version for that site and the report path from #1081 exists. Changing the default is a code change that follows acceptance; this record does not make it.
- **Alternative:** Keep the November 5 default on. The Admin guide and the Badges page then state that the default list blocks role words only, and the report path from #1081 becomes a release blocker for the default.

**Owner decision: sites that already have the feature on.**

- **Recommended:** Make no automatic change. This record gives nobody authority to turn off, migrate or edit an existing event's flag or stored labels. The coordinator asks each event's owner to accept a policy version or to turn the feature off. Until then the site keeps its current behavior, and its owner is told which protections it lacks.
- **Alternative:** The owner names a date. After that date, a site with no accepted policy version refuses new or changed labels and keeps showing labels already saved. This still needs that event owner's consent before any live change.

Sites with the flag missing or off stay off. No migration writes a value to them.

## 2. Policy scope, languages and roles

**Scope.** The policy covers free-text custom badges only. Catalogue badges, names, pronouns, bios and organization names are outside it. A policy version records its scope, supported languages, list maintainer, approving role, version number and review date.

**Owner decision: supported languages.**

- **Recommended:** English is the only reviewed language for the configured list. The validator keeps accepting letters from every script. Labels in other languages are allowed but are not reviewed against any list; staff removal and reports are the only controls for them. The Admin guide says so.
- **Alternative:** English and Spanish, matching the site content languages the product supports. This needs a named reviewer for Spanish terms before acceptance.

Every other language is **unresolved**. No offensive-word list is selected. No term beyond the twelve role words is approved by this record. The owner adds approved terms on #1079 or in a later policy version.

**Owner decision: list maintainer and approving role.**

- **Recommended:** The event owner approves each policy version. The site's operator maintains `customBadgeBlockList` and records the version that list belongs to. Staff edit the badge catalogue but cannot change the configured list.
- **Alternative:** Staff may also change the list, and each change records the editor and time in `admin_logs`.

**Catalogue edits and policy approval.** A catalogue edit changes the badges attendees pick from. It needs no policy approval. A list change, a matching rule change or a language change is a policy change. It needs the approving role and a new version number. Gap for #1080: today one staff-tier write to `config/badges` can change both the catalogue and the list (`config.cjs:293-298`).

## 3. Normalization and matching

Proposed rule, in order:

1. Trim the label and collapse runs of white space to one space (current behavior).
2. Convert the label to Unicode Normalization Form C (NFC). Store the NFC form. Count length and check characters after this step.
3. For matching only, apply compatibility folding (NFKC), so fullwidth, mathematical and other compatibility forms compare as their plain letters. The stored label keeps its NFC form.
4. For matching only, then fold case with locale-independent lowercase. Folding after NFKC matters: `𝐀dmin` lowercases unchanged and only becomes `Admin` under NFKC, so lowercasing first would miss it.
5. Split the folded label into words at space, hyphen, apostrophe and period.
6. Reject the label when a word equals a blocked term, or when a run of consecutive words equals a multi-word blocked term. For the role-impersonation terms, also compare each word with its digits and symbols removed, so `admin123`, `123admin` and `admin_` read as `admin` and are rejected, as the current substring check rejects them. Letters next to a role term keep it a different word: `badminton` stays allowed.
7. Reject the label when the whole folded label, with separators removed, equals a blocked term.
8. Treat two labels as duplicates when their folded forms are equal.

The rule keeps diacritics. `café` and `cafe` are different words. The rule rejects no script. It does not handle look-alike letters from other scripts; that gap is **unresolved**, and staff removal covers it.

**Owner decision: compatibility folding (step 3).**

- **Recommended:** Fold for matching, as above.
- **Alternative:** Use NFC only. Fullwidth role words then pass the check and rely on staff removal.

**Owner decision: plural and other word forms.**

- **Recommended:** Match exact words only. The default list adds its plural forms (`speakers`, `sponsors` and so on). The configured list lists each form it blocks.
- **Alternative:** Keep substring matching for the twelve role words only, and use whole-word matching for configured terms. This keeps rejecting some legitimate words, such as `Impressionist`.

Synthetic examples. `zzterm` stands for one configured term. "Current" is the output of `validateCustomBadges` at `5aa12cac`, run with `blockList: ['zzterm']`.

| Label | Proposed | Current | Note |
| --- | --- | --- | --- |
| `Data nerd` | Accept | Accept | |
| `Speaker` | Reject | Reject | Role word |
| `SPEAKER` | Reject | Reject | Case folds |
| `Press pass` | Reject | Reject | Word `press` |
| `Admin-ish` | Reject | Reject | Hyphen splits words |
| `Speakers` | Reject | Reject | Needs the plural on the list (recommended option) |
| `Impressionist` | Accept | Reject | Gap: contains `press` |
| `Staffordshire` | Accept | Reject | Gap: contains `staff` |
| `Ownership` | Accept | Reject | Gap: contains `owner` |
| `Vipassana` | Accept | Reject | Gap: contains `vip` |
| `ad min` | Reject | Accept | Gap: step 7 |
| `Ａdmin` (fullwidth A, U+FF21) | Reject | Accept | Gap: step 3 (recommended option) |
| `𝐀dmin` (mathematical bold A, U+1D400) | Reject | UNVERIFIED | Step 3 then step 4: lowercasing first would miss it |
| `admin123` | Reject | Reject | Step 6: digits removed for role terms |
| `Badminton` | Accept | Reject | Gap: contains `admin`; letters next to a role term make another word |
| `Café` (NFC, U+00E9) | Accept | Accept | |
| `Café` (NFD, `e` + U+0301) | Accept, stored as NFC | Reject | Gap: the character check refuses the combining mark |
| `Zoë` (NFD, `e` + U+0308) | Accept, stored as NFC | Reject | Same gap |
| `İstanbul` | Accept | Accept | Not a role word |
| `zzterm` | Reject | Reject | Configured term |
| `zzterms` | Accept | Reject | Exact-word rule; list `zzterms` to block it |

The same rule applies in the browser, on the server save from #1080 and in the public projection. The server result decides.

## 4. Staff removal

**Who removes.** Staff and operators, as today.

**Owner decision: lifetime of a removal.**

- **Recommended:** A removal records a private decision for that account and that folded label. The attendee cannot save the same folded label again until the decision is reversed. The decision lasts until reversal, account deletion or site retirement.
- **Alternative:** Keep today's one-time deletion. The attendee can save the label again, and staff remove it again.

**Owner decision: who reverses.**

- **Recommended:** Operators reverse a removal. A reversal is a new decision row; the old row stays.
- **Alternative:** Any staff member reverses a removal.

**Decision data.** Each row holds: account id, folded label, action (`removed` or `reversed`), reason code, actor id, time, policy version and report id when a report led to it. Reason codes are a fixed short list: `role-impersonation`, `listed-term`, `other`. No free-text notes. The rows are private to staff and operators and never appear in `users_public`. Gap for #1080: today's `admin_logs` row has no label, reason or version.

**Owner decision: retention.**

- **Recommended:** Keep decision rows until the account is deleted or the site is retired, then delete them with the account or site.
- **Alternative:** Delete decision rows a fixed time after the event's last day. The owner names the period.

**Owner decision: retained text after disable, re-enable or a list change.**

- **Recommended:** Turning the feature off hides custom badges from the public projection and keeps the text on the account, as today. Re-enabling, or changing the list, publishes a stored label only if it passes the current policy and has no removal decision. A label that fails stays on the account, hidden. The attendee sees it marked on the profile form and can remove it.
- **Alternative:** Turning the feature off deletes stored custom badges from every account. This is a bulk data change and needs separate owner consent for each live site.

Removal does not recall copies that people already saw, saved or exported (`export.cjs:151`). The Admin guide states that limit.

## 5. Policy changes and unavailable policy

**Owner decision: when a policy change takes effect.**

- **Recommended:** At once. New saves use the new version. The existing refresh on `config/badges` writes (`projection.cjs:265-274`) applies it to public profiles. If the policy is stored outside `config/badges`, #1080 connects it to that same refresh.
- **Alternative:** At an effective date in the policy version, with notice to attendees before that date.

**Unavailable or stale policy.**

- The server decides. A policy copy in the browser is advice to the attendee only.
- If the server cannot read the current policy, it refuses added or changed labels and tells the attendee to try again later. It never refuses a removal.
- The public projection publishes no custom badges while the policy cannot be read, as it does today for the flag.

**Attendee rights.** An attendee can always remove their own labels, with the feature on or off and with the policy available or not. A save that leaves custom badges unchanged never fails because of them; the attendee can edit unrelated profile fields.

Gaps for #1080 (**UNVERIFIED**, from source reading):

- While the feature is on, the form validates every label on each save (`Profile.jsx:241-270`). A retained label that a list change now blocks stops the attendee from saving unrelated fields until they remove it.
- While the feature is off, the form does not show custom badges (`Profile.jsx:498`). The rules allow clearing the whole field but refuse a shorter list (`firestore.rules:286-294`). The attendee has no form control to remove retained text.

## 6. Reporting and staff response

**Owner decision: report path.**

- **Recommended:** Each public custom badge has a report control for signed-in attendees. It sends a private report with the attendee and label as its target. It works whenever `customBadges` is on, whatever the `feedbackInbox` setting. #1081 builds it. The reporter's identity is private to staff and operators and is never shown to the reported attendee.
- **Alternative:** Use the generic feedback form with a badge target. Then `feedbackInbox` must be on whenever `customBadges` is on, and the Features page must enforce that.

**Owner decision: staff response.**

- **Recommended:** Staff review each report within one business day, and the same day during the event's dates. They record one disposition: removed, kept or reversed. No message is sent to the reporter or the reported attendee automatically.
- **Alternative:** The owner names a different response time for each event.

**Owner decision: interim path before #1081 ships.**

- **Recommended:** A site that keeps custom badges on names its code-of-conduct contact (`event.legal.conductEmail`) as the report route in the Admin guide and on the profile page. **UNVERIFIED:** that every site sets this field; the setup prompt marks it optional.
- **Alternative:** Sites with no report path turn the feature off, with each event owner's consent.

Reports follow the retention choice in section 4.

## Unresolved

- Languages other than the accepted ones.
- Offensive-language terms. No list is selected.
- Look-alike letters across scripts.
- Response times beyond the one the owner accepts.

## Consequences

#1080 implements sections 3 to 5 on the server and in the rules. #1081 implements section 6 and gathers the browser, server, rules and deployed acceptance. Both use the owner's accepted examples as expected values. All five acceptance criteria on #338 stay open until that work and its acceptance are complete.
