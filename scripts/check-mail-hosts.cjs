'use strict';

/**
 * Lists, for each built client site, whether the host of every address people
 * write to can receive mail. It reads the console's requests, and
 * config/event and config/organizer in each site's project. It writes nothing
 * and prints setting names, never an address. Addresses typed into page
 * content are not checked.
 *
 *   CONSOLE_PROJECT_ID=... node scripts/check-mail-hosts.cjs
 *
 * It exits 1 when a setting cannot receive mail or a site could not be read.
 */

const { CONSOLE_REQUEST_GROUPS } = require('shared/consoleRequest');
const { MAIL_SETTINGS, receivesMail } = require('shared/mailHost');

const ANSWERS = { yes: 'yes', no: 'NO', unknown: 'unknown (DNS did not answer)' };

/** `[setting, 'yes'|'no'|'unknown']` for each address the site has set. */
async function siteMailSettings({ db, receives }) {
  const rows = [];
  for (const [docId, paths] of Object.entries(MAIL_SETTINGS)) {
    const doc = (await db.collection('config').doc(docId).get()).data();
    for (const path of paths) {
      const address = path.split('.').reduce((value, key) => value?.[key], doc);
      if (address) rows.push([`${docId}.${path}`, await receives(address)]);
    }
  }
  return rows;
}

/** @returns {Promise<number>} the exit code */
async function checkMailHosts({ db, clientDb, receives = receivesMail, log = console }) {
  const built = await Promise.all(CONSOLE_REQUEST_GROUPS.built.map((status) => db.collection('applications').where('status', '==', status).get()));
  let problems = 0;
  for (const app of built.flatMap((snap) => snap.docs)) {
    try {
      const projectId = (await db.collection('console_builds').doc(app.id).get()).data()?.resources?.projectId;
      if (!projectId) throw new Error('the build record has no project');
      for (const [setting, answer] of await siteMailSettings({ db: clientDb(projectId), receives })) {
        if (answer === 'no') problems += 1;
        log.log(`${app.id} ${setting}: receives mail: ${ANSWERS[answer]}`);
      }
    } catch (err) {
      problems += 1;
      // A database error can quote what it read, so only its code is printed.
      log.error(`${app.id} could not be read: ${err.code ?? 'no build project'}`);
    }
  }
  return problems > 0 ? 1 : 0;
}

if (require.main === module) {
  const { applicationDefault, initializeApp } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  const consoleProject = process.env.CONSOLE_PROJECT_ID;
  if (!consoleProject) throw new Error('CONSOLE_PROJECT_ID is required');
  const credential = applicationDefault();
  const dbFor = (projectId) => getFirestore(initializeApp({ credential, projectId }, projectId));
  checkMailHosts({ db: dbFor(consoleProject), clientDb: dbFor })
    .then((code) => process.exit(code))
    .catch((err) => { console.error(`The mail host check failed: ${err.code ?? 'unknown error'}`); process.exit(1); });
}

module.exports = { checkMailHosts };
