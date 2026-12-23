import { beforeEach, describe, expect, it, vi } from 'vitest';

let reportingOn = true;
vi.mock('../lib/errorReporting.js', () => ({
  isClientErrorReportingEnabled: () => reportingOn,
}));
vi.mock('../lib/clientErrorReport.js', () => ({
  queueClientError: vi.fn(() => Promise.resolve(true)),
}));

const { queueClientError } = await import('../lib/clientErrorReport.js');
const { describeError, resetUserMessageReportsForTest, userMessage } = await import('./userMessage.js');
const { communicationsError } = await import('./components/communicationsErrors.js');
const { contentError } = await import('./contentError.js');
const { plannerError, plannerMessage } = await import('./plannerErrors.js');

const NOT_STORED = /not saved|was not|nothing changed|still on the site/i;

describe('userMessage', () => {
  beforeEach(() => {
    reportingOn = true;
    queueClientError.mockClear();
    resetUserMessageReportsForTest();
  });

  it('never says a lost answer was not saved, and says how to check', () => {
    for (const error of [
      { code: 'unconfirmed', status: 0 },
      { code: 'network' },
      { code: 'unavailable' },
      { code: 'deadline-exceeded' },
    ]) {
      const message = userMessage(error, { serverText: false });
      expect(message).not.toMatch(NOT_STORED);
      expect(message).toMatch(/new tab/);
    }
    expect(userMessage({ code: 'unconfirmed' }, { action: 'sent', what: 'the email' })).toMatch(/could not tell if the email was sent/);
  });

  it('reads a server code as the server answer, not as a Firestore code', () => {
    expect(userMessage({ status: 500, code: 'internal', message: 'Part of the send failed.' })).toBe('Part of the send failed.');
  });

  it('says nothing changed only for a refusal, and offers Report a problem', () => {
    const refused = describeError({ status: 400, code: 'unknown' });
    expect(refused.message).toMatch(/nothing changed/);
    expect(refused.report).toBe(true);
    const unknown = describeError(new TypeError('boom'), { serverText: false });
    expect(unknown.message).not.toMatch(NOT_STORED);
    expect(unknown.report).toBe(true);
  });

  it('keeps the server refusal and validation text', () => {
    expect(userMessage({ status: 400, message: 'Title: Enter a title.' })).toBe('Title: Enter a title.');
  });

  it('hides system terms, reports once, and never says the team was told', () => {
    const error = { status: 400, code: 'failed-precondition', message: 'Firestore cmsSchedule/abc failed-precondition' };
    const first = describeError(error);
    describeError(error);
    expect(first.message).not.toMatch(/firestore|cmsSchedule|precondition/i);
    expect(first.message).toMatch(/Press Report a problem so that we can fix it/);
    expect(first.report).toBe(true);
    expect(queueClientError).toHaveBeenCalledTimes(1);
    expect(queueClientError.mock.calls[0][0].context.source).toBe('planner-system-error');

    reportingOn = false;
    resetUserMessageReportsForTest();
    expect(userMessage(error)).toMatch(/Press Report a problem so that we can fix it/);
  });

  it('says the same words when the report was not sent', () => {
    queueClientError.mockReturnValueOnce(null);
    const error = { status: 400, code: 'failed-precondition', message: 'Firestore cmsSchedule/dropped failed-precondition' };
    const words = describeError(error);
    expect(words.message).toMatch(/Press Report a problem so that we can fix it/);
    expect(words.message).toMatch(/Report a problem/);
    expect(words.report).toBe(true);
  });

  it('reports a system error again after a report that did not arrive', async () => {
    const error = { status: 400, code: 'failed-precondition', message: 'Firestore cmsSchedule/xyz failed-precondition' };
    queueClientError.mockReturnValueOnce(Promise.resolve(false));
    describeError(error);
    await Promise.resolve();
    await Promise.resolve();
    describeError(error);
    expect(queueClientError).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    describeError(error);
    expect(queueClientError).toHaveBeenCalledTimes(2);
  });

  it('names sign-in and access problems', () => {
    expect(userMessage({ status: 401 }, { serverText: false })).toMatch(/Sign in again/);
    expect(userMessage({ code: 'permission-denied' }, { serverText: false })).toMatch(/do not have access/);
  });
});

describe('the three screen helpers use the shared words', () => {
  it('give one answer for a lost save', () => {
    const lost = { code: 'unconfirmed', status: 0, message: 'whatever' };
    const shared = userMessage(lost, { serverText: false });
    expect(communicationsError(lost, 'Screen words.')).toBe(shared);
    expect(contentError(lost).message).toBe(shared);
  });

  it('keep the screen fallback for a refusal on email and content screens', () => {
    expect(communicationsError({ status: 400, message: 'raw' }, 'The announcement was not saved.')).toBe('The announcement was not saved.');
    expect(contentError({ status: 400, code: 'x', message: 'raw diagnostic' }).message).not.toMatch(/raw diagnostic/);
  });

  it('show what is on the site already as the server wrote it, on every screen', () => {
    const error = { status: 409, code: 'already-posted', message: 'An update with this title and text already exists. Nothing was saved.' };
    expect(communicationsError(error, 'fallback')).toBe(error.message);
    expect(contentError(error, { fallback: 'fallback' })).toMatchObject({ message: error.message, status: 409 });
  });

  it('mark a planner failure whose fix is ours for a Report a problem button', () => {
    const mapped = plannerError({ status: 400, message: 'permission-denied on session_materials/x' });
    expect(mapped.report).toBe(true);
    expect(plannerMessage('startTime must be a string')).toBe('start time Enter text.');
  });
});
