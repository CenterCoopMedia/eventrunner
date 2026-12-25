'use strict';

// Runs one deployed function in a new process, as a cold instance does, and
// prints the Firestore documents it read: `node e2e/read-counts-run.cjs
// '{"codebase":"functions","name":"cleanupStrandedPublishRows"}'`.
// e2e/read-counts.mjs starts it with the emulator settings of the run.
//
// Every read of the Admin SDK is one server stream, so the count is taken
// there, by Firestore's price rules: each returned document, a missing
// document and an empty query cost one read each.

const path = require('node:path');
const { Transform } = require('node:stream');
const { Firestore } = require('@google-cloud/firestore');

const { codebase, name, body, token, html } = JSON.parse(process.argv[2]);
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('This runs only against the emulators.');

const reads = {};
const add = (collection) => { reads[collection] = (reads[collection] || 0) + 1; };
const collectionOf = (docName) => docName.split('/documents/')[1].split('/').filter((_, i) => i % 2 === 0).join('/');

const requestStream = Firestore.prototype.requestStream;
if (typeof requestStream !== 'function') throw new Error('The Firestore client has no requestStream; count its reads another way.');
Firestore.prototype.requestStream = async function countedStream(method, bidirectional, request, ...rest) {
  const stream = await requestStream.call(this, method, bidirectional, request, ...rest);
  let found = 0;
  const count = new Transform({
    objectMode: true,
    transform(response, _, done) {
      const docName = response.document?.name ?? response.found?.name ?? response.missing;
      if (docName) { found += 1; add(collectionOf(docName)); }
      done(null, response);
    },
    flush(done) {
      const query = request.structuredQuery ?? request.structuredAggregationQuery?.structuredQuery;
      if (found === 0 && query) add(query.from?.[0]?.collectionId ?? 'query');
      done();
    },
  });
  stream.on('error', (error) => count.destroy(error));
  return stream.pipe(count);
};

// Nothing outside the emulators is called. The site's own page is the built one;
// every other address answers as GitHub does to a request for a token.
globalThis.fetch = async () => new Response(html ? require('node:fs').readFileSync(html, 'utf8') : '{"token":"unused"}', { status: 200 });

async function request(handler) {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use(handler);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const { request: send } = require('node:http');
  return new Promise((resolve, reject) => {
    const req = send({
      host: '127.0.0.1', port: server.address().port, path: '/', method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }, async (res) => {
      let text = '';
      for await (const chunk of res) text += chunk;
      resolve({ status: res.statusCode, body: text });
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

(async () => {
  process.env.FUNCTION_TARGET = name;
  const handler = require(path.resolve(__dirname, '..', codebase, 'index.js'))[name];
  const answer = handler.__endpoint.scheduleTrigger ? await handler.run({}) : await request(handler);
  process.stdout.write(`\n${JSON.stringify({ reads, answer })}\n`, () => process.exit(0));
})().catch((error) => { console.error(error); process.exit(1); });
