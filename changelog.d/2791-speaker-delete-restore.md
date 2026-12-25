### Fixed

- Undo and version history bring back a session whose speaker, room, track or parent session was deleted since. The session comes back without them, and the page says what it left out and names any location text that stays. A refused restore now gives its reason (#2791).
- A person whose speaker record is deleted keeps the attendee access they had, as with a removed speaker, unless staff revoked it or their ticket access ended. The delete dialog says what they keep, and the result says whether they still have access. **Attendees** marks the row **Has access as a former speaker** (#2791).
- Undo of a deleted session that came from a pitch links the pitch to it again, without a speaker who was deleted since (#2791).
