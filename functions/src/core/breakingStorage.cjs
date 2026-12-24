'use strict';

const { createHash } = require('node:crypto');
const http = require('node:http');
const { CRC32C, Storage } = require('@google-cloud/storage');

/**
 * Test only: the real Storage client with a local server that holds one
 * object. The connection of the first upload breaks, before or after the
 * server keeps the bytes.
 *
 * @param {import('node:test').TestContext} t
 * @param {{ keptFirst: boolean, before?: Buffer, afterBreak?: Buffer }} options
 *   `before` is the object at the start; `afterBreak` is what another writer
 *   puts there while the connection is broken.
 */
async function breakingStorage(t, { keptFirst, before, afterBreak }) {
  const state = { uploads: 0, generation: 0, bytes: null };
  const keep = (bytes) => { state.generation += 1; state.bytes = bytes; };
  if (before) keep(before);
  const metadata = () => {
    const checksum = new CRC32C();
    checksum.update(state.bytes);
    return {
      generation: String(state.generation),
      md5Hash: createHash('md5').update(state.bytes).digest('base64'),
      crc32c: checksum.toString(),
    };
  };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const answer = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET') {
      if (!state.bytes) return answer(404, { error: { code: 404, message: 'No such object' } });
      return answer(200, metadata());
    }
    const body = Buffer.concat(chunks);
    const boundary = `--${/boundary=([^;]+)/.exec(req.headers['content-type'])[1]}`;
    // The parts: the metadata, then the bytes after their own headers.
    const part = body.subarray(body.indexOf(boundary, body.indexOf(boundary) + 1), body.lastIndexOf(`\r\n${boundary}--`));
    const wanted = new URL(req.url, 'http://localhost').searchParams.get('ifGenerationMatch');
    const refused = wanted !== null && wanted !== String(state.generation);
    const first = state.uploads === 0;
    state.uploads += 1;
    if (!refused && !(first && !keptFirst)) keep(part.subarray(part.indexOf('\r\n\r\n') + 4));
    if (first) {
      if (afterBreak) keep(afterBreak);
      return req.socket.destroy();
    }
    if (refused) return answer(412, { error: { code: 412, message: 'conditionNotMet' } });
    return answer(200, metadata());
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const bucket = new Storage({
    projectId: 'demo-eventrunner', apiEndpoint: `http://127.0.0.1:${server.address().port}`,
  }).bucket('eventrunner-fixture');
  return { bucket, state };
}

module.exports = { breakingStorage };
