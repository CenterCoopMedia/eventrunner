import { createServer } from 'vite';
import { expect, it } from 'vitest';
import { keepConnections } from './keepConnections.js';

it('keeps unused connections open in the dev server', async () => {
  const server = await createServer({
    configFile: false, logLevel: 'silent', plugins: [keepConnections()], optimizeDeps: { noDiscovery: true },
  });
  try {
    expect(server.httpServer.keepAliveTimeout).toBe(0);
  } finally {
    await server.close();
  }
});
