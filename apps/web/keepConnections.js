// Node closes a kept connection that is unused for about six seconds. A
// browser test that fetches a page file through Playwright at that moment gets
// "socket hang up" (#2625). The dev server closes no unused connection.
// The preview server has its own line in e2e/bundle.mjs: a plugin with a
// preview hook turns off Vite's "Did you build your project?" check.
export function keepConnections() {
  return {
    name: 'keep-connections',
    configureServer(server) { if (server.httpServer) server.httpServer.keepAliveTimeout = 0; },
  };
}
