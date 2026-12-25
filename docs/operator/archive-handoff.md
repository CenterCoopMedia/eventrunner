# Archive and hand off a past event

Use this runbook after an event ends. It covers four things: the files the client receives, a full backup of the Firebase project, the uploaded files in Storage, and how to keep the past site online and read-only.

The client owns the event data. Each client deployment uses a separate Firebase project, so the data never shares a database with another client.

Public pages, the schedule and the archive stay online after the event at no extra hosting cost.
There is no automatic shutdown at 30 days. The [onboarding agreement/adoption recipe](../CLIENT_ONBOARDING.md#agreement-version-and-existing-site-adoption)
records the new agreement version and how the default applies to an existing site.

## Three kinds of access

These are different things. State which ones the client gets.

| What | What it gives | Who has it |
|---|---|---|
| Access to the cloud project | Console and command-line access to the Firebase and Google Cloud project: the database, Storage, logs and billing. | The deployment operator. The client gets it only when the contract says so. |
| Data ownership | The contract terms: the client owns the records the event collected, and decides how long to keep them. | The client. |
| Portable export | Files the client can open and keep without the project: spreadsheets and the event data package. | Anyone the client gives the files to. |

A portable export is not a backup of the project. A managed export (below) is a backup, and it needs the project to restore.

## 1. Spreadsheets for staff

Open **Data export** in the admin panel (Operations group). Staff and operators can export:

- **Sessions**: title, state, whether it is hidden, day, times, location, speakers and description.
- **Speakers**: name, email address, organization, status and published sessions.
- **Organizations and sponsors**: name, state, whether it is hidden, tier, website and description.

Operators can also export **Ticket orders** and **Admissions**. Those files name purchasers and amounts.

Attendees and session pitches export from their own pages, with the page's filter: **Attendees** → **Export**, and **Session pitches** → the queue export.

Every spreadsheet writes an admin log entry before the file is sent. A cell that starts with =, +, - or @ gains a leading apostrophe, so a spreadsheet shows it as text and does not run it. No file holds an account id, an invite token, a private note or a raw payment provider record.

## 2. The event data package

An operator selects **Download event data package** on the **Data export** page. The package is one zip file:

- One JSON file per record type: content and settings, pages, updates, timeline, announcements, live updates, the media library index, sessions, speakers, organizations, session materials, attendees, ticket orders, admissions, the ticket catalog, promo codes and session pitches with their review state.
- CSV files for sessions, speakers, organizations, attendees, orders and admissions.
- `manifest.json`: the format name, the schema version, the export time, each file's record count and SHA-256 checksum, the relationships between files and the list of what is left out.
- `README.md`: what each file holds, the formats, the relationships, and the rules for personal data.

**Choose the parts.** Every part is selected at the start. Clear the parts the client does not need. **Include staff notes on session pitches** is off at the start. Turn it on only when the client asks for the reviewers' notes.

**Live records only.** Every file in the package, CSV files included, holds the live version of each record. A draft that was never published, and a newer draft of a live record, are not in it. A hidden live record is in it: `visible` is `false` in its JSON record, and **Hidden** is `yes` in its CSV row. Before you send the package to a third party, check the hidden records. The staff spreadsheets differ: they show drafts, with their state.

**What the package never holds.** `config/bootstrap` (the admin allowlist), `config/providers`, drafts and version history, the admin log, registration answers and speaker logistics (diet, access and travel needs), sign-in codes, rate limits, the sent mail log, invite tokens, webhook deliveries, the ticket sync queue, payment attempts, raw provider payloads, and every credential. Credentials live in Secret Manager, not in Firestore. The manifest lists each excluded collection with its reason.

**Delivery.** The zip goes from the server to the operator's browser only. The server writes no copy to Firestore or Storage, so there is no link to share by mistake. The server writes the admin log entry before it sends the file. If the entry cannot be written, the server sends nothing.

**Size.** The page can send a package of up to 9 MB, built from at most 50,000 stored documents. Each document counts once, even when two files draw on it. A larger event gets a message that names the script below.

### A large event: the script

Run the same export from a terminal with the operator's credentials:

```sh
EVENT_FIREBASE_PROJECT_ID=<project-id> node scripts/export-event-package.cjs --out event-data-package.zip --actor <your-email>
```

- `--actor` is required: your email address. The credentials do not name a person, so the admin log entry records this address.
- `--sections program,speakers` limits the parts. The ids are `content`, `program`, `speakers`, `organizations`, `materials`, `attendees`, `orders` and `pitches`.
- `--include-staff-notes` adds the pitch reviewers' notes.
- `--force` replaces an existing file.

The script uses application-default credentials or `GOOGLE_APPLICATION_CREDENTIALS` (`scripts/lib/firebase-init.cjs`). It writes an admin log entry with your `--actor` address, `details.via: 'script'` and the credential mode, then the file with owner-only permissions.

### Check a package

```sh
node scripts/export-event-package.cjs --verify event-data-package.zip
```

The check reads the manifest, compares each file with its checksum and record count, and follows each relationship (for example, a session's `speakerIds` to `speakers/speakers.json`). It prints the counts and any reference that does not resolve. A reference that does not resolve is not damage: a speaker deleted after the event, or an admission from an external ticketing source, can name a record the package does not hold. The command exits 1 only when a file is missing, changed or not listed.

A consumer reads the package without Event Runner: unzip it, read `manifest.json`, and join the JSON files on `id`. `README.md` names every join.

## 3. A full backup: Firebase managed export

The package holds the records a client uses. A managed export holds the whole database, and it restores into a Firebase project.

1. Make a Cloud Storage bucket for the archive, in the same project or in the client's own project. Give it uniform bucket-level access and no public access.
2. Give the account that runs the export the **Cloud Datastore Import Export Admin** role (`roles/datastore.importExportAdmin`) and write access to the bucket.
3. Run the export:

   ```sh
   gcloud firestore export gs://<archive-bucket>/firestore-$(date +%Y-%m-%d) --project <project-id>
   ```

4. Wait for the operation to finish: `gcloud firestore operations list --project <project-id>`.

A managed export includes every collection, the admin log and the excluded collections among them. Treat it as more sensitive than the package. To restore it, run `gcloud firestore import` into a project.

## 4. Uploaded files in Storage

The package lists paths and does not copy files. Logos, images, profile photos and session material files stay in the project's Storage bucket. Copy them with the backup:

```sh
gcloud storage cp --recursive gs://<storage-bucket>/* gs://<archive-bucket>/storage-$(date +%Y-%m-%d)/
```

`cms-images/` and `branding/` hold the site's images, and `content/media.json` in the package names each one's path. `session-materials/<sessionId>/` holds material files, and `materials/materials.json` names each one's path. `speaker-photos/` and `profile-photos/` hold speaker and attendee photos, which are personal data.

## 5. Keep the past site online, read-only

Keep the public site online after the event:

1. Settle ticketing first. New native paid/free checkout closes at the **Registration closes** date, or when the event ends or is archived, including a catalog with no sales deadline. Existing orders remain available for reconciliation. Check that external ticketing is closed too, finish refunds and reconciliation, and wait until the ticket sync queue is empty. The [deploy runbook](../DEPLOY_RUNBOOK.md) section "Archiving an event with ticket sales" gives the order.
2. Close the pitch call in **Session pitches**.
3. In **Event settings → Announce and archive**, an operator sets **Archived**. Every day becomes a back issue: the content stays, and bookmarking, reactions and calendar links go away.
4. Download the event data package and the spreadsheets first. Then set `config/event.historicalDemo` to `true`. Account, feedback and email actions then refuse writes, and so does sign-in with an email code. An admin who signs in with Google can still open the admin panel and run both exports. An admin who signs in only with an email code cannot get back in until an operator sets `historicalDemo` to `false` again. A site that deletes its attendee and order data after the event is the exception: its admins can also sign in with an email code, at `/admin`, so that every Owner can download the data first.
5. Remove staff access the client no longer needs on **Access**.

The event date does not authorize taking the site offline. If the client requests closure or the
service ends under a separately authorized decision, export first and use the decommission
workflow in the deploy runbook.

## 6. Retention and deletion

- Agree a retention period with the client before the handoff, and write it in the handoff record.
- Store the package, the managed export and the Storage copy with access control. Do not send any of them as an open link.
- When a person asks to be deleted after the export, delete the account in **Attendees**, and remove the person from every copy of the package and the backup, or delete those copies.
- Registration answers (`ticket_answers`) and speaker logistics (`speaker_logistics`) hold diet, access and travel needs. They are not in the package. They are deleted with each account, and with the Firebase project. Answers given at Stripe checkout for a seat nobody has claimed yet wait on the order (`ticket_orders`) and are deleted with the project. If the client needs catering or access counts after the event, export them from **Attendees** before the handoff.
- When the agreed personal-data retention period ends, remove the corresponding backups and
  downloaded packages. Keeping public event pages online does not extend the retention of
  private attendee, order or logistics data. Deleting a hosted project is a separate authorized
  decommission, not a date-driven retention action.

### See what a retention window would cover

The rule is one number for every site: 365 days after an event ends. This dry run shows, for one site, what a deletion on that date would cover:

```sh
EVENT_FIREBASE_PROJECT_ID=<project-id> node scripts/retention-dry-run.cjs
```

- It prints numbers and ticket type names, and no name or address of a person. It deletes nothing and writes nothing, so read access to Firestore is enough.
- Each count is every record the site holds now. The first lines give the last event day and the date the window is reached, then each small event with sign-ups and its own date.
- For a conference, the last lines say how many accounts, orders and admissions would go, how many accounts would stay for staff and speakers, and how many orders would wait for an open payment, refund or dispute.
- Order records name what must stay: payment amounts, refunds, disputes and Stripe ids.
- A second list names the collections that hold personal data and that the window would leave, with the reason for each.
- The command exits 1 when the site holds a collection that the list in `functions/src/maintenance/retention.cjs` does not name. Add it there before you use the counts.
- Sign-in accounts, Storage files, backups, downloaded exports, and records at Stripe or Eventbrite are not counted.

### Who agreed

A client agreed when an Owner accepted an agreement that has the paragraph **Personal data after an event**. The client's review page in the console names the kind and the version of the agreement that was accepted. Compare it with the first version that has the paragraph. When you save that version, record its number for each kind (runbook §12.1, step 9).

- **The accepted agreement has the paragraph:** turn the deletion on after the site is built and before its event ends. Use the command for the kind of site: small events or a conference. An event that ended before the switch was on is never deleted.
- **The accepted agreement does not have it:** leave the deletion off. The console keeps an accepted agreement as it was, so this client cannot accept a new text there. The agreement can be changed only in writing by both sides: send the paragraph by email or letter, and keep the signed answer with the client's record. Then turn the deletion on.

The site's own privacy page must say the same. The client writes how long it keeps attendee records on that page. Before you turn the deletion on, check that the page says 365 days after the event.

### Delete old sign-ups automatically

Event Runner can delete the sign-ups of a small event 365 days after the event ended. This is off on each site until you turn it on. It cannot be undone, so turn it on only after the client agreed to it in writing (see [Who agreed](#who-agreed)):

```sh
EVENT_FIREBASE_PROJECT_ID=<project-id> node scripts/set-data-retention.cjs --actor <your email> --on
```

- It covers events that end after you turn it on. Older events stay as they are.
- The site's Owners get an email 30 days before the date and again 7 days before it. Each one links to the page that downloads the list. Nothing is deleted until the mail provider accepted both emails to every Owner. An email that failed is sent again the next day, so remove an Owner whose address no longer works.
- While an email is refused, the sign-ups page names the Owner it did not reach, and the site raises one system error. The error closes by itself when the reason is gone.
- A read-only site still sends these emails and still deletes. It sends no other email.
- On the date, the names, addresses and request records go. The event page stays, and the sign-ups page still says how many people had a place. An event that gets a new date later starts with every place free.
- While it is on, the public sign-up form also says: “We delete it 365 days after the event.”
- `--off` stops it at once. The admin log records each change and each deletion.
- Attendee, ticket and order data of a conference are not covered. They have a switch of their own, below.

### Delete the attendee and order data of a conference automatically

Event Runner can also delete the attendee and order data of a conference 365 days after its last day. This is off on each site until you turn it on. It cannot be undone, so turn it on only after the client agreed to it in writing (see [Who agreed](#who-agreed)):

```sh
EVENT_FIREBASE_PROJECT_ID=<project-id> node scripts/set-data-retention.cjs --actor <your email> --conference --on
```

- It covers a conference whose last day comes after you turn it on. The command prints the date, or says that this conference is not covered. Neither switch turns on the other.
- The emails to the Owners work as for sign-ups: 30 and 7 days before, and nothing goes until every Owner has both. The emails link to **Data export**, which shows the date, or why the deletion waits.
- An Owner who is added after the emails gets one too, and the date then moves to 7 days later at least.
- A site that held two events deletes nothing by itself, because the deletion takes the data of both. The site then raises one system error, and **Data export** says so. Decide with the client. To delete the data of both 365 days after the later event, run the command with `--conference --on --both-events`. The site knows an earlier event only when it ended after this version went live, so do not turn this on for a site that held an event before that.
- **What goes:** attendee accounts with their sign-in, profile, photo, saved sessions, notes and posts; tickets and admissions; registration answers; session pitches, change requests, feedback and contact messages; speaker travel, access and audio needs; who may edit an organization, also an address that waits for its first sign-in.
- **What stays:** the program, the speaker pages, the accounts of speakers and of people on the Access page, invoices, unsubscribe choices, the event email list, and each order without its names. An order keeps its amounts, refunds, disputes and Stripe ids. For each deleted account, `session_pitch_rate_limits` keeps one record with a hashed ID and a time, so that a late pitch cannot be saved.
- An order with an open payment, refund or dispute keeps its names until that is settled. **Data export** says so, and the site raises one system error that closes by itself.
- From the first day of the deletion, the site makes no new attendee account and takes no import of tickets, registrations or session pitches, no ticket sync and no new organization representative. It opens again when the event gets a later date.
- The deletion runs once. Speakers and the team keep their accounts, so they can still send travel needs, session pitches and change requests afterwards, and visitors can still send contact messages and feedback. Nothing deletes these later records by itself.
- A large site can need several hourly runs. **Data export** shows when the deletion began, when it finished, and how many accounts, orders and admissions there were.
- `--off` stops it at once, also halfway. Then `--on` goes on with the same deletion. The admin log records each change, the start and the end.
- Copies outside the site stay: files that someone downloaded, backups, and the records at Stripe and Eventbrite. Delete the managed export and the Storage copy of this handoff on the same date.

## Handoff record

Record these items for each handoff:

- The date of the package and its `manifest.json` checksum list.
- The parts included, and whether staff notes were included.
- The location of the managed export and the Storage copy.
- Who received each one, and the retention period.
- The public site URL, its no-cost past-event hosting, the archive date and the closed-form checks.
- For an existing site, the accepted agreement version/checksum and the current agreement version
  recorded in the operator's private adoption receipt.
