// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { resolveSignInDomain } from './signInDomain.js';

// Google's answers as read from live projects on Dec. 16, 2026: an unlisted
// redirect URI goes to an error page whose authError starts with this value
// ("redirect_uri_mismatch" in a protobuf string field); a listed one goes on
// to the account chooser.
const MISMATCH = 'https://accounts.google.com/signin/oauth/error?authError=ChVyZWRpcmVjdF91cmlfbWlzbWF0Y2gSsAEKWW91IGNhbid0I&client_id=x';
const ACCEPTED = 'https://accounts.google.com/v3/signin/identifier?opparams=%253F&client_id=x';

function fakeFetch({ handler = 200, google = ACCEPTED, authUri = 'https://accounts.google.com/o/oauth2/auth?client_id=x' } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/__/auth/handler')) return new Response('', { status: handler });
    if (String(url).includes('accounts:createAuthUri')) return Response.json(authUri ? { authUri } : { error: { message: 'CONFIGURATION_NOT_FOUND' } }, { status: authUri ? 200 : 400 });
    return new Response('', { status: 302, headers: { location: google } });
  };
  return { fetch, calls };
}

const site = { publicUrl: 'https://njlocalnewsday.com', defaultAuthDomain: 'er-x.firebaseapp.com', apiKey: 'web-key' };

describe('resolveSignInDomain', () => {
  it('uses the site domain when it serves the handler and Google accepts the redirect', async () => {
    const { fetch, calls } = fakeFetch();
    expect(await resolveSignInDomain({ ...site, fetch })).toMatchObject({ domain: 'njlocalnewsday.com' });
    expect(JSON.parse(calls[1].init.body)).toEqual({ providerId: 'google.com', continueUri: 'https://njlocalnewsday.com/__/auth/handler' });
  });

  it('keeps the default while the OAuth client does not list the handler', async () => {
    const { fetch } = fakeFetch({ google: MISMATCH });
    expect(await resolveSignInDomain({ ...site, fetch })).toMatchObject({ domain: null, reason: expect.stringContaining('does not list') });
  });

  it('keeps the default on a host that does not serve the handler, such as a mounted event', async () => {
    const { fetch, calls } = fakeFetch({ handler: 404 });
    expect((await resolveSignInDomain({ ...site, fetch })).domain).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('keeps the default when Google sign-in is not set up or the check fails', async () => {
    expect((await resolveSignInDomain({ ...site, fetch: fakeFetch({ authUri: null }).fetch })).domain).toBeNull();
    const down = async () => { throw new TypeError('fetch failed'); };
    expect(await resolveSignInDomain({ ...site, fetch: down })).toMatchObject({ domain: null, reason: 'check failed: fetch failed' });
  });

  it('makes no request without a public address or when it already is the default', async () => {
    const { fetch, calls } = fakeFetch();
    expect((await resolveSignInDomain({ ...site, publicUrl: undefined, fetch })).domain).toBeNull();
    expect((await resolveSignInDomain({ ...site, publicUrl: 'https://er-x.firebaseapp.com', fetch })).domain).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
