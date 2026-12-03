### Fixed

- Refuse a content, session, organization, timeline, update or speaker save that would overwrite a field another editor changed after it was opened. The refusal says in plain words that the changes were not saved and who saved the record last, while edits to different fields both save. Editors that do not yet send the opened values keep saving as before (#1645).
- Apply the same check to theme and badge settings, announcements, saved messages, live updates, email wording, reminder schedules, promo codes, pitch call settings, media details, session materials, navigation links and attendee corrections. Saved messages and email wording now read and write in one transaction (#1645).
