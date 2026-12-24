'use strict';

/**
 * Which client site is calling (ADR 0007). A site's server sends a Google
 * identity token of its own runtime account, made for SITE_AUDIENCE. Google
 * signs it, so no secret is shared, and only code in that site's project can
 * get one.
 *
 * The account is the project's default compute account, whose address starts
 * with the project number (scripts/provision-client.cjs deploys every function
 * with it). The build record has the same number in its Firebase web app id,
 * `1:<project number>:web:<id>`.
 *
 * Every refusal reads the same, and the reason is only in the log, without
 * the number or the address.
 */

const { ConsoleError } = require('./http.cjs');
const { BUILD_COLLECTION } = require('./buildState.cjs');
const { BUILT_STATUSES } = require('./connectionState.cjs');

const SITE_AUDIENCE = 'eventrunner-console-site';
const RUNTIME_ACCOUNT = /^([0-9]{1,20})-compute@developer\.gserviceaccount\.com$/;

/**
 * Google's own check of the signature, issuer, audience and expiry.
 * @returns {(token: string) => Promise<object>} the token's claims
 */
function googleTokenVerifier() {
  const { OAuth2Client } = require('google-auth-library');
  const client = new OAuth2Client();
  return async (token) => (await client.verifyIdToken({ idToken: token, audience: SITE_AUDIENCE })).getPayload();
}

/** @returns {Promise<{ appId: string, orgId: string, app: object, build: object }>} the built site that sent `token` */
async function requireSite({ db, verifySiteToken, log = console }, token) {
  const refuse = (why) => {
    log.warn('console refused a site call:', why);
    return new ConsoleError(401, 'unauthorized', 'We could not confirm which site this is.');
  };
  if (!token) throw refuse('no token');
  let claims;
  try {
    claims = await verifySiteToken(token);
  } catch {
    throw refuse('Google did not accept the token');
  }
  const number = claims?.email_verified === true && RUNTIME_ACCOUNT.exec(claims.email || '')?.[1];
  if (!number) throw refuse('not a runtime account');
  // `;` is the character after `:`, so this reads exactly the ids of that project.
  const builds = await db.collection(BUILD_COLLECTION)
    .where('resources.webAppId', '>=', `1:${number}:web:`).where('resources.webAppId', '<', `1:${number}:web;`).limit(2).get();
  if (builds.docs.length !== 1) throw refuse(`${builds.docs.length} build records match`);
  const [record] = builds.docs;
  const app = await db.collection('applications').doc(record.id).get();
  if (record.data().state !== 'done' || !BUILT_STATUSES.includes(app.data()?.status)) throw refuse('the site is not built');
  return { appId: record.id, orgId: app.data().orgId, app: app.data(), build: record.data() };
}

module.exports = { SITE_AUDIENCE, googleTokenVerifier, requireSite };
