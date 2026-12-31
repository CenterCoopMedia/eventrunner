'use strict';

const DEFAULT_BILLING_PROJECT_LIMIT = 5;
const AGREEMENT_BILLING_WARNING = 'The Console could not list linked projects when the owner accepted the agreement. Check the Console runtime account’s billing access.';
const BILLING = 'https://cloudbilling.googleapis.com/v1';

function capacityNoticeRef(db, appId) {
  return db.collection('console_rate_limits').doc(`billing-capacity-${appId}`);
}

/** Count all linked projects, including projects outside the client folder. */
async function readBillingCapacity({ getAccessToken, fetch }, { billingAccount, billingProjectLimit, projectId }) {
  const { access_token: token } = await getAccessToken();
  const url = new URL(`${BILLING}/billingAccounts/${encodeURIComponent(billingAccount)}/projects`);
  const projects = new Set();
  const pages = new Set();
  for (;;) {
    // End a stalled provider read so the agreement can still proceed (#2920).
    const response = await fetch(url.href, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      throw Object.assign(new Error(`Cloud Billing project list returned HTTP ${response.status}`), { status: response.status });
    }
    const { projectBillingInfo = [], nextPageToken } = await response.json();
    if (!Array.isArray(projectBillingInfo) || projectBillingInfo.some((project) => typeof project?.projectId !== 'string' || !project.projectId)) {
      throw new Error('Cloud Billing returned an incomplete project list');
    }
    for (const { projectId: id } of projectBillingInfo) projects.add(id);
    if (!nextPageToken) break;
    if (typeof nextPageToken !== 'string' || pages.has(nextPageToken)) throw new Error('Cloud Billing returned an invalid project list page token');
    pages.add(nextPageToken);
    url.searchParams.set('pageToken', nextPageToken);
  }
  return { used: projects.size, limit: billingProjectLimit ?? DEFAULT_BILLING_PROJECT_LIMIT, needed: projects.has(projectId) ? 0 : 1 };
}

module.exports = { AGREEMENT_BILLING_WARNING, DEFAULT_BILLING_PROJECT_LIMIT, capacityNoticeRef, readBillingCapacity };
