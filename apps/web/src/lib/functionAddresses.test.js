import { describe, expect, it } from 'vitest';
import { siteFunctionOrigin } from './functionAddresses.js';

const env = { VITE_FIREBASE_PROJECT_ID: 'event-demo', VITE_FIREBASE_REGION: 'us-east1' };
const direct = 'https://us-east1-event-demo.cloudfunctions.net';

describe('site function addresses', () => {
  it('keeps the current exact direct origin without a layout', () => {
    expect(siteFunctionOrigin(env, 'mediaUpload')).toBe(direct);
    expect(siteFunctionOrigin({})).toBeNull();
  });

  it('uses stable Hosting paths for normal browser requests', () => {
    expect(siteFunctionOrigin({ ...env, VITE_DIRECT_HTTP_ROUTES: '{}' }, 'sendOtpCode')).toBe('/_api');
  });

  it('uses direct addresses for downloads and long requests with and without a group', () => {
    const grouped = { ...env, VITE_DIRECT_HTTP_ROUTES: '{"mediaUpload":"siteHttpFiles","downloadEventPackage":"downloadEventPackage"}' };
    expect(siteFunctionOrigin(grouped, 'mediaUpload')).toBe(`${direct}/siteHttpFiles/_api`);
    expect(siteFunctionOrigin(grouped, 'downloadEventPackage')).toBe(direct);
    expect(siteFunctionOrigin(grouped, 'constructor')).toBe('/_api');
  });

  it('lets an explicit test origin keep emulator requests local', () => {
    const local = { ...env, VITE_DIRECT_HTTP_ROUTES: '{}', VITE_FUNCTIONS_ORIGIN: 'http://127.0.0.1:5001/event-demo/us-east1/' };
    expect(siteFunctionOrigin(local, 'mediaUpload')).toBe('http://127.0.0.1:5001/event-demo/us-east1');
  });
});
