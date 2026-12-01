### Changed

- Decide added or changed custom badges on the server against the event's current policy, feature state and removal decisions, using the matching rule from ADR 0011: NFC storage, NFKC and case folding for matching, whole words, and role words also with digits and symbols removed. Legitimate words such as `Badminton` and `Impressionist` are accepted; `admin123`, `𝐀dmin` and `ad min` are refused. The profile page names the badge to change and keeps unsaved edits (#1080).
- A staff removal of a custom badge now records a private decision, so the attendee cannot save the same label again until an operator reverses it. A stale or concurrent save cannot restore a removed label (#1080).
- New sites start with custom badges off. Existing sites keep their setting (#1080).
- Only operators can change `config/badges.customBadgeBlockList` and the new `customBadgePolicyVersion` (#1080).

### Fixed

- Attendees can remove stored custom badges while the feature is off, and a stored badge that a later list change refuses no longer blocks saving other profile fields (#1080).

### Security

- Firestore rules refuse direct attendee writes that add or change a custom badge; removing and clearing stay available (#1080).
