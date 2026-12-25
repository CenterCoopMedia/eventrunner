# ADR 0006: Scheduled speaker and attendee reminders

## Decision

A scheduled function sends speaker readiness reminders and attendee pre-event reminders on a timer. It is not a queue.

- What is due is computed on each run from the schedule settings and the clock by a pure planner. No run writes a "to send" record for a later run to find. A missed run loses nothing, because the next run computes the same answer within the same window.
- A ledger records only what was sent, to stop a second send in a window. No run reads it to find work.
- The scheduler calls the same send paths as the staff speaker reminder and staff announcement, so cooldowns, suppression, unsubscribe handling and send-once claims apply to both.
- One run at a time, under a lease. Schedule settings are server only and change through a staff endpoint that writes an audit row.
- A run that finds a change since the approval, while a reminder is still ahead, pauses the schedule and tells the operator. The site's Owners, who can approve it again, get the same notice when the site sends its operator notices by email. A notice that was refused goes out again on the next run. No reminder retries in the background. A failed or uncertain send is recorded and not sent again.
- Every schedule is off by default and sends only wording staff have previewed and approved. A change to the approved wording, the attendee facts, or the shipped copy pauses the schedule until staff approve again.
- Offsets are calendar days before the anchor at a local send time on the event's clock, with quiet hours overnight.

This extends ADR 0001 decision 7 and the one-queue rule in CONTRIBUTING, for scheduled reminders only. Another kind of scheduled email needs a new decision or an amendment to this one.

## Why

ADR 0001 decision 7 removed the reference implementation's email machinery: a per-minute processor, a list of pending sends and a drain. CONTRIBUTING keeps `ticket_sync_queue` as the only queue. Timed reminders need a scheduled function, which looks like that machinery returning. Computing due work from settings and the clock, and recording only completed sends, keeps the reminder schedule from accumulating pending work that something must later drain or repair.

Reusing the staff send paths means a scheduled reminder and a manual one cannot double up or bypass suppression and unsubscribe rules. Reminders can arrive late, but never twice.

Requiring staff approval of the exact wording, and pausing on any change, means an automatic send never carries copy or event facts nobody approved, including after a deploy changes the shipped text.

Calendar-day offsets on the event's clock match how people read dates: 7 days before at 10:00 stays 10:00 across a daylight saving change, not 168 hours earlier. Quiet hours keep reminders out of the night.

## Options considered

- Store pending sends and drain them on a timer. Rejected: it is the queue ADR 0001 decision 7 removed, and it needs retry and repair logic of its own.
- Retry failed sends in the background. Rejected: an uncertain send could reach the recipient twice. A failure pauses the schedule for a person to resolve.
- Fixed-hour offsets. Rejected: they drift by an hour across daylight saving changes.
- Schedules on by default with shipped wording. Rejected: a deployment would email speakers and attendees before staff reviewed what is said.
