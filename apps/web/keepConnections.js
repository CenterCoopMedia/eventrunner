// Node closes a kept connection that is unused for about six seconds. A
// browser test that fetches a page file through Playwright at that moment gets
// "socket hang up" (#2625). The local servers close no unused connection.
export function keepConnections() {
  const keep = (server) => { if (server.httpServer) server.httpServer.keepAliveTimeout = 0; };
  return { name: 'keep-connections', configureServer: keep, configurePreviewServer: keep };
}
