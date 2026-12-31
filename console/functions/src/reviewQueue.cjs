'use strict';

/**
 * What an operator reads during review (ADR 0007): the queue, and one
 * request with its frozen answers, history, team and ticket choice.
 * Operators and view-only people, checked live against their lists.
 */

const { requestTitle } = require('./answers.cjs');
const { ConsoleError } = require('./http.cjs');
const { toIso } = require('./access.cjs');
const { STATUSES, readApplication, requireOperator, reviewedAnswers, siteNameOf } = require('./reviewAccess.cjs');
const { connectionForReview } = require('./connectionState.cjs');
const { canRetryBuild, readBuild, readableBuild } = require('./buildRetry.cjs');
const { readTeam } = require('./organizations.cjs');

const QUEUE_LIMIT = 200;

/** Names of the given organizations, read once each, together. */
async function organizationNames(db, orgIds) {
  const ids = [...new Set(orgIds)].filter((orgId) => typeof orgId === 'string' && orgId && !orgId.includes('/'));
  const snaps = await Promise.all(ids.map((orgId) => db.collection('organizations').doc(orgId).get()));
  return new Map(ids.map((orgId, i) => [orgId, snaps[i].exists ? snaps[i].data().name : '']));
}

async function listApplicationsForReview({ db }, { body, user }) {
  const { viewOnly } = await requireOperator(db, user, { view: true });
  const status = body.status === undefined ? 'approved' : body.status;
  if (!STATUSES.includes(status)) throw new ConsoleError(400, 'bad-request', 'Choose a status.');
  // Newest change first. console/firestore.indexes.json holds the index.
  const snap = await db.collection('applications')
    .where('status', '==', status)
    .orderBy('updatedAt', 'desc')
    .limit(QUEUE_LIMIT)
    .get();
  const names = await organizationNames(db, snap.docs.map((doc) => doc.data().orgId));
  const applications = snap.docs.map((doc) => {
    const app = doc.data();
    const answers = reviewedAnswers(app);
    return {
      id: doc.id,
      orgId: app.orgId,
      organizationName: names.get(app.orgId) || '',
      eventName: requestTitle(answers),
      webAddressName: siteNameOf(app),
      status: app.status,
      submittedAt: toIso(app.submittedAt),
      updatedAt: toIso(app.updatedAt),
      buildStartFailed: ['failed', 'unresolved'].includes(app.buildStart?.state),
    };
  });
  return { body: { status, applications, viewOnly } };
}

/** History with times as text and, for a team member, the email of who acted. */
function readableHistory(history, members) {
  const emails = new Map(members.map((m) => [m.uid, m.email]));
  return (Array.isArray(history) ? history : []).map((entry) => ({
    status: entry.status,
    at: toIso(entry.at),
    by: entry.by || null,
    byEmail: emails.get(entry.by) || null,
    note: entry.note || null,
  }));
}

function readableReview(review) {
  if (!review) return null;
  return { note: review.note || null, by: review.by || null, at: toIso(review.at), settings: review.settings || null };
}

/** The acceptance and the build start, for the hosting team. */
function readableProgress(app) {
  const accepted = app.agreementAcceptance;
  return {
    acceptance: accepted ? { id: accepted.id, kind: accepted.kind || 'conference', version: accepted.version, sha256: accepted.sha256, name: accepted.name, legalName: accepted.legalName || null, title: accepted.title || null, email: accepted.email, at: toIso(accepted.at) } : null,
    buildStart: app.buildStart ? { state: app.buildStart.state, at: toIso(app.buildStart.at) } : null,
  };
}

async function getApplicationForReview({ db, now = Date.now }, { body, user }) {
  const { viewOnly } = await requireOperator(db, user, { view: true });
  const app = await readApplication(db, body.appId);
  const [orgSnap, team, build] = await Promise.all([
    db.collection('organizations').doc(String(app.orgId)).get(),
    readTeam(db, String(app.orgId), now()),
    readBuild((r) => r.get(), db, app.id),
  ]);
  const answers = reviewedAnswers(app);
  return {
    body: {
      application: {
        id: app.id,
        orgId: app.orgId,
        status: app.status,
        // A draft has no frozen copy, and a draft is what an operator can decline.
        answers: app.frozen || app.answers || null,
        ticketChoice: answers?.tickets?.choice || null,
        webAddressName: siteNameOf(app),
        // Sent back with a decision, so a page opened before a change is refused.
        revision: Array.isArray(app.history) ? app.history.length : 0,
        confirmationVersion: app.confirmationVersion,
        history: readableHistory(app.history, team.members),
        review: readableReview(app.review),
        ...readableProgress(app),
        createdAt: toIso(app.createdAt),
        submittedAt: toIso(app.submittedAt),
        updatedAt: toIso(app.updatedAt),
      },
      organization: { id: app.orgId, name: orgSnap.exists ? orgSnap.data().name : '' },
      team,
      connection: connectionForReview(answers?.tickets?.choice, app.connections),
      build: readableBuild(build),
      canRetryBuild: !viewOnly && canRetryBuild(app, build, now()),
      viewOnly,
    },
  };
}

module.exports = { getApplicationForReview, listApplicationsForReview };
