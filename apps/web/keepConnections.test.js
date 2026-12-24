import { createServer, preview } from 'vite';
import { expect, it } from 'vitest';
import { keepConnections } from './keepConnections.js';

const config = { configFile: false, logLevel: 'silent', plugins: [keepConnections()] };

it('keeps unused connections open in the dev server and the preview server', async () => {
  const dev = await createServer({ ...config, optimizeDeps: { noDiscovery: true } });
  const built = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } });
  try {
    expect(dev.httpServer.keepAliveTimeout).toBe(0);
    expect(built.httpServer.keepAliveTimeout).toBe(0);
  } finally {
    await Promise.all([dev.close(), built.close()]);
  }
});
