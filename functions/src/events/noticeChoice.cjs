'use strict';

/**
 * Who decides that the people signed up for an event get an email about a
 * change: the organizer who makes the change, each time.
 *
 * A publish that changes the date, the time or the place, or that cancels the
 * event, and a save that changes the joining details, need `emailSignups`
 * (true or false) when people are signed up. Without it the server refuses and
 * gives the count, so no change is silent by accident and no email surprises
 * the organizer. `notesOnly` marks a change of the joining notes alone, which
 * can be a corrected spelling: the editor then offers "no" first.
 *
 * "No" is stored in the write that makes the change, in `event_private`:
 * `quietEvents` lists the event news from before each such change, and
 * `quietLinks` the joining details. Only the people who had that news get no
 * email, so a person who missed an earlier change still gets it. A change with
 * an email empties the list (events/notices.cjs reads it).
 */

const { SMALL_EVENTS_COLLECTION } = require('shared/smallEvent');
const { draftCollectionFor } = require('../cms/blockTypes.cjs');
const { eventNews } = require('./eventEmail.cjs');

const TOTALS = 'event_signup_totals';

/** The refusal that asks for `emailSignups`, or null when nobody is signed up. */
function askAboutSignups(changed) {
  const signups = changed.filter(({ count }) => count > 0);
  if (signups.length === 0) return null;
  const total = signups.reduce((sum, { count }) => sum + count, 0);
  const people = total === 1 ? '1 person' : `${total.toLocaleString('en-US')} people`;
  const what = signups.length === 1 ? signups[0].title : 'these events';
  return {
    code: 'signup-email-choice',
    message: `${people} signed up for ${what}. Open the event and choose whether to email them about this change.`,
    details: { signups: signups.map(({ eventId, count, notesOnly }) => ({ eventId, count, ...(notesOnly ? { notesOnly } : {}) })) },
  };
}

/** Whether a publish changes what the people signed up were told. */
function publishChangesNews(live, draft, nowMs) {
  return Boolean(live) && eventNews(live) !== eventNews(draft) && Date.parse(draft.endsAt) > nowMs;
}

/** The refusal for a publish of these events that does not say, or null. */
async function askBeforePublish({ db, eventIds, nowMs, meetingRevision }) {
  if (!eventIds?.length) return null;
  const read = (name) => db.getAll(...eventIds.map((id) => db.collection(name).doc(id)));
  const [live, drafts, totals, meetings] = await Promise.all([
    read(SMALL_EVENTS_COLLECTION), read(draftCollectionFor(SMALL_EVENTS_COLLECTION)), read(TOTALS),
    meetingRevision ? read('event_private') : [],
  ]);
  return askAboutSignups(eventIds.flatMap((eventId, i) => {
    const draft = drafts[i].data();
    if (!draft) return [];
    const eventNewsChanged = publishChangesNews(live[i].data(), draft, nowMs);
    const meeting = meetings[i]?.data();
    const pending = meeting?.draftMeeting;
    const meetingChanged = Boolean(pending && pending.revision === meetingRevision
      && !draft.cancelled && draft.format !== 'in_person' && Date.parse(draft.endsAt) > nowMs);
    if (!eventNewsChanged && !meetingChanged) return [];
    return [{
      eventId, title: draft.title, count: totals[i].data()?.registered ?? 0,
      notesOnly: !eventNewsChanged && meetingChanged && (meeting.joinUrl ?? null) === pending.joinUrl,
    }];
  }));
}

module.exports = { TOTALS, askAboutSignups, publishChangesNews, askBeforePublish };
