import { createRequire } from 'node:module';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { callAdminEndpoint } from '../admin/adminApi.js';
import { loadFirebase } from './firebaseLoader.js';
import { postJson, verifyOtp } from './signInRequests.js';
import { ticketingRequest } from './ticketingCommerce.js';

vi.mock('./deploymentEnv.js', () => ({ DEPLOYMENT_ENV: { VITE_FIREBASE_PROJECT_ID: 'function-switch-test' } }));
vi.mock('./firebaseLoader.js', () => ({ appCheckHeaders: async () => ({}), loadFirebase: vi.fn() }));
vi.mock('../contexts/AuthContext.jsx', () => ({ SIGN_IN_WAIT_MS: 1000, useAuth: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const require = createRequire(import.meta.url);
const { deploymentFunctionIds, patchHostingRoutes } = require('../../../../scripts/lib/http-layout.cjs');
const { buildFunctionLayout } = require('../../../../functions/src/core/functionLayout.cjs');
const firebase = require('../../../../firebase.json');

function OpenPage({ complete }) {
  const [challenge, setChallenge] = useState(null);
  const [result, setResult] = useState('Ready');
  return <>
    <button onClick={async () => setChallenge(await postJson('sendOtpCode', { email: 'editor@example.test' }))}>Email a code</button>
    <button disabled={!challenge} onClick={async () => { setResult(await complete(challenge)); }}>Complete work</button>
    <output>{result}</output>
  </>;
}

it('a page opened before the switch signs in, saves a page and completes a ticket order after it', async () => {
  vi.stubEnv('GCLOUD_PROJECT', 'function-switch-test');
  vi.stubEnv('FIREBASE_CONFIG', JSON.stringify({ projectId: 'function-switch-test', storageBucket: 'function-switch-test.firebasestorage.app' }));
  vi.stubEnv('EVENT_EMAIL_PROVIDER', 'postmark');
  vi.stubEnv('EVENT_TICKETING_PROVIDER', 'stripe');
  vi.stubEnv('EVENT_HTTP_LAYOUT', '');
  const routes = buildFunctionLayout(require('../../../../functions/index.js'));
  const deployed = new Set(deploymentFunctionIds());
  let rewrites = firebase.hosting.rewrites;
  let challenge;
  let savedPage;
  let order;
  const requestedIds = [];
  const user = { uid: 'editor', getIdToken: async () => 'fake-identity-token' };
  const auth = { currentUser: null, authStateReady: async () => {} };
  loadFirebase.mockResolvedValue({
    auth,
    signInWithCustomToken: async (_auth, token) => {
      expect(token).toBe('fake-custom-token');
      auth.currentUser = user;
      return { user };
    },
  });
  const handlers = {
    sendOtpCode(body) { challenge = { ...body, challengeId: 'sent-before-switch' }; return challenge; },
    verifyOtpCode(body) {
      expect(body).toEqual({ ...challenge, code: '123456' });
      return { token: 'fake-custom-token' };
    },
    cmsSavePage(body) { savedPage = body.page; return { ok: true }; },
    ticketingCheckout(body) { order = { orderId: body.requestId, status: 'paid' }; return order; },
    ticketingOrderStatus() { return order; },
  };
  vi.stubGlobal('fetch', vi.fn(async (address, init) => {
    const url = new URL(address, 'https://event.example.test');
    const name = url.pathname.split('/').at(-1);
    const target = url.hostname === 'us-central1-function-switch-test.cloudfunctions.net'
      ? url.pathname.split('/')[1]
      : rewrites.find(({ source }) => source === url.pathname)?.function.functionId;
    if (!deployed.has(target) || !handlers[name]) return Response.json({}, { status: 404 });
    requestedIds.push(target);
    if (!['sendOtpCode', 'verifyOtpCode'].includes(name)) expect(init.headers.Authorization).toBe('Bearer fake-identity-token');
    return Response.json(handlers[name](init.body && JSON.parse(init.body)));
  }));

  render(<OpenPage complete={async (sent) => {
    await verifyOtp({ ...sent, code: '123456' }, vi.fn());
    await callAdminEndpoint('cmsSavePage', { page: { title: 'Updated after switch' } }, auth.currentUser.getIdToken);
    const { orderId } = await ticketingRequest('ticketingCheckout', { user, body: { requestId: 'order-after-switch' } });
    const read = await ticketingRequest('ticketingOrderStatus', { user, query: { orderId } });
    return read.status === 'paid' ? 'Signed in, saved and paid' : 'Order incomplete';
  }} />);
  fireEvent.click(screen.getByRole('button', { name: 'Email a code' }));
  const complete = screen.getByRole('button', { name: 'Complete work' });
  await waitFor(() => expect(complete).toBeEnabled());

  const groupedIds = deploymentFunctionIds(routes);
  expect(routes.cmsSavePage).not.toBe('cmsSavePage');
  for (const id of groupedIds) deployed.add(id);
  rewrites = patchHostingRoutes(firebase, 'us-central1', routes).hosting.rewrites;
  fireEvent.click(complete);
  await screen.findByText('Signed in, saved and paid');
  expect(savedPage).toEqual({ title: 'Updated after switch' });
  expect(order).toEqual({ orderId: 'order-after-switch', status: 'paid' });
  expect(requestedIds).toEqual(['sendOtpCode', 'verifyOtpCode', 'cmsSavePage', 'ticketingCheckout', 'ticketingOrderStatus']);
});
