'use strict';

/** event.signup_confirmation: a visitor signed up. See ./eventNotice.cjs. An organizer can write its words (../words.cjs). */

module.exports = require('./eventNotice.cjs').eventNoticeTemplate('event.signup_confirmation');
