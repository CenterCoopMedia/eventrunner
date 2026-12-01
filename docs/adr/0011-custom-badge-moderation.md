# ADR 0011: Custom badge moderation and the new-site default

## Decision

Attendee-entered custom badges follow one moderation policy. The numbers below are the section
numbers that code comments and tests cite.

1. **Default.** New sites start with custom badges off. An operator turns them on after the
   event's organizers accept a policy version and a report path exists. Sites that already
   have the feature on are not changed automatically.
2. **Scope and roles.** The policy covers free-text custom badges only. English is the only
   reviewed language; labels in other scripts are allowed and controlled by removal and
   reports. Organizers approve each policy version, the operator maintains the block list,
   and staff edit the badge catalogue but cannot change the list.
3. **Matching.** Store labels in NFC. For matching only, fold with NFKC, then lowercase, and
   drop default-ignorable code points. Compare whole words, and the whole label with
   separators removed. Role words are also compared with digits and symbols removed. The
   browser, the server save and the public projection use one rule; the server decides.
4. **Staff removal.** A removal blocks that folded label for that account until an operator
   reverses it. Each removal or reversal is a private decision row with a fixed reason code
   and the policy version, kept until the account is deleted or the site is retired. Turning
   the feature off hides labels without deleting them.
5. **Policy changes.** A policy change takes effect at once, for new saves and public profiles.
   If the server cannot read the policy, it refuses added or changed labels and the projection
   publishes none. An attendee can always remove their own labels.
6. **Reporting.** Each public custom badge gets its own report control, independent of the
   feedback inbox. Staff review a report within one business day, and the same day during the
   event. Until that control exists, a site with custom badges on shows the code-of-conduct
   contact, else the support address, as its report route. Neither the control nor the interim
   route is built yet; #1081 tracks both.

## Why

- Free text with no report path and no offensive-language list lets any attendee publish
  anything under the event's name, so the feature needs an accepted policy before it is on.
- Changing live sites, or deleting attendee data in bulk, needs each event's consent.
- The block list is policy, not catalogue. Separating who may change it keeps a catalogue edit
  from silently changing what attendees may say.
- Compatibility forms (fullwidth or mathematical letters) and invisible characters can disguise
  a role word, so matching folds them. Folding must follow NFKC: `𝐀dmin` only becomes `Admin`
  under NFKC.
- Whole-word matching stops false rejections such as `Badminton`, `Impressionist` and
  `Staffordshire`.
- A one-time deletion invites the attendee to save the label again, so removals persist; a
  second role reverses them so one person cannot undo another's removal unchecked.
- A blocked term should not stay public while waiting for an effective date.

## Options considered

- **Keep custom badges on for new sites, documenting that the default list blocks role words
  only.** Rejected: no report path and no offensive-language list.
- **A cutoff date after which sites with no accepted policy refuse labels.** Rejected: changes
  live sites without each event's consent.
- **English and Spanish as reviewed languages.** Deferred until a reviewer for Spanish terms
  exists.
- **Staff may change the block list, with changes logged.** Rejected: a log after the fact does
  not separate catalogue edits from policy changes.
- **NFC only, without compatibility folding.** Rejected: fullwidth and mathematical role words
  would pass.
- **Substring matching for role words.** Tried first; replaced by whole-word matching because it
  rejected legitimate words.
- **Any staff member reverses a removal.** Rejected for the second-check reason above.
- **Delete decision rows a fixed time after the event.** Rejected: removals would stop working,
  and no period has a basis.
- **Turning the feature off deletes stored labels.** Rejected: a bulk change to attendee data.
- **An effective date per policy version, with notice.** Rejected: blocked terms stay public
  until then.
- **Route badge reports through the generic feedback form.** Rejected: it would force the
  feedback inbox on whenever custom badges are on.
- **A response time set per event.** Rejected: the report control could make no consistent
  statement to attendees.
- **Open:** offensive-language terms (no list is selected), languages other than English, and
  look-alike letters across scripts, which staff removal covers for now.
