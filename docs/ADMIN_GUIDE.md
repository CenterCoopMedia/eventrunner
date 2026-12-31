# Admin guide

How to run a client's site from the admin panel, in the order the work happens. For the narrative "why does this work this way" version, hand a new staff member [`docs/handbook/for-event-staff.md`](handbook/for-event-staff.md) first; come back here for a specific task. For what the look is made of underneath — every site style, every option, every token — see [`design-reference.md`](design-reference.md). You do not need it to run a site.

Open **Session pitches** to review private proposals. Share `/pitch` for public intake. Operators set the deadline or choose **Open until I close it**, then choose this site's form or an external form such as Airtable. Download a grid view as CSV and upload it under **Import pitches**. Use the original source name and IDs to update existing proposals while keeping decisions and notes. A person who pitches through this site's form gets a receipt. Receipts are on by default. To turn them off, choose **Staff send each receipt** under **Pitch emails**. Staff preview and send acceptance and decline emails from each pitch. See [Operate session pitch intake](operator/session-pitches.md) for the full workflow.

**Draft and live are separate almost everywhere below.** Saving writes a draft; publishing copies it to what attendees see. If a change is not showing up on the public site, check that you published, not only saved.

**The yellow mark at the top of the menu counts what is saved and not published.** It sits beside the event name, and on a phone beside **Menu**, and shows a small pencil and the number, such as 3. Point at it or move the keyboard to it to read "3 unpublished changes". Select it to open **Unpublished changes**, which lists each change by kind and where you publish them. The mark shows only while the count is above zero, and not on that page itself.

**A new site shows visitors a coming-soon page until you open it.** Publishing does not open the site, so you can publish everything first. When the site is ready, select **Open the site** on **Unpublished changes** and confirm. To hide the site again, select **Show the coming-soon page again** there and confirm. Sign-in, tickets, registration, session pitches and speaker pages stay open while the coming-soon page shows, and admins still see the whole site.

To change what the coming-soon page says, select **Coming-soon page** under **Content** in the sidebar. The **Overview** links to it too, and so does **Edit the coming-soon page** on **Unpublished changes**. You can set the small label above the headline, its size, and whether it shows as plain text, as a tag in the site's accent color that can lean slightly left or right, or not at all; then the headline, the message, an optional image with its description, and whether the registration and pitch buttons show. The buttons follow the message unless you turn on **Put the buttons before the message**, which shows them under the dates, so visitors find them before a long message. The image's **Layout**, **Fade** and **Focal point** sit under the preview, so you see each change as you make it; on a wide screen the preview and these controls stay in view while you scroll the form. Place the image beside the text, on the left or the right (it stacks above the text on a phone), or behind the whole page. Behind the page, the image sits under a layer of the page color; **Fade** sets how much of the image shows, and even the lightest setting keeps the text readable. **Focal point** sets which part of the image stays in view when it is cropped. A field left blank shows the built-in text: **Coming soon**, the event name, and the sentence the page shows today. The preview shows your unsaved changes at desktop and phone width. Select **Save changes**; visitors see the saved page right away. Owners and Editors can make these changes.

**The rail groups the sections by the work.** Under **Overview** are six groups: **Content** (what the site says and shows), **Program** (sessions, pitches, speakers and organizations), **Registration and tickets**, **Communications** (announcements, scheduled reminders, live updates and the email log), **Operations** (import, feedback, change requests and data export) and **Settings** (the event, features, branding, web address and access). Select a group's name to open or close it. The group that holds the page you are on opens by itself. If you close it, its name still shows the current page under it. The browser remembers which groups you opened or closed. Your tier decides which sections a group shows.

**Hide the rail for more room.** On a wide screen, select **Hide menu** at the top of the rail. The rail narrows to the event mark and a **Show menu** button. Select **Show menu** to bring the sections back. The page you are on, and any draft on it, do not change. The browser remembers your choice. **Hide menu** is the first control after the skip link, so Tab reaches it at once.

**On a phone, the compact top bar names the event and current section.** Open **Menu** to use the grouped admin sections and account controls in a full-screen sheet. The groups open and close there too. Each destination is a full-width row. The page title and its actions scroll with the form on a phone, so they do not cover the first controls.

**Choose an account view at the foot of the rail.** If your account has more than one view, choose **Attendee**, **Speaker**, or **Admin**, as available, in **View**, then select **Open**. Changing the selection does not leave the page. A view changes where you work, not your permissions. The read-only demo has no view selector. Below your account details, **Take the tour**, **Report a problem**, and **View site** share one row. **View site** opens the public site in a new tab and keeps the Admin open. **Sign out** fills the row below them. Each icon shows its name on hover or keyboard focus.

## Find your way: The tour

The first time you open the admin panel, a short tour opens above the page. It has one step for each group on the rail that your tier can open, and one step on the edit links on the public site. Move with **Next** and **Back**. End it at any step with **End tour** or the Escape key. The tour does not block the page: You can open a section it names while it stays on screen.

To take the tour again, select **Take the tour** at the foot of the rail. The browser remembers that you ended the tour, for your account only. A different browser, or another account in the same browser, shows the tour once more.

## What's new: Features you can turn on

Open **What's new**, under **Set up your event** in the menu. It lists the features and changes in your site's version of Event Runner, newest first. A **New** mark shows in the menu when the list has entries that you have not opened. The mark goes away when you open the page. It is kept for your account in the browser that you use, so you can see it once more on another device.

Each feature says **On** or **Off** for this site. **Open the switch** goes to that switch in **Features**. Staff cannot change features, so they see **Ask an operator to turn this on**. An entry with no switch links to the page where you use it. Select **Off on this site** to see each feature that is off and that you can turn on, older ones included. That view leaves out Google Calendar sync, which our team sets up with you, and the free ticket setting on a site that does not sell tickets through Stripe.

## Who can do what: Operator and staff

An admin account holds one of two tiers. The rail shows the tier under your address, and it shows only the sections your tier can open. A link you type or follow to a section outside your tier meets a refusal, not the page. The server and the database rules refuse the same requests, so the tier is not only a matter of what the rail shows.

| Tier | Sections | For |
|---|---|---|
| Operator | Everything below, plus Features, Branding, Access, voiding an invoice, reopening a paid invoice, closing a flagged Stripe payment, changes to the invoice settings, and on Data export the ticket order, admission and contact message spreadsheets and the event data package | The person who set the site up and answers for the deployment |
| Staff | Overview, Pages, Sessions, Organizations, Updates, Timeline, Media, Materials, Version history, Unpublished changes, Speakers, Attendees, Badges, Announcements, Scheduled reminders, Live updates, Ticketing, Invoices (write, issue, download, email, make a Stripe payment link, mark paid and duplicate), Import records, Feedback, Feed moderation, Email log, Change requests, Event settings, and Data export (spreadsheets of sessions, speakers, organizations and their representatives, feedback, and invoices) | The people who run the event day to day |

Event settings are staff work because dates, venue, places, tracks, the register link, and social handles are content. Operators can change the sender name, reply-to address, social sharing image, and the announce and archive dates. Staff can read those values. Staff can read those values. No admin can change the from address or the mailing address in the email footer. Our team manages those settings on request.

**Mail to your site's address.** Your site writes from an address such as `hello@your-event.eventrunner.org`. Mail that people send there goes to your team. In **Settings → Event settings**, under **Email and contacts**, write one address on each line in **Mail to hello@… goes to**, then select **Save recipients**. With an empty list, every Owner of the site gets the mail. Reply to it as to any other email: your answer goes from your own address to the person who wrote. The first lines name that person, and warn you about spam, a sender that could not be confirmed, or a file that was too large. A site with its own sender address does not have this list.

An operator grants and revokes access on the Access page (below). At least one operator must always remain, and the server refuses a change that would leave none.

Staff access can end at a set time, for example for a demo account. Until that time, the account is a full staff account. It can edit and publish content like any staff account. An end time does not make an account read-only. There is no read-only tier.

**One person edits a record at a time.** The first admin to open a record holds it. Anyone else who opens it can read it, and the bar says who has it and since when. Select **Ask to edit** to ask them for it, or **Take over** to take it at once after a confirmation. The hold ends when its holder closes the editor, leaves the page or signs out. If their browser crashed or lost its connection, it cannot let go. So when you open a held record, your editor first checks whether their tab is still open, and the bar says it is checking. If their tab does not answer within 10 seconds, the hold is over and you can edit at once, with no press. If that tab comes back before you change anything, it gets the record back. A hold taken in a tab that opened before your site had this check is not checked: select **Take over** for it. A record you hold in an earlier tab of your own opens ready to edit. Whoever loses a record is told, nothing in their form saves, and what they typed stays on the screen so it can be copied.

## Set up your event: The launch checklist

Open **Set up your event**, under **Overview** on the rail. It is a stepper: one client task at a time, with the list of tasks beside it (on a phone, select the line that ends with **Show all steps**). It opens on the first step that is not done. **Back** and **Next** move between steps, and each step has its own address, for example `/admin/setup/logos`. The progress count includes only your tasks:

| Step | Who does it | Where |
| --- | --- | --- |
| Choose your look and logos | You | Settings → Branding |
| Add your speakers and sessions | You | Import, or Sessions |
| Replace the placeholder text | You | Pages |
| Connect ticket sales | You | The Event Runner console. Ticketing shows the result |
| Approve the privacy policy and terms | You | The privacy policy in Pages, then this page |
| Add a second operator | You | Settings → Access |
| Open the site | You | Unpublished changes |

While visitors still see the coming-soon page, the admin panel opens on this page. After you open the site, it opens on the overview.

**Replace the placeholder text** lists each block that still holds starter text. Visitors do not see a block that starts with `[Replace]`. Write and publish the blocks you want. Then select **Leave out the blocks nobody edited** to hide the rest at once. The button hides only text that visitors do not see yet. Text copied from an event template is on the site, so edit or hide it by hand. A page with nothing left to show, such as an empty FAQ, is hidden too. **Travel** and **Contact** stay, because they show your event settings. To use a block or a page later, make it visible in **Pages**. The button does not touch the privacy policy or the terms.

**Add your speakers and sessions** is done when one session is on the site. A speaker shows after you publish them on the **Speakers** page. **Open the site** is done when visitors see the site. Close the site again, and the step opens again.

**Choose your look and logos** is done when your site shows no starter picture: the square icon, the favicon and the social sharing image are your own files. The social sharing image must be a PNG, JPG, WebP or GIF, because link previews cannot show an SVG. The step opens again when you remove one of them. A primary logo is optional. Without one, the site shows your name.

Each task shows **Done** or **To do**. The server decides the state. It uses the same check that the Event Runner team runs, except for the program and opening the site, which only this page checks. Select **Check again** after you finish a task.

**Hosting status** shows the event email, Google sign-in and any other hosting checks separately, as **Ready** or **Awaiting Event Runner setup**. The Event Runner team manages these checks. They are read-only and do not count as numbered tasks. If you send email from your own domain, the team tells you what to add there.

**Approve the privacy policy and terms.** The site starts with a first draft of both pages. Your legal counsel reviews and edits them in the page editor. Then an operator opens the **Approve the privacy policy and terms** step, ticks **Our counsel reviewed and approved the privacy policy and the terms**, and selects **Approve**. The public notice on both pages then goes away. Staff see the step but cannot mark it complete. If your agreement with us says that we delete personal data 365 days after an event, the privacy policy must give the same period.

On the site of an organization the page is **Set up your site**. It has no **Connect ticket sales** step, because that site sells no tickets. In place of the speakers and sessions, it has **Add your first event**, which is done when one event is on the site.

The first-visit tour of the admin panel does not open over this page. It opens on the next admin page you visit.

Your site is ready to share only when every client task and hosting check is ready. If your tasks are done but a hosting check is pending, the page says **Awaiting Event Runner setup**. During a check, or when a check fails, the page does not announce that the site is ready to share. A failed refresh keeps the last results visible with a warning.

## Set the site up: Six steps

This is the whole visual setup, start to finish. It takes about twenty minutes and you do it once.

1. **Pick a site style.** Settings → Branding, the first control. Try your chosen style on your own content. Picking one replaces every value you have not changed yourself, so do this first.
2. **Add the identity assets.** Five slots: The primary logo and the square icon, then the footer logo, the social sharing image, and the favicon behind **More image slots**. Same picker the Media tab uses. A slot you leave empty falls back to the event name in type, which is a finished look and not a placeholder.
3. **Set the Main brand colour.** One colour. The darker and lighter steps, the rules, the control boundaries, and the whole dark palette are worked out from it. You do not set them, and there is no second colour to set anywhere.
4. **Preview representative pages.** The **Page preview** beside the controls renders *your* pages with the draft applied. Look at three: The home page, the schedule on its longest day, and one session. Check each light and dark, and turn the **stress test** on once.
5. **Resolve the warnings.** Anything the editor flags — a colour pair too close to read, a logo the wrong shape — is named with the pair, the mode, and the measurement. Fix what it names.
6. **Publish.** The live public site restyles with no deploy. This is a config write, not a code change.

**Two things are worth knowing before you start.** A contrast failure stops a publish, not a save — you can leave a draft broken and come back. And nothing you do here reaches attendees until step 6.

## Announce and archive

In **Event settings**, under **Registration and deadlines**, the **Announce and archive** panel shows the phase the site is in now. An operator sets two dates on the event's clock:

- **Announced.** Before this date the home page shows no countdown, and attendees can change their registration answers at any time. From this date the site follows its dates: registration opens and closes, and the event starts and ends. After registration closes, attendees cannot change their answers. Public ticket sales stop at the closing date even before the event announcement. See [Ticketing](#ticketing).
- **Archived.** From this date the event reads as archived. Every day is shown as a back issue, live controls go away, and scheduled reminders stop. Set the announce date first. The archive date cannot be before it.

Leave a date empty, or use the clear control beside it, to remove it. Staff see both dates as text.

A new site has no announce date. Set **Announced** when the event goes public. This date does not open the site. For that, use **Open the site** under **Unpublished changes**.

## Launch early with tickets and pitches only

A site can open before the program exists. For example, it can sell early bird tickets and take session pitches months before the event.

1. **Turn off what is not ready.** On Settings → Features, switch off **Public schedule**, **Speaker directory**, **Sponsor list**, **Attendee directory** and **Written updates**. Their navigation links leave the header and footer. On **Pages**, hide any other page that is not ready.
2. **Write the home page.** Open the home page in **Pages** and keep the opening section short: the event name, dates, place and one paragraph. To keep a section off the home page until it is ready, turn off **Show section on the site** for it and publish the page (see **Turn a section off until it is ready** below). The home page still shows the event name and dates at the top, from the event settings, and a dates summary in place of a switched-off key facts row. You can also hide or delete each block in it: open the block, select **Edit block settings**, clear **Visible**, and publish, or delete the block. A section with no visible block is not shown, and neither is its heading. Three home sections also draw from other lists: the key facts row shows the event dates unless you turn them off (see **Edit or hide the home page's dates** below), the sponsor strip shows while **Sponsor list** is on, and the history section shows the past editions in Timeline. To take one of those off, or to remove any section itself, open the home page in **Pages** and remove the section there. Check every seeded block before launch. Placeholder text that starts with "[Replace]", and the seeded **By the numbers** statistics (0 attendees expected, 0 sessions planned), do not show on the public site until you edit them. A button or link that leads to a section you switched off, or to a page that is hidden or does not exist, is not shown. The block editor says so under **Destination** as you type. The save still succeeds, and the link appears when you switch the section on or make the page visible.
3. **Open ticket sales.** Publish the reviewed Stripe catalog (see [Ticketing](#ticketing)). The home page lead and the header then show the ticket button, labelled **Get tickets** by default.
4. **Open the call for sessions.** In **Session pitches**, an operator sets the deadline as a date and a time on the event's clock, or chooses **Open until I close it** and closes the call by hand later. The operator then chooses this site's form or an external form (for example, Airtable) and selects **Accept session pitches**. On **Session pitches → Call settings**, under **Pitch form options**, the operator lists the formats, lengths and tracks people choose from, and how many co-presenters a pitch may name. The public form is a five-step stepper that ends with a review of every answer. While the call is open and until the event starts, the home page lead shows **Pitch a session**. It appears in the home page lead only: the header, the navigation and the footer have no link to it.

Switch the features on again, and publish the pages, when the program is ready. No deploy is needed for any of these steps.

## Settings → Branding

One tab decides how the whole public site looks. Controls on one side, the **Page preview** on the other rendering your own pages with the draft applied — the client's real pages, not swatches.

**What the preview can show you.** Pick the page — Home, Schedule, Session, Speakers, or Updates. Switch between **Desktop** and **Phone**, which render at real widths so the page's own breakpoints fire inside the frame. **Fit** the frame or see it at **Actual size**. Show it **Light**, **Dark**, or **Compare light and dark** side by side. On a site in English and Spanish, the preview opens in the site's first language and shows the language choice, as the public page does; use **English** and **Español** to switch it. This changes only the preview, not your admin screens or any visitor's saved choice. And turn on the **stress test**: A made-up event name that wraps three times and a day packed with 28 sessions, so you meet a hard page here rather than after a client sends one. Nothing in the stress test is saved. If a colour or a font will not render as you asked, the preview says so.

**Make room for the preview.** On a screen 1280 pixels wide or more, the controls and the preview sit side by side with a bar between them. Drag the bar, or select it with Tab and use the Left and Right arrow keys, to give one side more room. Shift with an arrow key moves it further. Home and End go to the limits: Each side keeps at least 30 percent of the row. Enter, a double-click, or **Reset widths** puts it back in the middle. In **Compare light and dark**, a second bar between the two frames works the same way, and **Reset frame widths** puts it back. The bars change only how much room each side has. The frame still renders the page at the width you picked, and **Fit** scales it to its side. Your draft does not change, and nothing is published. The browser remembers both widths. On a narrower screen the preview sits under the controls, and there is no bar. **Hide menu** on the rail also gives the preview more room.

Work down the controls in this order.

**Site style.** The base look: A light palette, a dark palette, a type pairing, a shape, a header, and a default set of illustrations. Each one is finished work with a recommended configuration already chosen — you should not have to touch anything else to get a good result. Try the selected style on your event content before publishing. Picking a style replaces every value you have not changed yourself.

**Logo and icon.** Two slots are asked for here — the primary logo and the square icon — and the other three sit behind **More image slots**: The footer logo, the social sharing image, and the favicon. All five use the same image picker the Media tab uses. Under the slots, **Header shows** chooses **Name only**, **Logo only** or **Logo and name** for the top of every page; **Homepage hero shows** puts the primary logo above the event name in the home page hero, or in its place (screen readers and search engines still get the name); **Logo description** is what a screen reader says for the footer logo (blank uses the event name); and **Show the logo in the footer** turns the footer logo on or off. The preview beside the editor draws the header and footer as the site will, and publishing needs no deploy.

The square icon also sets the app icon. A phone or a desktop browser shows the app icon when a visitor installs the site. To use your own app icon, upload a square PNG to the square icon slot, from 512 to 4096 pixels on a side. The app icon changes within a few minutes of saving the square icon, with no deploy. A visitor who already installed the site sees the new icon when their browser next checks the site's app details. Any other value cannot be used: An SVG, JPEG, or WebP file, an image that is not square, or a path that is not an uploaded file. Then the site keeps the app icon from its last deploy or content publish, which is the neutral placeholder unless that deploy used a custom PNG. The `appIcon` function log names the reason an upload was not used. [`DEPLOY_RUNBOOK.md`](DEPLOY_RUNBOOK.md) §9 describes the site publisher.

**Phone header.** Pick a picture to choose what the top of every page looks like on a phone. **Automatic** follows your languages: **Two rows** on a site with two, **One row with tickets** on a site with one. **One row** is the shortest: tickets and languages are in the menu. **One row with tickets** adds a small ticket button beside the menu. **Two rows** has the ticket button and a short EN and ES switch under the logo and the menu. A site made before this choice keeps **Three rows** until you publish another one. Wider screens do not change. Before tickets are published there is no ticket button, and the header closes the gap; a line under the choice says so.

**Homepage hero layout.** Pick one of four pictures to choose where the hero photo sits. **Beside** puts it next to the text; this is the default. **Behind** spreads it across the whole hero, under the page color. **Banner** puts a short strip of it above a centered title. **Below** puts the text first, with the photo under it at full width. With **Behind** you also set **Fade**, which controls how much the page color covers the photo. Even at the lightest fade, the text keeps enough contrast to read, in light and dark. **Publish the theme** applies the layout.

**Homepage sections.** Under **Look and movement**, pick how the home page looks below the hero. **Plain** has lists on one background, with headings at the left. **Centered cards** puts the dates, key facts, history and sponsors on drawn cards under centered headings, on two backgrounds in turn, with a timeline down the middle. It also counts your days, sessions and speakers in large numbers once your schedule is public. Breaks, meals and cancelled sessions are not counted. An entry with no type counts as a break or meal when its title is short and says so, such as **Lunch** or **Coffee break**. A count under two does not show. The numbers need at least two days or two sessions. **Left-aligned cards** has the same cards and numbers with the headings at the left: the numbers are beside the heading of the dates, and the history has two entries to a row on a wide screen. A site made before this choice stays **Plain** until you publish another one; a new site starts on **Centered cards**. With either card look, the Speakers, Sponsors, Travel and Tickets pages have the same cards: a speaker's photo stands beside the name and is round, or square in a style with square cards, the logos of one level share a card, the map and its address share a card, and the sign-in box on Tickets is narrower. The photo shows the upper middle of the picture, so choose one with the face near the top. Every style draws both card looks in its own way: its own number font, card edges and lines. **NC Local** fills its cards with a light tint of your brand color, and sponsor logos stay on a plain card. **Gallery** has one arrangement of its own for both card looks: the event name stands large above the photo, a label beside the photo has the dates, the place and the buttons, each section has its heading in a left column, and the counts are one sentence. Its Speakers, Sponsors, Travel and Tickets pages have their headings at the left. **Listings** also has one arrangement of its own for both card looks, like a television guide: the event name stands on solid plates at the foot of the photo, with the dates and the place on a strip in your brand color, and each day, sponsor level and history entry is a line with a dark label. **Playbill** has one arrangement of its own too, like an open theater program: the event name, the dates and the buttons stand on a title page beside the photo, or under it on a phone. Each day, speaker and session is a line: the name, a dotted line, then its details. Headings are in the middle. **Mosaic** has one arrangement of its own too, a block of color tiles: the days, the numbers and the key facts touch, and the event name stands on a color beside the photo. A day shows its date in large figures; a name you gave the day, such as **Workshop day**, stands beside it. The first button in the hero is filled and the others have an outline. With no home page photo, a wall of colored shapes has its place. Speakers and sponsors stand on color tiles, and each session has the color of its format. A session that runs now is dark in light mode and light in dark mode. The colors come from the style and from your brand color. When some speakers have a photo, a speaker without one gets a small wall in place of initials, unless you pick a drawn face. **Cards** under the same heading still wins when you pick **Sketch** or **Soft shadow**. Your words and the order of your sections do not change.

**Homepage hero image.** The picture at the top of your home page. In **Identity**, choose an image and add the required alt text. **Save draft** saves it without making it public. **Publish** saves and publishes it. **Publish the theme** applies theme changes right away; it does not publish this picture. You can also edit and publish the same picture in **Content → Home → Hero**.

**Main brand colour.** In **Page style**, directly under **Site style**. Set the main colour with the picker or its hex value. The site style derives darker and lighter steps, rules and control boundaries from it. Set **Background colour** for the homepage hero and other alternate panels, and **Accent / secondary colour** for accent details. Both have separate light and dark settings, a preview and a contrast warning. Leave a value blank to use the site style's colour. Select **Suggest accents from the home page image** to see up to five accents taken from the saved image. Each is made darker or lighter where needed, so it passes the contrast check on the page background in both modes. A pick changes only the draft; **The accent you had** puts the old one back.

**Five more choices sit under Advanced.** Each site style also answers **Long read opening** (a drop cap, a standfirst, or plain, for the first paragraph of a page on the Long read template), **Quote device** (how a quoted sentence is set), **Directory style** (how the speaker shelf and the attendee index are set), **Section boundary** (whether a section heading carries its folio, and where), and **Table rules** (hairline rows, a ruled head, or the full grid). Every style comes with the answer that suits it, and each choice retunes values the style already declares.

**Header and schedule.** One panel holding two choices. **Header style** is how the site's identity appears at the top of every page: Each site style offers its own three — a letterhead, a masthead bar, a title page — and comes with the one that suits it. It is a site-wide choice on purpose, because the header is furniture a reader should stop noticing and it stops working the moment it differs page to page. **Schedule style** is how a session is set out on the schedule: A posted agenda, a hairline row, a departure board, and so on, depending on the style. Both retune the site style rather than inventing a value of their own, so you cannot make a combination the house has not looked at.

**Navigation.** Under **Page style**, choose **Where the navigation sits** to place the menu across the top or down the side on wide screens. The menu stays at the top on phones. A page can override the site choice from the page editor.

**Light or dark.** Always light, always dark, or follow the reader's own setting. Every site style defines both, so there is no wrong answer here.

**Admin colours.** The colour of the admin's own rail, buttons and links — this panel, not the public site. By default it follows the Main brand colour, adjusted until white text and the focus ring hold their contrast in light and in dark. Or pick one of six house schemes: navy, graphite, forest, oxblood, teal or plum. The admin changes colour when you publish the theme, and attendees never see it.

**Advanced.** Everything else the system can do, behind a disclosure, and none of it is needed for a finished site:

- *Typography* — the heading face, picked from the alternates your style offers, and any of the four font roles named outright from the 23-family library.
- *Illustrations* — a set of small drawings that carry the style's vocabulary, or none. They take the site's own ink and never carry a colour of their own, so they cannot fight your palette. **Show a small drawing beside the event name** puts the set's small mark in the header next to the name. It stays off until you turn it on.
- *Surface and shape* — the surface texture, the corners, the spacing, and any extra control your style has of its own. **Ticket page background** can set the ticket page on a band in your other colour set: Light on a dark site, dark on a light one. **Photo style** can show the event photo on the homepage and the schedule, and each banner's own image, in warm black and white through a fine dot screen, like a newspaper photo. **Show speaker photos in black and white** helps photos from different cameras look like one set. All three start at the plain choice, so a site looks the same until you change them.
- *Advanced colour settings* — edit the remaining colour roles, with a light tab and a dark tab holding separate values.

**Most staff never open Advanced**, and that is the intended outcome: Every value in there is normally worked out from the site style and the one brand colour. Setting a colour by hand takes it out of that derivation permanently, so it stops moving when your brand colour moves. Open **Advanced colour settings** when a brand guide names an exact value that the derived one does not reach; not to explore.

**Undo a publish.** Publishing changes the live site at once. Select **Undo publish** at the top of the page to put the earlier style back. It stays until you edit the style again or leave the page. If someone else changed the same setting after your publish, Undo changes nothing and says so. Their changes to other settings stay.

**A contrast failure stops a publish, not a save.** A draft may hold two colours too close together to read. Publishing that draft is refused, and the message names the pair, the mode, and the ratio it measured. Fix the pair, then publish again.

Fonts come from the bundled open-licence sets, so no page asks an external font service for anything.

## Settings → Email design

Choose how the emails from your site look. Pick one of three designs by its picture:

- **Color header** puts the title on a band of your brand color.
- **Picture header** puts a picture above the title. An email with no picture uses the color header.
- **Detail card** puts the details on a white card, on a page tinted with your color.

Everyone on the event team can use this screen. **Announcements** has a link to it. The emails take the colors, the fonts and the logo of your site, and change when the site changes, unless you set your own here. The words change only where you write your own. A sign-in code email stays short and takes only the logo and the colors.

**Adjust for email only.** You can change the look of your emails and leave your site as it is. A field that you leave blank follows your site.

- **Header picture** shows with the picture header. Blank means the picture at the top of your home page. An email about an event with its own picture shows that one. The picture appears at most half as high as it is wide, cut around its middle. Write a description for people whose mail app does not show pictures.
- **Main color** and **Button color**. A color that is too light for its text gets darker in the email.
- **Title font** and **Text font**. Many mail apps cannot load a font and show a similar one.
- **Logo**. Choose a PNG, JPEG or WebP image from the media library.

**Use the look of your site** clears all of these and keeps your words. Save your changes to use it.

**Words.** You can write the subject, the opening words and the closing words of one email: the ticket order email, or the sign-up email on a site with small events. A site in English and Spanish has fields for both.

- A blank field sends the words you see in it.
- The date, the place, the order and the links are always in the email.
- Write `{{event_name}}` in the ticket order email to show the name of your event. Write `{{event_title}}` in the sign-up email to show the title of the small event.
- Text that you saved earlier for the whole ticket order email stays in use until you write opening or closing words here.
- Words need no design. A site that has not chosen one can still write them.

The sign-in code email has fixed words. You write the words of other emails where you send them: in **Announcements**, or in **Scheduled reminders**.

**Preview.** Choose an email, then **Phone** or **Laptop**. On a site in English and Spanish, choose the language too. The people, the order and the event in the preview are made up.

**Send a test.** Choose yourself or a coworker in **Send the test to**, then select **Send a test**. The list has the people who can sign in to the admin of your site, after each has signed in once. The test starts with a line that says who sent it. You can test your changes before you save them.

**Save changes.** Every email uses them within five minutes. A new site starts with **Picture header**. A site that is older than these designs keeps its present emails until somebody saves a design.

## Overview

After you open the site, the admin opens here, for staff and operators alike. The page states how the event is going in short sentences. The server counts every number in them when you open the page or refresh it, so a figure is never a guess made in your browser.

| Sentence | What it counts |
|---|---|
| Accounts | Every account, then the accounts at each registration status: no ticket, ticketed, approved, and revoked. No ticket means the person signed in but holds no ticket and has no approval. Where people register with an account on your site, these are **waiting for approval** instead, and the last number is **declined or revoked**. **Ticket not yet claimed** counts the accounts whose email matches a valid ticket nobody has claimed, and how many of those tickets are paid. |
| Profiles complete | The accounts with a complete profile, out of all accounts. |
| Tickets | Every stored ticket record, then valid, refunded, cancelled, and waiting for details. Native Stripe issues one record per seat; other providers retain their source ticket model. The line below counts the valid tickets nobody has claimed, and how many of them are for people with no account. |
| Speakers | Every speaker record, by stage: Draft, invited, accepted, approved, and removed. |
| Sessions | The sessions on the site, and the sessions with unpublished changes. A new session that was never published counts as one with unpublished changes. |

**Emails that failed.** A line near the top says how many emails failed in the last 7 days, or that none failed. An email failed when the mail service refused it, or when it bounced later. Select the line to open the Email log showing only those emails, with the person's address and the kind of email.

**Requests to attend.** Where people register with an account on your site, the next line says how many people wait for approval. Select it to open the attendee list showing only them.

**Invoices with a payment to review.** When a Stripe payment for an invoice needs review, the line under the title also says how many invoices have a payment to review. Select it to open the Invoices list showing only those invoices.

**Read at.** The time under the title says when the server counted the figures, on the event's clock. The figures do not change by themselves. Select **Refresh figures** to count again. If a refresh fails, the page keeps the figures it has and says when they were read.

**Registration funnel.** Four stages, each stated as a number of the first beside a bar: **Accounts, and tickets for people with no account**, then **Accounts**, then **Ticketed or approved**, then **Approved**. The middle stage counts approved accounts too, because an admin can approve an account that never held a ticket. Revoked accounts count as accounts and in no later stage, and the panel says how many there are. With no accounts and no such tickets, the panel says "No one has signed up yet." and draws no bar.

**Content readiness.** A table with one row per collection: Pages, Content blocks, Sessions, Organizations, Timeline, and Updates. **On the site** counts the records attendees can see. **Unpublished changes** counts the records with a draft that is not published yet, including new records that were never published. A zero is printed as 0, and when nothing at all is on the site the panel says so.

**Milestones.** When the event settings list milestones or a registration goal, a **Milestones** panel sets the approved count against the goal and lists each milestone with its date and the days left. You set both under Settings → Event settings, in **Milestones and the registration goal**. With neither set, the panel is not shown.

### The overview of an organization

The site of an organization runs small events and no conference, so its overview has no registration funnel and no milestones. **Content readiness** has a row for **Small events**. Pages that only a conference uses, such as Speakers and Ticketing, are not on the rail, and their addresses open the overview.

**Plan a conference.** A conference is always a site of its own, with its own schedule, speakers and tickets. The panel gives the steps:

1. Open your organization in the Event Runner console and ask the hosting team for a signup link.
2. Open the link, choose **A conference**, and answer the questions.
3. When the new site is ready, add it under **Events** with its address in **Event site**. Mark it as a flagship event to put it at the top of your home page.

## Pages

Every page document (About, Travel, Conduct, and anything else seeded or added) shows its state in the list, in the same three words every editor uses: **Draft** (never published), **Live** (published, with nothing pending), or **Live with unpublished changes** (published, with newer edits saved but not published yet). Create, edit, and publish from here.

**Each row also says Visible or Hidden from site.** **Visible** means a reader can open the page and the navigation links it. **Hidden from site** means the page is not on the public site. A published page that is hidden says this in place of **Live**. The word describes the published page, so a page that was never published reads **Hidden from site**. When you change a page's visibility and do not publish, a line under the word says that the change waits for a publish. A built-in page whose feature is off on the Features tab also reads **Hidden from site**, and a line under it names that feature, because the site hides the page whatever its own setting is.

**Preview a page before you save it.** In the page editor, select **Preview** to see the page as visitors would, in your site's style, at desktop or phone width. The preview shows your unsaved changes to the page, such as its label and its sections, and each block's newest saved draft. Save a block's changes in its editor to see them here. A hidden page can be previewed too, and a built-in page whose feature is switched off is shown as if the feature were on, with a note saying so. On a site in English and Spanish, the preview opens in the site's first language and shows the language choice, as the public page does, and in Spanish the note that some content may appear in English. Use **English** and **Español** above the preview to switch it; this changes only the preview, not your admin screens or any visitor's saved choice. Previewing saves and publishes nothing, and the preview's links do not open.

**Three seeded pages start hidden.** A fresh site seeds **Recap**, **Guidelines** and **City guide** hidden, because each starts empty and a recap belongs after the event. Write a page, then open it, select **Visible**, and publish it. A site seeded before this release keeps the visibility it has.

**The site navigation is this list.** Every page that is visible gets a link in the header, in the order the list shows, under the label you gave it — so adding a page adds its link, hiding a page removes it, and renaming a page renames it in the navigation too. Nobody has to deploy anything for that to happen. One thing keeps a visible page out: a system page whose feature is switched off on the Features tab. An Updates page is still a page when *Updates* is off — it just has nowhere to send a reader.

**Change the menu order.** Drag a row, or use its arrows. The line above the rows then shows **Cancel** and **Publish menu order**. Publishing the order leaves page drafts unpublished. **Publish all** waits until you publish or cancel the new order.

**Add a navigation link.** Open the **⋯** menu and select **Add a navigation link**. The link opens in a panel over the list, with its menu label, its destination and **Show in the navigation**. Saving keeps a draft. Select a link in the list to change or delete it.

**A page can carry two names.** The **navigation label** is what the header and the footer print, and every page shares one row, so keep it short — the seeded pages use FAQ, Conduct, Privacy, Terms. The **page heading** is the heading at the top of the page itself, and it is optional: leave it blank and the page is headed by its label. Set it only where the short label would read oddly as a heading, the way the FAQ page is labelled FAQ and headed *Frequently asked questions*. The heading is also what the browser tab and a shared link show.

**A built-in page has no heading field.** Schedule, Speakers, Sponsors, Attendees, Updates, and the home page write their own heading, so the editor states that where the field would be and offers nothing to set. Rename one of these in the navigation label and the browser tab follows the label too.

**Account controls are not pages.** The public header groups account actions at the right. Page links stay at the left when navigation is at the top. With side navigation, page links stay beside the page and account actions stay in the header. On a phone, **Menu** opens both groups. The account control reads **Sign in** for a reader who is not signed in and **Dashboard** for one who is. You cannot remove it or reorder it, and it needs no page document. Multi-role accounts also get an **Account** menu with attendee, speaker, and admin views. The choice stays in the browser tab for the session; direct role links take precedence. **Manage event** on attendee and speaker dashboards opens the admin home. Single-role accounts get no switcher or extra admin link. The phone admin **Menu** sheet carries the **View** selector and **Open** link described above. These controls change navigation only; server access checks still decide every read and write.

**Edit the footer from Pages.** Open the **⋯** menu and select **Edit footer**. It opens the home page at its Footer links section. The **Footer pages** panel lets you name the page group or keep **Site pages**. By default the footer follows your published pages in page order. Turn on **Choose which pages appear** to select and reorder them. Use **Add a page** for a newly published page you want in a custom selection. Hidden pages and pages with their feature switched off stay out of the footer. Select **Save footer pages** to show your changes on the site.

**Undo a footer save.** Saving footer pages changes the live site at once. Select **Undo** beside the result to put the earlier footer back. **Undo** stays until you change something else in the panel or leave the page. It puts back only what your save changed. If someone else changed the same setting after your save, Undo changes nothing and says so.

Use **Add a link, text or image** in the same section. A link needs a destination and a group heading. Text is formatted text, such as a short note or a funder credit. An image needs alt text. Edit, order and publish them here. Text and images appear under the event name, and links appear in their groups, in the footer on every page. Formatting and links in footer text follow the same safety rules as other formatted text. Settings → Event settings controls the operator name, support address and social accounts that appear below the links.

**Pick what kind of page this is.** Six named tasks, and picking one shapes the page:

| Template | For |
|---|---|
| Standard page | The ordinary page. Start here. |
| Feature first | A page whose subject is the first thing to see. |
| Directory with introduction | A few words, then entries in columns — speakers, sponsors. |
| Long read | Mostly text, meant to be read straight through. |
| Schedule | Dense and time-led, so a long day fits on one screen. |
| Landing page | A front page or a section opener. |

The individual settings behind that — header, arrangement, spacing — are still reachable under **Change the individual settings**, for the page that genuinely needs to differ. Changing one there clears the template and the template reads **Custom** from then on, because a page that no longer matches its template should not go on claiming it. A page that has never been given a template or a layout renders the defaults, so nothing changes until you change it.

**Where the navigation sits is one choice for the whole site.** On the Branding tab under **Page style → Navigation**, choose across the top or down the side on wide screens. That is the default every page follows.

One page can still differ. **Change the individual settings** also carries **Navigation on this page**: Leave it on *Follow the site setting* — which names what the site is currently set to — or overrule it for this page alone. Use it sparingly and on purpose: A rail beside one long directory is a decision; a rail on three pages out of nine is an accident. It is not part of a template, so setting it leaves the template alone.

**What a shared link shows.** The server builds the tab title, the search description, and the link preview card for each page from the page's own name plus the event settings, so a link to the travel page shows the travel page's own name rather than the site's front door. Sessions and speaker pages use their own record. The picture on the card is the **social sharing image** slot on the Branding tab; leave it empty and a neutral placeholder is used. Upload a PNG or a JPEG there, sized 1200 by 630, and not an SVG: the services that draw these cards fetch the file themselves and do not reliably render SVG, so one would leave the card blank. Three things are deliberately left plain: a page that is hidden, a system page whose feature is switched off, and an address that matches no page. Those get the event name alone and are marked so search engines skip them, so an unfinished page cannot be found through search before you publish it. A change reaches previews within a few minutes of the publish.

**A system page** — home, schedule, speakers, sponsors, attendees, updates — keeps its built-in feature and lets you put sections around it. Each section on one of those pages picks where it is inserted: **Before the main feature** or **After the main feature**. Custom pages have no built-in feature, so they have no insertion point to pick.

**Each section picks its layout by picture.** Open a section in the page editor and choose one of two layouts. **One column** runs the blocks down the full width of the section, and every section starts with it. A section saved as Wide before Nov. 30, 2026 shows as One column, because text now fills the section in both. **Two columns** puts the first half of the section's blocks on the left and the rest on the right; a phone shows one column. Beside the choice, the editor draws the section's own content in the site's theme, at a computer width and at a phone width, the way the public page draws it. Save and publish the page to put the layout on the public site. The home hero and other built-in sections keep their own layout and offer no choice.

## Sessions

The schedule itself: Create, edit, publish, and delete a session. Saving writes a draft, and publishing sends it to the public schedule, the same two steps every other content tab uses. Use **Preview draft** to read the session's public page with the draft applied before you publish it.

**The same session twice.** The site does not save a new session when another one, a draft or on the site, has the same title, day, times and place. The editor says so, and what you typed stays. This happens when you add a session again after a reload, or when a coworker added it first. Open the first one in the list to change or publish it. To add another one on purpose, change the title, a time or the place.

**Most saved.** The panel at the top of the list ranks the sessions by how many attendees saved them to their own schedule, most first. Each row names the session, links to its editor, and gives its day and the count. The counts are the same ones the public schedule shows. A sentence under the table says how many sessions on the site nobody has saved yet; drafts and hidden sessions are not counted, because attendees cannot save them. Before anyone saves a session the panel says "No session has been saved yet." If the `sessionBookmarks` feature is off (Settings → Features), the panel says so, because the counts cannot change until an operator turns it on again.

**Recording link.** One optional field on a session, in the **Public session** panel. Enter the address where attendees can watch the session afterwards. The link must start with `http://` or `https://`; the editor and the server both refuse anything else, so a session cannot store an address a reader's browser would treat as a script. Leave the field empty until the recording is public. A session with a recording link shows **Watch the recording** on its schedule row and on its session page, and the link opens in a new tab. A session with no link shows nothing at all, so an empty field does not promise a recording later. The link stays on the page after the event, when a past day becomes a back issue and the live controls come off.

**Cancel a session.** Open the session, turn on **This session is cancelled**, then publish. The session stays on the schedule, on its own page, on its speakers' pages and in the schedule PDF, with the word **Cancelled**. A session in the calendar of a person who saved it stays there too, marked as cancelled. Nobody can newly save it or react to it. People who already saved it keep it, and can remove it. Speaker reminders leave it out, and you cannot send a speaker confirmation for it. It no longer counts as a room or speaker clash. A session with other sessions in it does not cancel them: the editor names the ones that are still on. To bring the session back, turn the switch off and publish.

No email goes out by itself. After you publish, the editor offers **Open a draft email**. It opens the Announcements page with the text written. Change it, choose who gets it, preview it and send it. You can send to registered attendees, approved attendees or speakers. There is no list of only the people who saved the session.

**No slides or other materials.** Some sessions need no slides, for example a conversation or a break-out. Turn off **Request speaker materials** in the **Speaker materials** panel, then publish. Speakers on that session are not asked for materials. Their **Your next steps** list leaves it out, reminders do not name it, and **Materials missing** and the Materials **Coverage** panel leave it out too. A speaker whose sessions all carry the mark owes no materials. A speaker on another session that needs materials still owes materials for that session. Speakers can still send materials for a marked session. The switch is on for a new session. The mark does not change the session description: a marked session without a description is still listed under **Session description missing**.

## Organizations

The organizations the Sponsors page draws: Add, edit, publish, and delete them here, without a script. Saving writes a draft, and publishing sends it to the Sponsors page and to the home page's logo wall.

**Co-organizers are not sponsors.** If other organizations run the conference with you, add up to six of them in **Settings → Event settings**, under **Contacts**, in **Co-organizers**. Each needs a name and can have a website and a logo. Name only the others, because the site names your organization first. After you save, the footer of every page shows **Organized with** (**Organizado con** in Spanish) and each organization's logo and name, linked to its website. The search data and the line above the postal address in every email name them after your organization, for example “Organized by Example Local, Example Library and Example Radio”. Emails you wrote yourself keep your words; add `{{host_label}}` where that line should go. Your organization still sends the emails, and the postal address in them stays yours. A co-organizer gets no access to the admin and no part of the tickets or the money. With no co-organizers, the footer and the emails stay as they are.

**The list** shows every organization in order. The Sponsors page groups that order by tier. Each row gives the name, the tier, the order, what the profile still needs (logo, description, website), and the status. A live organization with nothing waiting shows no status. An organization that is kept off the site says **Hidden from site**. Search by name, tier or website, or use the filters above the list. Select a row to open the organization in a panel over the list. **Publish all** publishes every organization with a saved draft.

**Change the order** from the ⋯ menu beside **Add an organization**. Select **Change order**, move the rows with the grip or the arrows, then select **Save draft**. The new order is public after you publish.

**The fields.** **Name** is required. **Description** is one or two sentences under the name on the organization's page and on the Sponsors page in the list arrangement. **Website** must start with `http://` or `https://`. **Tier** is the group heading on the Sponsors page. **Logo** comes from the media library, or you upload it there. Turn off **Show on the sponsors page** to keep a published organization off the site.

**Tiers group by their exact text.** Organizations with the same tier text form one group, so "Gold" and "gold" are two groups. The Tier field suggests the tiers already in use. The groups appear in the order of their first organization on the site, and the first group draws the largest logos. Hidden and unpublished organizations do not count. To move a tier up, move its organizations up with **Change order**.

**Each organization has its own page** at its page address, `/sponsors/` and then the address. It shows the logo, the name, the description, the tier, and a link to the website. The **Read more** link on the Sponsors page opens it. Use **Preview draft** to read the page with the draft applied before you publish it.

**The page address is set once.** A new organization's page address follows its name until you type your own. It uses lowercase letters, digits, and hyphens, and it cannot change after the first save. To change it, delete the organization and add it again. Two organizations cannot share an address: The editor names an address already in use before it saves, and the server refuses a second organization with the same address when you save, not when you publish. Deleting an organization frees its address.

**Every save is checked.** The editor and the server refuse an empty name, an order that is not a number, and a website that does not start with `http://` or `https://`. The server also refuses a name that is not text, and it checks the logo path: The path must point inside the site's own files, so a web address, a path that starts with `/`, and a path that contains `..` are refused. The server does not check that the file exists. Each refusal names the field, and the editor shows it on that field, the logo's on the Logo field.

**Delete** removes the live organization and its draft. The logo stays in the media library. The organization's representatives lose access, and an edit waiting for review is removed, so a new organization at the same address starts with no representatives.

### Representatives

A sponsor or partner can keep its own profile current. You give one account access to one organization, and every change that account makes waits for your review.

**Add a representative.** Open the organization. Under **Representatives**, type the address the person signs in with and select **Add representative**. One account represents one organization at a time. A person who has already signed in to the site gets access at once: send them the link to `/profile/organization` on your site. Each addition writes an admin log entry.

**Add a person who has not signed in yet.** Add their address the same way. The list shows **Waiting for sign-in since** and the date. Select **Copy sign-in link** and send the link to them: the site sends no email. Their access starts when they open that link and sign in with exactly this address. Until then the address gives nobody access. It waits with no end date, until the person signs in, you remove it, or the organization or that person's account is deleted. The admin log records when you added the address and when the access started.

**What a representative can change.** The short description, the longer text about the organization, and the website. Nothing else: the name, the logo, the tier, the order, visibility, the support text, and every other organization stay with staff. The server refuses any other field by name. The website must start with `http://` or `https://`.

**Nothing they send is public until you publish it.** A representative's save does not touch the organization or its draft. It waits under **Edit waiting for review** in the organization editor, beside the text in the draft now, and the organizations list marks the row **Edit waiting for review**. Select **Apply to draft** to copy it into the draft, then publish as usual. Select **Discard this edit** to remove it; the organization does not change. Each apply and discard writes an admin log entry. One edit waits for each organization: a representative who sends again adds to their own edit, and while one representative's edit waits, another representative of the same organization is asked to wait until you review it.

**Your own edits are kept.** Apply writes only the fields the representative changed. If you changed one of those fields in the draft after they sent the edit, apply stops and names the field. Check it, then select **Apply and replace staff text** to use theirs. Apply also stops while the editor holds unsaved text in the same field: save or undo it first.

**Remove a representative.** Select **Remove** beside their address and confirm. An address that waits for sign-in then gets no access when the person signs in. An account loses access at once, and an edit it sent that you have not reviewed is discarded. The removal writes an admin log entry. Deleting the person's account also removes their access.

**Who sees what.** Only staff and operators see who represents an organization. The representative's address never reaches the public page, the draft, or a published version.

## Blocks (Pages → page → section)

A page's blocks live in the page editor, beside the page's structure. Open a page in **Pages**, then open a section: its blocks are listed at the top, with the same count the section's name shows. Select a block to edit it, or use its **Publish**, **Delete** and move controls in the list. **Back to the page** returns to that section. A section takes blocks once the page is saved. **Add a block** shows a small example of every block type in your site's style, with its name and one line about it; pick the one that looks like what you want. Every block type is available in a custom section. Home’s Hero, Key facts, Sponsors, and Footer links sections offer only the types their built-in layouts can show; the other types stay in the list, greyed out, with the reason. These rules apply automatically; editors do not select an allowed-types list.

**A block on no page.** When you remove a section, its blocks stay under **Not on any page** at the end of the **Pages** list, and visitors do not see them. Select **Move to section…** to put a block in another section, or **Delete this block…** to remove it. A deleted block has no Undo. Its published version can come back from **Version history** only after its section is on a page again. In **Set up your event**, a placeholder block that is on no page links to its row here.

**Home hero image.** Open the home page in **Pages**, then its **Hero** section. If there is no image block, the **Hero image** slot lets you choose an image and add the required alt text. Save the image draft, or save and publish it. The image then appears in the block list for normal editing. The picture has its own place beside the text, so you can add it even when the hero's four text and button places are in use. The hero shows one picture: to change it, edit or replace the existing image block. **Settings → Branding → Identity → Homepage hero image** edits the same image.

**Images in the page body.** Set **Image size** to Small, Medium, Large or Full width. The picture can shrink to fit a narrow screen. Use **Image alignment** to position the picture and caption to the left, centre or right. The home hero has its own fixed layout.

**Style a button.** A **Button** block looks like the site's main button until you change it. **Button size** is Small, Standard or Large; use Large for the one action a page is for. **Corners** follow the site's theme, or set them Square or Rounded. **Button color** and **Text color** come from the site's theme, so the button follows light and dark mode. **Text color** lists only the colors that stay readable on the chosen button color; change the button color and an unreadable text color goes back to the default. The preview under the fields shows the button in your site's style.

**A banner is the home hero's look on any page.** The **Banner** block takes a heading, optional text, an optional button and a background. **Picture beside the text** sets a media-library picture next to the words, with the home page's shaded edge between them, and asks for its alt text. To show the picture without the shaded edge, turn off **Gradient** in the block. **Picture size** sets how much of the width the picture takes: **Site default** keeps the site style's width, and **Small**, **Medium** and **Large** set it. **Picture side** puts the picture on the **Right** or the **Left** of the text. On a phone the picture is always full width above the text. **Brand color**, **Brand gradient** and **Band** set the text on the theme's colors. The button needs both its text and its destination. The [event staff handbook](handbook/for-event-staff.md#add-a-banner-to-a-page) walks through adding one.

**Add a Google map to a page.** Open the page in **Pages**, open the section, then add a **Map** block. In Google Maps, choose **Share → Embed a map**. Paste the copied HTML or its embed link in **Google Maps embed**. Enter a label that names the place, such as “Map of the convention center”. Add a street address if you want it to appear below the map and be used by the **Open in Google Maps** link. Check the preview, then publish the block.

**Use the event’s venue.** Select **Use the event’s venue** in a **Map** block to show the place saved in **Settings → Event settings → Venue**. The block uses the venue name and street address for the interactive map and the saved **Map URL** for its outside link. The uploaded **Venue map** image shows the building and its rooms. On the site of an organization, which has no venue settings, paste a Google Maps embed instead.

**A fact is a term and a description.** The **fact** block carries three parts: The term ("Where", "Who", "Format"), the fact itself (the hall's name, the audience), and one optional line under it (the address, a way to get there). It asks for no source and no finding, because a venue counts nothing. A run of facts renders as one ruled list of term and description pairs. Use it for anything that is true and is not a number.

**A quote is one sentence and who said it.** The **quote** block carries the sentence, without quotation marks, and an optional attribution. The site draws the marks and the rules in every site style, either a large opening mark or a pair around the sentence. One pull quote per page: The first quote block on a page, in reading order, is set as the pull quote, and any quote after it is set as a plain quotation in the body, with its attribution under it. Nothing you wrote is dropped; the second one does not take the page's one expressive frame.

**The home page's Key facts section is a group of cards.** It answers the questions a first-time reader arrives with. Each **fact** or **statistic** in that section opens a card. Each **list item** after one is a line on that card, so a card is one fact and then whatever a reader also needs to know beside it. Move a line under a different fact and it moves to that card. On a wide screen the cards sit in a row of three; on a phone they stack into one plain list, in the same order.

**You place it, like any other section.** Move it up or down the home page's section list and the group moves with it. Set it to appear before or after the main feature and it obeys that too. The seed puts it near the top, under the opening, which is where a reader looks first.

**A fresh site seeds three cards**: When, with the dates from your event settings; Where, with the venue's name and its address under it, and one line for the nearest transit; and Who, which you write. The When card follows your event settings for as long as you have not edited it: Move a day in Settings and the card moves with it, so it never disagrees with the Dates list beside it. Remove every day and the card goes back to the placeholder the seed writes for an event with no dates. Edit the card and it reads as you wrote it from then on. Add a statistic to open a card on a figure that is evidence: A statistic has to name where its number came from, and there is no source to name for the name of a hall, which is why a place or an audience is a fact and not a statistic. Empty the section, or fill it only with block types this section does not draw, and no heading is printed at all.

**Edit or hide the home page's dates.** The **Dates** list beside the key facts shows each event day with its date and hours. Its days come from **Settings → Event settings → Days**. Open the home page in **Pages**, and the **Dates** panel has an **Edit event days** link that opens Event settings. To take the list off the home page, clear **Show the dates on the home page** in the same panel, then select **Save and publish**. **Save draft** keeps the change in the draft only. The key facts and the countdown close up to fill the row. The event days, the schedule and the date under the event name stay. The seeded **When** card stays out of the key facts as before; a **When** card you edited yourself still shows.

**The home page's Sponsors section is the logo wall, not a list of blocks.** It holds one line of text, and under it the site draws the same tiered logo wall the Sponsors page draws, from the same published organizations in the same tier order. Add or reorder organizations in the Organizations list; nothing about them is edited here.

**It is a section like any other, so you place it.** Move it up or down the home page's section list and the wall moves with it. Set it to appear before or after the main feature and it obeys that too. The section draws nothing at all when no organization is published yet, when the *Sponsors* feature is switched off, or when you delete the section from the home page. Deleting the section is how you take the wall off the home page and keep the Sponsors page.

**The home page's History section can show the timeline.** If Home has no Timeline block, the History section shows past editions under the section's text and pictures. Add a Timeline block to choose where the entries appear on Home. Edit the entries under **Timeline** in the admin rail.

**A sponsor package is one thing a sponsor can support.** The **sponsor package** block carries a name and what the package includes, both required, and an optional price and limit. Write the price as it should read, with its currency. The limit is how many sponsors can take the package, as a whole number of 1 or more: The page shows "Open to 3 sponsors", and shows nothing for no limit. The save refuses any other number. The Sponsors page seeds one section for packages, **Sponsorship packages**, after the logo wall. It is not shown until it holds a package, so an empty section never reaches a visitor. A site whose Sponsors page was edited before this section existed keeps its own sections; add the section in Pages if you want it.

**A gallery shows several pictures together.** The **gallery** block takes 1 to 24 pictures from the media library and one of three layouts, picked by its picture: **Grid** shows every picture at once; **Carousel** shows several in a row that readers scroll sideways; **Slideshow** shows one picture at a time. Choose **Choose pictures…** and select each picture to add it, or select it again to take it out. Each picture needs its own alt text; the editor starts it from the library's description, and the save refuses a picture without it. Change the order by dragging a picture's grip or with its Up and Down buttons. An optional gallery name tells screen reader users what the gallery shows. The preview under the fields draws the gallery as the page will. Carousels and slideshows never move on their own: Readers use **Previous** and **Next**, the arrow keys, or a swipe. A gallery fits on any page, in any section except Home's Hero, Key facts, Sponsors and Footer links.

**Text takes links and emphasis.** Add a **Text** block for any words on a page: it takes paragraphs, links, bold, italics and lists. **Short text** is one line of plain text with no links, for headings and labels; the picker offers it only in a section that does not take Text, such as the home hero. A block that is Short text already keeps it. To add a link to one in a section that takes Text, open **Edit block settings** and choose **Text**: the words stay, as one paragraph. Sections that take only their own block types, such as the home hero and the home Sponsors section, keep Short text: Put the link in another section that takes Text.

**Formatted text uses a toolbar.** Text blocks, FAQ answers, and sponsor package benefits open a visual editor. Select text, then use the toolbar for headings, emphasis, lists, quotations, code, dividers, or links. The standard Bold, Italic, Underline, Undo, and Redo keyboard shortcuts work in the text area. Every toolbar action is also a labeled button that you can reach with Tab. The character count is below the editor.

The editor accepts web links, email links, phone links, relative links, and links to another place on the same page. It removes unsupported formatting when you paste or open saved text and tells you when it did so. Images, embedded video, and formulas are not rich text formats. Add an image with an **Image** block instead. Save and publish use the same draft and live revision flow as every other content block.

**Hide a section's label.** A section's label is its heading on the public site. To keep a label for staff only, open the section in the page editor and turn on **Hide section label on the site**, then select **Save and publish**. **Save draft** keeps the change in the draft only. Once published, visitors no longer see the label, and the section leaves the page's list of sections. Screen readers still announce it, and the page editor still shows it. This works on every page, including the home page's Key facts, Sponsors and History sections. A section whose label repeats the page's title is already hidden this way.

**Turn a section off until it is ready.** To prepare a section before visitors see it, open the section in the page editor and turn off **Show section on the site**, then select **Save and publish**. **Save draft** keeps the change in the draft only. The section stays in the page editor, marked **Off, not on the site**, and you can still edit its label and its blocks and publish them. Visitors do not see the section, and its blocks stay out of the site's data. When the section is ready, turn the switch on again and publish the page. Each block then shows or stays hidden as it did before. Two pages can use the same section. While another visible page shows that section, its blocks stay on the site, so turn the section off on each page that shows it.

**Edit a section from the site.** While you are signed in as an admin, each section on a public page shows an **Edit section** link beside its heading. On a section with no visible heading, the link comes after the section's content. The link opens the page editor at that section. Visitors and signed-in accounts that are not admins do not see the link. On the home page, the opening section's link is the last line of the opening. The Sponsors link opens the line of text above the logo wall. You change the wall itself in the Organizations list. A page's own feature, such as the schedule grid or a directory, has no link: Edit it in its own section of the rail. An empty section is not shown on the site, so it has no link either.

**A statistic needs four things**, and the editor will not save one without them: The finding in words ("Two thirds of sessions are workshops", not "Session types"), what the number counts and over what period, where the number came from and the date you read it, and a line describing the finding for a screen reader. A stat block saved before this rule existed keeps working; the next time you edit one, you will be asked to fill the four parts in.

## Updates

Every update on the site's Updates page. Each row gives the update's title, its date, its category, its place in the list (**Featured**, **Featured and pinned**, **Pinned**, or **By date**), and its status. A live update with nothing waiting shows no status. An update that is kept off the site says **Hidden from site**. Search by title or category, or use the filters above the list. Select a row to open the update in a panel over the list. The list is in the order the public page uses: Pinned updates first, then the newest date first, and undated updates last. Short notices for the dashboard card are a different feed, under **Live updates**.

**Write an update** opens an empty panel. Give it a title and the text. **Save** writes a draft: The public page does not show it. **Publish** saves and then publishes it, and the public page shows it at once. **Publish all** on the list publishes every update with a saved draft that is not live. Press Enter in a one-line field to save a draft.

**The same update twice.** The site does not save a new update when another one, a draft or on the site, has the same title and text. The editor says so, and what you typed stays. This happens when you write an update again after a reload, or when a coworker wrote it first. Open the first one in the list to change or publish it.

**The date is the date readers see, on the event's clock.** It is set in the event's time zone (Settings → Event settings), the same clock the public page uses for the date under the title. Leave it empty for an undated update; an undated update goes after every dated one. A date with a part missing is refused when you save, so finish it or clear the field. The date does not delay publishing. An update dated next month goes live when you publish it, and it shows next month's date.

**Pin** an update to hold it at the top of the list, above newer updates. Clear **Show this update when it is published** to publish an update that the public page does not show.

**A category is one or two words**, such as Travel or Program, shown as a tag beside the update's title on the Updates page. It takes up to 24 characters on one line, so the tag fits on a phone. Leave it empty for no tag. The field suggests the categories other updates already use, so one topic keeps one spelling.

**Feature an update to put it at the head of the page.** The Updates page sets the featured update first, under its own heading, **Featured**, with a larger title and its opening lines. If more than one update is featured, the one that comes first in the list leads: A pinned update before an unpinned one, then the newest date. The other featured updates stay in their usual places. To change the lead, clear **Feature this update at the head of the list** on the update that leads now.

**A picture and content blocks.** An update can also carry a picture and content blocks. This editor does not change them. When an update has them, the editor says so, and a save keeps them as they are.

**Delete this update** removes the live update and its draft together. Published versions stay in **Version history → Removed records** and can be restored as a draft. Unpublished edits are lost. An update that was never published cannot be restored. If *Updates* is off, the list and the open update say so, because the public site does not show the page. The switch is on the list. Only an operator can turn it on.

## Timeline

An entry describes one past edition of the event. Saving writes a draft. Publishing makes the entry appear in Timeline blocks and in the automatic History timeline on Home when it is present.

**The list** gives each entry's title, year, and status, oldest first. A live entry with nothing waiting shows no status. An entry that is kept off the site says **Hidden from site**. Search by title or year, or use the filters above the list. Select a row to open the entry in a panel over the list. **Publish all** publishes every entry that is not live.

**The fields.** **Year** is four digits, from 1900 to 2100. The site shows it beside the title and orders the list by it, oldest first; two entries in one year go in title order. **Title** is required and holds up to 120 characters on one line. **Description** is optional and holds up to 600 characters. Add a **Link** to make the title clickable. Enter a full HTTPS address or a path on the site, such as `/schedule`. An HTTPS address opens in a new tab. You can also choose an **Image** from the media library and describe it in **Alt text**. Clear **Show this entry when it is published** to keep a published entry off the site.

**The same entry twice.** The site does not save a new entry when another one, a draft or on the site, has the same year and title. The editor says so. Open the first one in the list to change or publish it.

**Place a Timeline block.** Open a page in **Pages**, open a section, and add a block of type **Timeline**. Publish the block to show the published entries on that page. Each Timeline block uses the same list of entries.

**Delete** removes the live entry and its draft together. Published versions stay in **Version history → Removed records** and can be restored as a draft. Unpublished edits are lost. An entry that was never published cannot be restored.

## Events

Events is on the rail only while **Small events** is on in Features, which is for the site of an organization. The list holds the webinars, workshops and trainings on this site, and conferences that have a site of their own. The events ahead come first, then those with no date, then the past ones. The event page and the event cards show a picture twice as wide as it is high. Under a PNG, JPEG or WebP picture, **Crop to a wide picture** lets you choose the part that shows. The event page shows such a crop whole; on a wide screen it cuts other pictures lower. The crop is saved as a new picture in the media library with a name that ends in “-wide-crop”, and the original stays there. Keep that ending: the page knows the crop by it.

**Add an event.** Only the title is required for a draft. The page address comes from the title. You can change it until the event is first published, and then it stays, so links to the page keep working. To publish, an event also needs a start, an end, a time zone and a format, a venue if people attend in person, and a description for its picture. Enter an **Event site** only for an event that has its own site, such as a conference: the list then links there, and the event has no page here.

**The same event twice.** The site does not save a new event when another one, a draft or on the site, has the same title and start. The editor says so. Open the first one in the list to change or publish it. Events with no date yet are not compared.

**Co-organizers.** If other organizations run the event with you, add up to six of them under **Co-organizers**. Each needs a name and can have a website and a logo. The event page then has an **Organized by** section with your organization first, and the calendar entry that a visitor adds from the page names all of you. The emails to people who sign up, and their calendar file, have a line such as “Organized by Example Press Club and Example Library”, with no logos. A change to the co-organizers sends no email. Your organization still sends the emails and holds the sign-ups, and a co-organizer gets no access to the admin.

**How many signed up.** The **Sign-ups** column of the event list shows the number of people signed up. An event with a limit also shows its places, such as “12 of 40”. The column is empty when sign-up is off and nobody is registered. One email address holds one place, so each person needs their own address.

**Duplicate an event.** Press **Duplicate** on an event's row to start a new event from it, such as the next session of a monthly workshop. The copy keeps the text, the picture, the co-organizers, the people, the place and the sign-up settings. It has no date, and the meeting link and the people who signed up are not copied. Nothing is saved until you press **Save** or **Publish**.

**Preview a draft.** Save the event, then select **Preview draft** at the top of its panel. The event's page opens in a new tab with your saved changes. Only your team can open it. Sign-up, calendar and share do not work in a preview. An event with a site of its own has no page here, so it has no preview.

**The flagship event.** Press **Flagship** on an event's row to put it at the top of the home page, in the **Color** you set on the event. If several events are marked, the one that ends first is shown, and the next one follows it. After its last day it moves to the past events by itself. If the event has unpublished changes, the mark waits with them until you publish.

**The meeting link.** For an event that is online, or online and in person, save the link under **Meeting link** in the event's panel. A new event has the field from the start, and its first save stores the link. Later, **Save** and **Publish** store a changed link too. Only the people who sign up get it, by email, so the panel tells you when sign-up is off. The description is public: if it holds a Zoom, Google Meet or Teams meeting link, the editor warns you, and **Move it to Meeting link** moves it. While such an event takes sign-ups and has no link, the list marks it **No meeting link** and the panel says so. Sign-up stays open, and those emails go out without a link. When you add or change the link later, the site asks if you want to email the people who signed up. It also asks when you change **How to join**, but there the box starts clear: tick it if people need the new text, such as a new passcode. When one **Publish** changes the link and the date, the site asks once and sends one email.

**Full events.** When every place at an event is taken, the public list says **Full** within about a minute. The event's page stays open, and a person who has a place can ask for the email again.

**An email that failed.** The site tries three times to send a person an email about a change, a cancellation or a reminder. If it cannot, the event's **Sign-ups** page marks the person, for example **Did not get the email about the cancellation**, and **Email failed** shows only those people. Press **Send again** to try once more. If the mail service refuses it again, check the address or tell the person another way. **May not have the email** means that the first one may have arrived, so the page asks before it sends a second one. The mark goes away when a later email about the event reaches the person, or when the event ends.

**Cancel or hide.** **This event is cancelled** takes an event off the list. Its page stays and says that it is cancelled. Clear **Show this event when it is published** and publish to take the page off the site too.

**Edit organizer profile** changes the name, logo, summary, text and links on the home page. It has no draft: **Save and publish** changes the site at once.

**Delete** removes the live event and its draft together. Published versions stay in **Version history → Removed records** and can be restored as a draft. The meeting link is deleted with the event and does not come back: after a restore, add it again.

## Event email list

The list is on the rail while **Small events** is on. An operator turns on **Event emails** in **Settings → Features**, and it starts off. The home page and the events page then show **Get event emails**. A visitor enters an email address and agrees to get emails about your events. The site emails them a link, and they join the list only when they confirm there. The link works for 7 days.

**Email the list.** The site sends nothing to the list by itself. Write each email in **Announcements → Announcement email** and choose **Event email list** as the audience. Every email has a link to unsubscribe. A person who unsubscribed gets no more of your announcements unless they ask again on your site and confirm.

**The page** shows how many people are on the list, each address, and when the person confirmed. **Download the list** gives you a CSV file. **Delete** takes off a person who asks you to. A person who unsubscribes leaves the list.

**When emails may not arrive.** When a person confirms, the site also removes the block that Postmark keeps after an earlier unsubscribe. The person reads it on the page, and you see a mark on the list, when that does not work. **Emails blocked** means that Postmark keeps the block, for example after a spam report. Nobody can remove it here. **Delivery not checked** means that Postmark gave no clear answer. To check again, enter the address in **Announcements → Announcement email**, under **Restore an unsubscribed address**.

If an operator turns **Event emails** off, nobody can join and you cannot start an email to the list. To finish a send that stopped part way, turn **Event emails** on again. The list stays on this page, so you can still download it or delete a person.

## Unpublished changes

Everything that is saved and not yet on the site, in one place, under Content on the rail. Staff and operators both open it. The page lists pages, content blocks, sessions, organizations, updates, and timeline entries. Speaker edits are not listed here: You review them on each speaker's page.

**One count, two places.** The sentence under the title, such as "5 unpublished changes: 2 content blocks, 1 page, 2 sessions.", counts the same saved drafts as the yellow mark at the top of the menu on every other admin page. If the mark ever counts differently, opening this page corrects it within a few seconds. A save in any editor raises the count at once, and a publish lowers it at once.

**One table per kind of record.** Each row names the record and gives its state (**Draft** for a record that was never published, **Live with unpublished changes** for one that was), when it was saved on the event's clock, and which account saved it. A record that its saved changes keep off the site also reads **Hidden once published**. The newest save comes first. The name links to the record's editor, where the admin has an editor for that kind of record.

**Three ways to publish.**

- **Publish all** at the top publishes every unpublished change on the site.
- The button on each table, such as **Publish 2 content blocks**, publishes that table only. One table takes at most 2,000 changes at a time; past that, the table asks you to use **Publish all**.
- **Resume publish** on a failed run, below.

While one publish runs, the other publish buttons do nothing. When the list cannot be refreshed, the button on each table waits until it can: a record in a stale list may have been published since, and sending it again would publish it twice. **Publish all** still works, because it publishes what is unpublished when you press it. The result is stated under the title. A change that was edited while it was being published stays unpublished, and the result names it, then names what did go out.

**Recent publishes.** Under the tables, the last 10 publish runs and the 20 newest runs still marked **Failed**, newest first. **Running** means the run is still publishing. **Done** means it finished; the line says how many changes it published and how many it skipped. **Failed** means it stopped part-way; the line says how many changes went out before it stopped, and the run shows the error. A run with no progress for 90 minutes is marked **Failed** by the maintenance sweep, which runs every 30 minutes. A failed run stays in the list until you resume it, however many finished runs follow it. When more than 20 runs are marked **Failed**, the list shows the 20 newest. **Resume publish** publishes the current saved version of each record the run did not reach, so a record edited since the run failed goes out as it reads now.

## Media

A browsable library, split by namespace because each answers a different question:

- **`cms-images/`** — images used inside pages and posts. Client-writable through this tab.
- **`branding/`** — the logo slots, backed by the same reusable image picker the Branding tab uses.
- **`speaker-photos/`** — set from the speaker editor, not uploaded loose here.

Upload, edit alt text, caption and credit, and delete from the library. The upload form asks for all of them. When you place an image on a page, its alt text starts from the library's, and its caption and credit show from the library unless you type a caption or credit for that placement. Saving a placement with a different picture clears the old picture's caption and credit there, unless you changed them. A delete warns you first if anything currently on the site references the asset — do not dismiss that warning without checking what it names.

**Display sizes.** When you upload a PNG, JPEG or WebP image here, or a speaker headshot, the site makes smaller copies of it a few seconds later. The copies are WebP files 320, 640, 1280 and 1920 pixels wide, but only the widths narrower than your upload. A small upload gets fewer copies, or none. Speaker portraits, sponsor logos, the lead image and the home hero use them, so a phone downloads a small file and not your full upload. Your upload stays as it is. The site still uses it when a copy does not exist.

- The copies have no camera data. Location (GPS), camera make and other EXIF details are removed, and the picture is turned upright first.
- The site makes no copies of SVG or GIF files, of animated images, of files over 5 MB, or of images over 40 megapixels. A file that is not really an image gets no copies. The page then shows your upload, as before.
- If an image file is replaced at the same address, the copies of the old picture are removed and new ones are made.
- An image uploaded before this feature has no copies. The page shows the original. To get copies, upload the image again and choose the new one.
- When you delete an image, its copies are deleted too.

**Branding needs an operator.** An upload into `branding/`, and a delete or an alt-text edit of a branding asset or of any asset a Branding slot or the social sharing image uses, is refused for a staff account, with or without the delete warning dismissed. A staff account sees the Branding drawer read-only, with a note that an operator manages branding files. Everything else in the library is staff work.

## Speakers

The canonical speaker list, with each record's pipeline status and the entry points to create, edit, invite, and review pending edits. This list reads the real speaker records, not the public-facing projection, on purpose: An admin needs to see speakers who are not published yet — drafts, outstanding invites, soft-deleted records.

**Pipeline states**, top to bottom of what a record moves through:

| Status | What it means | Action available |
|---|---|---|
| Not invited | Record exists, no invite sent | Invite |
| Invite sent | Emailed; not yet accepted | Resend |
| Accepted / published | Speaker signed in and (optionally) edited their own profile | — |

**Status changes.** On the edit form you can set **Draft**, **Published** or **Removed**. You can publish a draft speaker who never accepted an invite. Their page goes live, and their account joins as described under **Speaker accounts**. Removing a speaker takes only their speaker listing and speaker access away. The person keeps their attendee account. The form then offers only **Draft** and **Removed**. Draft gives a speaker with an account their speaker access back without a new invitation, and you can publish them again. A removed speaker with no account goes back to Draft, and you then publish them or invite them again.

**Deleting a speaker.** **Delete this speaker** removes the record and takes the speaker off every session. Cleanup deletes unused uploaded photos. Photos stay if another speaker, draft, page, or site setting uses them. A linked person keeps their attendee account and its access, as with **Removed**. Their row in **Attendees** then says **Has access as a former speaker**. To end that access, select **Revoke access** on the row.

**When a deleted or removed speaker loses more.** A person whose row in **Attendees** says **Ticket access ended** or **Revoked** had access only as a speaker, and that access ends. If tickets on your site open only some sessions or pages, a speaker could open all of them. After the change, the person can open only what their own ticket opens. Without such a ticket, they cannot add sessions to My schedule, write session notes, react to sessions, or open the attendee feed, attendees-only profiles or updates for attendees. To keep full access for the person, approve them in **Attendees**.

**Taking a speaker off the site.** Changing a **Published** speaker to **Draft** or **Removed** hides them from visitors as soon as you save, so the save asks first.

**Speaker accounts.** A published or accepted speaker does not need an invitation link to reach the speaker dashboard. When they sign in with the email address on their speaker record, with Google or with an emailed code, the site joins the record to their account. The first sign-in opens the speaker dashboard. If they already have an account with that address, publishing the speaker joins it at once. A draft or invited speaker is not joined: An invited speaker accepts first, and a draft joins when you publish it. Two cases never join on their own. An account whose access was revoked stays out until you approve it again. An address on two current speaker records stays out until you change or remove one of them. The list says **No account yet** and what to do for each published or accepted speaker without an account, and the **No account** filter shows only those speakers. Select **Remind** to email the sign-in step without unpublishing the speaker.

**Pending-edits review.** When a published speaker changes their own profile, the change waits for you and the site keeps the current profile. The speaker's row says **Live, changes to review**. Select **Review changes** to open the speaker. **Changes to review** shows each changed field with its current and proposed value, including both photos, and says when a change empties a field. Below the values, select **Apply changes** or **Discard changes**. Apply replaces the current profile values. Discard names the fields and asks first. A photo that another speaker or site content uses stays after applying, discarding, or saving a replacement in the editor.

**What a speaker fills in.** An accepted speaker completes their profile at `/speaker/profile` in five steps: About you (name, pronouns, role, organization), Bio and photo, Links, Logistics, and Review. Each step saves when they select **Next**. The Logistics answers (travel, access needs, audio and video needs) are kept in a separate staff-only record and are never published. They appear on the speaker's edit page under **Logistics**, with the time the speaker submitted the profile. The first submit sends the speaker one email, "We have your speaker profile", which says an organizer reviews it. That email does not confirm a time or a room.

**Discussion points.** A speaker can save private notes for the organizers from their dashboard. The speaker's edit page shows the text they saved last under **Discussion points**, with the time they saved it. An email brings you the notes, but at most once every 15 minutes for each speaker, so the text here can be newer than your last email.

**Create/edit form.** Every field except the account link and the invite token is editable here. Those two move together in a single server-side transaction as part of the invite/accept pipeline and are never part of an admin payload, by design: A leaked value there is rejected by name on the server, not silently accepted.

One speaker record is the source of truth. If a name is wrong in three places on the public site, fix the speaker record — do not patch each place it appears.

**Session confirmations.** The speaker's edit page has a **Sessions** panel. It lists each published session that names the speaker, with its day, time and room, and whether a confirmation went. A draft session, or a session that does not name the speaker yet, is not listed. Select **Preview confirmation** to read the email: it names the session title, time and room. Then select **Send confirmation**. The session needs a day and a start time, and the speaker needs an email address. A speaker gets one confirmation per title, time and room. After a confirmation goes, the preview says **Confirmation sent** and the send is off. If you later change the session's title, time or room and publish it, the preview says so, and you can send a new confirmation with the new details. If the server does not know whether a confirmation went, check the **Email log** first. Then select **I checked the Email log, send again**. Staff and operators can send confirmations. Each send writes an admin log entry.

### Speaker email wording

Change the words of two emails: the **Invitation** a speaker gets when you send or resend an invitation, and the **Acceptance confirmation** a speaker gets once, after they accept. Select **Edit email wording** at the top of the Speakers list. Staff and operators can use this page.

Each message has its own panel with a **Subject**, **Greeting**, message paragraphs and **Button label**. Edit plain words in these fields. The site makes both the HTML and plain text versions and keeps the links, email layout and branded footer. The panel says whether the shipped wording or saved wording is in use, and who saved it and when. It lists the tokens the message may use. Event tokens such as `{{event_name}}` also work. The invitation keeps its private acceptance link; the acceptance confirmation keeps its speaker-profile link.

**Save wording** checks the words on the server first. The server refuses a token the message does not know, a broken placeholder, an empty field and template conditions entered as words, and names the field. Nothing is saved, and the cursor moves to that field. The next invitation or acceptance email uses the saved wording; there is no delay.

**Preview** shows the exact subject, the HTML version in a safe frame, the plain text version, and the HTML source, with the legal footer the email gets. It uses the words in the form, saved or not, and says which. Sample values fill the tokens: the name "Sample Speaker", your own address as the contact, and a sample link in place of the private one. A change to the words clears the preview. The preview says so if the event has no public site address, because the links then do not work.

**Use the shipped wording** asks you to confirm deletion of the saved wording. Every later email then uses the shipped wording.

If saved wording has a custom email structure, the panel keeps it intact and shows why the plain fields cannot edit it. **Preview** still shows the message. To edit plain wording, choose **Use the shipped wording** and confirm deletion of the custom wording first. The page never converts custom HTML or removes it without that confirmation.

If saved wording fails its check (for example, someone removed the link outside this page), speakers get the shipped wording and the panel says why. Each save and each reset writes an admin log entry. A historical demo refuses save and reset; the preview still works.

### Speaker reminders

Email accepted speakers about the items they still owe. Select **Send reminders** at the top of the Speakers list, or **Remind** on the row of one accepted or approved speaker. Staff and operators can use this page.

**What counts as missing.** The page uses the same rule as the speaker's own **Your next steps** list:

- **Account**: No account holds the speaker record yet. This item is only on the staff page, because a speaker without an account has no dashboard. Every reminder to this speaker says which address to sign in with, whatever items you choose.
- **Biography** and **Headshot**: The field is empty. A change the speaker sent for review counts as done.
- **Session description**: A published session the speaker is on has no description text.
- **Materials**: A published session the speaker is on has no pending or approved material. A rejected material does not count. A session marked as needing no slides or other materials never counts (see **Sessions**).

Only published sessions that are not hidden count. Only speakers who accepted an invitation or whom you published are listed. A speaker who is not invited yet, or whose invitation is still open, gets the invitation instead.

**Materials waiting for review.** A pending material counts as sent, because the speaker has done their part. Staff have not approved it yet, so the page also lists it apart. A session with a pending material and no approved material shows on the speaker's row as **Waiting for review**. One approved material ends the wait. A session marked as needing no materials is never missing them, but an upload to it is still listed here until staff review it. No reminder names it.

**Choose speakers.** **Show** narrows the list: **Anything missing** (the default), one item, **Materials waiting for review**, or **Every accepted speaker**. The choice stays in the page address. Each row names the missing items with the session titles, and says when the speaker was last reminded and about what. Tick one speaker, or select **Select all shown**. A change to **Show** clears the selection. **Items to include** picks the items a reminder may name. Each speaker's message names only the chosen items that speaker still owes.

**Preview.** **Preview reminders** shows the message each speaker gets: the address, the subject, the HTML version in a safe frame, and the plain text version. Choose a speaker under **Recipient** to read their copy. The preview also names each selected speaker who gets no reminder and why: No email address, nothing missing in the chosen items, a reminder in the last 24 hours, or no accepted invitation. A change to the selection or the items clears the preview.

**Send.** **Send 3 reminders** (the number is the recipient count) opens a confirmation that names the speakers. The server sends only the messages the preview showed:

- **One reminder per click.** Each preview has its own id. The server records it for each speaker before the email goes. If you press **Send** twice, or the connection drops and the browser tries again, nothing more is sent.
- **At most one reminder per speaker in 24 hours.** A speaker reminded less than 24 hours ago is left out, and the row says when the next reminder is possible.
- **The wording the preview showed.** If someone saves new reminder wording after your preview, the server refuses the send. Preview again, then send.
- **The messages the preview showed.** If a speaker's address, a missing item, a session title, or the site address changes after your preview, the server refuses the whole send. Preview again, then send.
- **A message that could not be emailed** is reported after the send. Preview again to retry it.
- **A message the provider may have accepted.** If the email provider stops answering after it took the message, the send reports that the speaker may have the reminder. The site does not send that speaker another reminder for 24 hours. Check the Email log.

Every reminder goes through the event's email provider and appears in the Email log with its body. Each send writes one admin log entry with your account, the items, and the speakers who got a reminder. If a send stops part way, the entry is still written, names the speakers emailed so far, and is marked incomplete. A historical demo refuses the send.

**Reminder wording.** The panel has plain fields for the subject, greeting, introduction, each missing-item line, due-date line, button label and link/contact instructions. The site makes both email versions and keeps the item conditions, dashboard links, layout and branded footer. Each missing-item line appears only when the speaker owes that item. The due-date line appears only when a due date is set. `{{description_sessions}}` and `{{materials_sessions}}` hold the session titles. The server refuses unknown tokens and template conditions entered in a field. Saved wording with a custom structure stays intact and cannot be edited in the plain fields. **Use the shipped wording** asks you to confirm deletion of the saved wording before plain editing is available again. Each save and each reset writes an admin log entry. Save, then preview, to read the new wording as each speaker gets it.

Saving or resetting the wording pauses scheduled reminders until you approve them again (see **Scheduled reminders** below). The panel says so above **Save wording**.

**Export this list as CSV** saves the speakers the current **Show** choice lists, one row per speaker, with the name, the email address, the status, the missing items, the sessions without a description, the sessions without materials, the sessions with materials waiting for review, and the time of the last reminder on the event's clock. Use it with your own mailing tool. A cell that starts like a spreadsheet formula is escaped. Each export writes an admin log entry first. If that entry cannot be written, no file is made.

### Scheduled reminders

Send reminders on a schedule: to speakers before a due date, and to attendees before the event starts. Open **Scheduled reminders** under Communications on the rail, or **Scheduled reminders** at the top of the Speaker reminders page. Staff and operators can use this page. Each schedule is off until you preview it and approve it. The speaker schedule is described first, then the attendee schedule.

**Settings.** Under **Speakers**:

- **Days before the due date**: One reminder for each number, from 1 to 365 days, at most six. The default is 14, 7 and 2 days.
- **Due date**: The date and time the items are due, on the event's clock. The field names the event's time zone. Approving needs a due date.
- **Send time**: The time of day each reminder goes, on the event's clock. The default is 10:00.
- **Items to remind about**: Biography, Headshot, Session description, Materials. All four by default.

Select **Save settings** to store them.

**Who gets a reminder.** Each accepted speaker with an email address who still owes one of the chosen items. The rule is the same as on the Speaker reminders page. Each message names only the chosen items that speaker still owes, and says the due date. A speaker who finishes gets no more reminders.

**When.** A reminder for 7 days goes 7 calendar days before the due date, at the send time. Across a daylight saving change it still goes at the send time on the clock people read. The site checks once an hour. If a check is missed, the next one sends the reminder, until the next reminder day starts. Then the earlier reminder is dropped, so nobody gets the 14-day reminder 3 days before. Nothing sends from 8:00 PM to 8:00 AM on the event's clock; a reminder due then waits for 8:00 AM. A check that reaches 8:00 PM part way stops, and the rest of the speakers get the reminder the next morning.

**At most one per reminder day, and one in 24 hours.** A speaker gets each reminder day's message once. The 24-hour limit of the Speaker reminders page applies in both directions: A speaker reminded by hand in the last 24 hours waits until the 24 hours end, and a scheduled reminder stops a reminder by hand for 24 hours. A message the email provider may have accepted counts as sent and is not sent again. Check the Email log.

**Preview, then approve.** Save the settings, then select **Preview**. The page shows one sample message for each reminder day, as the first speaker who owes an item would get it. If nobody owes an item, it uses a sample speaker. Select **Approve and turn on** to turn the schedule on with that wording and those settings. If the wording or the settings changed after your preview, the server refuses. Preview again, then approve.

**Paused.** The schedule pauses, and says why, in these cases:

- Someone saves or resets the reminder wording on the Speaker reminders page.
- A deploy changes the shipped wording that the schedule sends.
- Someone saves different settings while the schedule is on.

A paused schedule sends nothing. Preview, then approve to turn it on again. When a check finds wording you did not approve and a reminder is still due, it emails the site's Owners a link to this page. The next check retries a refused email.

**Next run.** The panel says when the next reminder goes, with the time zone named, which reminder day it is, and who it would reach. It names the speakers who wait on the 24-hour limit, and when they can get one. It also says what the last check did, and how many reminders went out on the last reminder day that sent any.

**Turn off** stops the schedule. A check in progress stops before its next speaker. A pause or a settings change does the same. Nothing sends until you approve it again.

#### Attendee reminders

Under **Attendees**, the site emails registered attendees before the event starts: the days left, the start time, the place and their ticket link.

**Who gets one.** The **Registered attendees** audience of the Announcements page: approved attendees and every valid ticket holder, with or without an account. A revoked account, an address that unsubscribed, and an entry with no usable address get none. Each address gets one copy.

**Settings.**

- **Days before the event**: One reminder for each number, from 1 to 365 days, at most six. The default is 7 and 1 days. The days count back from the start time of the first event day.
- **Attendee send time**: The time of day each reminder goes, on the event's clock. The default is 10:00.
- **Attendee reminder subject** and **Attendee reminder message**: Plain text. A blank line starts a new paragraph. `{{days_until}}` is the only placeholder. It becomes the days left when the reminder goes, for example "7 days" or "1 day". On the morning of the first event day it reads "less than a day". The server refuses any other placeholder and names it.

Select **Save** to store them. Wording the same as the shipped wording stays the shipped wording.

**What the site adds.** After your message, the site adds the start date and time, the venue, and a button to the ticket link. They come from Event settings, and the panel shows them. The ticket link goes to **Your tickets** (`/tickets/mine`) when the site sells tickets through Stripe, and to the dashboard (`/dashboard`) otherwise. If the event has no venue, the reminder leaves the place out.

**Sent as an announcement.** An attendee reminder goes the same way as announcement email. It goes on the announcement stream, with an unsubscribe link and one-click unsubscribe headers. An address that unsubscribed gets no reminder. An address that unsubscribes during a send gets no more of it. Each reminder day shows in the Announcements send history as a **Scheduled attendee reminder**. You cannot continue it from there; the schedule does. Set up the announcement stream and send a test announcement before you turn the attendee schedule on (see `docs/POSTMARK_PROVISIONING.md`, section 2a).

**When.** The rules are the same as for speakers: calendar days at the send time, a missed check made up until the next reminder day starts, and nothing from 8:00 PM to 8:00 AM. A send that reaches 8:00 PM part way stops, and the next morning's check sends the rest. Nobody gets a second copy. A send cut off when the next reminder day starts shows **Stopped** in the history, and the rest of it is not sent.

**At most one per reminder day.** Each address gets each reminder day's email once. A person who registers after a reminder day's email went out gets the next one. The days in the email are the days left when that reminder day's send began.

**Preview, then approve.** Save, then select **Preview attendee reminders**. The page shows one sample for each reminder day, with the days left as they will read, the added facts, and an unsubscribe link that changes nothing. It says how many attendees it would reach and how many unsubscribed. Select **Approve and turn on attendee reminders** to turn the schedule on with that wording, those settings and those facts. If any of them changed after your preview, the server refuses. Preview again, then approve. If announcement email cannot be sent, for example because the announcement stream is not set up, the preview says why and you cannot approve.

**Paused.** The attendee schedule pauses, and says why, in these cases:

- Someone saves different wording or settings while it is on.
- A deploy changes the shipped wording or the announcement email layout.
- The event start, the venue or the ticket link changes in Event settings.

A paused schedule sends nothing. Preview, then approve to turn it on again. When a check finds a change and a reminder is still due, it emails the site's Owners a link to this page. The next check retries a refused email. If you approve again during a reminder day whose send has begun, with new wording, new settings or new facts, the rest of that send stops. The next reminder day uses the new approval.

**Next run.** The panel says when the next reminder goes, with the time zone named, which reminder day it is, and how many attendees it would reach. While a reminder day's send is in progress, it says how many addresses are left in that send. It does not list addresses. It also says what the last check did, and how many emails went out on the last reminder day that sent any.

**Turn off attendee reminders** stops the schedule. A check in progress stops before its next group of 200 addresses, and the rest of that reminder day's send is marked **Stopped**. A pause does the same.

**If the announcement stream changes during a send.** The rest of that reminder day's send stops and shows **Stopped**, and the operator is told. Any other fault with the stream also tells the operator; the next check tries again.

**Time limit.** Each check runs the speaker and the attendee schedules side by side, for up to eight minutes. A check that reaches the limit stops before its next speaker or its next group of 200 addresses, and the next check sends the rest.

The schedule does nothing on a historical demo, and nothing after the last event day. Every approval, settings save, pause, and turn-off writes an admin log entry. Each check that emails anyone writes one admin log entry that names the speakers.

## Attendees

The attendee list has registration status, search and status tabs with counts. Accounts of addresses on the Owner or Editor list belong to the site team. They are left out of the list, its counts, the download and the overview figures. The list and record show a ticket holder name when a blank profile matches a ticket. They label the name **From ticket**.

Every valid ticket that nobody has claimed shows here, whoever sold it and whatever it cost. When its email matches an account, the account's row says **Ticket not yet claimed**, or **Paid ticket not yet claimed**. Any other has a row of its own that says **No account**, one row for each ticket, with the name, email and answers on the ticket. That row has no Approve or Revoke. The ticket joins the person's account when they sign in with that email address. The **Ticket not claimed** tab shows all of these rows.

Select a person's row to open their record in a side panel. The current status determines the available action.

- **No ticket** → Approve. The person signed in but holds no ticket and no approval. It is not a request waiting for you. A site where people register with an account shows **Waiting for approval** instead.
- **Waiting for approval** → Approve or Decline. The person asked to attend (see **Requests to attend** below).
- **Ticketed** → Approve or Revoke access
- **Approved** → Revoke. Approving again is available only when the original approval came from a ticket; re-approving records the approval as an admin decision so a later revoke behaves correctly.
- **Ticket access ended** → Approve or Revoke access. This means no valid claimed ticket remains. A new valid claimed ticket restores ticket access, under the current automatic-approval policy. Select Revoke access to keep the account blocked after another purchase.

A row that says **Has access as a former speaker** keeps attendee access until you select **Revoke access**.
- **Declined** → Approve. You declined this person's request to attend.
- **Revoked** → Approve. An explicit organizer revocation stays blocked until an organizer approves the account again. **Valid ticket needs an access decision** marks a blocked account that holds a current ticket.

**Approving access.** Select **Approve** beside the person and check their name before you confirm. The site sends a registration email for their first approval. Select **Undo approval** to restore their earlier registration. If their access has changed since the approval, review their current access. They may already have received the email.

**Requests to attend.** When **Where people register** in Event settings is **On this site**, each new account is a request to attend. The list calls it **Waiting for approval**. Select **Decline**, and the person gets no access to the attendee-only pages. The site does not email a person you decline, so tell them yourself. Their dashboard says that the registration is not active. You can still approve them later. The **Declined or revoked** tab shows the people you declined.

The Overview always shows how many people wait. The site can also email each Owner when people asked to attend: at most one email a day, and none after the event ends. **Email the Owners about new requests** in Event settings, below **Where people register**, turns it on or off. A new site starts with it on. A site from before this choice sends no such email until somebody turns it on. A speaker does not need an approval, so a speaker's account says **Speaker access**. So does the account of a person you removed as a speaker, until you select **Revoke access**.

**An approval email that failed.** The first time you approve a person, the site emails them. If that email does not go out, the person is still approved, the page names them, and their row says **Did not get the approval email**. Press **Send again** on the row. If the first email may have arrived, the page asks before it sends a second one. A person whose access is revoked gets no email.

Approve and revoke always go through the server endpoints. Every registration field involved is server-owned and not editable directly, even for the account's own owner.

**Export the list.** Select **Download** in the title band to save the rows on screen after your search and status tab. The CSV lists the accounts in the order of the page. The columns from **Name** to **Profile visibility** are the account's. An account can hold tickets for guests, so it has one row for each valid ticket, and **Ticket holder** names the person whose answers the row has. Answers that a person saved before the account had a ticket have a row with no ticket holder, until the person answers on a ticket. An account with none of these has one row. To count accounts, count each email address once. One row for each unclaimed ticket whose holder has no account comes after them. Twelve columns come before the registration answer columns.

| Column | What it holds |
|---|---|
| Name | The profile name. For a blank profile, the name on its valid tickets when they all have the same one |
| Email | The sign-in address |
| Organization | The organization on the profile |
| Role | The role on the profile (the job title, not an access level) |
| Registration status | The stored value: `pending`, `ticketed`, `approved`, or `revoked` |
| Badges | The configured badge labels, then the custom badges while that feature is on |
| Past attendance | The editions an organizer recorded on the account |
| Social handles | `label: handle` pairs, sorted by label |
| Profile visibility | The stored value: `public`, `attendees_only`, or `private` |
| Name source | `Ticket holder` when the name comes from a ticket |
| Ticket claim | The page's label when nobody has claimed the ticket of this row, such as `Ticket not yet claimed`, or blank |
| Ticket holder | The name on the ticket of this row |

The remaining columns show the questions from **Registration and tickets → Registration form** in the order attendees see them. Their headers start with `Answer:`, as in `Answer: Dietary needs`. The file includes saved answers from unclaimed tickets. A cancelled or refunded ticket is in the file only when it has answers and the account has no valid ticket. These columns include diet and access needs. Keep the file private.

A cell with more than one entry joins them with a semicolon. The file carries no account id, pronouns, bio, photo, or dates. The status and visibility columns keep the stored words, so a spreadsheet filter on them stays stable.

**Formulas stay text.** A spreadsheet runs a cell that starts with `=`, `+`, `-`, or `@` as a formula. In the file, such a cell starts with an apostrophe, and so does a cell that starts with a tab or a carriage return, or with spaces and then one of those four characters. The spreadsheet shows the value as text.

**Every export is recorded.** The server writes an admin log entry with your address, the number of rows, the status filter, and whether a search narrowed the list. It never records the search text, because that text can name a person. If the entry cannot be written, the server refuses the export and makes no file. The server keeps no copy of the file. One export holds at most 10,000 attendees and 10 MB; a larger one is refused before anything is recorded, and the message asks you to narrow the filter.

**Registration answers.** When the form asks questions, the **Registration answers** panel above the list counts dietary choices, other dietary needs, access requests and photo consent. It gives the number of people with access requests. Open an attendee's record to read their individual requests. The summary counts answers on valid tickets, including unclaimed tickets. The attendee's record shows one set of answers per ticket and labels answers from unclaimed or invalid tickets. It lists every question on the form, with **No answer** where the person gave none, including people who have not answered yet. An answer to a question you later turned off or deleted stays in the record, marked **No longer on the form**. It uses the wording from when each attendee answered. Photo and directory consent require a response from the ticket holder. The directory answer sets the attendee's profile visibility. Public visibility requires the public attendee profiles feature.

**Where attendees answer.** A signed-in attendee answers at `/registration` (**Complete your registration**): one step for each valid ticket they hold, then Review. Each step checks the answers and saves them. Their dashboard shows a **Complete your registration** card until every ticket has an answer to each required question. The card also stays while the form asks the photo consent or attendee directory question and the attendee has not been asked it yet, as after they claim a ticket that somebody else answered for, or after you turn the question on later. After that, the card is named **Your registration** and says that they answered. At an event that sells no tickets, the attendee answers once for their account. When you approve an attendee, they get one email, "You are registered", that links to their dashboard and, when the form asks questions, to `/registration`.

An imported photo answer does not complete the holder's form. Once the ticket is claimed, only the holder can change its photo answer. The form offers public listing only when public attendee profiles are on.

**Answers given at checkout.** With Stripe tickets, `/tickets` asks the buyer the registration questions for each seat, except photo consent and the attendee directory. A buyer cannot answer those two for somebody else, so each ticket holder answers them on **Complete your registration** after they claim the ticket. Answers close when registration closes or the event starts, so a person who buys or claims a ticket after that, for example on an event day, is not asked these two questions. The server checks the answers and stores them on the seat until claim. Staff can see them on the attendee's record when the ticket email matches one account, or in the summary alongside other valid tickets. After claim the answers move to the holder's account. Changing a seat's email drops that seat's answers. Changing its name keeps them.

**Past attendance.** Select the person's row to open that account's record. In **Past attendance**, add each past event this person attended, such as a year: at most 20, of up to 40 characters each, with no repeats. Select **Save** to store it. Attendees cannot change this list, and it never appears in the directory. It is a column in the export, and the row shows it under **Notes**. Each save writes an admin log entry.

**Welcome email.** Each new account gets one welcome email when it is made: at the first sign-in, or when staff make an account from a ticket. It has a sign-in link and the wording of the `account.welcome` template. An Owner or an Editor gets none, and neither does an account with no email address. A historical demo sends none. The site sends it once for each account.

**Delete an account.** In the record, select **Delete account**, read what the delete removes, and select **Delete this account**. The delete removes the account, its directory profile, its shared schedule, its private calendar address, and its access as an organization representative, and releases its ticket claims, in one step, so the person leaves the directory at once. It then removes the sign-in, the saved sessions (and lowers each session's saved count), the private notes, the profile photo, the change requests the person sent, any organization edit the person sent that is still waiting for review, the person's registration answers, and the session pitches the person sent. The ticket record stays, unclaimed. Sent email records, feedback, session reactions, and the admin log stay too. The delete writes an admin log entry with your address, and it cannot be undone. A person whose account was deleted can sign in again later; they get a new pending account with no history. An operator who deletes the sign-in in the Firebase console instead gets the same result: the site releases the ticket claims and removes the same data on its own.

The server refuses a delete in four cases, and says why:

- Your own account.
- An account with operator or staff access. An operator removes that access on the Access page first.
- An account linked to a speaker. Delete the speaker record first, in Speakers.
- An account that holds more than 492 claimed tickets. The refusal names the count, because one delete can release at most 492.

**If a delete stops part way.** When the account has left the directory but some of its data did not clear, the page keeps a notice with **Try the delete again**. The page does the same when the answer does not arrive, for example after a timeout or a dropped connection, because the delete may have started. Select it until the page says the account is deleted. Each retry clears only what is left, and records itself in the admin log. For up to an hour after the delete, the person's open session can still claim a ticket; a retry also releases a ticket claim made after the delete. A refusal made before anything was deleted, such as a speaker-linked account, shows in the record itself.

### Accounts on an organization site

A site that runs small events has **Accounts and payments → Accounts** in place of Attendees. It lists the people who signed in to the site, without your team. It has a search, and no approval, tickets, badges or download.

**When a person asks you to delete their data**, look in three places, because each one is separate:

1. **Accounts**: open the account, select **Delete account**, then **Delete this account**.
2. **Events**: open **Sign-ups** for each event the person signed up for, and delete the person there.
3. **Event email list**: select **Delete** next to the address.

## Ticketing

Open **Registration and tickets → Ticketing** to manage tickets. With Stripe, buyers answer the questions from **Registration form** at checkout after you publish tickets, and each ticket holder answers the photo and directory questions on **Complete your registration**. With other providers, attendees answer on **Complete your registration** after signing in.

The workspace follows the deployment's configured provider ([`CLIENT_ONBOARDING.md`](CLIENT_ONBOARDING.md) §3 item 5):

- **Stripe**: Native event-site selection, Stripe-hosted payment, and the organizer controls below. Merchant setup and opening live sales require the [Stripe launch and support runbook](operator/stripe-ticketing.md).
- **Eventbrite**: Provider status shows webhook registration state and recent sync activity.
- **Manual / CSV import**: Upload a spreadsheet, map its columns to attendee fields, preview the import as a dry run, then commit it. The preview and the result show the first 50 rows and every row that is not imported, with its email address and the reason. If the page asks you to check the letters in the file, the preview lists every row with its name. **Ticket reference** must be different for each ticket. If people in one order share an order number, choose the ticket or attendee number as the **Ticket reference** and the order number as the **Order reference**. A malformed quoted field shows the CSV syntax error; choose a corrected file before previewing. Import the file as the old system made it. If you open and save it in a spreadsheet first, long number codes are rounded and zeros at the start are lost, and the old QR codes then match no ticket. The import refuses a new ticket with a rounded code such as `2.09877E+24`, but it cannot see a lost zero. To edit the file in a spreadsheet, set the ticket reference column to text when you open it. The email of a claimed ticket never changes by import, because it links the ticket to the account. The preview marks such a row **Left unchanged**. To pass a ticket on, map a status column, give its row the status cancelled, and add a row with a new ticket ID. If staff approved the first person, also revoke that account on the Attendees page, because an approval by staff does not end with the ticket.
- **None**: Nothing to configure.

**Change from spreadsheet tickets to Stripe.** An Owner can do this on the Ticketing page. See [Connect Stripe to a site that began with a spreadsheet](#connect-stripe-to-a-site-that-began-with-a-spreadsheet).

**What each ticket opens.** On most sites every valid ticket opens the whole event, and this panel says so. Our team can limit a ticket type to some event days or sessions. The panel then lists each kind of ticket with the sessions its holder can save and write notes on, and what else it opens: the attendee directory, updates for attendees, the attendee feed, and reactions. A ticket that was sold for certain days has a row of its own. Free seats have a row of their own while staff approve their holders. Select a row to see the program as its holder has it. The line of each day says how many of its sessions the ticket includes. Everyone can still read the public program. A person with two tickets can use everything that either ticket opens. Speakers, your team, and people whom staff approved can use the whole event, also when their ticket has limits, so the button on the Attendees page then says **Approve whole event**. Limits therefore need **Automatic ticket approval** in Features. When it is off, staff approve every ticket holder, which opens the whole event, and the panel says so. An Owner can turn it on. A free or complimentary Stripe ticket also needs **Also approve free tickets**. If a kind of ticket opens nothing, a notice at the top of the panel names it. Contact support: a person who paid or was invited is locked out.

Ticket records are server-only in Firestore. Every list, search, import, and commerce action goes through an authenticated endpoint; even an admin browser cannot read the commerce collections directly.

### Connect Stripe to a site that began with a spreadsheet

This guide is for an Owner of a site that imports its ticket list. You can start to sell tickets and keep your list. Every ticket that you imported stays valid.

1. **Open the page.** Go to **Registration and tickets → Ticketing**. **Sell tickets with Stripe** is at the end of the page. An Editor sees the same messages without the button.
2. **Connect your account.** Select **Connect Stripe**, read the question, then select **Continue to Stripe**. Sign in with the Stripe account that the money should go to. If you say no on Stripe's page, nothing changes.
3. **Wait for the change.** The panel names the connected account and says where the change is. The site can change at once, which takes up to an hour, or with its next update. Until then, everything works as before, and you can leave the page. If the panel says that we could not finish, connect Stripe again. If the account is disconnected before the change, the panel says **Stripe is not connected** and shows **Connect Stripe again**.
4. **Look at the Stripe sales panel.** After the change it shows the name of your account. If Stripe does not allow payments on it yet, the panel says what is missing. Visitors cannot buy paid tickets until you finish that in the Stripe Dashboard.
5. **Add your ticket types.** Open **Ticket settings** and enter names, prices and your refund policy. **Event capacity** counts only the tickets that this site sells or issues. If your room has 200 places and you imported 120 tickets, enter 80. The **Stripe sales** panel shows how many tickets you imported.
6. **Choose who approves buyers.** If **Automatic ticket approval** is off under **Features**, you approve each buyer under **Attendees**. Turn it on to approve everybody who claimed a paid ticket or an imported ticket. This also approves the people who wait for you now, and approved people can see the attendee list.
7. **Open sales.** In **Ticket settings**, check **Commercial terms are approved for this event**, turn on **Publish tickets** and **Ticket sales**, then select **Save ticket settings**. The ticket button then shows on your site.

**Your register button.** After the change to Stripe, people can no longer register with an account alone, so a button that goes to the sign-in page goes away. A button that opens another site stays until step 7, and the ticket button then takes its place. You can set it in **Register button link** in your event settings, under **Registration**.

**People with two tickets.** A person with an imported ticket can also buy one. Both tickets are valid. If you cancel or refund one, the other one still lets the person in.

**To use only your list.** You do not have to sell tickets. Leave **Publish tickets** and **Ticket sales** off, and go on importing your list at the end of the same page. If you published tickets already, turn off both and save. **Pause sales** alone leaves the ticket button on your site. For people who register elsewhere, put the address in **Register button link**. You cannot undo the change to Stripe yourself. If people should register with an account on your site again, contact support.

**Two Owners at the same time.** The site keeps the account of the Owner who finishes first and tells the other one.

### Sync all tickets and create an account

**Automatic ticket links.** A valid ticket joins the account whose verified email matches the ticket's email. This works for every provider and ticket type: paid, free, complimentary, promo code, and seats bought for someone else. Case and spaces in the email do not matter. The link happens when the ticket is saved, if the account already exists, or at the person's first sign-in. A ticket whose email has no account waits until that person signs in. Payment decides only automatic approval, never the link.

**Sync all tickets.** Shown for Eventbrite and Stripe. Use it when ticket updates were missed. Event Runner reads every ticket from the provider and updates the ticket list. Claimed tickets stay claimed. Refunded and cancelled tickets stay refunded or cancelled. A sync starts from the beginning and can take several minutes. Keep the page open until it finishes.

A run can stop before it reaches every ticket: at its time limit, at its page limit, or when the provider cannot be read. The result says why and gives the totals so far. Select **Continue sync** to go on from where it stopped. Continue until the result says **Sync finished**. If the result says to start again, select **Sync all tickets**. A repeated sync does not make duplicate tickets.

**Create account.** Shown on a ticket that is valid, not claimed, and has an email address. Event Runner creates a sign-in account for the ticket's email address, or uses the account that already has it, and claims the ticket for that account. The person then signs in with a code sent to that address. A new account also gets the welcome email.

### Stripe sales and catalog

Use the **Ticket button** panel to style the button in the header and on the home page. For Stripe tickets, set the label; leave it blank to use **Get tickets**. For other providers the label comes from Event settings. Choose a **Color** from the site's theme, a **Size** (small, medium or large), **Corners** (square, rounded or the site's corners from Branding) and a **Placement** (left, center or right). Placement moves the button row on the home page and the coming-soon page; the header button stays at the right of the header. A color whose text would be hard to read in light or dark mode is listed but cannot be chosen. Every choice starts at **As now**, which keeps the button the site already draws. The preview shows the button in the site's theme while you edit. Select **Save ticket button** to apply your changes.

**Undo a ticket button save.** Saving changes the live site at once. Select **Undo** beside the result to put the earlier button back. **Undo** stays until you change something else in the panel or leave the page. It puts back only what your save changed. If someone else changed the same setting after your save, Undo changes nothing and says so.

The **Stripe sales** panel identifies **Test mode** or **Live payments**, the publication/pause state, and held/issued seats. An operator opens **Ticket settings** to set currency, capacity, prices, quantity limits, UTC sale windows, tax treatment, refund policy, and the Stripe description that names each ticket payment in the organizer's Stripe account (empty uses the event name). Currency becomes fixed after the first save. A ticket type admits a person to the whole event unless you choose days for it; an early-bird type changes its offer and sale window, not its access rights. Hidden types stay out of public purchase selection.

Keep **Ticket sales** off while configuring. Check **Commercial terms are approved for this event** only after the organizer approves the merchant, refund/support policy, tax treatment, and absorbed processing fees. Turn on **Publish tickets** and select **Save** after readiness is complete. **Reopen sales** and **Pause sales** show a confirmation and require a reason. Pausing stops new purchases while existing payments and tickets continue to reconcile. **Show public tickets before sign-in** is on when you set up an event's tickets for the first time. Ticket settings that are already saved keep their value. When it is on, visitors who are not signed in see each public, active ticket type's name, price, eligibility and availability on `/tickets`, and still sign in to buy. Hidden and inactive types are never sent to the page.

**When registration closes, public ticket sales stop.** The **Registration closes** date in Event settings ends public sales, also when the sales end dates here are later or empty. The ticket button leaves the header and the home page, and `/tickets` says that registration has closed. A buyer who already has an open checkout can finish it. An operator can still issue complimentary tickets. The **Stripe sales** panel shows **New sales closed** and names the date. To sell again, move the date or clear it.

**Show the price on the home page** is off by default. When it is on, the home page shows the name and price of one ticket beside the ticket button: the cheapest paid public ticket on sale that has no email-ending rule. When an early-bird sale ends, the next price on sale takes its place. A ticket type can also have a **Regular price**. The home page and the ticket page show it struck out beside the price. It must be higher than the price, and it never changes what a buyer pays. Enter a price that you really charge outside the offer, and leave the field empty for no struck-out price.

**Valid on** sets the event days that a ticket type admits a person to. The choice appears when the event has two or more days in Event settings. Every type starts at **The whole event**. To sell a day ticket, select **Only these days** and check one or more days. Buyers see the days on the ticket page, before payment, on the ticket and in the ticket emails. If you changed the wording of a ticket email, add `{{ticket_days}}` to your text to keep the days in it. A sold ticket keeps the days it was sold with. A change applies to new orders only. If you move an event day to another date, the tickets for that day move with it, also when the day moves past another day: the save puts the days in date order. **Event settings** says how many day tickets that changes before you save. The site sends no email about the move. After you save, select **Write to these ticket holders** to open a draft email to exactly those people. Event settings does not let you remove a day while a ticket type, a sold ticket or an unpaid order needs it. There is no seat limit for each day; the limits for the event and for the ticket type still apply. A person can hold tickets for different days. With free tickets, one email address can have one ticket for each day. A day ticket opens the whole event in the app, unless your site has limits on **What each ticket opens**.

**Ticket group** puts ticket types under a heading on the ticket page, for example by kind of attendee. A group or a name such as “Friday” does not limit the days that a person can attend. Choose the days in **Valid on** for that. Give each type in the group the same text; the field suggests the groups you already use. Types without a group come first, with no heading. When no type has a group, the page shows one plain list. Groups follow the order of the ticket types, and they never change a price or a limit.

On the ticket page a buyer chooses a quantity with minus and plus buttons. The buttons stop at the type's limit, the limit per order and the tickets left. A type with no tickets left says **Sold out**. The total and the button for the next step stay at the bottom of the screen while the list is longer than the screen.

**When the Stripe connection ends.** The site closes paid ticket sales, and the **Stripe sales** panel says so. Free tickets still work. An Owner selects **Connect Stripe again**, signs in to Stripe and approves. It must be the same Stripe account, because old orders and refunds belong to it. The panel then says that Stripe is connected and that the site checks the account. When Stripe accepts it, paid sales open again with the same tickets and dates, and each Owner gets one email. If the panel says that we could not finish, connect Stripe again. An Editor sees the same messages without the button.

**When Stripe does not allow payments yet.** A new Stripe account often needs more details before it can take money. After you connect such an account, the **Stripe sales** panel says so and names what Stripe still needs, for example a bank account for payouts. Visitors cannot buy paid tickets until then. Free tickets still work. Finish the open items in the Stripe Dashboard. The site checks every two minutes. When Stripe allows payments, the site sells paid tickets if **Publish tickets** and **Ticket sales** are on. Each Owner gets one email when the site finds that details are missing, and one when Stripe allows payments. The panel also shows the name of the connected account.

### Orders, admission, and support

**Orders** searches purchaser email or order reference and filters by **Payment state** and **Refund state**. Open the order reference for **Order details**. **Admission tickets** searches attendee name, email or ticket code and filters by ticket type, admission, claim, and check-in state. A search reads every order or ticket, so an empty answer means that nobody matches. **Load more orders** and **Load more tickets** continue the current submitted search. You can type a full name in any order and without accents: `nunez ana` finds Ana Núñez.

If you imported tickets before the site began to sell its own, they stay valid. You can import more under **Import tickets from a CSV** at the end of the page. An import never changes a ticket that the site sold. They are in **Admission tickets** with **Imported** in place of an order, attendees see them in `/tickets/mine`, and staff check them in with the same code field. Open **View ticket** to change one:

- **Correct attendee** changes the names and the email, with a reason. A claimed or checked-in ticket keeps its email.
- **Cancel ticket** takes admission away, for a ticket that was sold on or refunded somewhere else. Give a reason and confirm. You cannot undo it. An operator must cancel a checked-in ticket. The site refunds no money and sends no email about it, so tell the ticket holder yourself.

**Audit trail** on the ticket shows who made each change, when and why.

In an order, staff can **Refresh order**, **Resend ticket confirmation**, or **Correct attendee**. Claimed or checked-in tickets permit name corrections but keep their email locked. There is no in-app ticket transfer. An order whose names the site deleted a year after the event shows the date in place of the purchaser. It keeps its amounts and the link to Stripe, and has no tickets to change or email. The purchaser can see the payment details. A valid seat joins the attendee's account when their verified email matches the seat. The confirmation link fills in the order reference so the attendee can open their tickets. Attendees can use **Print tickets** in `/tickets/mine` to show a code staff can look up.

Select the exact tickets before **Review ticket cancellation**. The confirmation names the order, original amount, selected attendees/codes, and admission consequences; add a reason before confirming. Cancellation removes admission without refunding money or returning sold seats to capacity. An operator must cancel a ticket that has already been checked in.

Money refunds happen through **Open this payment in Stripe Dashboard**, using the organizer's authorized Stripe account. **Refund history** records provider results. A succeeded full refund invalidates all tickets. For a succeeded partial refund, an operator chooses **Refund to allocate**, then selects affected tickets or explicitly chooses **Keep every ticket valid** for a price adjustment. **Review refund allocation** confirms that decision without creating a money refund. A dispute appears under **Payment disputes** for merchant review; it does not automatically cancel admission. Reasons and actions appear in **Audit trail**.

**An email about an order that failed.** The site emails the ticket holder when a ticket is cancelled or refunded, and the buyer when a bank payment is processing or refused. If that email does not go out, the order says so at the top. In **Audit trail**, press **Send again** next to the email. It goes to the address on the ticket, or to the buyer for a bank payment. If the address on a ticket is wrong and nobody has claimed the ticket, use **Correct attendee** first. If the first email may have arrived, the page asks before it sends a second one.

For a discount, staff or an operator opens **Promo codes** and selects **New promo code**. A code takes a percent or an amount off each eligible ticket. Choose the ticket types it applies to, or none for every paid type; free tickets are never discounted. Under **Add-ons it applies to**, choose paid add-ons that get the same discount; a listed add-on is discounted on every unit in an order that has a discounted ticket. **Use limit** counts discounted tickets. **Limit per order** applies to discounted tickets and to each listed add-on separately, and an order over it is refused. The promo code list shows each code as Active, Scheduled (before its start), Ended (after its end) or Inactive; checkout accepts only an Active code. Start and end times use the event's time zone. Attendees enter the code on the **Review** step and see the lower total before they pay. A code held by an unpaid checkout comes back when that checkout expires. A used code cannot be deleted, because its orders name it: clear **Code is active** instead. The order view, the orders export and the event package show each order's code and discount. **View redemptions for** a code lists each completed order that used it: the buyer's email and organization and the redeemed tickets by type. **Open order** shows that order's detail. The buyer's organization is the checkout answer for the tickets in the buyer's own email when all of them give the same answer, or else the organization on their account. **Download redemptions CSV** saves the whole report with the same columns.

For complimentary seats, an operator opens **Issue complimentary admission**, enters each attendee and a reason, and uses **Review complimentary tickets** before the final issue confirmation. Comps consume real event/type capacity.

To issue many comps, choose **Upload attendees from CSV** and download the template. Each row issues one ticket. The `ticketType` column takes the name or ID of an active ticket type. When a value matches more than one ticket type, write the ID as `id:` followed by the ID, such as `id:speaker`. A blank cell uses the **Comp ticket type** chosen in the form. Correct every row error, then review the list. Rows go to the server in batches of 50. When the run ends, **Download complimentary ticket results** saves each row with its result: Issued, Already issued, Not issued (with the reason, such as a sold-out ticket type), Outcome unknown (the connection or the server failed before the row's result was confirmed) or Not sent. A row is Already issued when its email already holds a complimentary ticket of that type, however it was issued. A row whose complimentary ticket of that type was cancelled or refunded is Not issued; issue a replacement by hand if it is still needed. Uploading the same file again issues only the rows that have no ticket yet, so it is the way to finish an interrupted run, learn unknown outcomes or retry rows after a fix.

Volunteers check in people on their own page, **Door check-in**, at `/admin/door`. It works on a phone. An operator gives each volunteer **Door** access on the **Access** page before the event, with an end time. The volunteer gets an email with the address, signs in, and sees only this page. They can find people, check them in and undo their own latest check-in. They cannot open orders, full email addresses, exports or any other admin page. Staff and operators can use the page too.

Scan a ticket or type its code in **Name or ticket code**, then select **Check in or find**. If a person has no ticket with them, type their name, in any order and without accents. The list shows the ticket type and the first letters of the email address, so you can tell two people with one name apart. If these are the same too, the list also shows the ticket codes. Compare the code with the person's ticket, or ask for their email address and type it in the same field. Select **Check in** next to the right person.

A ticket is checked in once for each event day, so an attendee can come back the next day with the same ticket. A second scan on the same day reports already checked in. A one-day event admits a ticket once, also after midnight, and a check-in before the event counts for its first day. An evening that runs past midnight counts as the day it started: a new event day begins for check-in at 4:00 AM on the event's clock, or at its start time if that is earlier. When two event days share a date, such as a main day and an evening event, the second one begins for check-in when the first one ends. The ticket list, the order and the admissions export show every arrival. If a volunteer checks in the wrong person, they select **Undo check-in**, then **Undo recorded check-in**. A volunteer can undo only a check-in of their own, and only while it is the ticket's latest one. An operator can undo any check-in, with a reason for one that someone else made. An undo removes the latest arrival and keeps earlier days. The ticket's history keeps the check-in and the undo, with the person and the time.

A ticket can be valid for certain event days only. When the event has more than one day, the page says which event day today counts as. If staff scan a ticket for another day, the page says **Wrong day** and checks nobody in. Staff then have three choices:

- Check in the other ticket, if the same person has one that is valid today. The page offers it.
- Write a reason and select **Admit with this reason**. A volunteer with Door access cannot do this and asks a member of staff. The reason, the staff member's email address and the time stay on the order, under **Audit trail**, and the ticket list marks the arrival with **wrong day**. The admissions export lists the reason too. Attendees do not see it.
- Select **Do not admit**.

If a ticket does not admit anyone, the page says why: the ticket was canceled or refunded, the order is not paid, the ticket still waits for a payment or details, or the person's registration was withdrawn.

Select **Scan with the camera** to read the QR codes on tickets. The camera stays open for the next person, and reads the same code again only after it was out of the picture for a few seconds. It closes when the phone locks or another app opens. The picture stays on the phone and is never saved. If the camera is blocked, the page says so, and the field is ready for a code or a name; allow the camera for the site in the browser's settings to use it.

If a phone has no network, or no answer comes, the page keeps the check-in on the phone and says **Saved on this phone, waiting for network**, with the number that wait. The ticket is not checked yet, so the page cannot tell a canceled ticket from a good one. The phone sends each check-in by itself when the network is back, with the time of the scan, and the server counts it once. When the same ticket comes again, the page says when this phone saved it. At an event of several days, the server decides the event day of each scan and counts a ticket once for each day. Keep the page open and stay signed in until the number is gone: without a network the page cannot open again. Finding a person by name needs the network.

If the server refuses a saved check-in, the page shows the person or the code and the reason until someone selects **Clear**. This happens when a ticket was canceled, or when two phones let in the same ticket while both were offline: the second phone says that the ticket was already checked in. A ticket never gets two arrivals for one event day.

If a payment response is lost, the purchaser uses **Resume existing checkout** or **Recover existing checkout**. A declined attempt can continue through its existing open Stripe session. Returning from Stripe, closing its window, or seeing a local countdown does not fulfill or cancel an order. Use the [support matrix](operator/stripe-ticketing.md#6-support-the-payment-and-the-attendee-separately) before suggesting another payment, refund, resend, or admission change.

## Invoices

**Invoices** under Registration and tickets is where staff bill sponsors and partners. Write a draft, issue it, download or email its PDF, and record the payment. When the site takes payments through Stripe, the sponsor can also pay online through a link.

Invoices are private. The database refuses every browser read and write, for operators and staff alike, and every change goes through the server. Each change writes a row to the audit log.

### Write a draft

1. Open **Invoices**, then **New invoice**.
2. Under **Organization**, choose the organization to bill. The page fills **Name to bill** with its name. If the organization's tier matches the name of a sponsor package on the site, the first line becomes that package, with the first number in the package's price as the unit price. Lines you already wrote are kept.
3. Check the contact name, billing email, billing address and reference. Only **Name to bill** is required.
4. Write the lines. Each line has a description, a whole-number quantity and a unit price. Type prices as digits, such as `1250.00`; commas between thousands are fine. An invoice holds up to 50 lines. A line you leave blank is left out when you save.
5. Add discounts and tax with **Add a discount** and **Add a tax**. Type each amount by hand. A discount subtracts and a tax adds. There are no rates. An invoice holds up to 10 of these rows.
6. Set a due date if you want one. It is a date on the event's clock.
7. Select **Save draft**.

The totals under the form change as you type. They are a preview: The server computes the same figures again when you save, and the saved figures are the ones that count. A total below zero is refused. Reduce a discount.

A draft has no number. The number (`INV-0001`, `INV-0002`, and so on, with no gaps) is given when the invoice is issued, so deleting a draft never leaves a gap. Each invoice uses one currency: The ticket catalog's currency, then the currency in the invoice settings, then US dollars. A draft keeps the currency it was created with.

If someone else saved the same draft after you opened it, your save is refused. Select **Reload the saved invoice**, then make your change again.

To remove a draft, open it and select **Delete this draft**. Only a draft can be deleted.

### Issue an invoice

Issuing gives a draft its number and makes it a real invoice. It cannot be undone.

1. Save the draft. Issue uses the saved draft, not the form. If the form has changes, the page asks you to save first.
2. Select **Issue invoice**. The page names the next number, such as `INV-0004`.
3. Select **Issue this invoice**.

The invoice takes the next number, today's date on the event's clock as its issue date, and a copy of the issuer name, address, email, tax ID and payment instructions from the invoice settings. The server computes the totals again and keeps them. After that the invoice cannot change: later edits to the settings or to the organization do not reach it, and its PDF always shows the same details.

Issue is refused, and the page names the reason, when the draft has no line, when its due date is before the issue date, or when the invoice settings have no issuer name. An operator fills in the settings.

Numbers have no gaps. Two people who issue at the same moment get two numbers in a row. A number is used only when an issue succeeds, so a refused issue uses none.

### Download the PDF

Open an issued, paid or void invoice and select **Download PDF**. The browser saves it as the invoice number, such as `INV-0004.pdf`. The PDF shows both parties, the dates, every line, the discounts and tax, the total, how to pay, and the notes. A paid invoice says when and how it was paid. A void invoice says **VOID** and the reason, and has no payment instructions. A draft has no PDF.

The PDF uses a standard font. A character it cannot draw, such as a letter in a non-Latin script, is dropped or replaced with the nearest plain letter.

### Email the invoice

Staff can email an issued or paid invoice. The PDF goes as an attachment to the billing email on the invoice. You cannot send it to another address, but you can add one copy.

1. Open the invoice and select **Email invoice**.
2. Optional: In **Copy to**, type one more address, such as your finance team. It cannot be the billing email.
3. Optional: In **Note**, write a short message. It appears in the email under the line that names the invoice. It can hold up to 1,000 characters.
4. Select **Preview email**. The page shows the address, the copy, where replies go, the subject, the file name and the text of the email.
5. Read the preview, then select **Send to** and the billing email.

Replies go to the issuer email in the invoice settings, when it has one. If you change the copy address or the note, preview the email again. If the invoice changes after the preview, for example someone marks it paid, the send is refused. Preview it again.

The record shows each email under **Emails sent**: when, to which addresses, and whether it was sent. Each email is also in the **Email log** and the audit log. The audit log does not hold the addresses or the note.

If an address got this invoice less than 15 minutes ago, the preview says so. To send it again, tick **Send it again anyway**. This stops a double send by mistake. A send that failed does not count. One invoice can be emailed at most five times in an hour.

The email is refused, and the page says why, when:

- The invoice is a draft or void.
- The invoice has no billing email. Download the PDF and send it yourself, or void the invoice and duplicate it with a billing email.
- The site is a read-only demo.
- The site's email provider cannot send attachments. Download the PDF and attach it to your own email.

While an email of the invoice is being sent, **Mark paid**, **Void** and **Reopen** are refused. Try again when the email is sent. A send that stopped part way stops blocking them after five minutes.

If the page says the email may have been sent, the email provider did not confirm it. Check the **Email log** before you send it again.

Invoice email is transactional mail. It never goes on the announcement stream and has no unsubscribe link.

### Pay online through a Stripe link

Staff can make a payment link for an issued invoice. This needs Stripe: the site's ticketing provider is Stripe, and the operator has set up the Stripe account, mode and key ([Stripe ticketing runbook](operator/stripe-ticketing.md)). Without Stripe, **Pay online** on the invoice record says so, and the rest of the invoice works as before.

1. Open the issued invoice. Find **Pay online** on the record.
2. Select **Create payment link**.

The link opens a Stripe payment page for the invoice total, in the invoice currency. The page names the invoice number. It takes cards and Link, and bank accounts in the United States when ACH Direct Debit is on in your Stripe account. The server takes the amount, the currency and the name from the issued invoice, never from the browser. The record shows the link and when it stops working. It works for 23 hours, because Stripe ends a payment page after at most a day. After that, select **Create payment link** again for a new one. While a link works, the button is not shown, so the invoice has one working link at a time.

While a link works, the PDF prints it under **Pay online**, and **Email invoice** puts it in the email. The bank details under **How to pay** still print.

When the sponsor pays, Stripe tells the site. The invoice becomes **Paid** on its own, with the method **Card (Stripe)** or **Bank transfer (Stripe)**, the Stripe payment ID and the date Stripe took the payment, on the event's clock. The audit log records it. Nobody needs to select **Mark paid**.

**A bank payment takes up to four business days.** Until then, the invoice stays **Issued**, and **Pay online** says that a bank payment is on its way. No new link can be made. Do not select **Mark paid** for this payment, and do not email the invoice again: the email still asks for payment. If the bank refuses it, the record says so, and you can make a new link. The site does not email anyone about a refused payment, so look at the invoice after four business days.

In Stripe test mode, the record says so, and no real money moves.

If Stripe does not answer when you make a link, the page says so. Select **Create payment link** again: the site sends the same request, so Stripe does not make a second page. If Stripe refuses the request, the page says so. Ask an operator to check the Stripe account.

**Void and Mark paid close the link.** When an operator voids the invoice, or someone records a payment with **Mark paid**, the link closes on the record, and the site asks Stripe to end the payment page. If Stripe cannot be reached, the record says Stripe was not told, and the page may still work until it ends. The record lists every earlier link and how it ended.

**A payment that does not fit is never applied.** Stripe can take a payment the invoice did not expect: after a void, also when a bank payment was already on its way, after the invoice was paid another way, through a closed link, for another amount or currency, or through a payment page the invoice has no record of. The invoice does not change. The payment is recorded on the invoice under **A payment needs review**, the invoice list shows **Needs review**, the Overview's line under the title counts it, and the audit log records it. Check the payment in the Stripe Dashboard, then refund it there or record it another way. Then an operator selects **Mark reviewed**, writes a **Review note** and selects **Save review**. Staff see the review but cannot close it. While a review is open, no new payment link can be made. A payment through a page the invoice has no record of also closes every open link on the invoice.

Refunds and disputes stay in the Stripe Dashboard. A bank can also take back a payment that Stripe confirmed; Stripe shows it as a dispute. None of these change the invoice. If the money goes back, an operator reopens the invoice.

### Mark an invoice paid

1. Open the issued invoice and select **Mark paid**.
2. Set **Date paid**. It starts at today on the event's clock and cannot be after today.
3. Choose the **Method**: bank transfer, check, card, cash, or other.
4. Add a **Payment note** if you want one, such as a check number.
5. Select **Record payment**.

The status becomes **Paid**, and the record shows the payment. An open payment link closes (see **Pay online through a Stripe link**).

### Reopen a paid invoice

Operators only. Reopen a paid invoice when the payment did not hold, for example a check that bounced, or when it was marked paid by mistake.

1. Open the paid invoice and select **Reopen this invoice**.
2. Enter the **Reason for reopening**. It is required.
3. Select **Reopen** and the number, such as **Reopen INV-0004**.

The status goes back to **Issued**, with the same number, so the invoice can be paid again. The payment is not deleted: it moves to **Earlier payments** on the record, with your reason. A void invoice cannot be reopened. Reopening a payment made through Stripe does not send money back; refund it in the Stripe Dashboard if needed. Staff can make a new card payment link after a reopen.

### Void an invoice

Operators only. Void an issued or paid invoice when it is wrong or no longer due.

1. Open the invoice and select **Void this invoice**.
2. Enter the **Reason**. It is required.
3. Select **Void** and the number, such as **Void INV-0004**.

The status becomes **Void**. The invoice stays in the list, and its number stays used: it is never given to another invoice. A paid invoice keeps its payment record. An open payment link closes. A void cannot be undone. Staff see who can void and reopen instead of the controls.

### Correct an issued invoice

An issued invoice cannot change. To correct one, an operator voids it, then you select **Duplicate as a new draft**. The copy is a new draft with the same bill-to details, lines, discounts, tax, reference and notes, in the same currency. It has no number and no due date. It links back to the invoice it came from. Check it, save it, and issue it; it takes the next number. You can duplicate any invoice, for example to bill the same sponsor again next year.

### Find an invoice

The list shows the newest invoices first, with the status as a word: **Draft**, **Issued**, **Paid** or **Void**. **Needs review** next to the status marks a Stripe payment an operator must check. Select a status tab (**All**, **Draft**, **Issued**, **Paid** or **Void**) to show one status, or **Needs review** for the invoices with a Stripe payment to check, and use **Search** to find an invoice by its number, the name or email it is billed to, or its reference. **Show more invoices** continues the same search. One search reads 250 invoices at a time. When those hold no match and older invoices remain, the page says so; select **Show older invoices** to search on.

### Invoice settings

On the Invoices page, open **More actions** (⋯) and select **Invoice settings**. The settings hold what every issued invoice copies: The issuer name, address and email, the tax ID, the payment instructions, the number prefix and the fallback currency. Staff can read them. Only an operator can change them, because they hold the bank details. The settings are not part of the public event settings.

The number prefix is 1 to 10 capital letters, digits or hyphens, and starts with a letter. The page shows the next number.

## Import records

Add speakers, sessions, organizations (sponsors and partners) and registrations from a CSV file, for example an export from a spreadsheet or another event system. Open **Import records** under Operations. Staff and operators can use it.

**The import saves drafts only**, except registrations, which make tickets (below). It publishes nothing and sends no email or invitation:

- A new speaker has the status **Not invited** (draft). It is not in the public speaker directory. Approve or invite the speaker on the **Speakers** page.
- A new session or organization is a draft. Visitors see it after you publish it. **Unpublished changes** publishes all of them at once.
- A changed session or organization gets a new draft. The published version does not change until you publish.
- A speaker has no draft. A change to a speaker who is not yet approved is saved on the speaker. A change to an approved speaker is not shown on the site: it waits on the **Speakers** page as **Live, changes to review**, the same as a change the speaker makes. Select **Review changes** there to read it, then apply or discard it. The import does not change an approved speaker's slug. Change it in the speaker editor.
- The import does not change a speaker's status or a record's **Show** option.

**Steps.**

1. Select the **Record type**: Speakers, Sessions, Organizations or Registrations. Import speakers before sessions, so that the sessions can name their speakers.
2. Choose the CSV file. In Excel or Google Sheets, save or download the sheet as CSV. If names have accents, choose **CSV UTF-8** in Excel. The first row names the columns; a title above the column names is skipped. A file can have up to 500 rows and 5 MB. A cell can have up to 5000 characters. Split a larger file.
3. Under **Columns**, point each field at a column of the file. A column with the template's header, the field's name or a common word for it (such as **Speaker name**, **Org** or **Room**) is selected for you. **More columns** holds the fields that most files do not have. A field set to **Not in this file** is never read or changed. Only the columns you map leave your browser.
4. Select **Preview import**. The preview lists each row with its result: **New**, **Update**, **Matches existing**, **No change** or **Error**, and the reason for each error. Nothing is saved yet.
5. Select **Import N speakers as drafts** (the words name the type and count). Rows with an error are skipped. The import checks each record again as it saves it, so a field someone edited after your preview keeps their edit. If the file has references, a record deleted after your preview is not made again. The result lists what happened to each row, and the import writes one row to the audit log.

If the file or the mapping changes after the preview, the import is refused. Preview again.

**CSV quotes.** Enclose a cell with a comma, quote or line break in double quotes. Double each quote inside that cell: `"John ""JJ"" Smith"`. The import refuses an unclosed quote, a quote in an unquoted cell, or text after a closing quote, and shows the CSV syntax error. These rules also apply to ticket and proposal CSV imports. A file-read failure has a separate message.

**Accents.** The best format is CSV UTF-8. If a file is not UTF-8, the page uses the Windows format for it and asks you to check the names with accents. If they are wrong, save the file as CSV UTF-8 and choose it again. If some letters in a file are damaged, they show as � and the page tells you to look for them. A file in another format that cannot be read is refused. This also applies to ticket, complimentary ticket and proposal CSV files.

**How sessions can be written.**

- Event day: its date, its label, or a written day that fits one event day, such as `Thursday`, `May 13` or `5/13/2027`.
- Times: `9:30 AM` or `09:30`. If the file has one time column, map it to **Start time**: `9:00 AM - 9:45 AM` gives both times. A time without AM or PM that fits the event day only in the afternoon is read as PM, and the preview says so.
- Room: the name of a room in event settings. Any other room is saved as the location text, with a note, unless the row also has a location text of its own: then the preview asks you to correct one of them.
- Speakers: their names, separated by a semicolon, a comma or `and`. References and page links work too. If two speakers have the same name, write the page link.
- Description: it can be empty, for example for lunch.

**How a row finds its record.** A file from an event system can have an ID for each row, for example a registration number. Map it to **Reference** under **More columns**. A file without one needs no change: a speaker or an organization is found by its name, and a session by its title and day. The import uses this to find the record it made the last time:

- Import the same file again, and nothing changes.
- Change a value in the file and import it again, and that field changes in the draft. Other fields do not change.
- If you edited a field in the admin panel and the file also changes that field, the import keeps your edit. The row shows a note that names the field.
- A field you map for the first time fills only an empty field. A value already in the record is kept, with a note.
- If you deleted a record that an import made, the import does not make it again. To make it again, give the row a new reference. In a file without references, the row makes the record again, and the preview says so.
- In a file without references, a corrected name or title is a new record. Correct the name in the admin panel instead. A name on two rows is an error on the second row. A row with a speaker's name and a different email address is an error too, and changes nothing: if it is the same person, change the email on their page first. If not, add this person on the Speakers page. A session title can repeat on another day, at another time or in another room. A session that moves to another day in the file is a new session, with a note. Move the old one in the admin panel instead. The same is true if two sessions have the same title on one day and you change the time of one.
- After the import keeps your edit, the file's value counts as imported. If you later undo your edit, importing the same file does not bring the file's value back. Type it in the editor, or change it in the file. The same is true if you discard a speaker change that an import queued.

**Records you made before the import.** A row that no import has seen before is matched to a record that already exists, so the import does not make a second copy. The row shows **Matches existing** and names the record. The import links the row's reference, or its name or title in a file without references, to that record. It fills the record's empty fields and keeps every value the record has, with a note for each field where the file differs.

- A speaker matches by slug: the `slug` cell, or the slug the name makes. If the row has an email address and the speaker has a different one, they are different people, and the row is an error. Give one of them another slug.
- A session matches by `session_id`. With no `session_id` cell, it matches the session whose ID the title makes, if that session has the same title and is on the same day. A session with the same title on another day is a different session: the row makes a new one, with a note.
- An organization matches by its address (`slug`, or the address the name makes).
- A record that an import already linked to another reference is not matched. The row is an error. Map the same reference column as before.

**Registrations.** With the manual ticketing provider, the **Registrations** type makes one ticket per row, for attendees who registered somewhere else. With any other provider every row is refused, because that provider owns its tickets.

- Map **Ticket reference** (it becomes the ticket's ID) and **Email address**. Import the file as the old system made it: a spreadsheet can round a long number code or remove its first zeros. First name, last name and ticket type are optional.
- Each question on the registration form has an **Answer:** field. Write yes or no for a yes-or-no question, the choice's words for a choice, and separate several choices with `;`. For diet, write `Other: ` before a need that is not listed. The attendee directory question is not offered: each attendee chooses their own listing on their profile. A required question the file leaves blank is not an error: the attendee answers it later on **Complete your registration**.
- A new row makes a valid ticket. Its answers wait with the ticket and belong to nobody until the ticket joins the account with the same verified email. They then move to the attendee's account. If the attendee already answered, their own answers are kept.
- Import the file again to change names, ticket types or answers. An answer the attendee changed is kept, with a note. The email of a claimed ticket never changes by import, because it links the ticket to the account. To pass the ticket on, cancel it with a ticket import on the Ticketing page, and give the other person a row with a new ticket ID. If staff approved the first person, also revoke that account. A new email on an unclaimed ticket is a new person: the answers held for the old address are removed, and only the row's own answers are kept.

**Checks.** Each row goes through the same checks as the editor: a speaker's names, email and slug; a session's title, day and times; an organization's name, website and order. A row that fails shows the editor's own message.

**Download a template** with **Download speaker template** (or the session or organization template). Each template has the header row below and one example row. You can use other column names and map them by hand.

| Record type | Template header row |
|---|---|
| Speakers | `external_id,first_name,last_name,slug,email,organization,job_title,bio` |
| Sessions | `external_id,title,description,day,start_time,end_time,track,place,location,recording_url,materials_not_needed,speakers,session_id` |
| Organizations | `external_id,name,slug,tier,website,description,order` |

**Speaker columns.** `first_name` and `last_name` are required. If the file has one name column, map it to **Full name** instead. It can say "Ada Lovelace", "Lovelace, Ada" or "Dr. Ada Lovelace". `slug` is the speaker's page address. Leave it empty and the import makes it from the name. A name change does not change the slug; change the `slug` cell to change it. A new slug that another speaker uses is an error. The import does not change the email address of a speaker who has an open invitation. Change it in the speaker editor.

**Session columns.** `title` is required, and a session also needs a day, a start time and an end time before it can be saved. **How sessions can be written** above names the other forms:

- `day`: the day's ID, its date (`2026-11-12`), its label, or a written day.
- `start_time`, `end_time`: 24-hour (`13:30`) or 12-hour (`1:30 PM`).
- `track`: the track letter or the track name.
- `place`: the place ID or the place name. Another name is saved as the location text.
- `materials_not_needed`: `yes` when the session needs no slides or other materials. `no` or an empty cell means the session needs them. `y`, `n`, `true`, `false`, `1` and `0` also work. Any other value is an error.
- `speakers`: speaker names, references from a speaker import, or speaker slugs, separated by `;`. A speaker that does not exist, or that was removed, is an error.
- `session_id`: the session's address on the site, for new sessions only. Leave it empty and the import makes it from the title. A `session_id` that an existing session uses matches that session.

The import does not set a parent session. Set it in the session editor.

**Organization columns.** `name` is required. `slug` is the page address, for new organizations only. Leave it empty and the import makes it from the name. An address that another organization uses matches that organization (see **Records you made before the import**). `website` must start with `http://` or `https://`. `order` is a number. The import does not set a logo. Choose it in the organization editor.

**Remove an imported record** the same way as any other record: **Delete** in its editor or list. The import keeps no copy of the file. For each reference, name or title it keeps only the record it links to and a fingerprint (a digest) of each value it imported, not the values, so a deleted speaker's email address or bio does not stay behind.

## Announcements

The page has two parts: site banners and announcement email.

### Site banners

Create, edit, and remove the messages shown at the bottom of the window on every public page. Choose **Notice** or **Urgent**, then set the start and end time. You can add one absolute `http` or `https` link and its visible label. A save is live immediately. The site shows the announcement only during that window, and a visitor who dismisses it does not see that same record again in that browser.

**The same banner twice.** The site does not add a new banner when one that has not ended shows the same text and link for part of the same time. The page says so, and nothing changes. This happens when you type a banner again after a reload, or when a coworker posted it first. Edit the banner in the list to change its times. You can plan the same text again for a time after the first one ends.

**Undo.** After a save, select **Undo** under the form. A new banner leaves the site, and an edited banner goes back to its earlier text, times and link. If someone else changed the banner after your save, Undo changes nothing and says so. **Undo** stays until you save, edit or remove another banner, or leave the page.

### Announcement email

Staff and operators can email one announcement to an audience. A banner and an email are separate: Sending an email does not change the site, and saving a banner sends no email.

1. Under **Write your email**, choose the **Audience**:
   - **Registered attendees**: Approved attendees and every valid ticket holder, with or without an account.
   - **Approved attendees**: Accounts with approved attendee access.
   - **Speakers**: Published speakers and speakers linked to an account.
   - **Event email list**: People who asked for event emails and confirmed their address. Only on a site with **Event emails** on.
   - **Day tickets**, with the name of a day: Everybody with a valid ticket for that event day. Tickets for the whole event are not included. Each day appears here after its first day ticket is sold.

   A revoked account is never in an audience. Each address gets one copy, even when several accounts, tickets or speaker records share it. A claimed ticket and a linked speaker record go to the account's address.
2. Write the **Subject** and the **Email message** in plain text. A blank line starts a new paragraph. You can add one button with **Button link (optional)** and **Button label (optional)**. The site puts the message inside the event's email header and footer.

   On a bilingual site, **Spanish version (optional)** has a **Spanish subject** and a **Spanish message**, and a **Spanish button label** when the email has a button. Fill in all of them or none. People who use the site in Spanish get the Spanish version, and everyone else gets the English one. Leave them empty to send the English email to everyone. The Spanish button opens the same web address as the English one.
3. Select **Preview email**. With a Spanish version, the preview shows both versions and how many recipients get the Spanish one. The preview states the recipient count, how many addresses are left out because they unsubscribed, the sender, and where the unsubscribe link goes. It shows the email with links and remote images turned off, and the plain text version. A preview sends nothing.
4. Choose yourself or a coworker in **Send the test to**, then select **Send test** to send one copy there. The list has the people who can sign in to the admin of your site, after each has signed in once. The copy starts with a line that says who sent it, and the subject starts with "Test:". With a Spanish version you get a second copy in Spanish, and its subject starts with "Prueba:". Its unsubscribe link changes nothing.
5. Select **Send to N recipients**. A confirmation repeats the count. Select **Send to N recipients** in the confirmation to send, or **Go back**. A sent email cannot be recalled.

Any edit after the preview removes the preview, so you confirm only what you saw. If someone registers or unsubscribes between the preview and the confirmation, the server refuses the send and asks you to preview again.

**A message that was already sent.** If people on the list already got the same message in the past 90 days, the preview says how many, when it was last sent and by whom. This happens when you open the page again after a send, or when a coworker sent the message first. The button then reads **Send again to N recipients**, and the confirmation says again how many people already got it, when, and that they get a second copy. The site compares the English subject, the message and the button. A changed message counts as a new one.

**Large audiences.** One send can reach at most 5,000 addresses. The site sends 200 addresses at a time and the page keeps going until the send is done, with a progress line. If you close the page part way, the send shows **Sending** in the history. Select **Continue sending** there. Nobody gets a second copy: Every recipient has a send-once key.

**Saved messages.** Save a message you send often, and load it into a new email later. Saved messages are separate from site banners and from the speaker mail wording.

- **Save.** Write the subject, the message, and the optional button. Enter a **Name for this message**, at most 80 characters, then select **Save new message**. The name is a label for you. Two saved messages can have the same name; the list shows when each one changed. A saved message keeps the subject, the message, the button and any Spanish version only. It keeps no audience and no address.
- **Load.** Select **Load** on a saved message. The subject, the message, and the button go into the form as a new, unsent draft. The audience stays as you set it. Any preview goes away, so you preview again before you send. If your draft has changes you did not save, the page asks first: **Replace draft** or **Keep my draft**.
- **Update.** After a load, **Update "name"** saves the form over that saved message. Until you select it, your changes do not change the saved message.
- **Rename** changes the name only. **Remove** deletes the saved message after you confirm. A draft you loaded from it, and every past send, keep their own copy.

Saved messages stay until you remove them. The site keeps at most 100. Saving, loading, renaming, and removing send no email and do not change the site. A historical demo cannot save, rename, or remove. Each save, rename, and remove writes an `admin_logs` row with your address. The row does not hold the name or the message.

**Email send history** lists the sends, newest first, 20 at a time. Select **Show older sends** for the next 20. Each row shows the subject, the audience, the time on the event's clock, who sent it, and the counts. The list shows no recipient address and no message. The history keeps each send for 90 days, as the email log does. After 90 days the send leaves the history, and the site removes its recipient list and its message. The unsubscribe links in that email still work.

**Show details** opens one send: the message as the send started it, with a test unsubscribe link in place of each recipient's own link, and the failed addresses with the provider's reasons. It is not a copy of what each person got. Each recipient's copy is in the email log: select **Open the recipient messages in the email log**. A send from before this link existed has none; its messages are in the email log under the source **Announcement**. Each time you open details, or select **Use this message** or **Retry**, the site writes an `admin_logs` row with your address and the send. The row does not hold the subject, the message, or any recipient. The details keep the first 50 failed addresses; when there are more, they say so, and the email log has every one. "Unknown result" means the provider did not confirm whether it accepted the message; the site does not resend it. **Use this message** loads a past send into the form as a new draft. If the email log could not record some messages of a send, the row says so. The counts still come from the email provider, and nobody gets a second copy. A send from scheduled attendee reminders says **Scheduled attendee reminder** in place of a sender. Only the schedule continues it, so it has no **Continue sending**. **Stopped** means the schedule will send no more of it (see [Scheduled reminders](#scheduled-reminders)).

**Retry failed addresses.** When the email provider is down or busy during a send, the addresses it could not take are kept. The history then offers **Retry N failed addresses**. It loads the message and limits the next preview and send to those addresses. Preview and confirm as usual. Each send can be retried once, so nobody gets two copies from two retries; if the retry also fails, retry from the retry's row. An address the provider refused for good (for example, an inactive address) and an unknown result are not retried. If a send stopped part way, **Continue sending** counts an address that failed before the stop as failed again, and offers it for a retry as usual. If it reports recipients "already handled by an earlier call", some of them may not have got the email: the site cannot tell, and it does not resend them. Each recipient's copy is also in the [Email log](#email-log) under the source **Announcement**, and each test under **Announcement test**.

**Unsubscribe.** Every announcement carries a one-click unsubscribe link, so a mail program can show its own unsubscribe button. There are two unsubscribe modes, and the broadcast stream's unsubscribe handling picks one:

- **Postmark** handling (Postmark-managed), the default: Postmark adds the link and the `List-Unsubscribe` headers, and keeps the opt-out on its own list for the stream. The site copies each opt-out from the delivery webhook.
- **Custom** handling, for clients on another email provider (and the console provider in development): the site adds a signed link and the `List-Unsubscribe` headers, and records the opt-out itself.

With both types of handling, the site leaves that address out of every later announcement and out of the rest of a send in progress. Sign-in codes, receipts, and speaker mail still reach the person. To send announcements to that person again, only when they ask, enter the address under **Restore an unsubscribed address**, select **Restore address**, then **Restore this address**. The site also removes the block that Postmark keeps for the address. If Postmark keeps the block, as it does after a spam report, or gives no clear answer, nothing changes and the page says so.

**When the composer cannot send.** A notice names the reason. The usual ones: The deployment uses the webhook relay, which has no batch send or unsubscribe support yet; the Postmark broadcast stream is not set up (see `docs/POSTMARK_PROVISIONING.md`, section 2a); or this is the historical demo, which is read-only. You can still preview.

**Announcement email on hold.** The email service can stop all email from your site when 10% of it bounces or 0.1% is reported as spam. To prevent that, the site stops its own announcements first. It counts the last 30 days, and it needs at least 10 bounced emails or 3 spam reports, so one wrong address does not stop a small event. The notice shows the numbers. Sign-in codes, tickets, receipts and invoices still go out. Scheduled attendee reminders stop too, and you can still approve them. A reminder that is due goes out if the hold ends before the next reminder day and before the event starts. If not, it is skipped, so send an announcement in its place. A send in progress stops at the next group of 200, and nobody gets a second copy when it goes on. Support hears of a hold on its own. Contact support to end it.

From the day before the event through the last event day, an Owner can send without that wait. The preview then has **Send anyway to N recipients**, and a send that stopped part way has **Send the rest anyway** in the history. Both ask first, because more bounces or spam reports can stop your sign-in codes and tickets too. Each choice is for one send, and support is told at once. An Editor cannot do this.

Every send, test send, and restored address writes an `admin_logs` row with your address. An unsubscribe writes a row without the person's address.

## Live updates

Compose, edit, and delete entries in the live-updates feed shown on the public site. There is no draft/publish step here, unlike the CMS content tabs — a save is live immediately. This is an admin-authored feed only; nothing ingests from Slack or any other external source.

Each entry has these fields:

- **Message.** The text, at most 1,000 characters. Line breaks stay.
- **Category.** Optional. One or two words, at most 24 characters, shown as a tag beside the entry. It follows the same rule as a category on the Updates page.
- **Who can read it.** **Everyone, signed in or not**; **Approved attendees and speakers**; or **Speakers only**. The database enforces this, not only the page: a reader outside the audience cannot load the entry at all. A speaker is an account linked to a speaker record. An attendee whose registration is not approved yet sees only the entries for everyone. On the card, an entry that is not for everyone carries a tag in words: **For attendees** or **For speakers**.
- **Pinned.** Pinned entries show first, above newer entries that are not pinned.

The list shows each entry's audience and category beside its time. Every save writes an `admin_logs` row with your address, the audience, and the audience the entry had before, so a change that shows an entry to more people can be traced. A delete writes a row too.

**Entries from before audiences.** An entry saved before the audience field existed has no audience. The database shows it to admins only, so it is gone from the public card. The list marks it **Admins only, no audience set**, and a notice above the form counts these entries. Select **Edit**: the form opens on **Everyone, signed in or not**, which is what the entry meant when you wrote it. Choose the audience and save. That first save has no **Undo**, because an entry cannot go back to having no audience.

**Undo.** After a post or a save, select **Undo** under the form. A new entry leaves the site, and an edited entry goes back to how it was. If someone else changed the entry after your save, Undo changes nothing and says so. **Undo** stays until you save, edit or remove another entry, or leave the page.

**Key dates.** The card also lists the event's key dates: the milestones under Settings → Event settings, in **Milestones and the registration goal**. They are in date order, and two milestones on the same date are in name order. Each shows its name and its date, with the year. The key dates show when the feed is empty too. With no entries and no milestones, the card is not shown. The card shows only while **Live updates** is on under Features.

## Feedback

Every submission from the public feedback modal, newest first, with a mark-reviewed / archived action. Admins can read the feedback collection directly; only the status change goes through an admin endpoint, because every client write to that collection is denied outright.

## Email log

Every message the site sent, newest first: Sign-in codes, welcome emails to new accounts, speaker invitations, acceptances and confirmations, feedback receipts, pitch receipts and decision emails, operator alerts, ticket prompts, and announcement email with its test sends. Staff and operators can open it. Nobody can edit or delete a row here. The site keeps each row for 90 days after it sends the message. Automatic maintenance then removes the row, including its recipient address and any stored body.

- **Search** looks for your text in the recipient address and in the subject. Case does not matter. One search reads the 500 most recent messages. If nothing in those 500 matches, the page says so and offers **Search older messages**, which reads the next 500.
- **Source** picks one kind of message. **Status** picks **Sent**, the messages the mail provider took, or **Failed or bounced**, the messages it refused and those that bounced later. A bounced message is in both. A later delivery report shows as a word in the Status column: Delivered, Bounced, Complained, or Suppressed. **Bounced** means the recipient's mail server refused the message: Correct the person's address, then send it again from the page the email belongs to. An out-of-office reply does not count as a bounce. **Complained** means the recipient marked it as spam. **Suppressed** means the mail provider did not send it, because the address is on the provider's block list.
- **One announcement send.** The link **Open the recipient messages in the email log** in the Announcements send history shows only the messages of that send. A search keeps the limit. Select **Show every message** to drop it. Rows from before this change have no send and do not show under it.
- **The filters stay in the page address**, so a reload or a shared link keeps them. The search text does not: An address you search for never enters the page address, the browser history, or an error report.
- **Preview** opens the stored message under its row, with the plain text version under it. The preview runs no script and loads no remote image. A link shows as its words only. So opening a message, or clicking in it, sends nothing to any other site. If the HTML of a message cannot be shown safely, the preview shows the plain text version instead. A stored body stops at 100 KB, and the preview says so when a body was cut.
- **Sign-in codes and speaker invitations never store their body or their subject**, because each one holds a code or a link that signs a person in. Their rows show "Not stored", and their preview says why.
- **Emails about a small event** show the kind of email and the event as their subject, such as "Event sign-up: Records clinic", "Event reminder", "Event change" or "Event cancelled". Their body is not stored, because it holds the meeting link and the person's own cancel link.
- **Send again** shows under **Failed** for the emails that no other page can send again: the welcome email, the two ticket prompts while people can still act on them, the feedback receipt, and the two notes to a speaker that they accepted or that their profile arrived. The same message goes to the same address. It also shows for the email that brings you a speaker's discussion points. That one goes to the support email address in **Event settings** as it is now, with the text the speaker has saved now, and the button names the address. If the first email may have arrived, the page asks before it sends a second one. The new try has its own row, so a second failure can be sent again too. For any other failed email, use the page it belongs to: the event's **Sign-ups**, the ticket order, the speaker, the invoice or the pitch.
- **Every preview you open is recorded** in the admin log with your account and the message's record. The record never holds the address or the subject.

Sent messages are closed to every browser, admins included. The page reads them through two admin-gated endpoints.

## Change requests

Requests for a change to the site, from signed-in visitors and from staff. Both kinds arrive in one list, newest first. Staff and operators can open it.

- **Change requests are on for new sites.** An operator can switch them on or off at the top of the Change requests page. Existing sites keep their saved setting. While it is off, the footer has no **Request a change** button, this page has no form, and the server refuses every request. The list, the status changes, and **Remove** still work, so you can clear the list after the feature is off.
- **Only a signed-in visitor can send one.** The footer shows **Request a change** only to a visitor who is signed in, and the server refuses a request from an address that is not verified. The request is stored with the sender's sign-in address. One account can send 5 requests in 15 minutes. The server refuses more, and the refusal says how many minutes to wait.
- **Send one yourself** from the **Request a change** panel at the top of the page. It goes through the same server checks and the same limit.
- **Show** picks the requests the list shows: **Open** (new and in progress, the default), **All**, **New**, **In progress**, **Done**, or **Declined**. The choice stays in the page address.
- **Each row** shows the status as a word, the time the request arrived, the sender's address, the page it is about, and the text. The row's button is the next step: **Mark in progress**, **Mark done**, or **Reopen**. **Decline** closes a new or in-progress request.
- **Remove** deletes the request and its text. It cannot be undone.
- **The admin log records every request, status change, and removal**, with the account that did it and the request's record. The log never holds the text of a request.

When an account is deleted in Attendees, the change requests it sent are deleted too, and the server refuses a new request from that account's open session.

### What the sender sees

The sender follows their own requests on **Your change requests** (`/profile/change-requests`). The footer links to it while the feature is on, and so does the dialog after a send. After the feature is off, the footer keeps the link for a signed-in reader who sent a request from that browser. Every email to the sender links to the page too. The page shows only the sender's own requests. For each request it shows the text and page they sent, the status, and the history of status changes with their times. It does not show who made a change.

When a request is **Done** or **Declined**, the page also shows the reply and the result link you write for the sender. It shows nothing else that staff see: no staff address, no email record, and no other sender's request. The page works while the feature is off, so a sender can still read what they sent.

### Reply and result link

A done or declined row has **Reply and result link** (or **Reply** for a declined request). Write the reply in plain words. The sender reads it on their page. It is not emailed. If the request's outcome changes while the form is open, for example when someone reopens it, the save is refused. Read the request again, then write the reply.

The result link is optional. It must be a page on this site, and you must open it and select **I opened this link and it shows the change** before you save it. Mark a request done only when you checked the change yourself. A deploy or a publish that ran is not proof that the change is live. Nothing in this system marks a request done by itself, and nothing acts on the text of a request.

### Emails to the sender

Two emails can go to the sender. Both are off by default. An operator turns them on under **Manage requester emails** at the top of the page. Every staff member sees a line that says which emails are on.

- **The acknowledgement** goes when a request is stored.
- **The outcome email** goes the first time a request is ever marked **Done**, and the first time it is ever marked **Declined**. The server reads the request's history, so turning the email on later sends nothing about an outcome a request already had. Marking a request done again, or reopening it and marking it done again, sends nothing more.

The wording is fixed in the code, and no editor changes it. An email never quotes the request, the page, the reply, or the link. It says what happened and links to the sender's own page. The emails go on the transactional stream. An address that unsubscribed from announcements gets none of them. A historical demo sends none.

Each row lists the emails of that request and their state: **Sent**, **Not sent**, **May have been sent**, **Sending**, or **Not sent: unsubscribed**. A failed email never undoes the request or the status. **Retry the … email** sends it again with a new attempt. For an email that may have been sent, check the Email log first and confirm, because a retry can deliver a second copy. A retry is refused when that email is off, or when the request's status changed since.

### Response targets

The system does not promise a reply time, and no email names one. Decide your own targets as policy, for example "acknowledge within two working days, and record an outcome within ten". Write them where your team and your visitors can read them, such as a page on the site. Use the **Open** filter to find requests that wait for a reply.

## Attendee feed and moderation

The attendee feed is a private conversation area on the **Attendees** page. It lists active top-level posts, newest first; **Show older posts** loads more. On a new site the page starts with the search and the names, and the feed is beside them on a wide screen or after them on a phone, where **Attendee feed** beside the page title leads to it. A phone then folds the **Organization** filter behind one line that says what is on. A site from before this choice keeps the feed at the top. To change the order, use **Attendees page** in **Branding → Look and movement**. A public attendee profile does not make feed posts public. Reading and reporting require sign-in, both the attendee directory and feed enabled, and either an approved registration, a linked speaker account, or current staff/operator access. A pending, ticketed or revoked account has no feed access unless it has one of those independent grants. Posting and replying require an approved or linked speaker account; staff access alone does not let someone post. Posts are plain text, limited to 2,000 text units (an emoji may count as two).

**Current availability.** Every site has the attendee feed, and it is off for every event until an operator turns it on in **Features**. While it is off, no attendee sees the feed, its posts or a report control. Staff moderate the feed from **Feed moderation** in the admin menu, whether the feed is on or off. The sections below explain how to prepare, switch it on, and moderate it.

**Prepare before switch-on.** Name the staff who will check reports during the event, agree how often they will check and who covers absences, and give them current staff or operator access. Publish the event's conduct rules and a contact route for urgent concerns. Walk through reporting, removal and account cleanup in a test event before admitting attendees. Reports are a private queue to check; reporting does not automatically hide a post or notify staff.

**Operator switch-on.** In **Features**, under **Attendees and access**, turn on **Attendee directory** and **Attendee feed**, then **Save**. Features is operator-only. Both live settings must be on; a missing setting stays off. Check the Attendees page with an approved test account and confirm the assigned staff can open moderation. To pause reading, posting and reporting, turn off **Attendee feed** and save. Turning off the directory also closes the feed. Neither switch deletes stored posts or prevents staff cleanup.

**Posts and replies.** When the feed is on, an approved attendee or a speaker can use **Write a post** at the top of the feed, then choose **Post**. Choose **View replies** on a post to open its thread, use **Your reply**, then choose **Post reply**. A staff or operator grant alone lets a person read, report and remove, but not post or reply. Posts and replies are plain text of up to 2,000 text units. Links that start with `http://` or `https://` open in a new tab; nothing else becomes a link. There is one level of replies. **Show more replies** loads older-to-newer replies in groups of 50. **Discard draft** clears unsent text. If sending is not confirmed, the draft stays; retry the same text to avoid storing it twice. With the feed off, a thread link shows the ordinary page-not-found screen and no post text.

**Report a post.** In the feed or a thread, choose **Report post**, then **Send report** to confirm, or **Cancel** to keep reading. **Reported. Staff will review this post.** confirms success. If sending fails, the row explains the problem and offers **Try again**. A retry cannot create another report from the same account on the same post. Other attendees see neither report counts nor reporter identities. An author whose directory profile is unavailable is shown without a profile name or link.

Open `/admin/feed-moderation` directly for cleanup. Staff and operators can review private reports and remove reported posts even when the attendee feed, attendee directory, or both are off. Attendees cannot read this report list or remove posts. A current staff or operator grant is required; a profile role alone grants no access.

The list shows up to 50 reports at a time, newest first, grouped by post. **Refresh reports** reads the newest reports again. **Older reports** opens the next page; **Newest reports** returns to the beginning. Each row shows the reported post and how many reports for it appear on that page. Reporter identities are not displayed. Removed or unavailable posts keep a plain status in the list. Each refresh checks current access; an access denial clears the whole list.

Choose **Remove post**, read the consequence, then choose **Remove this post**. **Keep it** or Escape cancels. Removal permanently clears the post text and author, leaving only a removed marker and its timestamps and thread link. The server records who removed it and when in the admin log, in the same transaction, without copying the removed text or author. Repeating a removal adds no second audit record. If removal fails, the post stays as it was; the row explains the failure and offers another try. A post already removed elsewhere also loses its text in this tab.

**Removing a post that has replies.** Remove a root post or a reply on its own; nothing cascades. A removed reply shows **Reply removed**. A removed root shows **Original post removed**: its replies stay readable and reportable, and the thread takes no new replies. Neither placeholder keeps the text or the author.

**Account removal.** In **Attendees**, open the attendee record, choose **Delete account**, and confirm **Delete this account**. The account's active posts and replies and the reports it submitted are cleared, including when both feature switches are off. Already removed posts keep their metadata-only markers, and other authors' replies remain under **Original post removed**. Reports submitted by other accounts may still point to an unavailable post; moderation shows that status. If account cleanup is incomplete, follow the page's retry instruction. This cleanup screen does not enable the feed.

## Materials

Session materials review — upload or link files against a session, with an optional embargo that holds the material until the session ends. One file can be at most 9 MiB. Prefer a real label ("Slides") over a bare URL as the link text a viewer sees. This collection is fully server-only, even for an admin's direct read, so every action here goes through Cloud Functions. Staff and operators both use this page.

**The table.** One table lists the materials for every session, hidden sessions included. It shows at most 2,000 materials. Past that, a notice above the table says that some materials are not shown. Each row gives the file name, the word **File** or **Link**, the session, the review state as a word, and when the material last changed. Select **Material**, **Session**, or **Changed** at the top of a column to sort by it; the button states the order in words, such as **A to Z** or **Newest first**. The table opens in schedule order. The **Session** field, the search and the review filters above the table narrow the rows. Select a row to open the material in a panel with its details and **Delete**. **Approve** and **Reject** are on the row and in the panel. **Add a link** appears when one session is chosen. **Refresh** reads the list again and says **Refreshing…** until the list arrives. If the list does not load, the table stays as it was and the page says so.

**Download one file.** Select **Download** on a file row. A link row has **Open link** instead, which opens the address in a new tab. A stored address that is not a web address gets no link, and the row says so.

**Download an archive.** Tick the files you want, or tick the box at the top of the column to select every file row shown, then select **Download as archive**. The browser saves `session-materials.zip`, with one folder per session (named by the session id) and each file under its own name. Two files with the same name in one folder are saved as, for example, `slides.pdf` and `slides (2).pdf`. Two sessions whose ids give the same folder name get a folder each, the second as, for example, `talk-one (2)`. Links have no checkbox and never go in an archive. One archive holds at most 50 files and 9 MB, because the server sends it as one stream and the hosting platform stops a stream at 10 MB; for more, download in parts. The line above the table counts what is selected. A change to the session, the search or a filter clears the selection. The server builds the archive and sends it straight to your browser: There is no shareable download link, and nothing is stored. If the transfer stops part way, the browser saves nothing and the page says so.

**Every archive is recorded.** The server writes one admin log entry per file in the archive, with your address, before it sends the first byte. If those entries cannot be written, the server refuses the archive. A single-file download writes no entry.

**Coverage.** The **Coverage** panel names the sessions with no materials and the speakers with no materials on any of their sessions. A pending or approved material counts; a rejected one does not. A session marked as needing no slides or other materials is left out. A session counts only when its published record names at least one speaker who is not removed, so a session with no speaker is left out. A speaker added in an unpublished draft does not count until the session is published. The panel reads the same list as the table, before any filter, and states when it read it. When the list passes 2,000 materials, the panel says so and shows no figures. The panel also counts hidden sessions and speakers who have not accepted an invitation. **Speaker reminders** counts neither, so a speaker the panel names can be absent from **Materials missing** there.

## Version history

Every publish keeps a version of the record. A version holds the record's content as it went live, the time it was published, and the account that published it. Saving a draft adds no version. Staff and operators can open it.

- **Pick a collection, then a record.** **Content type** picks content blocks, pages, sessions, organizations, updates, or the timeline. The list shows the records that collection holds now, with their state, the live version, and the time of the last publish. A record whose live version is hidden says **Hidden from site** in place of **Live**, and the site shows nothing for it. **Search by name** narrows the list as you type. **Order records by** sorts by the most recent publish or by name. The collection, the search, and the order stay in the page address, so a reload or a shared link keeps them.
- **Read a version.** A record's page lists its versions, newest first, 20 at a time. **Load older versions** reads the next 20. Each version names its number, its time on the event's clock, and the account that published it. Its table lists each field that changed, with the value before and after the publish. The first version lists its values. A long value shows its first 300 characters, and **Show all** opens the rest. Every value shows as plain text, with rich-text formatting removed; a link is not clickable. On a narrow screen, swipe the table sideways, or focus its scroll region and use the arrow keys. Version headings and restore controls stay outside the table.
- **Find a deleted record.** Choose its content type, then open **Removed records** below the current list. This group loads after the current list and names each record from its newest published version. **Check more history** looks for more records and skips older versions of records already checked. Search and order apply to the current records and the removed records loaded so far. A record restored as a draft leaves the removed group. A record that was never published has no version to restore.
- **Restore a version as a draft.** Open a record, choose **Restore version**, read the confirmation, then choose **Restore as draft**. Restoring does not publish. Any unpublished draft edits it replaces are lost. Select **Publish now** to put the restored version on the site. A removed content block can return only while its section is on a page. Restoring a removed session does not restore its materials. A restored session comes back without a speaker, room, track or parent session that is gone since that version, and the page says what it left out. The text in **Location shown to attendees** stays, so change it if it names a room that is gone. Restoring an organization does not restore representative access or an edit that was waiting for review. Published history stays unchanged, including a value published by mistake.

## Data export

The event's records as spreadsheets, and the event data package for the handoff after an event. Open it from the Operations group on the rail. Every export writes an admin log entry before the file is sent; if the entry cannot be written, no file is made. The server keeps no copy of any file.

**Spreadsheets.** Each row saves one CSV file named for its list and the date, such as `sessions-2026-10-01.csv`. The file shows the current version of every record and its state (Draft, Live, or Live with unpublished changes), so a draft is in the file too. The sessions and organizations files also have a **Hidden** column: `yes` for a record the site does not show. A cell that starts with `=`, `+`, `-`, or `@` gains a leading apostrophe, as in the attendee export, so a spreadsheet shows it as text. A date with a time is on the event's clock, as on the ticket list, and the column's header names the time zone, such as `Checked in (America/New_York)`.

| Spreadsheet | Tier | Columns |
|---|---|---|
| Sessions | Staff | Session ID, title, state, hidden, day, date, start and end time, time zone, type, track, location, speakers, speaker IDs, the session it is part of, description, number of materials, no materials needed (yes or no) |
| Speakers | Staff | Speaker ID, first and last name, email, organization, role, status, published sessions (live and not hidden), social handles, bio, headshot path in Storage |
| Speaker logistics | Staff | Speaker ID, first and last name, email, travel, access needs, audio and video needs, last updated. Only speakers who answered. These answers are private and are not in the event data package, so share the file only with the people who arrange travel, access and the stage. |
| Organizations and sponsors | Staff | Organization ID, name, state, hidden, tier, website, description, support description, logo path, order |
| Organization representatives | Staff | Organization ID, organization, email, access (**Yes** or **Waiting for sign-in**), added. Not in the event data package. |
| Ticket orders | Operator | Order ID, created, mode (live or test), source, status, payment status, purchaser email, currency, subtotal, discount, promo code, promo discount, tax, total, refund status, refunded, tickets, ticket IDs |
| Admissions | Operator | Ticket ID, order ID, provider, ticket type, holder's first and last name, email, status, whether an account claimed it, checked in, purchased |
| Contact messages | Operator | Message ID, sent, email, topic, message. Every message from the contact form. Not in the event data package. |
| Feedback | Staff | Feedback ID, sent, email when given, category, status, message. Not in the event data package. Screenshots are not in the file. |
| Invoices | Staff | Invoice ID, number, status, bill-to name, contact name, billing email, organization ID, reference, issue date, due date, currency, subtotal, discounts, tax, total, paid on, payment method, payment note, void reason, the invoice it was copied from, created. A reopened invoice's earlier payments are in the event data package. A payment through the Stripe pay link shows the method as **Card (Stripe)**. |

No spreadsheet holds an account id, an invite token, staged speaker edits, a private note, a checkout link, bank details, or a raw payment provider record. Amounts are in the currency's major unit (`25.00`). Staff do not see the three operator rows; the page says who exports them. Attendees and session pitches export from their own pages, because those exports follow the page's filter.

**Deletion after the event.** This part shows only on a site that deletes its attendee and order data a year after the event. It gives the date, so that you can download the spreadsheets first. When the deletion waits, it says why: an Owner's email address that refuses our mail, or an order with an open payment, refund or dispute. On a site that held two events, nothing is deleted by itself. After the deletion it gives the date and the numbers of accounts, orders and admissions. The names cannot come back.

**The event data package.** Operators only. **Download event data package** saves one zip file named `event-data-package-<date>.zip`. It holds a JSON file for each record type, CSV files for the main lists, `manifest.json` with record counts and checksums, and `README.md`, which describes each file, the links between files, and how to handle the personal data in it. Choose the parts under **Parts to include**; all nine are chosen at the start. **Include staff notes on session pitches** is off at the start. The package holds live records only, in its CSV files too: a draft that was never published, or a newer draft of a live record, is not in it. A hidden live record is in it, with `visible: false` in JSON and **Hidden** `yes` in CSV. The package never holds the admin allowlist, credentials, the admin log, or raw provider records. It holds file paths and links for media and materials, not the files. The **Invoices** part holds every invoice, drafts too, because an invoice draft is a record and not an unpublished edit. Each issued invoice keeps its own copy of the issuer block and payment instructions. Its payment links and any Stripe payment flagged for review go too, with their status, amount and times. Like ticket orders, they hold no Stripe ID and no payment page address; the Stripe Dashboard is the record of those. The invoice settings and the number counter stay behind.

The page sends a package of up to 9 MB built from at most 50,000 stored documents. Each document counts once, even when two files draw on it. A larger event gets a message that names `scripts/export-event-package.cjs`, which builds the same package from a terminal. [Archive and hand off a past event](operator/archive-handoff.md) covers the script, how to check a package, a full Firebase backup, the Storage files, and how to keep the past site online read-only.

## Settings → Event settings

Set the event name, dates, time zone, venue, social accounts, milestones, places, movements, and map. Saving changes only the fields you edited. If another organizer changed one of those fields since you opened the page, the form names the conflict and keeps your edits. Open Event settings in a new tab, review the current values, and reapply the edits you want to save.

On the site of an organization this page is **Site**. It holds the short name, the time zone, the languages, the email and contact settings, and the social accounts. The name, description and website are in the organizer profile, which **Edit organizer profile** opens.

**Languages.** Every site is in English. Under **Languages**, turn on **Offer the site in Spanish too** and save, and visitors can choose Spanish on the site. Menus and buttons change to Spanish. The page names, section headings and day names your site started with, such as **Sponsors**, **History** and **Day 1**, and everyday session formats, such as **Workshop** and **Break**, change to Spanish too, until you change their words. Each text you wrote stays in English until you add its Spanish: open **Spanish translation** in the editor of a page, a section, a content block, a session or a small event. You can write the Spanish texts before you turn this on.

- **Language for a new visitor** is for a visitor whose browser is set to a language other than English or Spanish. Emails use it too when the site does not know the person's language. A browser set to Spanish opens the site in Spanish once some published text has its Spanish.
- When you turn Spanish off, the site shows English only. Your Spanish texts stay saved, and they come back when you turn it on again. A person who registered in Spanish still gets their emails in Spanish.
- Search engines learn about the Spanish pages when our team publishes your site the next time.

**From address.** The address is shown as read-only text for all admins, including operators. To send from a different address, contact us. Operators can still edit the sender name and reply-to address. Staff can read those values.

**Mailing address.** Our team sets the mailing address in the email footer during setup. Admins cannot change it here. On **Set up your event**, **Hosting status → Email mailing address** says whether it is set. Contact the Event Runner team if it is missing. This advisory does not stop you from sharing the site, but announcements and reminders cannot be sent until the address is set. Receipts and sign-in codes are not blocked by this check.

**The time zone is chosen from a list.** Type part of a city, a region, the zone's usual name, or an offset into **Time zone**, such as `Chicago`, `Eastern Time`, or `UTC+05:30`. Each match shows the city, the zone's name, and its offset today. Use the arrow keys and Enter, or select one. Escape, or leaving the field without a choice, keeps the saved zone. The saved zone is marked **Current**. The site still stores the IANA name, such as `America/Chicago`, and the field states it under the search. A line under the field gives the UTC offset on your event days. If the clocks change during the event, it names both offsets and the day the second one starts.

**Days.** Select **+ Add day** to add a day, then fill in its label, date, and start and end times. List the days in time order. A date can have more than one part, such as a main day and an evening event: add a second day with the same date that starts at or after the first one ends. The home page shows each as its own card. You do not type a day id: a new day gets one, such as `day-3`, that no other day and no session uses, and a saved day keeps its id. Sessions store that id, so changing a day's label or date never moves its sessions. Each day has its own **Remove** control. If sessions are on the day, the day says so, and **Remove** first explains what happens: the sessions stay saved but leave the public schedule until you give each one another day. Choose **Remove day … anyway** or **Keep day …**. Nothing is removed until you save.

**Tracks** live here too: The lines your event runs when sessions happen at the same time in different rooms. Each track has a letter (A to Z) and a name, and the schedule shows both — a reader tells two lines apart by the letter and the name, never by colour alone. Sessions point at a track by its letter, so renaming a track is one edit here rather than a change to every session. Leave the list empty if everything happens in one room. **Add track** starts a new track on the first letter that no track has and no session uses. Each track has its own **Remove** control. If sessions use the track, **Remove** first explains that they lose their track and run across the whole schedule until you give them another one. Changing a used track's letter shows the same warning under the letter field. Choosing a letter that sessions already use, from a track removed earlier, says that those sessions join this track when you save. Add and **Remove** wait until the page has read every live and draft session; until then, each panel says it is checking.

**What the track list changes on the public site.** Once you list tracks, the schedule draws as a grid on a wide screen: Time down the left, one column per track, in the order you listed them. On a phone, the same day opens as a time-ordered list. It contains the same sessions in the same order as the wide-screen grid. A session with no track runs across the whole width, which is what a plenary is. A session that names a parent is listed under it as a stop on the way through it rather than as a separate entry, in both views. Visitors can switch the schedule, on any screen, between a list, a grid by track and, when a day uses two or more rooms, a grid by room. In **Gallery** with **Session cards**, the view by room is a floor plan and the schedule opens on it: the rooms stand side by side with walls between them, and each session is at the height of its start time. A day with more than four rooms gets a second row of rooms. A session with no room, such as lunch, runs across all of them. On a phone the rooms follow each other, with a link to each one at the top. In **Listings** with **Session cards**, the view by room is a guide and the schedule opens on it: time runs across, each room is a line, and a session is as wide as the start times it runs past. Four start times stand side by side; a later one starts a new block below. On a phone the sessions follow each other in time order, each with its room on a label. In **Playbill** with **Session cards**, the list is a running order: the start time stands large at the left, and each session's title has a dotted line to its end time and room. Their browser remembers the choice and opens the schedule that way next time. It does not change what anyone else sees.

**Times in the visitor's own zone.** The schedule, each session's page and My schedule open in the event's time. A visitor whose clock differs from the event's gets a switch with two choices, such as **Event time (ET)** and **Your time (PT)**. In their own time, a session that falls on another date for them shows its weekday, such as "Fri 2:00 AM". Sessions stay under their event day, in the same order. The printed schedule, the plain text schedule and the PDF stay in event time. Calendar files hold the exact moment, so a calendar shows them in its own zone.

**The register button.** On a site that does not sell tickets through Stripe, **Where people register** under **Registration** sets where the button in the header, on the home page and on the coming-soon page goes. A site that sells through Stripe has only **Register button link**. That button shows until you publish tickets, and the ticket button then takes its place.

- **On this site**: the button goes to the sign-in page. The page says that an account is a request to attend and that the organizers approve it. After sign-in, the person goes to the dashboard, which says at the top that the request arrived. For that person the button then says "Your registration" and goes to the dashboard. Organizers still see the visitors' button. You approve each request under **Attendees**. The button shows from **Registration opens** to **Registration closes**, and leaves when the event starts. An empty date sets no limit.
- **On another site**: the button opens the address in **Register button link** in a new tab. The address must start with `https://`. Registration emails use the same address. The button shows until **Registration closes** or the end of the event. Close registration on the other site separately.
- **No button**: the site shows no register button. People can still sign in.

**Register button says** changes the words on the button. Leave it empty for "Register", which is "Inscribirse" on the Spanish page. A new conference site without ticket sales starts with **On this site**. A site from before this choice keeps the button it has until you change it.

**Automatic ticket approval.** New Stripe sites turn this on under **Features**. A claimed, paid Stripe ticket grants attendee access automatically. Free and complimentary Stripe tickets need organizer approval unless **Also approve free tickets** is on as well. With both on, every claimed ticket grants access, so anyone who claims a free ticket can see the attendee list. **Also approve free tickets** does nothing while automatic approval is off. Turning a setting on also approves the accounts it covers that are already waiting. Turning off **Automatic ticket approval** returns every ticket-based approval to organizer review. Turning off only **Also approve free tickets** returns ticket-approved accounts that hold only free or complimentary tickets to review; holders of a paid ticket and accounts an organizer approved stay approved. New manual and Eventbrite sites start with organizer review. Existing sites keep their saved setting, and templates use the new site's provider default unless its own answers specify a choice.

The **Stripe** ticket button stays hidden until an operator publishes the catalog. Then the header and home page use the label and style from [Ticketing](#ticketing) and lead to `/tickets`. Stripe uses those settings independently of the external URL and label in Event settings. The ticket page shows the current offer or explains why sales are closed. The catalog lookup treats incomplete Stripe settings or unreadable event configuration as an unpublished catalog and hides the button. A published catalog keeps the button visible while new sales are paused or every sales window is closed. The button goes away when registration closes or the event ends. If the lookup request itself fails, the button stays visible and the ticket page offers a retry. The header checks again on each page change and when the browser tab becomes visible, at most every 30 seconds. A manual, Eventbrite, or none provider retains the configured external action, styled by the same Ticket button panel. Historical demos keep their existing external behavior and do not probe live ticketing. The operator workflow sets the deployment provider.

**Past days become back issues.** A day ends at its end time, or when its last session ends if that is later. A cancelled session does not count. When a day ends, its page keeps every word and quietens: The colour drops out, the day head says "Back issue", and the controls that act on a live event — bookmarking, reactions, adding to a calendar — go away. Nothing is hidden, and every link still works. Setting an **archive date** for the whole event does the same thing to every day at once.

**The home page counts down on its own.** Before the first day starts, the home page shows a live countdown to that moment, reading the dates and timezone set here. Once the first day begins, the countdown stops and the page states that the event is running, checking about once a minute so it moves on to stating the event has ended on its own at the last day's end time — a reader does not have to reload the page for that. Setting the **archive date** states the same "event has ended" line; nothing looks different to a reader. The page always reads the same dates, timezone, and archive date this section sets.

**Point the countdown at a deadline.** Under **Home page**, give **Countdown deadline** a name, such as "Early-bird price ends", and a date and time. Until then the home page counts down to it under that name. On a site that offers Spanish, **Deadline name in Spanish** is the name on the Spanish page; leave it empty to show the same name on both. Once it passes, the page counts down to the event's start again by itself. Use a real deadline: the countdown does not change ticket sales, so set the same moment as the sales end in [Ticketing](#ticketing) or the registration close it names, and change both together. Leave both fields empty to count down to the event only. The home page shows no countdown until the **Announced** date, under **Going public**, has arrived.

**The home page during and after the event.** The **During and after the event** panel, also under **Home page**, adds to the top of the home page, and each part appears by itself from the event dates. Every field starts empty, and an empty field changes nothing. These parts need an **Announced** date too. **Pitch a session** leaves the home page when the first day starts, also when the call has no deadline.

- **Watch live link.** From the start of the first day to the end of the last day, the page says "Happening now" and shows a **Watch live** button.
- **Recap or recordings link.** After the last day, the page says "Thank you for joining us" and shows this link where the register button was. **Recap button text** changes its words from "See the recap". On a site that offers Spanish, **Recap button text in Spanish** is the text on the Spanish page; leave it empty to show the same text on both.
- **Next event dates.** After the last day, these dates follow the thank-you, exactly as you write them. On a site that offers Spanish, **Next event dates in Spanish** are the dates on the Spanish page; leave the field empty to show the same dates on both.

Both links take a page on this site, such as `/recap`, or an `https://` address. A link to a page on this site shows only while that page is public.

**On now and next.** While the event runs, the home page can list the sessions that are on now and the ones that start next. They come from the published schedule, so you enter nothing. A new site has this on. On a site from before this feature, open **Pages**, then **Home**, open **Page settings**, turn on **Show what is on now and next**, and publish the page. The list shows only while the schedule is public and sessions are left that day. Cancelled sessions are not in it. When many sessions run at the same time, it shows the first three and says how many there are. The times use the time zone that the visitor chose on the schedule page. The [light version](#settings-features) of the site shows the same sessions, as of the time when the visitor opened it.

**Printing.** Print any schedule page and you get the handout: Every day of the event, every session and every stop under it, tracks named by letter and name, no buttons. You do not have to prepare anything for it, and you get the light edition even if you print from a dark screen.

### Places

A place is one named room or hall at the venue. Sessions, movements, and the venue map all point at places, so each room's name is stored once. Rename a room in its place, and the transfer lines, the room list beside the venue map, and the admin sessions list all follow.

Select **Add place** in the **Places** panel. Each place has three fields:

- **Name**: The name readers see, such as Main hall. Required.
- **Id**: The stable key that sessions, movements, and map markers store. Use lowercase letters, digits, and single hyphens, such as `main-hall`. For a new place, the id fills in from the name as you type. Type in the id field and the id stops following the name. Until you save, a movement or map marker that already picked the new place follows its id when the id changes.
- **Floor**: Optional, such as Level 2. The room list beside the venue map and the transfer line both show it.

**Keep a saved id the same.** Change a place's name as often as you need to; the id stays. A saved place's id does not follow its name. If you change a saved id anyway, every movement and marker that named the old id is refused until you point it at the new one. The server also refuses the save while a live or draft session still uses the old id.

**Removing a place.** Select the **Remove** control on the place's row. The place's movements and its map marker go with it, and a line above the **Places** panel says what will go. Nothing is removed until you save. You cannot remove a place that a live or draft session uses. Its remove control is off, and the row names the sessions that use it. Move those sessions to another place first. The server makes the same check when you save.

### How a session uses a place

In the session editor, **Recorded place** picks one of your places, or **No recorded place**. It is a separate field from **Public location text**. The location text is the wording attendees read, and it does not change the recorded place. The site never matches the location text against place names. The sessions list in the admin shows the recorded place's name, or the location text when a session has no recorded place.

A session can only name a place that exists. The server refuses any other id, and refuses every id while the venue has no places at all. Add the place in Event settings first, then pick it on the session.

### Movements

A movement is one recorded walk from one place to another. The site shows a walk only where a movement records that exact pair of places. It never guesses a walking time.

Select **Add movement** in the **Movements** panel and fill in:

- **From** and **To**: Two different places from your list.
- **Walking minutes**: A whole number from 0 to 120. Use 0 for rooms across the corridor; the site then says "under a minute’s walk".
- **Accessible route**: Optional. The step-free way between the same two places, in your own words. Leave it empty if nobody has checked one. The site then says nothing about a step-free route, rather than saying there is none.

**A movement is one way.** A walk from the main hall to the studio says nothing about the walk back, so record the reverse as its own movement, even when it takes the same time. The site does not join movements either: A walk from A to B and a walk from B to C do not make a walk from A to C.

**Where a walk shows.** A transfer line appears in two places only:

- On **My schedule**, between two sessions a reader bookmarked, one after the other on the same day, when a movement records the walk from the first session's place to the second session's place.
- In a session's calling points, when a child session sits in a different place from its parent and a movement records that walk.

The line names both places, the destination's floor, and the walk. When you recorded an accessible route, a second line gives it after "Step-free route:". The full schedule shows no transfer lines, because a reader scanning the programme is not walking it in order.

**Removing a movement.** Select **Remove movement** on its row. It goes when you save.

### Venue map

Upload a map of the building and the travel page prints it, with the venue's rooms listed beside it. Under **Venue map** you choose or upload the image the same way you pick any other picture, and then write the **alt text**: One sentence saying what the map shows. The alt text is required — a map with none does not publish, because an image nobody described tells a reader using a screen reader nothing at all. The picture has to come from the media library, so a link to a map on somebody else's site is refused; upload the file instead.

**The map lists your places.** The room list beside the map is your **Places** list, in the same order, with each room's floor. Every place is listed, marked or not, so a reader who cannot see the picture still gets every room name. Add your places before you mark them: A marker can only name a place that already exists. The **Map URL** field in the **Venue** panel is a different thing. It links to an outside street map, and it does not use places.

**Where the map appears.** The travel page carries a section called **Venue map** (its id is `travel_map`), and the map draws wherever that section sits, so you move the map by moving the section in Pages. If your travel page does not have that section — every site set up before this feature shipped is in that position — the map draws at the end of the page instead, so uploading one always publishes something.

**Marking rooms on the map.** A marker puts a numbered dot on the image where one of your places is. Add one with **Add marker**, pick the room, and type how far **across** and **down** it sits as percentages of the picture: 0 across is the left edge, 100 the right; 0 down is the top, 100 the bottom. The number on the dot is the number in the list, so a reader can match the two. Numbers run down the list in the order your places are listed, not the order you added the markers. One marker per room. **Remove marker** takes one off, and removing a place takes its marker with it — the panel says so before you save.

**Taking the map down.** Clear the map image. The alt text and the markers are cleared with it, and the travel page shows no map after you save.

### Rules for places, movements, and the map

The places and movements fields are checked as you type, and a field that breaks a rule is marked at once. The map fields are checked when you select **Save event settings**. Either way, **Save event settings** stays available. A save with a marked field sends nothing and moves focus to the first field that needs a fix. The server checks the same rules again and names the field it refused.

| Field | Rule |
|---|---|
| Place name | Required. |
| Place id | Lowercase letters, digits, and single hyphens. No two places share an id. |
| Removing a place | Refused while a live or draft session uses it. |
| Movement **From** and **To** | Two different places from your list. One movement per direction for each pair. |
| Walking minutes | A whole number from 0 to 120. |
| Map image | Chosen from the media library, so its path starts with `cms-images/` or `branding/`. |
| Map alt text | Required once an image is chosen. |
| Marker room | One of your places. One marker per place. |
| Marker across and down | A number from 0 to 100. |

### Social accounts

The **Social accounts** panel holds the event's own accounts. The site footer and the footer of every built-in email list them, in the order the panel shows. In an email, the formatted copy links each service name, and the plain-text copy gives one line per account: The service, then the address. An email template override that replaces a body keeps the footer that body has. Leave the list empty and neither footer shows social links.

Select **Add account**. Focus moves to the new row's **Service** field. Each account has three fields:

- **Service**: The name readers see, such as Mastodon. Required, at most 40 characters.
- **Handle**: Optional, such as @eventname, at most 40 characters. The site footer prints it beside the service, so two accounts on one service can be told apart. The email footer leaves it out.
- **Link**: The full address of the account. It must start with `https://` or `http://`.

**Removing an account.** Select **Remove account** on its row. Focus moves to the remove control of the account that takes its place, or of the one before it when you removed the last, or to **Add account** when none is left. The account goes when you save.

**What the save checks.** The accounts are checked when you select **Save event settings**. A save is refused, and focus moves to the first field that needs a fix, when a service name is empty, a link is not a full `https://` or `http://` address, or the same service and link are listed twice. A link with no scheme, such as `example.org/@eventname`, is refused, and so is a `javascript:` link. The server checks the same rules and names the field it refused.

**Social hashtag.** One word with no spaces, such as #EventName. The event settings store it, but the site and its email do not show it.

### Milestones and the registration goal

The **Milestones** panel lists the dates the Overview counts down to, such as the day proposals close or the day the programme is announced. The Overview shows them in date order, each with its date and the days left: **In 12 days**, **Today**, or **3 days ago** once it has passed.

**Anyone can read the milestones and the goal.** They are stored with the event settings, which the public site reads, so every name, date, and goal is public. Keep private notes out of them. While **Live updates** is on under Features, the live updates card shows the milestones to visitors as **Key dates**.

Select **Add milestone**. Focus moves to the new row's name field. Each milestone has a name, at most 80 characters, and a date. An event can list 20 milestones; at 20, **Add milestone** does nothing and says so until you remove one. **Remove milestone** moves focus to the milestone that takes its place, or to the one before it when you removed the last, or to **Add milestone** when none is left. A milestone goes when you save. A milestone with no name or no date is refused when you save, and focus moves to the field that needs it.

**Registration goal** is in the **Registration** panel: The number of approved attendees you are aiming for. Anyone can read it. The Overview sets the approved count against it, as a sentence and a bar. Leave it empty for no goal. It must be a whole number from 1 to 1,000,000; the server refuses anything else and names the field.

With no milestones and no goal, the Overview shows no milestone panel at all.

## Registration and tickets → Registration form

Operators only. This page sets the questions each attendee answers when they register (ADR 0008 §4). The editor is on the left and a preview of the attendee's view is on the right; the preview follows every change before you save, and **Check answers** runs the same check the server will. The site's own style applies on the live page.

With Stripe, buyers answer these questions at checkout after you publish tickets in **Registration and tickets → Ticketing**. Each ticket holder answers the photo consent and attendee directory questions on **Complete your registration** after they claim the ticket. With other providers, attendees answer on **Complete your registration** after signing in.

- **Standard questions**: organization, job title, dietary needs (choices plus Other), access needs, photo consent, and the attendee directory. Turn on the ones you need and make any of them required. A question that is on has **Attendee wording** and **Attendee help text** fields for the words attendees read, for example "Organization or school"; leave them empty for the standard words. Each saved answer keeps the words it was answered under, so a reworded consent question never changes what an earlier attendee agreed to; staff see those words on the attendee's record. When an attendee edits their answers, a reworded consent question (photo consent, the directory or a custom yes or no question) starts unselected with a note. Choosing an answer, even the same one, records the new wording; leaving it blank keeps the earlier answer and its earlier words. The question's name stays the same in the editor, the attendee records and the export (`Answer: Organization`). Dietary and access answers are private to staff. The directory answer sets the attendee's profile visibility.
- **Your questions**: up to 10, each a short answer, long answer, one choice, several choices, or yes or no. A question has a label (up to 200 characters), optional help text (up to 300), and for a choice question 2 to 20 choices, one per line. Set where attendees see them under **Question order**.
- **Question order** lists every question you ask, standard and your own together, in the order attendees see them. Move a question with Up and Down, the grip and arrow keys, or by dragging. A question you turn off keeps its place for when you turn it on again; a new question goes last. The export lists answer columns in this order.
- **Links in help text**: write `[link words](https://address)` in any **Help text** field, for example `Read the [Code of Conduct](https://example.org/conduct).` The link opens in a new tab. Only an `https://` or `http://` address becomes a link; other text shows as written, and the preview shows it the same way.
- **Changing a question's answer type** after saving makes it a new question, so answers already given keep their meaning. Editing its wording keeps it the same question.
- **Renaming or removing a choice** takes it off the form. An attendee who picked it sees a note under the question the next time they open their answers, and can choose again. Until they save, their record keeps the choice they made.
- **Saving** checks the whole form first and names any mistake on its field. Each save raises the revision shown under the title. If someone else saved after you opened the page, the save is refused and the page offers the current version; your unsaved changes stay on the page until you load it.

The questions are stored in `config/registration_form`, which anyone can read, because they are what every attendee is shown. Attendees answer them during checkout and on **Complete your registration** (R4b and R5).

## Settings → Features

Saving changes only the switches you edited. A save that turns any feature off first asks you to confirm and lists those features, because visitors lose them at once; turning one on does not ask. The switches on the Sessions, Speakers, Organizations, Materials, Feedback, Badges, Live updates, Change requests and Written updates pages ask the same way before they turn a feature off. If another organizer changed one of those switches since you opened the page, the form names the conflict and keeps your choices. Open Features in a new tab, check the current switches, and reapply the changes you want to save.

**Light version.** This switch turns on a text-only page at `/low-bandwidth` for visitors on a weak connection. It is off until you turn it on. The address belongs to this feature even while the switch is off, so no page of yours can use it. The page has the public schedule with its rooms and speakers, the venue address, the rooms and routes from Event settings, and the speaker list. It leaves out a part whose page is hidden or whose feature is off. It loads no pictures, fonts or scripts. The server reads the published site for every visit, so a published change shows the next time the page is opened. A page that is already open keeps its text until the visitor reloads it, and the page states when it was read. If the event is too large for the page's size limit, the speaker list becomes a link to the full site.

To add the text of other pages, such as travel or safety, open **Pages → ⋯ → Edit footer**, select them under **Pages in the light version**, and select **Save footer pages**. A selected page that you later hide leaves the light version.

While the switch is on, visitors reach the light version in two ways. The page links in the site footer end with **Light version**. A page that is slow to open shows **Open the light version** under its opening message. After you turn the switch off, that second link can remain for up to 5 minutes, and it then opens a page that links to the full site.

**Calendar export.** This switch gives visitors calendar files and links for sessions. While **Public schedule** and **Session bookmarks** are also on, each attendee also gets **Keep my calendar up to date** on My schedule. It makes a private address that an attendee adds once to Apple Calendar, Google Calendar, Outlook or another calendar app. It needs no Google sign-in.

- The calendar holds the title, time, room, venue, description and link of each session that the attendee saved. It holds no name, email, ticket or note.
- When you publish a new time or room, the same calendar entry moves. A session that you hide or delete leaves the calendar without a notice. To show attendees that a session will not take place, cancel it instead.
- The calendar app decides when it looks for changes, and that can take a day. For a last-minute change, use an announcement or a live update.
- Anyone who has the address can read that attendee's saved sessions. The attendee can get a new address or turn it off at any time, and the old address then stops. It also stops when the attendee loses access, when the account is deleted, or when you turn one of the three switches off.

Google Calendar sync requires Public schedule, Session bookmarks and Calendar export (.ics); keep it off until the operator signs the [Calendar onboarding checklist](CLIENT_ONBOARDING.md#6-optional-google-calendar-sync-configfeaturescalendarsync).

New sites start with attendee badges, live updates, and change requests on. These features need no provider setup. Custom badges start off; see [Settings → Badges](#settings-badges). Explicit setup choices and stored settings on existing sites stay unchanged. Written updates keep their existing default.

**Small events** is off on every site. Turn it on only for the site of an organization, and keep it off on a conference site. While it is on, the home page shows the organizer, the events ahead and the past events in place of the conference home page, `/events` lists every event, and each event has its own page below it. One event that you mark as the flagship fills the top of the home page in its own color until its last day ends. With no flagship event, the page starts with the events ahead. While the switch is off, the home page is the conference home page and `/events` is an ordinary page address. The switch does not turn on while the site has a page, live or draft, at `/events` or below it: change that page's address and publish it first. If a conference site turns it on by mistake, the admin leaves out the conference sections, but no data is lost: turn **Small events** off again in **Features**. The page of each event names the time in the event's own time zone. A visitor whose clock differs also sees **Your time**. Visitors can add the event to a calendar and share or copy its link. The calendar entry holds the page's address and never the meeting link.

While **Custom badges** is on and Event settings holds neither a code of conduct email nor a support email, the Features page shows a warning: attendee profiles then show no address for badge reports. Add either address in Event settings. The in-app **Report** control works without one.

**Field performance monitoring.** Client sites start with this feature on. To turn it off for this site, switch off **Field performance monitoring** and save. An existing site with the old setup default starts monitoring on its next deploy. The site waits until the public Privacy policy page carries the collection and retention clauses. When monitoring is on, the site samples 10% of browser documents after the first paint. It sends Core Web Vitals and counts of waits that show the site's taking-longer message to the site's own Event Runner function. The application payload and daily aggregate store use categorical route patterns and mobile or desktop viewport classes. They do not contain full page URLs, page-element selectors, account identifiers, cookie identifiers, session identifiers, IP addresses, or IP address hashes. Standard platform HTTP request logs are separate and unchanged. The measurements use no third-party analytics endpoint.

The function stores daily aggregate value buckets. A bucket expires 30 days after the start of its UTC day, so one observation is scheduled to expire after 29 to 30 days. Cleanup runs every 30 minutes, so an expired aggregate can remain until the next cleanup. Results are advisory: browsers do not all report every metric, the sample can be sparse, and an anonymous hostile client can submit false values. The report gives the upper edge of the bucket that contains the 75th percentile, rather than an exact percentile from individual visits.

The collector keeps the first report for each metric and navigation in a sampled document. Chrome reports supported soft navigations. Other browsers use hard-navigation measurements. A total boot failure that never starts the application cannot report a held-up state.

Operators can also switch a feature on or off where they use it: Badges, Live updates, Change requests, and the Written updates list and editor. Each switch saves immediately, after a confirmation when it turns the feature off. Staff see the current state but cannot change it. See [Change requests](#change-requests).

## Settings → Badges

The badge catalog: Categories, each with a max-picks cap and its list of badges, which attendees self-select from on their profile. Also a whole-document replace: editing one badge sends the complete set of categories back and preserves the configured custom-badge block list.

**Undo.** Attendees see a saved set at once. Select **Undo** at the top of the page to put the earlier set back. It stays until you edit the set again or leave the page. If someone else saved the badges after you, Undo changes nothing and says so.

**Custom badges.** New sites start with this feature off ([ADR 0011](adr/0011-custom-badge-moderation.md)). An operator switches it on, on the Badges page, after the event owner accepts a policy version for the site. When it is on, attendees can enter up to three badges of 24 characters each, using letters, numbers, spaces, apostrophes, hyphens and periods.

The server decides every added or changed badge. The profile form checks the same rule first, as advice. The rule:

- The label is stored in Unicode NFC, so `Café` typed either way is stored the same.
- For matching only, the label is folded with NFKC and then lowercased, so fullwidth and mathematical letters (`Ａdmin`, `𝐀dmin`) read as plain ones.
- The label is split into words at spaces, hyphens, straight and curly apostrophes, and periods. A word that equals a blocked term is refused. Role words are also compared with digits and symbols removed, so `admin123` is refused and `Badminton` is accepted. The whole label with separators removed is compared too, so `ad min` is refused.
- Matching is by whole word. `Impressionist`, `Staffordshire`, `Ownership` and `Vipassana` are accepted. The default list holds twelve role words and their plurals (`speakers`, `sponsors` and so on). The configured list blocks exactly the forms it lists.

`config/badges.customBadgeBlockList` adds event-specific words to the role words, and `config/badges.customBadgePolicyVersion` records the policy version that list belongs to. Both are operator settings: a staff save on the Badges page keeps them unchanged, and a staff request that changes them is refused. The category editor preserves both; an operator changes them through the badge configuration API. A change takes effect at once for new saves and public profiles. English is the only reviewed language for the list. Labels in other languages are accepted and are not checked against any list; staff removal is the control for them.

A stored badge that a later list change refuses stays on the attendee's account and is not shown to others. The attendee sees it marked on the profile form and can change or clear it. Turning the feature off hides every custom badge from public profiles and keeps the text on the account. The profile form then lists the stored badges with a **Remove** control for each. Attendees can always remove their own badges and save their other profile fields.

**Remove a custom badge.** In Attendees, open the person's record, select **Remove** beside the badge, and confirm. Staff and operators can remove a badge. The removal takes the badge off the account and records a private decision for that account and that label, with a reason code (`role-impersonation`, `listed-term` or `other`), the actor, the time and the policy version. The attendee cannot save the same label again, in any capitalization or compatibility spelling, until an operator reverses the decision. The badge stays listed in the person's record as **Removed**. There an operator selects **Reverse removal**, whether or not anyone reported the badge; **Custom badge reports** offers the same control on a reported badge. A reversal adds a decision row and keeps the earlier one. Decisions are visible to staff and operators only, never on public profiles, and are deleted when the account is deleted. An `admin_logs` entry records each removal and reversal. A removal does not recall copies that people already saw, saved or exported.

**Policy limits.** The policy covers free-text custom badges only. Catalogue badges, names, pronouns, bios and organization names are outside it. The default list blocks twelve role words and their plurals; it holds no offensive-language terms, and no such list is selected yet. English is the only reviewed language. Look-alike letters from other scripts are not matched. Reports and staff removal are the controls for everything the list does not cover.

**Responsible owners.** The event owner approves each policy version. The site's operator maintains `customBadgeBlockList` and records its `customBadgePolicyVersion`. Event staff review badge reports and remove badges. Operators reverse removals.

**Report path.** On an attendee's profile, a signed-in attendee selects **Report** beside a custom badge and confirms. The report stores the attendee, the badge text and the reporter's account, and nothing else: no reason, message or email. It works whenever **Custom badges** is on, whatever the Feedback inbox, Attendee directory or Attendee feed settings, and needs no ticket resource grant. The reported attendee never sees who reported the badge. A report about a profile that does not exist, is private, or no longer shows the badge gets the same confirmation as a stored report and stores nothing, so the control cannot reveal whether a profile exists. **Report** shows only on profiles that are public or visible to attendees. Staff can open a private profile, and the profile of an account without attendee access is always private; these profiles show the report address but no **Report** control. Each account can send ten reports in 15 minutes. The badge section of the profile also shows the report address: the code of conduct email when it is set, else the support email. Nothing is sent to anyone automatically.

**Review reports.** In Attendees, the custom badge reports line counts the open reports; select **Review reports** to open the list. It lists reports newest first, with the badge, the attendee and the time; it does not show the reporter. Review each report within one business day, and the same day during the event's dates. Record one disposition:

- **Remove badge.** Choose the reason and confirm. This is the removal above; the report is marked **Removed** in the same step.
- **Keep badge.** The badge stays and the report is marked **Kept**.
- **Reverse removal** (operators). After a removal, the attendee may save the badge again and the report is marked **Reversed**.

The panel and its actions work with Custom badges, Attendee directory, Attendee feed and Feedback inbox each on or off. If a call fails, the report keeps its state and its actions; try again. Reports are visible to staff and operators only and are deleted when the reporter's account or the reported attendee's account is deleted, or when the site is retired.

**False positives.** When an attendee says a removal or a refusal was wrong, staff check the label against the policy. For a removal made in error, an operator reverses it; the attendee can then add the badge again. For a configured term that refuses legitimate words, the operator changes `customBadgeBlockList` with the event owner's approval and records a new `customBadgePolicyVersion`; the change applies to new saves and public profiles at once. The twelve role words change only in code.

**New sites and existing sites.** New sites start with Custom badges off; an operator turns it on after the event owner accepts a policy version. Sites that already have the feature on keep it on: nothing turns it off or edits stored labels. On those sites, saves follow the rule above from the moment the server change is deployed, a stored label that the rule now refuses stays on the account and is hidden, and the report control appears once the web change is deployed.

## Settings → Web address

Operators can see the site's current web address and the status of an existing custom domain. Want to use your own domain? Contact us and we'll set it up. Admins cannot add or remove domains, including through the admin API.

For an existing domain, select **Check now**, or wait for the hourly check. The status shows **Waiting for the records**, **Ready to switch**, or **In use**. Our team manages setup and the switch to the new address. Email sender setup is a separate step that our team manages.

## Settings → Access

Operators only. One ruled table of every admin account with its tier word, and a form to grant access to a new address.

**CCM support.** The builder adds the configured CCM support accounts as operators alongside your own operators. Their rows show **CCM support**. These accounts have full access to site content, attendee records and settings for support and diagnosis. You can change or remove them with the same controls; the last-operator rule still applies. A build retry adds the configured support accounts again and preserves other operators.

CCM support does not count toward the second-organizer setup check or receive alerts meant for your operators. The configured CCM platform contact still gets a copy of each client alert.

CCM also keeps permanent Editor access to the site's Google Cloud/Firebase project for hosting, support and diagnosis. Its support accounts can sign in as any site user and use the site's runtime service identity. Removing a support account in **Settings → Access** removes neither project access nor signing access; removing Editor alone also leaves signing access. Ask CCM to review and remove each grant separately when support ends.

**Grant access.** Enter the address and pick a tier. The page asks you to confirm, states what the person gains, and only then writes the grant. The address is stored lowercase, so the case you type does not matter. A new account grant sends one transactional email naming the event, role, event admin address and any staff end time. It tells the person to use the exact granted email address and request an emailed sign-in code. Google sign-in is not required. The admin address is a regular sign-in page, not a one-time invitation.

**Email outcome.** Access stays saved even if the email setup or send fails. The result states access and email outcomes separately. Provider acceptance does not confirm delivery. An uncertain result means the provider may have accepted the email, or an earlier attempt already claimed it; the site does not automatically send another copy. Check **Email log** before sending again. A no-op grant, ordinary tier change, end-time change or removal sends no instructions.

**Send sign-in instructions again.** An active account's row has **Send sign-in instructions**, including accounts granted access before this email feature existed. Confirm to send the current role and sign-in instructions without changing access. Ended, unreadable and removed grants cannot receive active-access instructions. Retrying after a lost response checks the same send attempt and cannot send a second copy. A new confirmed send is deliberate and may duplicate an earlier email, so check **Email log** first. Existing accounts receive no bulk or retroactive email.

**Change a tier or remove access.** Each row carries two quiet actions: **Change to staff** or **Change to operator**, and **Remove access**. Each one opens a confirmation under the grant form, above the table, that names the account and the consequence. Removal sits on the alarm ground; a tier change does not, because it narrows or widens access without deleting anything. Cancel returns you to the control you pressed.

**Door access for volunteers.** Pick the role **Door** for a person who only checks people in. They see the **Door check-in** page and nothing else. The role is in the list on a site that sells its tickets with Stripe. Set an end time after the event, or remove the access by hand.

**View-only access.** Pick the role **View only** for a person who looks at the site and changes nothing. They can open every admin page, including the pages for operators, and they see the attendee records there. The menu says **View only** beside their address. The buttons still show, and the server refuses each change. View-only access has no end time on this page. Remove it when the person no longer needs it.

**Set an end time for staff or door access.** When the role is Staff or Door, the form shows **Access ends (optional)**. Pick a date and a time on the event’s clock, at most 90 days from now; the event’s time zone is named under the field. Leave it empty for access with no end time. The confirmation and account list show the end time in the event’s time zone too. For staff, the confirmation also says the account can edit and publish content until then. Operator access has no end time.

**When the end time comes.** The access stops at that moment. The server and the database rules check the end time on every request. A sign-in that started before the end time does not keep access after it. Within a minute, a scheduled job takes the account off the access list and records this in the admin log. An open Access page asks the server again just after an end time, so the row shows **Ended** without a reload. Until the job runs, the row shows **Ended** and the time it ended. After that, the account is gone from the table. To give it access again, grant it again. An end time that cannot be read counts as ended: the row says **No access**, and the server and the rules refuse the account. The job leaves such a row in place, so you can decide what to do with it.

**Change or remove an end time.** Enter the address again with the staff tier. Pick a new end time to move it, or leave the field empty to make the access permanent. **Change to operator** and the role **View only** remove the end time. **Remove access** removes it too.

**An open browser tab.** The server checks the end time on every request. A browser tab that was open before the end time may still read admin pages through its open database connection. It cannot save a change, because every change goes through the server. The scheduled job ends this within a minute: it changes the access list, and every connection is checked against the new list. To stop an account at once, remove its access.

**At least one operator stays.** The server refuses a change that would leave the deployment with no operator: Demoting or removing the last operator, your own grant included. Grant a second operator first. The refusal is stated in place, in the server's words.

**What is recorded.** Every grant, change, and removal writes a row to the admin log with your address, the account, and the tier it moved from and to. When an end time is set, moved, or removed, the row also holds the old and the new end time. When the scheduled job removes an ended account, it writes one row for that account, with "system" as the actor and the end time. A change that changes nothing writes no row. Only operators can read the access lists, the end times, and the admin log.

Each automatic instructions email and explicit resend also records its outcome in the admin log, including a safe failure reason when setup fails before the email provider is contacted. Messages that reach the email core appear in **Email log** with their rendered bodies and provider result.

**When it takes effect.** At once. The database rules, the server, and the admin rail all read the access lists live: A granted account is admitted on its next request, a removed account is refused on its next request, and the rail shows the right sections the next time the person signs in or reloads.

## Legal pages

Privacy policy and terms of service ship as CMS content pages seeded from provider-aware templates, each clause needing review flagged `[Client legal review required]`. They stay flagged — a persistent banner in the admin panel and a visible notice on the public page — until an admin clears the review flag after the client's counsel has actually reviewed the seeded copy. See [`CLIENT_ONBOARDING.md`](CLIENT_ONBOARDING.md)'s legal review section for the full context. Do not publish another organization's terms verbatim; the seeded text is a starting point, not a finished policy.

A fresh Privacy policy includes conditional field-performance collection and retention clauses. On the next deploy, the public `/privacy` page displays the approved clauses if the site's published CMS content lacks them. The rest of the policy stays in the page editor. See the [deploy runbook](DEPLOY_RUNBOOK.md#field-performance-monitoring) for the reporting commands.
