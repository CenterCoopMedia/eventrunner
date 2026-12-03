'use strict';

// Writes `console_config/alerts` from the console Environment on each deploy.
// The addresses come from a secret, and this prints counts only: the log is public.
const FIELDS = Object.freeze({ agentEmails: 'CONSOLE_AGENT_ALERT_EMAILS', skipOrderCheck: 'CONSOLE_SKIP_ORDER_CHECK' });

/** Writes only the fields whose value is set, and answers the stored count of each. */
async function setConsoleAlerts({ db, env }) {
  const values = Object.entries(FIELDS)
    .map(([field, name]) => [field, (env[name] || '').split(',').map((item) => item.trim()).filter(Boolean)])
    .filter(([, list]) => list.length);
  if (!values.length) return {};
  const ref = db.collection('console_config').doc('alerts');
  await ref.set(Object.fromEntries(values), { merge: true });
  const stored = (await ref.get()).data();
  return Object.fromEntries(values.map(([field]) => [field, stored[field].length]));
}

if (require.main === module) {
  const { initializeApp } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  const projectId = process.env.CONSOLE_PROJECT_ID;
  if (!projectId) throw new Error('CONSOLE_PROJECT_ID is required');
  initializeApp({ projectId });
  setConsoleAlerts({ db: getFirestore(), env: process.env }).then((counts) => console.log(`console_config/alerts written: ${JSON.stringify(counts)}`))
    .catch((err) => { console.error(`Writing console_config/alerts failed (code ${err?.code ?? 'unknown'}). Deployment stopped.`); process.exitCode = 1; });
}
module.exports = { setConsoleAlerts };
