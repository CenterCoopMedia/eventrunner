'use strict';

/**
 * The parts every reminder schedule shares (issue #518, ADR 0006): the
 * stored settings every schedule has, on, off or paused, the planner call,
 * the pause, the run lease, and one run from start to the admin log.
 *
 * Each schedule (speakerSchedule.cjs, attendeeSchedule.cjs) adds its own
 * settings, its own audience and its own send path. The rules here are the
 * same for both, so they live once:
 *
 *   - A schedule is off by default. It is on only while `enabled` is true
 *     and it has no pause reason.
 *   - A run does nothing while the schedule is off or paused, on a
 *     historical demo, or after the event. It then takes a lease on
 *     `reminder_schedule_runs/{id}`, so two runs never overlap.
 *   - The run stores its last result on the same document and releases the
 *     lease. A run that emailed anyone, or tried to, also stores it as the
 *     last send, with the counts of that reminder day's earlier runs added,
 *     and writes one `admin_logs` row.
 *   - A pause happens once: only while the schedule is still on and still
 *     holds the approval the caller read, so two callers cannot both log
 *     and notify. The notice of it stays due until everyone it is for has
 *     it, so a refused email or a run that stopped is made up an hour later.
 *   - With no reminder left before the anchor, a run neither pauses nor
 *     notifies: an approval would be refused.
 */

const { MAX_OFFSET_DAYS, planReminders } = require('shared/reminderSchedule');
const { splitEventDateTime } = require('shared/eventDateTime');
const { isDayPast } = require('shared/time');
const { getEventPhase } = require('shared/config');
const { eventPageUrl } = require('../core/config.cjs');
const { checkDemoWrites } = require('../core/demoWrites.cjs');
const { logAdminAction } = require('../cms/store.cjs');
const { holdsLease, leaseIsLive, newLeaseToken } = require('../core/lease.cjs');
const { fail, isoOrNull } = require('../speakers/reminderCore.cjs');

const SCHEDULES = 'reminder_schedules';
const RUNS = 'reminder_schedule_runs';
const LEDGER = 'reminder_ledger';
const DEFAULT_SEND_TIME = '10:00';
/** Most offsets one schedule may name. */
const MAX_OFFSETS = 6;
/** A run holds the lease this long at most; longer than the function timeout. */
const LEASE_MS = 15 * 60 * 1000;
const DAY_MS = 86_400_000;
const SEND_TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** Who the scheduler is in admin_logs and on the records it writes. */
const SCHEDULE_ACTOR = Object.freeze({ uid: null, email: null });

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/**
 * The settings the editor opened (`body.expected`, in the save's own shape),
 * read by the save's reader. Undefined when omitted: last save wins.
 */
/** What an approval checks a preview against; an unsaved preview carries none of them. */
const APPROVAL_VERSIONS = Object.freeze(['wordingVersion', 'settingsVersion', 'factsVersion']);

/**
 * The schedule a preview renders (issue #2012): the stored one, or the
 * stored one with the editor's unsaved settings in `body.unsaved`, read by
 * the same function as a save. Nothing is written either way.
 */
function previewSchedule(stored, body, readSettings) {
  if (body?.unsaved === undefined) return { schedule: stored, saved: true };
  const read = readSettings(body.unsaved);
  if (!read.ok) fail(400, 'bad-request', read.errors.join('; '));
  return { schedule: { ...stored, ...read.value }, saved: false };
}

/**
 * A preview answer and whether its settings are saved. An unsaved preview
 * drops the versions, so approve refuses it: only a saved schedule,
 * previewed again, can be approved.
 */
function previewAnswer(answer, saved) {
  if (saved) return { ...answer, saved: true };
  const out = { ...answer, saved: false };
  for (const key of APPROVAL_VERSIONS) delete out[key];
  return out;
}

function readOpenedSettings(body, readSettings) {
  if (body?.expected === undefined) return undefined;
  const opened = readSettings(body.expected);
  if (!opened.ok) fail(400, 'bad-request', `expected: ${opened.errors.join('; ')}`);
  return opened.value;
}

/** Offsets as whole days, largest first, without repeats; null when not valid. */
function readOffsets(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_OFFSETS) return null;
  if (!value.every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_OFFSET_DAYS)) return null;
  return [...new Set(value)].sort((a, b) => b - a);
}

function readSendTime(value) {
  return typeof value === 'string' && SEND_TIME_RE.test(value) ? value : null;
}

const OFFSETS_ERROR = `offsetsDays: Give 1 to ${MAX_OFFSETS} offsets, each a whole number of days from 1 to ${MAX_OFFSET_DAYS}.`;
const SEND_TIME_ERROR = 'sendTime: Choose a send time.';

/**
 * The fields every stored schedule has, with defaults filled in. Off by
 * default.
 *
 * @param {unknown} raw the stored document
 * @param {{ defaultOffsets: readonly number[], pauseReasons: Record<string, string> }} options
 */
function normalizeCommon(raw, { defaultOffsets, pauseReasons }) {
  const data = plainObject(raw);
  return {
    enabled: data.enabled === true,
    offsetsDays: readOffsets(data.offsetsDays) ?? [...defaultOffsets],
    sendTime: readSendTime(data.sendTime) ?? DEFAULT_SEND_TIME,
    approvedWordingVersion: typeof data.approvedWordingVersion === 'string' ? data.approvedWordingVersion : null,
    approvedAt: isoOrNull(data.approvedAt),
    approvedBy: typeof data.approvedBy === 'string' ? data.approvedBy : null,
    pausedReason: readPauseReason(data.pausedReason, pauseReasons),
    pausedAt: isoOrNull(data.pausedAt),
    pauseNotice: readPauseNotice(data),
    updatedAt: isoOrNull(data.updatedAt),
    updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : null,
  };
}

/**
 * The stored pause reason, failing closed. A reason this schedule does not
 * know (a corrupt value, or another schedule's reason) still means paused:
 * it reads as 'settings-changed', so staff review and approve the schedule
 * again before any reminder goes out. No reason, or an empty one, is no pause.
 */
function readPauseReason(value, pauseReasons) {
  if (typeof value !== 'string' || value === '') return null;
  return Object.hasOwn(pauseReasons, value) ? value : 'settings-changed';
}

/**
 * The notice of the current pause while it is still due: `{ at, title,
 * summary, told }`, or null. It counts only for the pause it was stored
 * with, so an approval or a pause by staff ends it.
 */
function readPauseNotice(data) {
  const notice = data.pauseNotice;
  return data.pausedReason && notice && isoOrNull(notice.at) === isoOrNull(data.pausedAt) ? notice : null;
}

/** 'off', 'on' or 'paused'. */
function scheduleState(schedule) {
  if (!schedule.enabled) return 'off';
  return schedule.pausedReason ? 'paused' : 'on';
}

function eventTimeZone(config) {
  const zone = config?.event?.timezone;
  return typeof zone === 'string' && zone ? zone : null;
}

/**
 * Whether the event is over: staff archived it, or the last configured
 * day's end time has passed on the event's clock. An archived event sends
 * no reminders even when its days are still ahead. An event with no usable
 * days is not over unless it is archived.
 */
function eventEnded(config, nowMs) {
  const event = config?.event;
  if (getEventPhase(event, new Date(nowMs)) === 'archived') return true;
  const days = Array.isArray(event?.days) ? event.days.filter((day) => day && typeof day.date === 'string') : [];
  if (days.length === 0) return false;
  const last = [...days].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).at(-1);
  if (typeof last.id !== 'string') return false;
  return isDayPast(event, last.id, new Date(nowMs));
}

/**
 * The planner's view of a schedule at `nowMs`. `anchor` is what the
 * offsets count back from: an instant, or `{ date, time }` on the event
 * clock. `missing` is the message when there is no anchor.
 */
function planAt({ anchor, missing, schedule, timeZone, nowMs }) {
  if (!anchor) return { ok: false, error: missing };
  if (!timeZone) return { ok: false, error: 'The event has no time zone. Set it in Event settings.' };
  return planReminders({
    anchor,
    offsetsDays: schedule.offsetsDays,
    sendTime: schedule.sendTime,
    timeZone,
    now: nowMs,
  });
}

/** Whether a readable plan has a reminder day open or ahead. Without one, an approval is refused. */
function windowLeft(plan) {
  return plan.windows.some((window) => window.state === 'open' || window.state === 'upcoming');
}

/** Whole calendar days on the event's clock from `atMs` to the local date `date`. */
function calendarDaysUntil(date, timeZone, atMs) {
  const today = splitEventDateTime(new Date(atMs).toISOString(), timeZone).date;
  return Math.max(0, Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS));
}

/** One window of a plan, as the endpoint returns it. */
function windowOut(window) {
  return {
    offsetDays: window.offsetDays,
    windowKey: window.windowKey,
    fireAt: window.fireAt.toISOString(),
    opensAt: window.opensAt.toISOString(),
    closesAt: window.closesAt.toISOString(),
    state: window.state,
  };
}

/** A stored run (`lastRun` or `lastSend`) as the endpoint returns it. */
function runOut(run) {
  if (!run || typeof run !== 'object') return null;
  return {
    startedAt: isoOrNull(run.startedAt),
    finishedAt: isoOrNull(run.finishedAt),
    outcome: typeof run.outcome === 'string' ? run.outcome : null,
    reason: typeof run.reason === 'string' ? run.reason : null,
    windowKey: typeof run.windowKey === 'string' ? run.windowKey : null,
    offsetDays: Number.isInteger(run.offsetDays) ? run.offsetDays : null,
    counts: run.counts && typeof run.counts === 'object' ? run.counts : {},
    error: run.error && typeof run.error === 'object' ? { code: run.error.code ?? null, message: run.error.message ?? null } : null,
  };
}

async function loadSchedule(db, id, normalize) {
  const snap = await db.collection(SCHEDULES).doc(id).get();
  return normalize(snap.exists ? snap.data() : null);
}

/**
 * Pause a schedule, once. The write happens only while the schedule is
 * still on and `holds(current)` says it still holds the approval the
 * caller read. `notice` is what tellOfPause sends; without it nobody is told.
 *
 * @returns {Promise<boolean>} whether this call paused it
 */
async function pauseSchedule({ db, id, normalize, reason, holds = () => true, nowMs, notice = null }) {
  const ref = db.collection(SCHEDULES).doc(id);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = normalize(snap.exists ? snap.data() : null);
    if (!current.enabled || current.pausedReason) return false;
    if (!holds(current)) return false;
    const at = new Date(nowMs);
    tx.set(ref, { pausedReason: reason, pausedAt: at, pauseNotice: notice && { ...notice, at, told: [] } }, { merge: true });
    return true;
  });
}

/** The Owners' words for a pause. They come from the stored reason, so a notice that was stored earlier has them too. */
function pauseWordsForOwners(id, reason) {
  const who = id === 'speakers' ? 'speaker' : 'attendee';
  const people = who === 'speaker' ? 'Speakers' : 'Attendees';
  return {
    title: `Your ${who} reminders are paused`,
    paragraphs: [
      reason === 'facts-changed'
        ? `The event start, the venue or the ticket link changed after the ${who} reminders were approved. The site paused the reminders so that nobody gets old details.`
        : `The wording of the ${who} reminders is not the wording that was approved. The site paused the reminders so that nobody gets wording that you did not approve.`,
      `${people} get no scheduled reminders until you approve them again.`,
      'Open Scheduled reminders, select Preview and read the reminders. Then select Approve and turn on.',
    ],
    path: '/admin/reminders/scheduled',
    linkText: 'Open Scheduled reminders',
  };
}

/**
 * Send the pause notice that is due to the Owners, who can approve the
 * schedule again, and the operator. Whoever got it is stored in `told`, and
 * the notice stays due for the others. The email core's send-once key cannot
 * do this: it also holds back an email that was refused. Call it under the
 * run lease, so two runs never send it together.
 */
async function tellOfPause({ db, id, normalize, config, notifyOperator }) {
  const { pausedAt, pausedReason, pauseNotice } = await loadSchedule(db, id, normalize);
  if (!pauseNotice) return;
  const { title, summary, told } = pauseNotice;
  const result = await notifyOperator({
    kind: 'reminders-paused',
    title,
    summary,
    fields: { schedule: id, reason: pausedReason },
    url: eventPageUrl(config, '/admin/reminders/scheduled'),
    owner: pauseWordsForOwners(id, pausedReason),
    told,
  });
  const ref = db.collection(SCHEDULES).doc(id);
  await db.runTransaction(async (tx) => {
    const current = normalize((await tx.get(ref)).data());
    if (!current.pauseNotice || current.pausedAt !== pausedAt) return;
    if (result?.delivered) tx.set(ref, { pauseNotice: null }, { merge: true });
    else if (result?.told?.length > told.length) tx.set(ref, { pauseNotice: { told: result.told } }, { merge: true });
  });
}

/**
 * Pause a schedule from a run, write the admin log row and send the notice.
 * The run then sends nothing.
 */
async function pauseFromRun({ db, id, normalize, config, reason, holds, now, log, notifyOperator, title, summary }) {
  const paused = await pauseSchedule({ db, id, normalize, reason, holds, nowMs: now(), notice: { title, summary } });
  if (paused) {
    await logAdminAction({
      db, action: 'pauseReminderSchedule', docPath: `${SCHEDULES}/${id}`, actor: SCHEDULE_ACTOR, now, log,
      details: { schedule: id, reason, by: 'scheduler' },
    });
    await tellOfPause({ db, id, normalize, config, notifyOperator });
  }
  return { outcome: 'paused', reason };
}

/**
 * Take the run lease on `reminder_schedule_runs/{id}`, or say why not. The
 * lease carries a token, so only the run that took it can release it.
 */
async function acquireLease({ db, id, nowMs }) {
  const ref = db.collection(RUNS).doc(id);
  const token = newLeaseToken();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (leaseIsLive(snap.exists ? snap.data()?.running : null, nowMs, LEASE_MS)) return { ok: false, reason: 'busy' };
    tx.set(ref, { running: { startedAt: new Date(nowMs), token } }, { merge: true });
    return { ok: true, token };
  });
}

/** `run` as the last send: with the counts of the earlier runs of the same reminder day added. */
function lastSendOf(run, before) {
  if (!before || before.windowKey !== run.windowKey) return run;
  const added = ['sent', 'failed', 'uncertain'].map((key) => [key, (before.counts?.[key] ?? 0) + (run.counts[key] ?? 0)]);
  return { ...run, counts: { ...run.counts, ...Object.fromEntries(added) } };
}

/**
 * Store a run's last result, when it has one, and release its lease. `sent`
 * says the run emailed anyone, or tried to. A run that outlived its lease
 * records its result but leaves the lease of the run that took over.
 */
async function releaseLease({ db, id, token, lastRun = null, sent = false }) {
  const ref = db.collection(RUNS).doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const previous = snap.data() ?? {};
    const held = holdsLease(previous.running, token);
    const previousSend = previous.lastSend ?? (
      ['sent', 'failed', 'uncertain'].some((key) => previous.lastRun?.counts?.[key])
        ? previous.lastRun : null
    );
    tx.set(ref, {
      ...(lastRun ? { lastRun } : {}),
      ...(sent ? { lastSend: lastSendOf(lastRun, previousSend) }
        : lastRun && !previous.lastSend && previousSend ? { lastSend: previousSend } : {}),
      ...(held ? { running: null } : {}),
    }, { merge: true });
  });
}

/**
 * One run of one schedule: the checks before it, the lease, the send, the
 * last run, and the admin log.
 *
 * @param {{
 *   id: string,
 *   normalize: (raw: unknown) => object,
 *   planOf: (schedule: object, config: object, nowMs: number) => object,
 *   sendDue: (deps: object) => Promise<object>,
 *   countsOf: (result: object) => Record<string, number>,
 *   reached: (result: object) => boolean,
 *   logDetails: (result: object, schedule: object) => object,
 *   deps: { db, getConfig: () => Promise<object>, now?: () => number, log?: Console },
 * }} args
 */
async function runSchedule({ id, normalize, planOf, sendDue, countsOf, reached, logDetails, deps }) {
  const { db, getConfig, now = Date.now, log = console, notifyOperator = async () => {} } = deps;
  const schedule = await loadSchedule(db, id, normalize);
  if (!schedule.enabled) return { outcome: 'skipped', reason: 'off' };
  const paused = { outcome: 'skipped', reason: 'paused' };
  if (schedule.pausedReason && !schedule.pauseNotice) return paused;
  // A historical demo sends nothing and records nothing.
  const policy = await checkDemoWrites({ db });
  if (!policy.ok) return { outcome: 'skipped', reason: policy.code };
  const config = await getConfig();
  if (eventEnded(config, now())) return { outcome: 'skipped', reason: 'event-ended' };

  const startedMs = now();
  if (schedule.pausedReason) {
    const plan = planOf(schedule, config, startedMs);
    if (plan.ok && !windowLeft(plan)) return paused;
  }
  const lease = await acquireLease({ db, id, nowMs: startedMs });
  if (!lease.ok) return { outcome: 'skipped', reason: lease.reason };
  if (schedule.pausedReason) {
    try {
      await tellOfPause({ db, id, normalize, config, notifyOperator });
    } finally {
      await releaseLease({ db, id, token: lease.token });
    }
    return paused;
  }

  let result;
  try {
    result = await sendDue({ ...deps, getConfig: async () => config, notifyOperator, now, log, schedule });
  } catch (err) {
    log.error(`scheduled ${id} reminders failed`, err);
    result = {
      outcome: 'failed',
      error: {
        code: err?.code === 'not-ready' ? 'not-ready' : 'internal',
        message: err?.code === 'not-ready' ? err.message : 'The run stopped on a server error. Nothing more was sent.',
      },
    };
  }
  const lastRun = {
    startedAt: new Date(startedMs),
    finishedAt: new Date(now()),
    outcome: result.outcome,
    reason: result.reason ?? null,
    windowKey: result.windowKey ?? null,
    offsetDays: result.offsetDays ?? null,
    batchId: result.batchId ?? null,
    sendId: result.sendId ?? null,
    counts: countsOf(result),
    error: result.error ?? null,
  };
  try {
    await releaseLease({ db, id, token: lease.token, lastRun, sent: reached(result) });
  } catch (err) {
    // The lease runs out on its own.
    log.warn('reminder_schedule_runs stamp failed', err);
  }
  if (reached(result)) {
    await logAdminAction({
      db,
      action: 'runScheduledReminders',
      docPath: `${SCHEDULES}/${id}`,
      actor: SCHEDULE_ACTOR,
      now,
      log,
      details: {
        schedule: id,
        ...logDetails(result, schedule),
        ...(result.reason ? { stoppedFor: result.reason } : {}),
        ...(result.incomplete ? { incomplete: true } : {}),
      },
    });
  }
  return result;
}

/**
 * The answer to a write that has committed. The refresh is a separate read,
 * so it can fail after the change is stored; the request still succeeded.
 * The answer then carries the committed state and `refreshError`, and the
 * page reloads.
 */
async function afterCommit({ refresh, log, fallback }) {
  try {
    return await refresh();
  } catch (err) {
    log.warn('reminderSchedules refresh after a write failed', err);
    return {
      ...fallback,
      refreshError: 'The change is saved, but the schedule could not be read again. Reload the page.',
    };
  }
}

module.exports = {
  SCHEDULES,
  RUNS,
  LEDGER,
  DEFAULT_SEND_TIME,
  MAX_OFFSETS,
  LEASE_MS,
  SEND_TIME_RE,
  SCHEDULE_ACTOR,
  OFFSETS_ERROR,
  SEND_TIME_ERROR,
  plainObject,
  readOpenedSettings,
  previewSchedule,
  previewAnswer,
  readOffsets,
  readSendTime,
  normalizeCommon,
  scheduleState,
  eventTimeZone,
  eventEnded,
  planAt,
  windowLeft,
  calendarDaysUntil,
  windowOut,
  runOut,
  loadSchedule,
  pauseSchedule,
  pauseFromRun,
  acquireLease,
  releaseLease,
  runSchedule,
  afterCommit,
};
