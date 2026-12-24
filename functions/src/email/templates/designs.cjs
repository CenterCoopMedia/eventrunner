'use strict';

/**
 * The email designs an organizer can choose (#2343), stored as
 * config/email.design. With no stored choice an email keeps the frame of
 * layout.cjs.
 *
 *   color    the title on a band of the brand color
 *   picture  a picture under the logo; with no picture this is `color`
 *   ticket   the details on a white card, on a tinted page
 *
 * A design dresses the same source the plain frame holds: the shipped body or
 * the words an organizer saved. So saved words work in every design, and a
 * new template needs nothing extra. Tokens stay unrendered here, as in
 * layout.cjs; colors come from look.cjs.
 *
 * `title` in a template is the heading of a designed email whose subject
 * would only repeat its first sentence. Without it the subject is the heading.
 *
 * Light only, like layout.cjs: every ground is set as an attribute too, so an
 * app that recolors mail for dark mode changes text and ground together.
 */

// The body cell of every frame wrap() has ever written. Saved wording can hold an old one.
const BODY_RE = /<tr><td style="padding:(?:28px 32px 32px 32px|32px);font-family:Helvetica,Arial,sans-serif;[^"]*">\n([\s\S]*)\n<\/td><\/tr>\n<tr><td [^>]*border-top:1px solid/;
const PREHEADER_RE = /<div style="display:none;[^"]*">([\s\S]*?)<\/div>/;
// A paragraph that holds one link and nothing else is an email's main action.
const ACTION_RE = /<p(?: style="[^"]*")?>\s*<a href="([^"]*)"(?: style="[^"]*")?>([^<]*)<\/a>\s*<\/p>/g;

const ASIDE = '<!--aside-->';

// Outlook for Windows reads only the first font of a list. A site font is not
// on the reader's computer, so Outlook would draw Times New Roman.
const OUTLOOK_FONTS = { 'sans-serif': 'Arial', serif: 'Georgia', monospace: 'Consolas', cursive: "'Segoe Script'" };
const outlookFont = (stack) => OUTLOOK_FONTS[stack.split(',').at(-1).trim()];

/** The parts of a document wrap() wrote, or null for any other document. */
function readFrame(html) {
  const body = BODY_RE.exec(html)?.[1];
  if (body === undefined) return null;
  return { body, preheader: PREHEADER_RE.exec(html)?.[1] ?? '', language: html.includes('<html lang="es">') ? 'es' : 'en' };
}

const table = (content, attributes = 'width="100%"') =>
  `<table role="presentation" ${attributes} cellpadding="0" cellspacing="0" border="0">${content}</table>`;
const row = (ground, padding, content) =>
  `<tr><td class="side" bgcolor="${ground}" style="background-color:${ground};padding:${padding};">${content}</td></tr>`;

function build({ design, look, source, title: heading, notice, values, escapeHtml }) {
  const c = look[design];
  const text = `font-family:${look.text}`;
  const body = c.card ?? c.body;

  const link = (href, label, color) => `<a href="${href}" style="color:${color};text-decoration:underline;">${label}</a>`;
  const linkRow = (links) => links.filter(Boolean).join(' &nbsp;&nbsp; ');
  const buttonCell = (href, label) =>
    `<tr><td align="center" bgcolor="${c.button.ground}" style="background-color:${c.button.ground};border-radius:4px;mso-padding-alt:14px 18px;">`
    + `<a href="${href}" style="display:block;padding:14px 18px;${text};font-size:16px;line-height:1.3;font-weight:bold;color:${c.button.text};text-decoration:none;border-radius:4px;">${label}</a></td></tr>`;
  // The edge is a ground, not a border: a forced dark mode keeps a middle ground and changes a border.
  const button = (href, label, below = 18) => table(
    c.button.edge
      ? `<tr><td bgcolor="${c.button.edge}" style="background-color:${c.button.edge};border-radius:4px;padding:1px;">${table(buttonCell(href, label))}</td></tr>`
      : buttonCell(href, label),
    `width="100%" style="margin:4px 0 ${below}px 0;"`,
  );
  const title = (color, size) =>
    `<h1 style="margin:0;font-family:${look.heading};font-size:${size}px;line-height:1.25;font-weight:bold;color:${color};">${notice ? '{{event_title}}' : escapeHtml(heading)}</h1>`;
  const dateBlock = (month, day, lines, below = 20) => table(
    `<tr><td width="66" align="center" valign="middle" bgcolor="${c.date.ground}" style="width:66px;background-color:${c.date.ground};padding:9px 0 10px 0;">`
    + `<p style="margin:0;${text};font-size:13px;line-height:1.4;font-weight:bold;color:${c.date.lead};">${month}</p>`
    + `<p style="margin:0;font-family:${look.heading};font-size:28px;line-height:1.1;font-weight:bold;color:${c.date.text};">${day}</p></td>`
    + `<td valign="middle" style="padding-left:14px;${text};font-size:15px;line-height:1.5;color:${body.text};">${lines}</td></tr>`,
    `width="100%" style="margin:0 0 ${below}px 0;"`,
  );

  /** The logo with the sender's name. A wide logo holds the name already. */
  const brandRow = () => {
    const name = `<span style="${text};font-size:15px;line-height:1.3;font-weight:bold;color:${c.head.text};">{{brand_name}}</span>`;
    const { logo_url: logo, logo_width: width, logo_height: height } = values;
    if (!logo || !(width > 0) || !(height > 0)) return name;
    const wide = width / height > 1.6;
    const scale = Math.min(1, 40 / height);
    const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
    const framed = design === 'color' && values.framed_logo;
    // With pictures blocked the name reads in place of the logo, on the ground the logo has.
    const image = `<img src="{{logo_url}}" alt="${wide ? '{{logo_alt}}' : ''}" width="${w}" height="${h}" style="display:block;width:${w}px;height:${h}px;border:0;${text};font-size:15px;font-weight:bold;color:${framed ? c.body.link : c.head.text};">`;
    const cell = framed
      ? `<td bgcolor="#ffffff" style="background-color:#ffffff;padding:3px;">${image}</td>`
      : `<td>${image}</td>`;
    return table(`<tr>${cell}${wide ? '' : `<td style="padding-left:10px;">${name}</td>`}</tr>`, '');
  };

  /**
   * A shipped or saved body in this design's colors, its first action as a
   * button. `aside` goes above that button, outside a conditional that holds
   * it, or to the end of a body with no action.
   */
  const dress = (html, aside = '') => {
    let done = false;
    const isAction = ([, href, label]) => c.button && href !== label;
    const first = [...html.matchAll(ACTION_RE)].find(isAction)?.index ?? html.length;
    const open = html.lastIndexOf('{{#if', first);
    const at = open > html.lastIndexOf('{{/if}}', first) ? open : first;
    return (html.slice(0, at) + (aside && ASIDE) + html.slice(at))
      .replace(ACTION_RE, (whole, href, label) => {
        if (done || !isAction([whole, href, label])) return whole;
        done = true;
        return button(href, label);
      })
      .replace(/<p>/g, '<p style="margin:0 0 16px 0;">')
      .replace(/<a href="([^"]*)">/g, `<a href="$1" style="color:${body.link};text-decoration:underline;">`)
      .replace(/color:#(?:555555|676767|777777)/g, `color:${body.muted}`)
      .replace(ASIDE, () => aside);
  };

  const paragraph = (content, color, margin = '0 0 18px 0') =>
    `<p style="margin:${margin};${text};font-size:16px;line-height:1.55;color:${color};">${content}</p>`;
  const wrapped = (content, color) => `<div style="${text};font-size:16px;line-height:1.55;color:${color};">\n${content}\n</div>`;

  const where = '{{#if event_where}}{{event_where}}{{/if}}{{#if event_organizers}}<br>{{event_organizers}}{{/if}}{{#if join_notes}}<br><span style="white-space:pre-line;">{{join_notes}}</span>{{/if}}';
  const noticeButton = (below) => (values.join_url ? button('{{join_url}}', notice.join, below) : button('{{event_url}}', notice.page, below));
  const noticeLinks = (color) => `<p style="margin:0;${text};font-size:14px;line-height:1.6;color:${color};">${linkRow([
    values.join_url && link('{{event_url}}', notice.page, color),
    link('{{cancel_url}}', notice.cancel, color),
  ])}</p>`;
  const closing = (color) => (notice.closing ? paragraph(notice.closing, color) : '');
  const siteDate = () => (values.site_date
    ? dateBlock(values.site_date.month, values.site_date.day, `<strong>{{event_dates}}</strong>${values.venue_name ? '<br>{{venue_name}}' : ''}`)
    : '');

  const rows = [];
  if (design === 'plain') {
    rows.push(row(c.head.ground, '24px 32px 0 32px', brandRow()), row(c.body.ground, '24px 32px 28px 32px', wrapped(dress(source.body), body.text)));
  } else if (design === 'ticket') {
    const card = (cells) => table(cells, 'width="100%" bgcolor="#ffffff" style="background-color:#ffffff;"');
    const cell = (content, rule = '') => `<tr><td style="padding:18px;${rule}${text};font-size:15px;line-height:1.5;color:${body.text};">${content}</td></tr>`;
    const dashed = `border-bottom:2px dashed ${c.rule};`;
    rows.push(row(c.head.ground, '24px 32px 0 32px', brandRow()));
    if (notice) {
      rows.push(
        row(c.body.ground, '26px 32px 0 32px', (notice.opening ? '' : paragraph(notice.kicker, c.body.text, '0 0 8px 0')) + title(c.body.text, 27)
          + (notice.opening ? paragraph(notice.opening, c.body.text, '14px 0 0 0') : '')),
        row(c.body.ground, '20px 32px 0 32px', card(
          cell('<strong style="font-size:18px;">{{event_date}}</strong>{{#if event_hours}}<br>{{event_hours}}{{/if}}', dashed)
          + cell(`<p style="margin:0 0 14px 0;"><strong>{{event_where}}</strong>{{#if event_organizers}}<br>{{event_organizers}}{{/if}}{{#if join_notes}}<br><span style="white-space:pre-line;">{{join_notes}}</span>{{/if}}</p>${noticeButton(0)}`),
        )),
        row(c.body.ground, '20px 32px 24px 32px', (notice.lead && notice.leadInTicket ? paragraph(notice.lead, c.body.text) : '') + closing(c.body.text) + noticeLinks(c.body.link)),
      );
    } else {
      rows.push(
        row(c.body.ground, '26px 32px 0 32px', title(c.body.text, 27)),
        row(c.body.ground, '20px 32px 28px 32px', card(
          (values.site_date ? cell('<strong style="font-size:18px;">{{event_dates}}</strong>{{#if venue_name}}<br>{{venue_name}}{{/if}}', dashed) : '')
          + cell(wrapped(dress(source.body), body.text)),
        )),
      );
    }
  } else {
    const content = notice
      ? paragraph(notice.opening ?? notice.lead, body.text)
        + dateBlock('{{event_month}}', '{{event_day}}', `<strong>{{event_line}}</strong><br>${where}`)
        + noticeButton() + closing(body.text) + noticeLinks(body.link)
      : wrapped(dress(source.body, siteDate()), body.text);
    if (design === 'color') {
      rows.push(row(c.head.ground, '22px 32px 26px 32px', `${brandRow()}<div style="height:28px;line-height:28px;">&nbsp;</div>${title(c.head.text, 29)}`));
      rows.push(row(c.body.ground, '24px 32px 24px 32px', content));
    } else {
      rows.push(
        row(c.head.ground, '18px 32px 18px 32px', brandRow()),
        // With pictures blocked the alternative text reads on the brand color.
        `<tr><td bgcolor="${c.date.ground}" style="background-color:${c.date.ground};"><img src="{{header_image_url}}" alt="{{header_image_alt}}" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0;${text};font-size:15px;line-height:1.5;color:${c.date.text};"></td></tr>`,
        row(c.body.ground, '24px 32px 24px 32px', `${title(body.text, 27)}<div style="height:14px;line-height:14px;">&nbsp;</div>${content}`),
      );
    }
  }

  const website = source.language === 'es' ? 'Sitio web' : 'Website';
  const footLinks = linkRow([
    values.site_url && link('{{site_url}}', website, c.foot.text),
    ...values.social_accounts.map(({ platform, href }) => link(escapeHtml(href), escapeHtml(platform), c.foot.text)),
    values.support_email && link('mailto:{{support_email}}', '{{support_email}}', c.foot.text),
  ]);
  rows.push(
    `<tr><td class="side foot" bgcolor="${c.foot.ground}" style="background-color:${c.foot.ground};padding:18px 32px 20px 32px;${text};font-size:13px;line-height:1.6;color:${c.foot.text};">`
    + `<strong>${values.operator_name ? '{{operator_name}}' : '{{brand_name}}'}</strong>${values.co_organized ? `<br>${source.language === 'es' ? '{{host_label_es}}' : '{{host_label}}'}` : ''}<br>{{postal_address_html}}${footLinks ? `<br>${footLinks}` : ''}</td></tr>`,
  );

  return [
    '<!doctype html>',
    `<html lang="${source.language}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    '<meta name="supported-color-schemes" content="light">',
    `<style>a{color:${body.link};}.foot a{color:${c.foot.text};}@media (max-width:480px){.side{padding-left:24px!important;padding-right:24px!important;}}</style>`,
    `<!--[if mso]><style>.side,.side td,.side div,.side p,.side a,.side span{font-family:${outlookFont(look.text)}!important;}.side h1{font-family:${outlookFont(look.heading)}!important;}</style><![endif]-->`,
    '</head>',
    `<body style="margin:0;padding:0;background-color:${look.canvas};">`,
    source.preheader ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${source.preheader}</div>` : '',
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${look.canvas}" style="background-color:${look.canvas};">`,
    '<tr><td align="center" style="padding:24px 0;">',
    // Outlook for Windows ignores max-width.
    '<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->',
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;text-align:left;${design === 'plain' ? `border-top:6px solid ${look.brand};` : ''}">`,
    ...rows,
    '</table>',
    '<!--[if mso]></td></tr></table><![endif]-->',
    '</td></tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('\n');
}

/**
 * The html source of one email in the chosen design, tokens unrendered.
 *
 * @param {{ choice: string, plain: boolean, look: object, html: string, title: string,
 *   notice: object|null, values: object, escapeHtml: (value: string) => string }} email
 *   `plain` keeps the structure of a sign-in code; `notice` holds the words of
 *   a small event email (eventNotice.cjs)
 * @returns {string|null} null when the source is not a wrap() document, so it
 *   is sent as it was written
 */
function designedSource({ choice, plain, html, values, ...email }) {
  const source = readFrame(html);
  if (!source) return null;
  const chosen = choice === 'picture' && !values.header_image_url ? 'color' : choice;
  return build({ ...email, source, values, design: plain ? 'plain' : chosen });
}

module.exports = { designedSource, readFrame };
