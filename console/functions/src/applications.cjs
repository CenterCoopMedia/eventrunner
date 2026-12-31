'use strict';

/**
 * Applications (ADR 0007): read one, list them. One starts only when
 * a signup link is redeemed (signupLinks.cjs).
 *
 * `applications/{appId}` {
 *   orgId, status, answers, frozen (a copy of answers at acceptance, else null),
 *   connections (connected accounts, see connectionState.cjs; absent until one is connected),
 *   createdBy, createdAt, updatedAt, updatedBy, submittedAt, submittedBy,
 *   history: [{ status, at, by, note }]  // oldest first
 *   review: null | { note, by, at, settings }  // written by operator review only
 *   agreementAcceptance: null | { id, version, sha256, name, legalName, title, email, at }  // the current acceptance
 *   buildStart: { state: 'pending'|'unresolved'|'started'|'claimed'|'failed', at, attemptId, runId?, testMode }
 * }
 *
 * The browser can read this document (console/firestore.rules), so error
 * text stays in the logs. The signed record is in agreement_acceptances.
 *
 * One application is one event and one site. The client calls it "your
 * request"; the console never shows the word application.
 */

const { ConsoleError } = require('./http.cjs');
const { confirmationVersion } = require('./confirmation.cjs');
const { requireMemberOrOperator, toIso, toMillis, validOrgId } = require('./access.cjs');
const { emptyAnswers, requestTitle, withDefaults } = require('./answers.cjs');
const { RETRY_STATUSES, buildForClient, readBuild } = require('./buildState.cjs');
const { addMailErrors, checkAnswers } = require('./checks.cjs');
const { connectionsForClient, firstStripeState } = require('./connectionState.cjs');
const { siteAddress } = require('./siteNames.cjs');
const { LAUNCH_OWNERS } = require('./organizations.cjs');
const { agreementKind, readSignupTerms } = require('./consoleSettings.cjs');
const { eventMountRef } = require('./clientHostRecords.cjs');

const COLLECTION = 'applications';
const { CONSOLE_REQUEST_GROUPS } = require('shared/consoleRequest');
const CLOSED = CONSOLE_REQUEST_GROUPS.closed;
/** The refusal for a change to a site the hosting team archived. */
const ARCHIVED_MESSAGE = 'This site is archived. Ask the hosting team to restore it.';
const WITHDRAWABLE = CONSOLE_REQUEST_GROUPS.editable;
const STEP_IDS = Object.freeze(['site', 'organization', 'event', 'organizer', 'webAddress', 'team', 'tickets', 'email', 'review', 'agreement']);

const NOT_FOUND = 'We could not find that request.';

function historyEntry(status, at, by, note = null) {
  return { status, at, by, note };
}

/**
 * The application `appId` of organization `orgId`, read with `get` (a
 * transaction's or the database's). A wrong organization reads as missing.
 */
async function readApplication(get, db, orgId, appId) {
  if (!validOrgId(appId)) throw new ConsoleError(400, 'bad-request', 'Choose a request.');
  const ref = db.collection(COLLECTION).doc(appId);
  const snap = await get(ref);
  if (!snap.exists || snap.data().orgId !== orgId) throw new ConsoleError(404, 'not-found', NOT_FOUND);
  return { ref, data: snap.data(), snap };
}

/** The caller must be a member. An operator reads, but does not change, a client's answers. */
async function requireMember(db, orgId, user) {
  const access = await requireMemberOrOperator(db, orgId, user);
  if (!access.role) {
    throw new ConsoleError(403, 'forbidden', 'The hosting team can read this request, but only the client can change it.');
  }
  return access;
}

async function countOwners(db, orgId) {
  const snap = await db.collection('organizations').doc(orgId).collection('members').where('role', '==', 'owner').get();
  return snap.size;
}

/** The latest note for the current status, from the history or the review. */
function currentNote(data) {
  const history = Array.isArray(data.history) ? data.history : [];
  const last = [...history].reverse().find((entry) => entry.status === data.status);
  if (last && typeof last.note === 'string' && last.note) return last.note;
  if (data.status === 'declined' && data.review && typeof data.review.note === 'string') {
    return data.review.note || null;
  }
  return null;
}

/** Which steps are complete, for the step list. */
function stepProgress(errors, data) {
  const done = Object.fromEntries(STEP_IDS.map((step) => [
    step,
    !Object.keys(errors).some((path) => path === step || path.startsWith(`${step}.`)),
  ]));
  // A second Owner is a recommendation, so the team step never holds the setup.
  done.team = true;
  done.review = Object.keys(errors).length === 0;
  done.agreement = Boolean(data.agreementAcceptance);
  return done;
}

/** What the browser gets. An operator or a view-only person also gets who did each change and the review. */
function applicationForClient(id, data, { role, operator, viewOnly, ownersNeeded, signups, available, build, publicBase, errors }) {
  const answers = withDefaults(data.answers);
  const draft = data.status === 'draft';
  const owner = role === 'owner';
  const address = answers.webAddress.name ? siteAddress(answers.webAddress.name) : null;
  const body = {
    id,
    orgId: data.orgId,
    status: data.status,
    answers,
    address,
    ...(publicBase && publicBase !== `https://${address}` ? { publicBase } : {}),
    note: currentNote(data),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
    submittedAt: toIso(data.submittedAt),
    history: (Array.isArray(data.history) ? data.history : []).map((entry) => ({
      status: entry.status,
      at: toIso(entry.at),
      note: entry.note || null,
      ...(operator || viewOnly ? { by: entry.by || null } : {}),
    })),
    errors,
    progress: stepProgress(errors, data),
    ownersNeeded,
    signups,
    acceptance: data.agreementAcceptance
      ? { version: data.agreementAcceptance.version, name: data.agreementAcceptance.name, at: toIso(data.agreementAcceptance.at) }
      : null,
    build,
    myRole: role,
    operator,
    viewOnly,
    canEdit: Boolean(role) && draft,
    canAccept: owner && draft,
    canWithdraw: owner && WITHDRAWABLE.includes(data.status),
    connections: connectionsForClient(data.connections, { available, status: data.status, role, reconnect: build.failed }),
  };
  if (operator || viewOnly) {
    body.frozen = data.frozen || null;
    body.review = data.review
      ? { note: data.review.note || null, by: data.review.by || null, at: toIso(data.review.at), settings: data.review.settings || null }
      : null;
  }
  return body;
}

/**
 * What a new request in the same organization starts with: the website,
 * mailing address and reply address of its newest request that was not
 * withdrawn or declined. `requests` must all be that organization's.
 * @param {object[]} requests application documents of one organization
 * @returns {{ website: string, address: string, replyTo: string }|null}
 */
function carriedAnswers(requests) {
  const latest = requests
    .filter((data) => !CLOSED.includes(data.status))
    .sort((a, b) => (toMillis(b.createdAt) || 0) - (toMillis(a.createdAt) || 0))[0];
  if (!latest) return null;
  const answers = withDefaults(latest.answers);
  return { website: answers.organization.website, address: answers.organization.address, replyTo: answers.email.replyTo };
}

/**
 * A new draft request, with nothing answered but what the signup form gave
 * and, for an organization's next event, what `carriedAnswers` found.
 */
function newApplicationData({ orgId, organizationName, timezone, uid, at, carried = null }) {
  const answers = emptyAnswers({ organizationName, timezone: typeof timezone === 'string' ? timezone.trim().slice(0, 64) : '' });
  if (carried) {
    answers.organization.website = carried.website;
    answers.organization.address = carried.address;
    answers.email.replyTo = carried.replyTo;
  }
  return {
    orgId,
    status: 'draft',
    answers,
    frozen: null,
    createdBy: uid,
    createdAt: at,
    updatedAt: at,
    updatedBy: uid,
    submittedAt: null,
    submittedBy: null,
    history: [historyEntry('draft', at, uid)],
    review: null,
    agreementAcceptance: null,
  };
}

async function getApplication({ db, connectionsAvailable, consoleTestMode, mailProblem, now = Date.now }, { body, user }) {
  const { orgId, appId } = body;
  const access = await requireMemberOrOperator(db, orgId, user);
  const { ref, data, snap } = await readApplication((r) => r.get(), db, orgId, appId);
  const ownersNeeded = Math.max(0, LAUNCH_OWNERS - await countOwners(db, orgId));
  const { open } = await readSignupTerms((r) => r.get(), db, agreementKind(data.answers));
  const route = data.eventMountConsent ? (await eventMountRef(db, ref.id).get()).data() : null;
  const record = RETRY_STATUSES.includes(data.status) ? await readBuild((r) => r.get(), db, ref.id) : null;
  const publicBase = route?.appliedPublicBase || route?.standalonePublicBase;
  const checked = checkAnswers(data.answers, data.connections, { testMode: consoleTestMode });
  // Only a draft can still change an address, so only a draft asks DNS.
  const errors = data.status === 'draft' ? await addMailErrors(checked, data.answers, mailProblem) : checked;
  return {
    body: {
      application: { ...applicationForClient(ref.id, data, {
        ...access,
        ownersNeeded,
        signups: { open },
        available: connectionsAvailable,
        build: buildForClient(data, record, now(), { testMode: consoleTestMode }),
        publicBase,
        errors,
      }), stripeStart: firstStripeState(data, now()), confirmationVersion: confirmationVersion(snap) },
    },
  };
}

async function listApplications({ db, now = Date.now }, { body, user }) {
  const { orgId } = body;
  const access = await requireMemberOrOperator(db, orgId, user);
  const snap = await db.collection(COLLECTION).where('orgId', '==', orgId).get();
  const rows = await Promise.all(snap.docs.map(async (doc) => {
    const data = doc.data();
    const answers = withDefaults(data.answers);
    const record = RETRY_STATUSES.includes(data.status) ? await readBuild((r) => r.get(), db, doc.id) : null;
    const build = buildForClient(data, record, now());
    return {
      id: doc.id,
      status: data.status,
      eventName: requestTitle(answers),
      address: answers.webAddress.name ? siteAddress(answers.webAddress.name) : null,
      createdAt: toIso(data.createdAt),
      updatedAt: toIso(data.updatedAt),
      buildFailed: build.failed && (!build.needsHelp || access.operator || access.viewOnly),
      sortKey: toMillis(data.createdAt),
    };
  }));
  const applications = rows
    .sort((a, b) => (b.sortKey || 0) - (a.sortKey || 0))
    .map(({ sortKey, ...rest }) => rest);
  return { body: { applications, myRole: access.role, operator: access.operator, viewOnly: access.viewOnly } };
}

module.exports = {
  CLOSED,
  COLLECTION,
  ARCHIVED_MESSAGE,
  WITHDRAWABLE,
  carriedAnswers,
  getApplication,
  historyEntry,
  listApplications,
  newApplicationData,
  readApplication,
  requireMember,
};
