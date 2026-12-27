'use strict';

/** Whether a DNS record is one that Cloudflare Email Routing adds to a name that receives mail. */
function isRoutingRecord(record) {
  return (record.type === 'MX' && /\.mx\.cloudflare\.net\.?$/i.test(record.content))
    || (record.type === 'TXT' && /^"?v=spf1 .*_spf\.mx\.cloudflare\.net/i.test(record.content));
}

module.exports = { isRoutingRecord };
