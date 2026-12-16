import { loadEnv } from 'vite';
import { isDemoModeFlag } from './src/lib/demoModeFlag.js';

const MISMATCH = 'redirect_uri_mismatch';

/**
 * The site's own domain for Google sign-in, or null to keep Firebase's
 * default `<project>.firebaseapp.com`.
 *
 * Google's sign-in window names the auth domain ("Sign in to ..."), so the
 * client's domain reads better than the project id. It works only when both
 * hold, so the build checks both and keeps the default otherwise:
 *
 * 1. Hosting serves `https://<domain>/__/auth/handler` (a mounted event's
 *    shared host does not).
 * 2. The project's Google OAuth client accepts that handler as a redirect
 *    URI. Only the Cloud console can add it (docs/DEPLOY_RUNBOOK.md, "Google
 *    sign-in on the site's own domain"). The check asks Identity Toolkit for
 *    the sign-in address with the public web key, as the SDK does, and
 *    follows it once: Google redirects to an error page that carries
 *    `redirect_uri_mismatch` when the URI is not on the client.
 *
 * @param {{ publicUrl?: string, defaultAuthDomain?: string, apiKey?: string, fetch?: typeof fetch }} input
 * @returns {Promise<{ domain: string | null, reason: string }>}
 */
export async function resolveSignInDomain({ publicUrl, defaultAuthDomain, apiKey, fetch: fetchImpl = fetch }) {
  let host;
  try { host = new URL(publicUrl).hostname; } catch { return { domain: null, reason: 'no public address' }; }
  if (!apiKey || host === defaultAuthDomain) return { domain: null, reason: 'nothing to check' };
  const handler = `https://${host}/__/auth/handler`;
  try {
    const served = await fetchImpl(handler, { redirect: 'manual' });
    if (served.status !== 200) return { domain: null, reason: `${handler} answered ${served.status}` };
    const answer = await fetchImpl(`https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', referer: `https://${host}/` },
      body: JSON.stringify({ providerId: 'google.com', continueUri: handler }),
    });
    const { authUri } = await answer.json();
    if (!authUri) return { domain: null, reason: `Google sign-in is not set up (${answer.status})` };
    const google = await fetchImpl(authUri, { redirect: 'manual' });
    const next = google.headers.get('location') || '';
    if (google.status >= 400 || decodeError(next).includes(MISMATCH)) {
      return { domain: null, reason: `the Google OAuth client does not list ${handler}` };
    }
    return { domain: host, reason: 'handler served and redirect accepted' };
  } catch (err) {
    return { domain: null, reason: `check failed: ${err?.message || err}` };
  }
}

/** Google's error page carries the error code base64-encoded in `authError`. */
function decodeError(location) {
  try {
    const code = new URL(location).searchParams.get('authError');
    return code ? Buffer.from(code, 'base64').toString('latin1') : '';
  } catch {
    return '';
  }
}

/**
 * Build plugin: sets `import.meta.env.VITE_SIGN_IN_DOMAIN` to the checked
 * domain, or ''. src/firebase.js uses it only on that domain itself, so the
 * site's other addresses keep the default domain that the CSP frame-src allows.
 */
export function signInDomain({ envDir, fetch: fetchImpl, log = console }) {
  return {
    name: 'sign-in-domain',
    apply: 'build',
    async config(_config, { mode, isSsrBuild }) {
      if (isSsrBuild) return undefined;
      const env = loadEnv(mode, envDir, 'VITE_');
      const result = isDemoModeFlag(env.VITE_DEMO_MODE)
        ? { domain: null, reason: 'demo build' }
        : await resolveSignInDomain({
          publicUrl: env.VITE_EVENT_PUBLIC_URL,
          defaultAuthDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
          apiKey: env.VITE_FIREBASE_API_KEY,
          fetch: fetchImpl,
        });
      log.log(`sign-in domain: ${result.domain || env.VITE_FIREBASE_AUTH_DOMAIN || 'default'} (${result.reason})`);
      return { define: { 'import.meta.env.VITE_SIGN_IN_DOMAIN': JSON.stringify(result.domain || '') } };
    },
  };
}
