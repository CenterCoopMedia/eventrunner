'use strict';

/**
 * Connecting a client's own Stripe or Eventbrite account (ADR 0007).
 *
 * The flow, for an Owner:
 *   1. startConnection returns the provider's page. It stores the SHA-256 of a
 *      random `state` in `console_connection_states/{hash}`, with the user,
 *      the request, the provider and an expiry.
 *   2. The provider sends the browser to `<console>/connect/<provider>/return`.
 *      That page posts the code and state with the signed-in user's ID token.
 *   3. completeConnection deletes the state row first, so the state works once
 *      and a code is never sent to the provider twice. (Stripe ends a
 *      connection when a code is used again.) The row must name this user and
 *      provider and be unexpired. It then exchanges the code, marks the
 *      connection as changing, writes the token to Secret Manager, and only
 *      then makes the connection live.
 *
 * A disconnect holds the same mark while it deletes the token, so two calls
 * never change one token at once. A connection is live only when its token is
 * stored. A call that dies leaves a mark that runs out, and a connection that
 * is not live, which the Owner connects again.
 *
 * Tokens go only to Secret Manager. Never to Firestore, a response, a log or
 * an error message. The redirect address comes from CONSOLE_PUBLIC_URL, never
 * from the request, and the provider's page from a fixed host in connectors.cjs.
 *
 * Every member of an organization can read `applications/{appId}` directly,
 * so that document holds only what they may see (connectionState.cjs). The
 * rest is in `console_connections/{appId}`, which no browser can read:
 *   { stripe?: { accountId, connectedBy, livemode },
 *     eventbrite?: { accountId, connectedBy, eventOrganizationId } }
 *
 * One account can serve several requests, and ending a connection at the
 * provider ends it for all of them, live sites included. The Console checks
 * other private users and Stripe routes before ending that authorization.
 * A private account reference is removed by a disconnect or replacement,
 * or by closing or deleting a request. It stays
 * when the site builder moves a token, so it also speaks for a site running
 * from a client project, whatever happens to the application.
 *
 * For the site builder: readStoredConnection and deleteStoredConnection, below.
 */

const { createHash, randomBytes } = require('node:crypto');
const { ConsoleError } = require('./http.cjs');
const { requireOwner, toMillis } = require('./access.cjs');
const { withDefaults } = require('./answers.cjs');
const { checkAnswers, stepErrors } = require('./checks.cjs');
const { takeSlot } = require('./rateLimit.cjs');
const { RETRY_STATUSES, canRetryBuild, readBuild } = require('./buildState.cjs');
const { STRIPE_ROUTE_COLLECTION } = require('./stripeWebhooks.cjs');
const { ARCHIVED_MESSAGE, CLOSED, readApplication } = require('./applications.cjs');
const { hostName } = require('./hostName.cjs');
const {
  BUILT_STATUSES, CHANGEABLE, PROVIDERS, PROVIDER_NAMES, connectionChanging, connectionsForClient, liveConnection,
} = require('./connectionState.cjs');

const STATE_COLLECTION = 'console_connection_states';
const ACCOUNT_COLLECTION = 'console_connections';
const DELETION_COLLECTION = 'console_token_deletions';
// Longer than a function may run (60 seconds), so a running call always holds its mark.
const CHANGE_MS = 5 * 60 * 1000;
// Long enough to make a new Stripe account on Stripe's page.
const STATE_TTL_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const STARTS_PER_DAY = 30;
const STATE_MAX = 200;
const CODE_MAX = 1024;
const EVENT_ID = /^[A-Za-z0-9_-]{1,160}$/;
const SECRET_APP_ID = /^[A-Za-z0-9_-]{1,200}$/;

const ONLY_OWNER = 'Only an Owner can change this account.';
const MISMATCH = 'We could not match this to your request, or it took too long. Connect the account again.';
const stillBuilding = 'Your site is being built, so you cannot change this account here now.';
const failedToConnect = (provider) => `We could not connect your ${PROVIDER_NAMES[provider]} account. Try again.`;

/** A refusal caused by a failure. postEndpoint logs the cause, which holds no token, code or provider body. */
function failure(status, code, message, cause) {
  const err = new ConsoleError(status, code, message);
  err.cause = cause;
  return err;
}

const hashState = (state) => createHash('sha256').update(state, 'utf8').digest('hex');
const stateRef = (db, state) => db.collection(STATE_COLLECTION).doc(hashState(state));
const accountsRef = (db, appId) => db.collection(ACCOUNT_COLLECTION).doc(appId);
const accountsOf = (snap) => (snap.exists ? snap.data() : {});

/** The Secret Manager id of one connection's token. */
function connectionSecretId(appId, provider) {
  if (!SECRET_APP_ID.test(appId) || !PROVIDERS.includes(provider)) throw new TypeError('connectionSecretId: bad id');
  return `connection-${provider}-${appId}`;
}

function requireProvider(value) {
  if (!PROVIDERS.includes(value)) throw new ConsoleError(400, 'bad-request', 'Choose an account to connect.');
  return value;
}

function requireConnector({ connectors, publicUrl }, provider) {
  const connector = connectors?.[provider];
  if (!connector || !publicUrl) {
    throw new ConsoleError(503, 'not-available', `Connecting a ${PROVIDER_NAMES[provider]} account is not available yet.`);
  }
  return connector;
}

const redirectUri = (publicUrl, provider) => `${publicUrl}/connect/${provider}/return`;

function requireChangeable(data) {
  if (CLOSED.includes(data.status)) throw new ConsoleError(409, 'locked', 'This request is closed.');
  if (data.status === 'archived') throw new ConsoleError(409, 'locked', ARCHIVED_MESSAGE);
  if (!CHANGEABLE.includes(data.status)) throw new ConsoleError(409, 'locked', stillBuilding);
}

/**
 * A draft can connect any account. After acceptance the provisioner owns the
 * tokens, so an Owner can replace only the account the frozen answers chose,
 * and only while a failed build waits for its retry. `get` is a transaction's
 * or the database's.
 */
async function requireConnectable({ db, now = Date.now }, get, { appId, data, provider }) {
  if (CLOSED.includes(data.status)) throw new ConsoleError(409, 'locked', 'This request is closed.');
  if (data.status === 'archived') throw new ConsoleError(409, 'locked', ARCHIVED_MESSAGE);
  if (CHANGEABLE.includes(data.status)) return;
  if (!canRetryBuild(data, await readBuild(get, db, appId), now())) throw new ConsoleError(409, 'locked', stillBuilding);
  if (withDefaults(data.frozen || data.answers).tickets.choice !== provider) {
    throw new ConsoleError(409, 'locked', 'Your request does not use this account.');
  }
}

/** The reply after a change: the state for the page, and the tickets step's errors. */
function connectionsReply({ connectionsAvailable: available, consoleTestMode: testMode }, data, connections) {
  const reconnect = RETRY_STATUSES.includes(data.status);
  return {
    connections: connectionsForClient(connections, { available, status: data.status, role: 'owner', reconnect }),
    errors: stepErrors(checkAnswers(data.answers, connections, { testMode }), 'tickets'),
  };
}

/**
 * End a connection at the provider, unless any request or site still uses
 * the account. Call it after this request's own row has stopped naming the
 * account. Unsure means keep: a connection left open can be removed later,
 * and one wrongly ended stops another client's site from selling tickets.
 *
 * A connection finishing in the moment between the check and the revoke can
 * still be ended. Two disconnects at once cannot both keep the connection:
 * the last one sees no other row.
 *
 * @returns {Promise<{ revoked: boolean, shared: boolean }>}
 */
async function revokeIfUnused({ db, connectors, log = console }, provider, accountId, { requireSuccess = false, releasingAppId } = {}) {
  let users;
  try {
    users = await db.collection(ACCOUNT_COLLECTION).where(`${provider}.accountId`, '==', accountId).limit(1).get();
    if (provider === 'stripe') {
      const route = await db.collection(STRIPE_ROUTE_COLLECTION).doc(accountId).get();
      // A completed replacement or disconnect releases this app's old account.
      // Failed connection attempts must still keep any site's authorization.
      if (route.exists && route.data().appId !== releasingAppId) return { revoked: false, shared: true };
    }
  } catch (err) {
    log.error('console kept a connection because it could not check who uses it', provider, err.message);
    return { revoked: false, shared: false };
  }
  if (users.docs.length > 0) {
    log.info?.('console kept a connection another request uses', provider);
    return { revoked: false, shared: true };
  }
  try {
    if (!connectors?.[provider]) throw new Error('not set up');
    return { revoked: await connectors[provider].revoke(accountId), shared: false };
  } catch (err) {
    log.error('console could not revoke a connection', provider, err.message);
    if (requireSuccess) {
      throw failure(502, 'disconnect-failed', `We could not end your ${PROVIDER_NAMES[provider]} connection at the provider. Email info@eventrunner.org for help.`, err);
    }
    return { revoked: false, shared: false };
  }
}

/** Release this app's routes only after its private row stops naming the account. */
async function releaseStripeRoutes({ db, log = console, now = Date.now }, appId, { clearRetry = false } = {}) {
  try {
    return await db.runTransaction(async (tx) => {
      const retryRef = db.collection(DELETION_COLLECTION).doc(appId);
      const [account, routes, app, retry] = await Promise.all([
        tx.get(accountsRef(db, appId)),
        tx.get(db.collection(STRIPE_ROUTE_COLLECTION).where('appId', '==', appId)),
        tx.get(db.collection('applications').doc(appId)),
        clearRetry ? tx.get(retryRef) : null,
      ]);
      if (connectionChanging(app.data()?.connections, now(), ['stripe'])) return false;
      const accountId = accountsOf(account).stripe?.accountId;
      for (const doc of routes.docs) if (doc.id !== accountId) tx.delete(doc.ref);
      // In the same transaction, so a release failing after this read records its own row.
      if (retry?.data()?.routesOnly) tx.delete(retryRef);
      return true;
    });
  } catch (err) {
    log.error('console could not release Stripe routes', appId, err.message);
    return false;
  }
}

/**
 * A completed connection change whose route release failed leaves a routes-only
 * deletion row, so retention retries the release without touching tokens.
 */
async function releaseStripeRoutesOrRecord(deps, appId) {
  if (await releaseStripeRoutes(deps, appId)) return;
  const { db, log = console, now = Date.now } = deps;
  try {
    await db.runTransaction(async (tx) => {
      const ref = db.collection(DELETION_COLLECTION).doc(appId);
      // A close or delete row already releases routes and must keep its accounts.
      if (!(await tx.get(ref)).exists) tx.set(ref, { connected: [], routesOnly: true, at: new Date(now()) });
    });
  } catch (err) {
    log.error('console could not record a Stripe route release', appId, err.message);
  }
}

function withoutProvider(connections, provider) {
  const { [provider]: _removed, ...rest } = connections && typeof connections === 'object' ? connections : {};
  return rest;
}

/** Stripe already revoked the token. Clear matching Console state without touching secrets. */
async function recordStripeDeauthorization(db, { account, livemode, created }, now) {
  const accounts = db.collection(ACCOUNT_COLLECTION).where('stripe.accountId', '==', account);
  return db.runTransaction(async (tx) => {
    const matches = (await tx.get(accounts)).docs.filter((doc) => doc.data().stripe.livemode === livemode);
    if (!matches.length) return false;
    const apps = await tx.getAll(...matches.map((doc) => db.collection('applications').doc(doc.id)));
    for (const [index, app] of apps.entries()) {
      if (!app.exists) continue;
      const { connections } = app.data();
      const connection = connections?.stripe;
      if (!connection) continue;
      const change = connection.change;
      const leaseUntil = toMillis(change?.until);
      // deleteMovedConnection holds a mark on a live connection, which is older than the mark.
      const changedAt = change && connection.connected !== true ? leaseUntil - CHANGE_MS : toMillis(connection.connectedAt);
      // Stripe retries out of order and reports event times in whole seconds.
      if (Math.floor(changedAt / 1000) > created) continue;
      if (leaseUntil > now) {
        // An outstanding Secret Manager write can still finish. Keep it fenced.
        if (!change.revoked) tx.update(app.ref, { connections: {
          ...connections, stripe: { ...connection, connected: false, change: { ...change, revoked: true } },
        } });
        continue;
      }
      tx.update(app.ref, { connections: withoutProvider(connections, 'stripe') });
      tx.set(matches[index].ref, withoutProvider(matches[index].data(), 'stripe'));
    }
    return true;
  });
}

/** One provider's state before a change: what members read, and the private row. */
function previousOf(data, accounts, provider) {
  return { connection: liveConnection(data.connections, provider), account: accounts[provider] || null };
}

/** The state a provider holds while this call changes its token. Refuses when another call holds it. */
function changingState(data, provider, at, id) {
  if (connectionChanging(data.connections, at.getTime(), [provider])) {
    throw new ConsoleError(409, 'connection-busy', 'This account is being changed. Try again in a few minutes.');
  }
  return { connected: false, change: { id, until: new Date(at.getTime() + CHANGE_MS) } };
}

const holdsChange = (data, provider, changeId) => data.connections?.[provider]?.change?.id === changeId;

/** End this call's change, leaving `connection`, or no state when it is null. */
async function finishChange({ db }, { orgId, appId, provider, changeId, connection, previousAccount }) {
  return db.runTransaction(async (tx) => {
    const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
    if (!holdsChange(data, provider, changeId)) throw new Error('lost the connection change');
    const revoked = data.connections[provider].change.revoked === true;
    if (revoked) {
      const privateRef = accountsRef(db, appId);
      const accounts = accountsOf(await tx.get(privateRef));
      const restAccounts = withoutProvider(accounts, provider);
      const keepPrevious = previousAccount && previousAccount.accountId !== accounts[provider]?.accountId;
      tx.set(privateRef, keepPrevious ? { ...restAccounts, [provider]: previousAccount } : restAccounts);
    }
    const rest = withoutProvider(data.connections, provider);
    tx.update(ref, { connections: connection && !revoked ? { ...rest, [provider]: connection } : rest });
    return !revoked;
  });
}

/**
 * After a failed Secret Manager call, nothing can show that the token and the
 * state agree: the call may yet finish, so even a read cannot settle it. The
 * connection stops being live, and its mark stays for a full lease, so a late
 * call cannot undo the next change. The private row goes back to the account
 * that may still be connected, so that next change ends it.
 */
async function endAfterFailure({ db, now = Date.now, log = console }, { orgId, appId, provider, previous, changeId }) {
  try {
    await db.runTransaction(async (tx) => {
      const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
      if (!holdsChange(data, provider, changeId)) return;
      const accounts = accountsOf(await tx.get(accountsRef(db, appId)));
      const restAccounts = withoutProvider(accounts, provider);
      const change = { ...data.connections[provider].change, until: new Date(now() + CHANGE_MS) };
      const keepPrevious = previous.account && (!change.revoked || previous.account.accountId !== accounts[provider]?.accountId);
      tx.update(ref, { connections: { ...data.connections, [provider]: { connected: false, change } } });
      tx.set(accountsRef(db, appId), keepPrevious ? { ...restAccounts, [provider]: previous.account } : restAccounts);
    });
  } catch (err) {
    // The change mark is left, which is not live and runs out.
    log.error('console could not end a connection after a failure', provider, err.message);
  }
}

async function startConnection(deps, { body, user }) {
  const { db, now = Date.now, publicUrl } = deps;
  const { orgId, appId } = body;
  const provider = requireProvider(body.provider);
  await requireOwner(db, orgId, user, ONLY_OWNER);
  const { data } = await readApplication((r) => r.get(), db, orgId, appId);
  await requireConnectable(deps, (r) => r.get(), { appId, data, provider });
  const connector = requireConnector(deps, provider);
  await takeSlot(db, {
    key: `connect-${user.uid}`,
    max: STARTS_PER_DAY,
    windowMs: DAY_MS,
    now,
    message: 'You have tried to connect too many times today. Try again tomorrow.',
  });
  const state = randomBytes(32).toString('base64url');
  const at = now();
  await stateRef(db, state).create({
    uid: user.uid, orgId, appId, provider, createdAt: new Date(at), expiresAt: new Date(at + STATE_TTL_MS),
  });
  return { body: { url: connector.authorizeUrl({ state, redirectUri: redirectUri(publicUrl, provider) }) } };
}

const validState = (state) => typeof state === 'string' && Boolean(state) && state.length <= STATE_MAX;

/**
 * Use up the state, whatever happens next. `matches(row)` checks what it was
 * bound to. Every refusal has the same words, so a stranger learns nothing.
 */
async function consumeState({ db, now = Date.now }, state, matches) {
  const refuse = () => new ConsoleError(400, 'state-mismatch', MISMATCH);
  if (!validState(state)) throw refuse();
  const ref = stateRef(db, state);
  const row = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    tx.delete(ref);
    return snap.data();
  });
  if (!row || !matches(row) || !(toMillis(row.expiresAt) > now())) throw refuse();
  return row;
}

function requireCode(code, provider) {
  if (typeof code !== 'string' || !code || code.length > CODE_MAX) {
    throw new ConsoleError(400, 'connection-failed', failedToConnect(provider));
  }
}

async function exchange(deps, { connector, provider, code }) {
  try {
    return await connector.exchangeCode({ code, redirectUri: redirectUri(deps.publicUrl, provider) });
  } catch (err) {
    // The provider made a connection we cannot use, so end it.
    if (err.accountId) await revokeIfUnused(deps, provider, err.accountId, { requireSuccess: true });
    throw failure(502, 'connection-failed', failedToConnect(provider), err);
  }
}

async function completeConnection(deps, { body, user }) {
  const { db } = deps;
  const provider = PROVIDERS.includes(body.provider) ? body.provider : null;
  if (!provider) throw new ConsoleError(400, 'state-mismatch', MISMATCH);
  const { orgId, appId } = await consumeState(deps, body.state, (row) => row.uid === user.uid && row.provider === provider);
  await requireOwner(db, orgId, user, ONLY_OWNER);
  if (body.denied === true) return { body: { connected: false, provider, orgId, appId } };
  requireCode(body.code, provider);
  const connector = requireConnector(deps, provider);
  const first = await readApplication((r) => r.get(), db, orgId, appId);
  await requireConnectable(deps, (r) => r.get(), { appId, data: first.data, provider });

  const answer = await exchange(deps, { connector, provider, code: body.code });
  await storeAnswer(deps, {
    orgId, appId, provider, answer, by: user.uid,
    requireOpen: (get, data) => requireConnectable(deps, get, { appId, data, provider }),
  });
  return { body: { connected: true, provider, orgId, appId } };
}

/**
 * Keep what the provider answered: its token in Secret Manager, then a live
 * connection. `requireOpen(get, data)` throws when the request may not change
 * this connection now. `by` is who connected it. A refusal ends the new
 * connection at the provider unless something else uses the account.
 */
async function storeAnswer(deps, { orgId, appId, provider, answer, by, requireOpen }) {
  const { db, now = Date.now, secrets } = deps;
  const at = new Date(now());
  const changeId = randomBytes(8).toString('hex');
  let previous = null;
  let connection = null;
  try {
    // The state goes first: when the request moved on while the client was
    // on the provider's page, this refuses, and nothing has been stored.
    await db.runTransaction(async (tx) => {
      const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
      await requireOpen((r) => tx.get(r), data);
      const changing = changingState(data, provider, at, changeId);
      const accounts = accountsOf(await tx.get(accountsRef(db, appId)));
      if (provider === 'stripe' && answer.details?.livemode === true) {
        const route = await tx.get(db.collection(STRIPE_ROUTE_COLLECTION).doc(answer.accountId));
        if (route.exists && route.data().appId !== appId) {
          throw new ConsoleError(409, 'locked', 'This Stripe account is already connected to another live site. Connect a different Stripe account.');
        }
      }
      previous = previousOf(data, accounts, provider);
      const same = previous.account?.accountId === answer.accountId;
      const keepEvent = provider === 'eventbrite' ? { event: same ? previous.connection?.event ?? null : null } : {};
      const keepOrganization = same && previous.account.eventOrganizationId ? { eventOrganizationId: previous.account.eventOrganizationId } : {};
      const mode = provider === 'stripe' ? { livemode: answer.details.livemode } : {};
      connection = { connected: true, displayName: answer.displayName, ...answer.details, ...keepEvent, connectedAt: at };
      tx.update(ref, { connections: { ...data.connections, [provider]: changing }, updatedAt: at, updatedBy: by });
      tx.set(accountsRef(db, appId), { ...accounts, [provider]: { accountId: answer.accountId, connectedBy: by, ...mode, ...keepOrganization } });
    });
  } catch (err) {
    await revokeIfUnused(deps, provider, answer.accountId, { requireSuccess: true });
    throw err;
  }

  try {
    await secrets.writeSecret(connectionSecretId(appId, provider), answer.token);
  } catch (err) {
    await endAfterFailure(deps, { orgId, appId, provider, previous, changeId });
    await revokeIfUnused(deps, provider, answer.accountId, { requireSuccess: true });
    throw failure(502, 'connection-failed', `We could not connect your ${PROVIDER_NAMES[provider]} account. Try again in a few minutes.`, err);
  }

  try {
    if (!(await finishChange(deps, { orgId, appId, provider, changeId, connection, previousAccount: previous.account }))) {
      throw new Error('Stripe ended the connection while the credential was being stored.');
    }
  } catch (err) {
    // The token was stored, but the Console did not confirm a live connection.
    throw failure(502, 'connection-failed', failedToConnect(provider), err);
  }

  // Connecting a different account ends the older one, when nothing else uses it.
  const older = previous.account?.accountId;
  if (older && older !== answer.accountId) await revokeIfUnused(deps, provider, older, { releasingAppId: appId });
  if (provider === 'stripe') await releaseStripeRoutesOrRecord(deps, appId);
}

/**
 * End a built site's Stripe connection. The site runs on the token the build
 * moved to its project, so only Stripe can stop it. The state clears only
 * after Stripe answers, and a failure leaves the connection as it was. The
 * site's copy of the token stays, and stops working.
 */
async function endBuiltConnection(deps, { orgId, appId, provider, user }) {
  const { db, connectors, now = Date.now, log = console } = deps;
  const at = new Date(now());
  const changeId = randomBytes(8).toString('hex');
  let previous = null;
  let reply = null;
  await db.runTransaction(async (tx) => {
    const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
    if (!BUILT_STATUSES.includes(data.status)) throw new ConsoleError(409, 'locked', stillBuilding);
    const changing = changingState(data, provider, at, changeId);
    previous = previousOf(data, accountsOf(await tx.get(accountsRef(db, appId))), provider);
    const connections = withoutProvider(data.connections, provider);
    tx.update(ref, { connections: { ...connections, [provider]: changing }, updatedAt: at, updatedBy: user.uid });
    reply = connectionsReply(deps, data, connections);
  });
  const accountId = previous.account?.accountId;
  const restore = () => finishChange(deps, { orgId, appId, provider, changeId, connection: previous.connection });
  if (accountId) {
    try {
      // Stripe ends the connection for every site on the account, so one Owner cannot do that for another site.
      const [users, route] = await Promise.all([
        db.collection(ACCOUNT_COLLECTION).where(`${provider}.accountId`, '==', accountId).limit(2).get(),
        db.collection(STRIPE_ROUTE_COLLECTION).doc(accountId).get(),
      ]);
      if (users.docs.some((doc) => doc.id !== appId) || (route.exists && route.data().appId !== appId)) {
        throw new ConsoleError(409, 'account-shared', `Another event site uses this ${PROVIDER_NAMES[provider]} account, so disconnecting here would stop that site too. Ask ${hostName()} for help.`);
      }
      if (!connectors?.[provider]) throw new Error('not set up');
      await connectors[provider].revoke(accountId);
    } catch (err) {
      await restore().catch((failed) => log.error('console could not restore a connection', provider, failed.message));
      if (err instanceof ConsoleError) throw err;
      throw failure(502, 'disconnect-failed', `We could not disconnect your ${PROVIDER_NAMES[provider]} account. Try again in a few minutes.`, err);
    }
  }
  // The connection is over. If these fail, a mark only runs out, and a second try finds Stripe already ended.
  try {
    await db.runTransaction(async (tx) => {
      tx.set(accountsRef(db, appId), withoutProvider(accountsOf(await tx.get(accountsRef(db, appId))), provider));
    });
    await finishChange(deps, { orgId, appId, provider, changeId, connection: null });
  } catch (err) {
    log.error('console could not finish a disconnect', provider, err.message);
  }
  await releaseStripeRoutesOrRecord(deps, appId);
  return { body: { ...reply, revoked: Boolean(accountId), shared: false } };
}

/**
 * What a built site's Stripe disconnect would interrupt, for the Owner's
 * confirmation. Stripe answers for its newest Checkout Sessions; the next
 * event day comes from the request. A Stripe failure leaves `checkouts` null.
 */
async function stripeDisconnectContext(deps, { body, user }) {
  const { db, connectors, now = Date.now, log = console } = deps;
  const { orgId, appId } = body;
  await requireOwner(db, orgId, user, ONLY_OWNER);
  const { data } = await readApplication((r) => r.get(), db, orgId, appId);
  if (!BUILT_STATUSES.includes(data.status)) throw new ConsoleError(409, 'locked', stillBuilding);
  const today = new Date(now()).toISOString().slice(0, 10);
  const nextEventDay = withDefaults(data.answers).event.days.map((day) => day.date).filter((date) => date >= today).sort()[0] || null;
  const accountId = accountsOf(await accountsRef(db, appId).get()).stripe?.accountId;
  let checkouts = null;
  if (accountId && connectors?.stripe?.recentCheckouts) {
    try {
      checkouts = await connectors.stripe.recentCheckouts(accountId);
    } catch (err) {
      log.error('console could not read recent Stripe checkouts', err.message);
    }
  }
  return { body: { nextEventDay, checkouts } };
}

async function disconnectAccount(deps, { body, user }) {
  const { db, now = Date.now, secrets, log = console } = deps;
  const { orgId, appId } = body;
  const provider = requireProvider(body.provider);
  await requireOwner(db, orgId, user, ONLY_OWNER);
  if (provider === 'stripe') {
    const { data: current } = await readApplication((r) => r.get(), db, orgId, appId);
    if (BUILT_STATUSES.includes(current.status)) {
      if (body.confirmation !== 'DISCONNECT') throw new ConsoleError(400, 'confirmation-required', 'Type DISCONNECT to end Stripe access for this site.');
      return endBuiltConnection(deps, { orgId, appId, provider, user });
    }
  }
  const at = new Date(now());
  const changeId = randomBytes(8).toString('hex');
  let previous = null;
  let reply = null;
  await db.runTransaction(async (tx) => {
    const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
    const closed = CLOSED.includes(data.status);
    if (!closed) requireChangeable(data);
    const changing = changingState(data, provider, at, changeId);
    const accounts = accountsOf(await tx.get(accountsRef(db, appId)));
    previous = previousOf(data, accounts, provider);
    const connections = withoutProvider(data.connections, provider);
    // A closed request is still deleted 90 days after its last real change.
    tx.update(ref, { connections: { ...connections, [provider]: changing }, ...(closed ? {} : { updatedAt: at, updatedBy: user.uid }) });
    tx.set(accountsRef(db, appId), withoutProvider(accounts, provider));
    reply = connectionsReply(deps, data, connections);
  });
  try {
    await secrets.deleteSecret(connectionSecretId(appId, provider));
  } catch (err) {
    await endAfterFailure(deps, { orgId, appId, provider, previous, changeId });
    throw failure(502, 'disconnect-failed', `We could not disconnect your ${PROVIDER_NAMES[provider]} account. Try again in a few minutes.`, err);
  }
  // The token is gone. A mark left behind only runs out.
  await finishChange(deps, { orgId, appId, provider, changeId, connection: null })
    .catch((err) => log.error('console could not finish a disconnect', provider, err.message));
  const ended = previous.account?.accountId
    ? await revokeIfUnused(deps, provider, previous.account.accountId, { releasingAppId: appId })
    : { revoked: false, shared: false };
  if (provider === 'stripe') await releaseStripeRoutesOrRecord(deps, appId);
  return { body: { ...reply, ...ended } };
}

/** The Owner's Eventbrite events, read with the stored token. */
async function readEventbriteEvents(deps, { orgId, appId, user }) {
  const { db, secrets } = deps;
  await requireOwner(db, orgId, user, ONLY_OWNER);
  const { data } = await readApplication((r) => r.get(), db, orgId, appId);
  await requireConnectable(deps, (r) => r.get(), { appId, data, provider: 'eventbrite' });
  const connector = requireConnector(deps, 'eventbrite');
  const refusal = 'We could not read your Eventbrite events. Try again, or connect your account again.';
  if (!liveConnection(data.connections, 'eventbrite')) throw new ConsoleError(409, 'not-connected', 'Connect your Eventbrite account first.');
  try {
    const token = await secrets.readSecret(connectionSecretId(appId, 'eventbrite'));
    if (!token) throw new Error('no stored connection');
    return await connector.listEvents(token);
  } catch (err) {
    throw failure(502, 'events-failed', refusal, err);
  }
}

async function listEventbriteEvents(deps, { body, user }) {
  const events = await readEventbriteEvents(deps, { orgId: body.orgId, appId: body.appId, user });
  return { body: { events: events.map(({ id, name, start }) => ({ id, name, start })) } };
}

async function chooseEventbriteEvent(deps, { body, user }) {
  const { db, now = Date.now } = deps;
  const { orgId, appId, eventId } = body;
  if (typeof eventId !== 'string' || !EVENT_ID.test(eventId)) throw new ConsoleError(400, 'bad-request', 'Choose your Eventbrite event.');
  // Only an event this account really has. The browser's word is not enough.
  // Read first: the check below refuses an event read from an earlier account.
  const accountId = accountsOf(await accountsRef(db, appId).get()).eventbrite?.accountId;
  const events = await readEventbriteEvents(deps, { orgId, appId, user });
  const event = events.find((candidate) => candidate.id === eventId);
  if (!event) throw new ConsoleError(400, 'bad-request', 'We could not find that event in your Eventbrite account.');
  const at = new Date(now());
  let reply = null;
  await db.runTransaction(async (tx) => {
    const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
    await requireConnectable(deps, (r) => tx.get(r), { appId, data, provider: 'eventbrite' });
    const connection = liveConnection(data.connections, 'eventbrite');
    if (!connection) throw new ConsoleError(409, 'not-connected', 'Connect your Eventbrite account first.');
    const accounts = accountsOf(await tx.get(accountsRef(db, appId)));
    if (accounts.eventbrite?.accountId !== accountId) {
      throw new ConsoleError(409, 'account-changed', 'Your Eventbrite account changed. Choose your event again.');
    }
    const { organizationId, ...shown } = event;
    const connections = { ...data.connections, eventbrite: { ...connection, event: shown } };
    tx.update(ref, { connections, updatedAt: at, updatedBy: user.uid });
    tx.set(accountsRef(db, appId), { ...accounts, eventbrite: { ...accounts.eventbrite, eventOrganizationId: organizationId } });
    reply = connectionsReply(deps, data, connections);
  });
  return { body: reply };
}

/**
 * For the site builder (ADR 0007): one connection's token and state.
 *
 * @param {{ db: object, secrets: { readSecret: Function } }} deps
 * @returns {Promise<{ token: string, connection: object }|null>} null when it is
 *   not connected or holds no token. `connection.accountId` is
 *   EVENT_STRIPE_ACCOUNT_ID, `connection.livemode` sets EVENT_STRIPE_MODE,
 *   `connection.event.id` is Eventbrite's EVENT_TICKETING_EVENT_ID, and
 *   `connection.eventOrganizationId` is the organization that holds that event.
 */
async function readStoredConnection({ db, secrets }, appId, provider) {
  const snap = await db.collection('applications').doc(appId).get();
  const connection = liveConnection(snap.exists ? snap.data().connections : null, provider);
  const account = accountsOf(await accountsRef(db, appId).get())[provider];
  if (!connection || !account) return null;
  const token = await secrets.readSecret(connectionSecretId(appId, provider));
  return token ? { token, connection: { ...connection, ...account } } : null;
}

/**
 * For the site builder, after it has moved the token to the event's project:
 * delete the console's copy. It does not revoke, because the token keeps
 * working on the client's site. The Firestore state stays, and its private
 * row is what tells a later disconnect elsewhere that the site still uses
 * the account, so never delete that row here. Safe to repeat.
 */
async function deleteStoredConnection({ secrets }, appId, provider) {
  await secrets.deleteSecret(connectionSecretId(appId, provider));
}

/**
 * For a built site's new key: delete the console's copy after the move. An
 * Owner can connect again while the move runs, and the newer key goes to the
 * same secret. So this deletes only for the `connection` that the move read,
 * and it holds the change mark, so storeAnswer refuses until it is done. A
 * delete that fails may yet finish, so its mark stays for the full lease.
 * @returns {Promise<boolean>} false when a newer connection owns the copy
 */
async function deleteMovedConnection({ db, secrets, now }, { orgId, appId, provider, connection }) {
  const changeId = randomBytes(8).toString('hex');
  let current = null;
  const held = await db.runTransaction(async (tx) => {
    const { ref, data } = await readApplication((r) => tx.get(r), db, orgId, appId);
    current = liveConnection(data.connections, provider);
    if (!current) throw new Error('Stripe ended the connection during the move');
    if (toMillis(current.connectedAt) !== toMillis(connection.connectedAt)) return false;
    const { change } = changingState(data, provider, new Date(now()), changeId);
    tx.update(ref, { connections: { ...data.connections, [provider]: { ...current, change } } });
    return true;
  });
  if (!held) return false;
  await deleteStoredConnection({ secrets }, appId, provider);
  const { change, ...settled } = current;
  if (!(await finishChange({ db }, { orgId, appId, provider, changeId, connection: settled }))) {
    throw new Error('Stripe ended the connection during the move');
  }
  return true;
}

/**
 * Inside the transaction that deletes a request: read its private row. The
 * caller then calls recordTokenDeletion with the result, after its other reads.
 */
async function readConnectedAccounts(tx, db, appId) {
  const [row, pending] = await Promise.all([tx.get(accountsRef(db, appId)), tx.get(db.collection(DELETION_COLLECTION).doc(appId))]);
  const accounts = accountsOf(row);
  const connected = PROVIDERS.filter((provider) => accounts[provider]?.accountId)
    .map((provider) => ({ provider, accountId: accounts[provider].accountId }));
  // Closing moved its accounts to a deletion row, and a later delete must not lose them.
  return [...(pending.exists ? pending.data().connected || [] : []), ...connected];
}

/** The same transaction: leave a row, so its tokens are still found when the request is gone. */
function recordTokenDeletion(tx, db, appId, connected, at) {
  tx.set(db.collection(DELETION_COLLECTION).doc(appId), { connected, at });
}

/**
 * After that transaction: delete the tokens, end each connection nothing else
 * uses, release its routes, then delete the row. Unfinished token or route
 * cleanup leaves the row for retention to retry. A failed revoke is logged. Safe to repeat.
 */
async function deleteRecordedTokens(deps, appId, connected) {
  for (const provider of PROVIDERS) await deps.secrets.deleteSecret(connectionSecretId(appId, provider));
  for (const { provider, accountId } of connected) await revokeIfUnused(deps, provider, accountId, { releasingAppId: appId });
  if (await releaseStripeRoutes(deps, appId)) await deps.db.collection(DELETION_COLLECTION).doc(appId).delete();
}

/** Try again for the rows an earlier delete or route release left. Each failure is logged; the next run tries again. */
async function retryTokenDeletions(deps, batchSize) {
  const { db, log = console } = deps;
  try {
    const snap = await db.collection(DELETION_COLLECTION).limit(batchSize).get();
    for (const doc of snap.docs) {
      await (doc.data().routesOnly ? releaseStripeRoutes(deps, doc.id, { clearRetry: true }) : deleteRecordedTokens(deps, doc.id, doc.data().connected || []))
        .catch((err) => log.error('console could not delete stored tokens', doc.id, err.message));
    }
  } catch (err) {
    log.error('console could not read the tokens left to delete', err.message);
  }
}

/** Delete state rows nobody came back for. A failure is logged; the next run tries again. */
async function sweepExpiredStates({ db, log = console }, at, batchSize) {
  try {
    for (;;) {
      const snap = await db.collection(STATE_COLLECTION).where('expiresAt', '<=', new Date(at)).limit(batchSize).get();
      if (snap.docs.length === 0) return;
      const batch = db.batch();
      for (const doc of snap.docs) batch.delete(doc.ref);
      await batch.commit();
      if (snap.docs.length < batchSize) return;
    }
  } catch (err) {
    log.error('console could not clear expired connection states', err.message);
  }
}

module.exports = {
  ACCOUNT_COLLECTION,
  DELETION_COLLECTION,
  MISMATCH,
  STARTS_PER_DAY,
  STATE_COLLECTION,
  STATE_TTL_MS,
  chooseEventbriteEvent,
  completeConnection,
  connectionSecretId,
  consumeState,
  deleteRecordedTokens,
  deleteMovedConnection,
  deleteStoredConnection,
  disconnectAccount,
  exchange,
  redirectUri,
  requireCode,
  requireConnector,
  revokeIfUnused,
  stateRef,
  storeAnswer,
  stripeDisconnectContext,
  listEventbriteEvents,
  readConnectedAccounts,
  readStoredConnection,
  recordStripeDeauthorization,
  recordTokenDeletion,
  retryTokenDeletions,
  startConnection,
  sweepExpiredStates,
  validState,
};
