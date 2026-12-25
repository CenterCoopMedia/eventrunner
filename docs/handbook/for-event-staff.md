# For event staff

You edit the site. You do not deploy it. CCM (or another operator) handles Firebase, email sending, and tickets behind the scenes.

## What you can change without a developer

- Pages (about, travel, conduct, and anything else seeded for the event)
- Schedule, sessions, and bookmarks settings
- Session pitches: Private review, CSV import and export, and accepted proposal drafts
- Speakers: invite, accept, profile, approval
- Attendees and the public directory
- Sponsors and organizations
- Live updates (from the admin form, not from Slack)
- Site-wide announcements with active windows and optional links
- Theme: colors and the bundled font sets
- Badges from the predefined list and moderation of optional custom badges

Legal pages ship as templates. They stay flagged until your counsel signs off. Do not publish another organization's terms.

## Publish

Draft and live are separate. Publishing copies the draft to what attendees see. It is not a code deploy. If a change is not on the public site, check that you published, not only saved.

## Add a banner to a page

A **Banner** block gives any page the look of the home page's opening: a big heading and a line of text, with a picture beside them or on the theme's colors.

1. Open **Pages**, open the page, then open the section where the banner goes. A custom section takes every block type.
2. Select **Add a block** and pick **Banner**.
3. Write the **Heading**. Keep it short; it is set large. Add one or two sentences in **Text** if you want them.
4. Choose a **Background**:
   - **Picture beside the text** puts a picture from the media library next to the words, as the home page does, with the same shaded edge where the picture meets the text. Choose a wide picture and describe it in **Alt text**. On a phone the picture shows above the text, as on the home page. To show the picture without the shaded edge, turn off **Gradient**. **Picture size** makes the picture smaller or larger beside the text, and **Picture side** puts it on the left or the right. On a phone the picture always shows above the text.
   - **Brand color** puts the text on the site's brand color.
   - **Brand gradient** puts the text on a gradient from the brand color to its deeper shade.
   - **Band** puts the text on the site's plain background band.
5. To add a button, fill in both **Button text** and **Button destination**, or leave both empty.
6. Select **Save draft**, check the page, then publish the block.

The banner follows your site's style and its light and dark mode. Text on the brand color or gradient and the button stay readable on any theme you can publish.

## Session pitches

Share `/pitch` for proposals. The form requires a verified email, title, description and review consent. If the call uses an external form such as Airtable, `/pitch` links to it. Download the responses as CSV and upload the file under **Import pitches**. A CSV update keeps decisions and notes and marks a changed pitch **Updated from source**. Open **Session pitches** to search and filter the private queue. Save a review decision and private notes explicitly. A conflict keeps your notes visible. Copy them before loading the current review. Send decision emails separately from saving a decision.

Import outside proposals only after reviewing the CSV preview and verifying the source form's consent. Export downloads the filtered queue with contact details and excludes private notes. Keep the file private.

An accepted proposal can create private session and speaker drafts through a separate confirmed action. Review the names, consent, event day, and times first. Complete the session and speaker editors before publication. See [Operate session pitch intake](../operator/session-pitches.md) for the full workflow. Operators control intake and its deadline.

## Speakers

Invite by email. They accept with a login code, the same way attendees sign in. Do not send them a magic link. One speaker record is the source of truth — if a name is wrong in three places, fix the speaker record.

The signed-in speaker dashboard lists a missing biography or headshot and any assigned public session that has no submitted materials awaiting review or approved. Each item opens the profile editor or that session's Materials tab. A session with only rejected materials stays on the list until a replacement is sent. Profile edits from an approved speaker wait for organizer review; the checklist counts those submitted edits as work the speaker has done.

In **Your sessions**, speakers can open **Discussion points** to save private notes for the organizers, including before they have a visible assigned session. One submission covers all their sessions. Switching sessions or tabs keeps an unsaved draft; each new save replaces the current saved notes. The field accepts 1 to 10,000 characters, including line breaks. These notes do not appear on a public profile.

The result states whether the notes were saved and whether an organizer email was accepted, omitted, failed, or remains unconfirmed. Provider acceptance does not confirm receipt. If no email was sent for an update, the saved notes still changed. Staff read the saved notes, with the time they were saved, under **Discussion points** when they open the speaker in **Speakers**. Retrying an unconfirmed save repeats the same request and does not resend a notification. When a conflict occurs, **Load current submission** keeps the local draft and shows the last confirmed saved text. The **Last confirmed submission** status describes that saved version; it does not confirm a save of the current draft. The speaker must select **Replace saved discussion points** to replace it. An account change clears the private draft.

## Custom badges

Custom badges are off by default. If enabled in Features, attendees can write up to three badges of 24 characters each. The server refuses role words such as `admin` or `speaker` and the words on the event block list. In Attendees, open the person's record, select **Remove** beside a custom badge, and confirm it. The attendee cannot add that badge again unless an operator reverses the removal. The removal is recorded in the admin log. Attendees can report a custom badge from its profile. Private profiles, including every profile of an account without attendee access, show no **Report** control, because a report there is not stored. In Attendees, select **Review reports** on the custom badge reports line, and review reports within one business day, and the same day during the event, and record **Remove badge** or **Keep badge**; operators can reverse a removal there. The list never shows who reported a badge. Turning the feature off hides these badges and keeps other profile fields editable; attendees can still remove the badges their account keeps.

## Attendees

Approve and revoke registrations in Attendees. Select **Download** to save the rows on screen as a spreadsheet file. The file holds names, email addresses, organizations, roles, registration status, badges, past attendance, social handles, and profile visibility. Treat it as personal data. Every export is recorded in the admin log with your address.

Select a person's row to open their record, which holds what only organizers keep: the past attendance list, one edition per line. Attendees cannot change it. The same record deletes an account. A delete takes the person out of the directory at once and removes their sign-in, saved sessions, notes, profile photo, change requests, and ticket claim. It cannot be undone. You cannot delete your own account, an admin account, or an account linked to a speaker. If a delete stops part way, select **Try the delete again**.

## Change requests

Change requests are off by default. An operator turns them on in Features. Then a signed-in visitor can select **Request a change** in the footer, and you can send one from the Change requests page. Every request lands in one list on that page. Move a request on with its button (**Mark in progress**, **Mark done**, **Reopen**) or select **Decline**. **Remove** deletes a request and its text for good. The admin log records every request, status change, and removal, but never the text.

## Materials

Upload or link files on the session. Embargo holds them until the session ends. Prefer a real label ("Slides") over a raw URL as the link text.

The Materials page lists every session's files and links in one table. One file can be at most 9 MiB. Tick files and select **Download as archive** to save them as one zip file, at most 50 files and 9 MiB at a time. Every archive is recorded in the admin log with your address. The **Coverage** panel names the sessions and speakers that have no materials yet, so you know whom to ask.

## Tickets

Your operator chose Stripe, Eventbrite, a spreadsheet import, or no ticketing. Signup email should match that choice. If a new person is told to "buy on Eventbrite" and you are not using Eventbrite, that is a product bug — [file it](https://github.com/CenterCoopMedia/eventrunner/issues/new?template=bug.yml).

## When to email CCM instead of posting

- Someone needs operator access (an operator can grant staff access from Settings → Access without asking)
- Login codes are not arriving (sender domain / spam)
- The site is down
- You need a new day added after launch and the admin will not let you

info@eventrunner.org
