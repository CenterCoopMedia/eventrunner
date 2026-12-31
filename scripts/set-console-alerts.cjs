'use strict';

// Writes `console_config/alerts` from the console Environment on each deploy.
// The addresses come from a secret, and this prints a count only: the log is public.
/** Writes `agentEmails` when the secret is set, and answers how many addresses it wrote. */
async function setConsoleAlerts({ db, env }) {
  const agentEmails = (env.CONSOLE_AGENT_ALERT_EMAILS || '').split(',').map((item) => item.trim()).filter(Boolean);
  if (agentEmails.length) await db.collection('console_config').doc('alerts').set({ agentEmails }, { merge: true });
  return agentEmails.length;
}

if (require.main === module) {
  const { initializeApp } = require('firebase-admin/app');
  const { getFirestore } = require('firebase-admin/firestore');
  const projectId = process.env.CONSOLE_PROJECT_ID;
  if (!projectId) throw new Error('CONSOLE_PROJECT_ID is required');
  initializeApp({ projectId });
  setConsoleAlerts({ db: getFirestore(), env: process.env }).then((count) => console.log(`console_config/alerts: ${count} agent addresses written`))
    .catch((err) => { console.error(`Writing console_config/alerts failed (code ${err?.code ?? 'unknown'}). Deployment stopped.`); process.exitCode = 1; });
}
module.exports = { setConsoleAlerts };
