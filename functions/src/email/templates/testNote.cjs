'use strict';

const { escapeHtml } = require('../render.cjs').internals;

/** The email with a first line that says who sent the test. It has a ground of its own, so it reads on every design. */
function withTestNote({ html, text }, sentBy, language) {
  const note = `${language === 'es' ? 'Prueba enviada por' : 'Test sent by'} ${sentBy}`;
  // Wording that an organizer saved can be without a <body>.
  const body = html.indexOf('<body');
  const at = body < 0 ? 0 : html.indexOf('>', body) + 1;
  return {
    html: `${html.slice(0, at)}<p style="margin:0;padding:10px 16px;background-color:#ffffff;color:#333333;font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:1.4;text-align:center;">${escapeHtml(note)}</p>${html.slice(at)}`,
    text: `${note}\n\n${text}`,
  };
}

module.exports = { withTestNote };
