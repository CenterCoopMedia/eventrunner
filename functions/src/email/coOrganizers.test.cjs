'use strict';

// A conference's co-organizers in its emails (#2389): the footer's host line credits them,
// the postal address stays the operator's alone, and an
// empty list leaves every email as it was.

const test = require('node:test');
const assert = require('node:assert/strict');

const { render } = require('./render.cjs');
const { getDefaultTemplate, listTemplateIds } = require('./templates.cjs');
const { renderAttendeeTemplate, spanishTemplateVariant } = require('./attendeeTemplates.cjs');

const BASE = {
  event: {
    name: 'Example Summit 2027',
    shortName: 'EX27',
    timezone: 'America/New_York',
    sender: { email: 'summit@example.org', name: 'Example Summit' },
    legal: { operatorName: 'Example Org', postalAddressHtml: 'Example Org<br>1 Main St<br>Springfield' },
    days: [{ id: 'day-1', date: '2027-05-13' }],
    venue: { name: 'Hall' },
  },
  tierA: { publicUrl: 'https://summit.example.org/' },
};
const PARTNERS = [{ name: 'R&D Lab', website: 'https://lab.example.org/', logo: null }, { name: 'Coalition', website: null, logo: null }];

const withList = (coOrganizers) => ({ ...BASE, event: { ...BASE.event, coOrganizers } });
const sample = (template) => Object.fromEntries((template.requiredTokens ?? []).map((token) => [token, `${token}-value`]));

function renderAll(config) {
  const out = {};
  for (const id of listTemplateIds()) {
    const template = getDefaultTemplate(id);
    const { subject, html, text } = render({ template, tokenValues: sample(template), config, now: () => new Date('2027-01-01T00:00:00Z') });
    out[id] = { subject, html, text };
    if (spanishTemplateVariant(id)) {
      const es = renderAttendeeTemplate({ template, language: 'es', tokenValues: sample(template), config, now: () => new Date('2027-01-01T00:00:00Z') });
      out[`${id}:es`] = { subject: es.subject, html: es.html, text: es.text };
    }
  }
  return out;
}

test('a missing, null or empty list renders every email the same', () => {
  const missing = renderAll(BASE);
  assert.ok(Object.keys(missing).some((key) => key.endsWith(':es')), 'Spanish emails are compared too');
  assert.deepEqual(renderAll(withList(null)), missing);
  assert.deepEqual(renderAll(withList([])), missing);
  assert.match(missing['account.welcome'].html, /Hosted by Example Org/);
});

test('co-organizers are named on the host line, and the postal address stays the operator’s alone', () => {
  const out = renderAll(withList(PARTNERS));
  const { html, text } = out['account.welcome'];
  assert.match(html, /Organized by Example Org, R&amp;D Lab and Coalition/);
  assert.match(text, /\nOrganized by Example Org, R&D Lab and Coalition\nExample Org\n1 Main St\nSpringfield/);
  assert.doesNotMatch(html, /Hosted by/);
  assert.equal(html.match(/1 Main St/g).length, 1, 'one postal address, the operator\'s');
  const spanish = Object.entries(out).find(([key]) => key.endsWith(':es'))[1];
  assert.match(spanish.html, /Organizado por Example Org, R&amp;D Lab y Coalition/);
  assert.match(spanish.text, /\nOrganizado por Example Org, R&D Lab y Coalition\n/);
});

test('a chosen email design credits them too, and an empty list leaves it as it was', () => {
  const { EMAIL_DESIGNS } = require('shared/emailDesign');
  for (const design of EMAIL_DESIGNS) {
    const designed = (config) => renderAll({ ...config, email: { design } });
    assert.deepEqual(designed(withList([])), designed(BASE), design);
    const out = designed(withList(PARTNERS));
    assert.match(out['account.welcome'].html, /Organized by Example Org, R&amp;D Lab and Coalition<br>Example Org<br>1 Main St/, design);
    const spanish = Object.entries(out).find(([key]) => key.endsWith(':es'))[1];
    assert.match(spanish.html, /Organizado por Example Org, R&amp;D Lab y Coalition<br>/, design);
  }
});

test('a site that runs small events does not credit a conference list left in its settings', () => {
  assert.deepEqual(renderAll({ ...withList(PARTNERS), features: { events: true } }), renderAll({ ...BASE, features: { events: true } }));
});
