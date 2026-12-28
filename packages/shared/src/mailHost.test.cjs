'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mailAddressProblem, mailHost, receivesMail } = require('./mailHost.cjs');

const answering = (records) => ({ resolveMx: async () => records });
const failing = (code) => ({ resolveMx: async () => { throw Object.assign(new Error(code), { code }); } });

test('a host receives mail when it has a mail server record', async () => {
  const asked = [];
  const dns = { resolveMx: async (host) => { asked.push(host); return [{ exchange: 'mx.example.org', priority: 10 }]; } };
  assert.equal(await receivesMail('Ana@News.Example.org', dns), 'yes');
  assert.deepEqual(asked, ['news.example.org.']);
  assert.equal(await mailAddressProblem('ana@example.org', dns), null);
});

test('no mail server, no such host and a host that refuses all mail cannot receive', async () => {
  for (const dns of [failing('ENODATA'), failing('ENOTFOUND'), failing('EBADNAME'), answering([]), answering([{ exchange: '', priority: 0 }])]) {
    assert.equal(await receivesMail('hello@site.example.org', dns), 'no');
  }
  assert.equal(await mailAddressProblem('hello@site.example.org', failing('ENODATA')),
    'Mail to this address cannot arrive, because site.example.org does not receive email. Enter an address where you already get mail.');
});

test('a DNS failure is unknown and refuses nothing', async () => {
  for (const code of ['ETIMEOUT', 'ESERVFAIL', 'EREFUSED', 'ECONNREFUSED']) {
    assert.equal(await receivesMail('ana@example.org', failing(code)), 'unknown');
    assert.equal(await mailAddressProblem('ana@example.org', failing(code)), null);
  }
});

test('an international host is asked for by its DNS name', () => {
  assert.equal(mailHost('ana@bücher.example'), 'xn--bcher-kva.example');
  assert.equal(mailHost('not an address'), '');
});
