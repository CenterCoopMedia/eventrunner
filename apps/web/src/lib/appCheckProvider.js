// The SDK's reCAPTCHA provider adds its script once and listens only for its
// arrival. A script that is lost (no signal, a dead network that still says
// "online", a blocker) then holds every token request, and each account read
// waits for that request until the page is opened again.
//
// Here a lost script ends the token request, and the next request loads it
// again. The SDK handles a failed token request as it always does: the read
// goes out with no attestation, and the server applies its policy.
const SCRIPT_URL = 'https://www.google.com/recaptcha/enterprise.js?render=explicit';

/**
 * The longest that the reads wait for one attempt: the scripts, then the
 * token. Later the reads go without a token, while the attempt goes on and
 * its token waits for the next read: a restart on a slow network would never
 * end.
 *
 * Both scripts are 361 KB. Median of 5 loads with no cache (December 24, 2026):
 * 0.16 s fast, 2.2 s slow 4G, 8.1 s slow 3G, 19.8 s at 20 KB/s.
 */
export const TOKEN_WAIT_MS = 10_000;

// `execute` comes with the second script, which the first one adds.
const ready = () => typeof globalThis.grecaptcha?.enterprise?.execute === 'function';

let loading = null;

/** One download, shared by all requests until it arrives or is lost. */
function loadRecaptcha() {
  if (ready()) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const end = (settle, value) => {
      document.removeEventListener('error', lost, true);
      loading = null;
      if (settle === reject) script.remove();
      settle(value);
    };
    const lost = ({ target }) => {
      if (target instanceof HTMLScriptElement && target.src.includes('/recaptcha/')) end(reject, new Error('The reCAPTCHA script did not load.'));
    };
    document.addEventListener('error', lost, true);
    script.src = SCRIPT_URL;
    script.onload = () => globalThis.grecaptcha?.enterprise?.ready(() => end(resolve));
    document.head.append(script);
  });
  return loading;
}

/** @param {typeof import('firebase/app-check').ReCaptchaEnterpriseProvider} Provider */
export function recaptchaProvider(Provider, siteKey) {
  return new class extends Provider {
    initialize(app) {
      this.start = () => super.initialize(app);
      // Early, so that the token is ready by the first request.
      loadRecaptcha().catch(() => {});
    }

    async getToken() {
      // A tab that slept can hold a token that is no longer good.
      if (this.attempt?.expires <= Date.now()) this.attempt = null;
      this.attempt ??= this.begin();
      const { attempt } = this;
      let timer;
      const tooSlow = new Promise((_resolve, reject) => {
        const wait = Math.max(0, attempt.startedAt + TOKEN_WAIT_MS - Date.now());
        timer = setTimeout(() => reject(new Error('The App Check token is too slow.')), wait);
      });
      const token = await Promise.race([attempt.token, tooSlow]).finally(() => clearTimeout(timer));
      if (this.attempt === attempt) this.attempt = null;
      return token;
    }

    begin() {
      const attempt = { startedAt: Date.now() };
      attempt.token = loadRecaptcha().then(() => {
        this.start?.();
        this.start = null;
        return super.getToken();
      });
      attempt.token.then(
        (token) => { attempt.expires = token.expireTimeMillis; },
        () => { if (this.attempt === attempt) this.attempt = null; },
      );
      return attempt;
    }
  }(siteKey);
}
