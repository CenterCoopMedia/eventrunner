'use strict';

/**
 * "Report a problem" relay. The console and each client site's admin panel
 * post here; the report goes on to the operator's triage service, which
 * sends it to the operator in Telegram with File, File + fix and Ignore.
 * The Console keeps a private receipt for 30 days. It includes the verified
 * reporter address so operators can follow up when the relay is unavailable.
 *
 * The caller must be signed in, with a verified email, to the console or to
 * a client site this console built (or one named in CONSOLE_REPORT_PROJECTS
 * for a site from before the console). A client site's ID token is checked
 * against that site's own Firebase project.
 *
 * The browser sends only named fields. Text is trimmed and bounded here;
 * the triage service checks it again and never puts the reporter's email or
 * the browser messages in a public issue.
 */

const crypto = require('node:crypto');
const { ConsoleError, sendError } = require('./http.cjs');
const { takeSlot } = require('./rateLimit.cjs');
const { sendReporterUpdate, storeProblemReportReceipt } = require('./problemReportReceipts.cjs');
const {
  SIGNED_IN_SCREENSHOT_MIB, ScreenshotError, readScreenshots, renderScreenshots, screenshotBodyBytes, screenshotWireBytes,
} = require('shared/screenshots');
const { BUILD_COLLECTION } = require('./buildRetry.cjs');
const { notifySubmissionOnce } = require('shared/operatorAlert');
const { configList, notifyProblemReport } = require('./applicationStatus.cjs');

const CATEGORIES = Object.freeze(['bug', 'suggestion', 'question']);
const LEVELS = Object.freeze(['log', 'info', 'warn', 'error']);
const MIN_DESCRIPTION = 10;
const MAX_DESCRIPTION = 4000;
const MAX_LOGS = 50;
const MAX_LOG_MESSAGE = 1000;
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const VERSION_RE = /^[A-Za-z0-9._-]{0,64}$/;
// Requests whose build has begun: a project may exist. Not the same set as
// the shared `built` group, which is only sites that answer at their address.
const BUILD_BEGAN_STATUSES = Object.freeze(['building', ...require('shared/consoleRequest').CONSOLE_REQUEST_GROUPS.built]);
const HOUR = 60 * 60 * 1000;
const PER_HOUR = 10;
const INTAKE_TIMEOUT_MS = 15000;

/**
 * An origin a report may come from: any https origin on the default port, or
 * one in CONSOLE_ALLOWED_ORIGINS (a local dev server). Client sites can run on
 * their own domains, which this console does not record. The request carries
 * its Firebase ID token in the Authorization header and no cookie, and the
 * token must belong to a project this console knows, so a host list here would
 * only refuse real client sites.
 */
function reportOriginAllowed(origin, extra = []) {
  if (typeof origin !== 'string') return false;
  if (extra.includes(origin)) return true;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && !url.port && url.origin === origin;
}

/** A page address the triage service will accept: https, a report origin, no query. */
function cleanPageUrl(raw, extraOrigins = []) {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password || !reportOriginAllowed(url.origin, extraOrigins)) return null;
  url.search = '';
  url.hash = '';
  return url.toString();
}

/** Strip values that look like credentials or addresses out of a browser message. */
function redact(text) {
  return text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [removed]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g, '[token removed]')
    .replace(/\b(key|token|secret|password|apikey|api_key|oobCode|code)=([^&\s"']+)/gi, '$1=[removed]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email removed]');
}

function cleanLogs(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-MAX_LOGS).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const level = LEVELS.includes(entry.level) ? entry.level : 'log';
    const message = typeof entry.message === 'string' ? redact(entry.message).slice(0, MAX_LOG_MESSAGE) : '';
    return message ? [{ level, message }] : [];
  });
}

/**
 * The report to forward, or a ConsoleError naming the field to fix.
 * @returns {{ category, description, url, version, consoleLogs }}
 */
function readReport(body, extraOrigins = []) {
  const category = CATEGORIES.includes(body.category) ? body.category : null;
  if (!category) throw Object.assign(new ConsoleError(400, 'bad-request', 'Choose what kind of report this is.'), { field: 'category' });
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  if (description.length < MIN_DESCRIPTION || description.length > MAX_DESCRIPTION) {
    throw Object.assign(new ConsoleError(400, 'bad-request',
      `Describe the problem in ${MIN_DESCRIPTION} to ${MAX_DESCRIPTION} characters.`), { field: 'description' });
  }
  const url = cleanPageUrl(body.url, extraOrigins);
  const version = typeof body.version === 'string' && VERSION_RE.test(body.version) ? body.version : '';
  if (!url) throw new ConsoleError(400, 'bad-request', 'The report could not be read. Reload the page and try again.');
  return { category, description, url, version, consoleLogs: cleanLogs(body.consoleLogs) };
}

/** The unverified `aud` of a Firebase ID token: which project to check it against. */
function tokenProject(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.aud === 'string' && PROJECT_ID_RE.test(payload.aud) ? payload.aud : null;
  } catch {
    return null;
  }
}

// The built projects, read at most once per PROJECTS_TTL_MS per instance, so
// a stream of unsigned tokens cannot turn into a stream of database reads.
const PROJECTS_TTL_MS = 5 * 60 * 1000;
let builtProjects = { at: -Infinity, ids: new Set(), db: null };

const REGION_RE = /^[a-z]+-[a-z]+\d+$/;

/**
 * Each client site this console started building: its request, project, functions
 * region, and whether its build finished (`deployed`), so its functions exist.
 */
async function readBuiltSites(db) {
  const snap = await db.collection('applications').where('status', 'in', BUILD_BEGAN_STATUSES).get();
  const sites = await Promise.all(snap.docs.map(async (doc) => {
    const settings = doc.data().review?.settings || {};
    const record = (await db.collection(BUILD_COLLECTION).doc(doc.id).get()).data() || {};
    const resources = record.resources || {};
    const region = resources.region || settings.region;
    return {
      appId: doc.id,
      projectId: resources.projectId || settings.projectId,
      region: REGION_RE.test(region || '') ? region : 'us-central1',
      deployed: record.state === 'done',
    };
  }));
  return sites.filter(({ projectId }) => typeof projectId === 'string' && PROJECT_ID_RE.test(projectId));
}

// Sites from before the console (CONSOLE_REPORT_PROJECTS) all run in the default region.
const LEGACY_REGION = 'us-central1';

/**
 * Every client site the email-reconcile workflow's checks ask, in project order.
 * A site whose first build has not finished has no functions yet. One in
 * `skipOrderCheck` is never deployed to again, so it can never have a new check.
 */
async function clientSites({ db, extraProjects = [] }) {
  const sites = new Map(extraProjects.map((projectId) => [projectId, { projectId, region: LEGACY_REGION, appId: null }]));
  for (const { deployed, ...site } of await readBuiltSites(db)) if (deployed) sites.set(site.projectId, site);
  for (const projectId of await configList(db, 'alerts', 'skipOrderCheck')) sites.delete(projectId);
  return [...sites.values()].sort((a, b) => a.projectId.localeCompare(b.projectId));
}

async function readBuiltProjects(db) {
  return new Set((await readBuiltSites(db)).map(({ projectId }) => projectId));
}

/** True when this console built a site in that project, or the operator listed it. */
async function knownClientProject(db, projectId, extraProjects, now = Date.now) {
  if (extraProjects.includes(projectId)) return true;
  const at = now();
  if (builtProjects.db !== db || at - builtProjects.at >= PROJECTS_TTL_MS) {
    builtProjects = { at, ids: await readBuiltProjects(db), db };
  }
  return builtProjects.ids.has(projectId);
}

/**
 * The verified reporter. `authFor(projectId)` returns an Auth for a client
 * project; the console's own Auth checks console tokens with revocation.
 */
async function verifyReporter({ auth, authFor, db, consoleProject, extraProjects, now }, token) {
  const project = token ? tokenProject(token) : null;
  if (!project) return null;
  let decoded = null;
  try {
    if (project === consoleProject) {
      decoded = await auth.verifyIdToken(token, true);
    } else if (await knownClientProject(db, project, extraProjects, now)) {
      decoded = await authFor(project).verifyIdToken(token);
    }
  } catch {
    decoded = null;
  }
  const email = typeof decoded?.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  if (!decoded?.uid || !email || decoded.email_verified !== true) return null;
  return { uid: decoded.uid, email, project };
}

/** Post one report to the triage service. Throws on any refusal. */
async function forwardReport({ fetch, intake }, payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INTAKE_TIMEOUT_MS);
  try {
    const res = await fetch(intake.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${intake.secret}`,
        'CF-Access-Client-Id': intake.accessId,
        'CF-Access-Client-Secret': intake.accessSecret,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.success !== true || typeof body.id !== 'string') {
      throw new Error(`triage service answered ${res.status}`);
    }
    return body.id;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The onRequest handler body. CORS is answered by the caller.
 * deps: { auth, authFor, db, fetch, intake: { url, secret, accessId, accessSecret },
 *   consoleProject, extraProjects, syntheticReporters (`<project>:<uid>`), now, log }
 */
function reportProblemHandler(deps) {
  const log = deps.log || console;
  const now = deps.now || Date.now;
  const render = deps.render || ((screenshots) => renderScreenshots(screenshots, require('sharp'), 12_000_000));
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.set('Allow', 'POST');
      sendError(res, 405, 'method-not-allowed', 'Use POST.');
      return;
    }
    const raw = typeof req.get === 'function' ? req.get('Authorization') : req.headers?.authorization;
    const token = typeof raw === 'string' ? (raw.match(/^Bearer\s+(\S+)$/i) || [])[1] : null;
    const reporter = await verifyReporter(deps, token);
    if (!reporter) {
      sendError(res, 401, 'unauthorized', 'Sign in to send a report.');
      return;
    }
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      sendError(res, 400, 'bad-request', 'The request is not valid.');
      return;
    }
    const maxTextBytes = 96 * 1024;
    if (req.rawBody?.length > maxTextBytes + screenshotWireBytes(SIGNED_IN_SCREENSHOT_MIB) ||
        screenshotBodyBytes(body) > maxTextBytes) {
      sendError(res, 413, 'payload-too-large', 'The report is too large.');
      return;
    }
    try {
      const report = readReport(body, deps.extraOrigins || []);
      const screenshots = readScreenshots(body.screenshots, SIGNED_IN_SCREENSHOT_MIB);
      if (body.submissionKey !== undefined &&
          (typeof body.submissionKey !== 'string' || !/^[a-f0-9]{32}$/.test(body.submissionKey))) {
        throw new ConsoleError(400, 'bad-request', 'Reload the report form and try again.');
      }
      if (!deps.intake?.url || !deps.intake.secret || !deps.intake.accessId || !deps.intake.accessSecret) {
        throw new ConsoleError(503, 'unavailable', 'Reports are not switched on yet. Email us instead.');
      }
      await takeSlot(deps.db, {
        key: `report-${crypto.createHash('sha256').update(`${reporter.project}:${reporter.uid}`).digest('hex').slice(0, 40)}`,
        max: PER_HOUR,
        windowMs: HOUR,
        now: deps.now,
        message: 'You have sent several reports in the last hour. Try again later.',
      });
      const requestId = body.submissionKey
        ? crypto.createHash('sha256').update(JSON.stringify([
          reporter.project, reporter.uid, body.submissionKey, report.category, report.description, report.url,
          ...screenshots.map(({ digest }) => digest),
        ])).digest('hex').slice(0, 32)
        : crypto.randomBytes(16).toString('hex');
      const receiptId = screenshots.length ? requestId : `er_${requestId}`;
      // The post-deploy check's own reporter (CONSOLE_REPORT_SYNTHETIC_UIDS): its
      // receipt and emails are real, but it never reaches the triage service.
      const synthetic = (deps.syntheticReporters || []).includes(`${reporter.project}:${reporter.uid}`);
      const created = await storeProblemReportReceipt({ db: deps.db, now }, requestId, report, { ...reporter, synthetic },
        () => screenshots.length ? render(screenshots) : []);
      if (!created) {
        log.info('reportProblem: replay matched an existing Console receipt', requestId);
        res.status(200).json({ id: receiptId });
        return;
      }
      if (synthetic) {
        res.status(200).json({ id: receiptId });
        return;
      }
      await forwardReport(deps, {
        request_id: requestId,
        category: report.category,
        description: report.description,
        email: reporter.email,
        url: report.url,
        // Where the report came from is the verified sign-in's project, never the browser's word.
        surface: reporter.project === deps.consoleProject ? 'console' : 'admin',
        site: reporter.project === deps.consoleProject ? '' : reporter.project,
        version: report.version,
        consoleLogs: report.consoleLogs,
      }).catch((err) => {
        log.error('reportProblem: forwarding failed for saved Console receipt', requestId, err.message);
      });
      res.status(200).json({ id: receiptId });
    } catch (err) {
      if (err instanceof ScreenshotError) {
        sendError(res, 400, 'bad-request', err.message, { field: 'screenshots' });
        return;
      }
      if (err instanceof ConsoleError) {
        if (err.retryAfterSeconds) res.set('Retry-After', String(err.retryAfterSeconds));
        sendError(res, err.status, err.code, err.message, typeof err.field === 'string' ? { field: err.field } : {});
        return;
      }
      log.error('reportProblem failed', err);
      sendError(res, 500, 'internal', 'Something went wrong. Try again.');
    }
  };
}

/**
 * The "We received your report" email to the verified reporter, sent once
 * per receipt when the receipt is created (the onProblemReportOperatorAlert
 * trigger, which holds the mail secret; reportProblem does not). It carries
 * what the reporter wrote and the report reference, never the browser
 * messages or screenshots. A failed send is recorded on the receipt and
 * never fails the report. Returns the sendReporterUpdate status.
 */
function sendReportReceived({ db, mailer, now = Date.now, log }, id) {
  return sendReporterUpdate({ db, now, log }, id, 'received', {}, (receipt) => mailer.sendReportReceived({
    to: receipt.reporterEmail,
    category: receipt.category,
    url: receipt.url,
    description: receipt.description,
    reference: `er_${id}`,
  }));
}

/**
 * The two emails a new receipt sends: the operator alert and the reporter's
 * "received" email. Each is claimed separately and neither waits on the
 * other. The alert's result is stored as `operatorAlert.state` on the
 * receipt, so a second trigger run that finds the claim taken can tell an
 * alert that went out from one that did not. Throws when either email did
 * not go out, so the trigger run fails and shows as a function error; the
 * report itself already stands.
 */
async function sendReportArrivalMail(deps, ref) {
  const { now = Date.now } = deps;
  const notify = async ({ screenshotCount, project, synthetic }) => {
    let sent = false;
    try {
      sent = await notifyProblemReport(deps, { id: ref.id, screenshotCount, project, synthetic: synthetic === true });
    } finally {
      await ref.update({ operatorAlert: { state: sent ? 'sent' : 'failed', at: new Date(now()) } });
    }
    return sent;
  };
  const [alert, received] = await Promise.allSettled([
    notifySubmissionOnce({ db: deps.db, ref, notify }),
    sendReportReceived(deps, ref.id),
  ]);
  const problems = [];
  if (alert.status === 'rejected') problems.push(`operator alert: ${alert.reason?.message}`);
  else if (alert.value === false) problems.push('operator alert: not sent');
  else if (alert.value === null) {
    const earlier = (await ref.get()).data()?.operatorAlert?.state;
    if (earlier !== 'sent') problems.push(`operator alert: an earlier attempt was not accepted (${earlier || 'not finished'})`);
  }
  if (received.status === 'rejected') problems.push(`received email: ${received.reason?.message}`);
  else if (!['sent', 'already'].includes(received.value.status)) {
    problems.push(`received email: ${received.value.status}${received.value.reason ? ` (${received.value.reason})` : ''}`);
  }
  if (problems.length) throw new Error(`problem report ${ref.id}: ${problems.join('; ')}`);
}

// The report endpoint answers its own preflight; the console client sends
// these headers, Idempotency-Key on every write (#1790).
const REPORT_ALLOWED_HEADERS = 'Content-Type, Authorization, Idempotency-Key';

module.exports = {
  REPORT_ALLOWED_HEADERS,
  cleanPageUrl, clientSites, readReport, redact, reportOriginAllowed, reportProblemHandler, sendReportArrivalMail, sendReportReceived,
};
