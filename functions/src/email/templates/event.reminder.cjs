'use strict';

/** event.reminder: one day before, and one to two hours before. See ./eventNotice.cjs. The wording is fixed. */

module.exports = require('./eventNotice.cjs').eventNoticeTemplate('event.reminder');
