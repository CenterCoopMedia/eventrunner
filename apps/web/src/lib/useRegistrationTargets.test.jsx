// The hook reads tickets and saved answers only when the form asks
// something, and reports loading until that read is done.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

let pushForm;
let catalogRead;
vi.mock('./registrationFormSource.js', () => ({ subscribeRegistrationForm: (onNext) => { pushForm = onNext; return () => {}; } }));
const ticketingRequestMock = vi.fn(async () => ({ tickets: [{ id: 't-1', status: 'valid', ticketClass: 'General' }], nextCursor: null }));
vi.mock('./ticketingCommerce.js', () => ({ ticketingRequest: (...args) => ticketingRequestMock(...args) }));
vi.mock('./useRegistrationLink.js', () => ({ readTicketingCatalog: () => catalogRead }));
let accountLinks;
const ownAnswersMock = vi.fn(async () => null);
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ accountLinks }) }));
vi.mock('./registrationAnswersApi.js', async (importOriginal) => ({ ...(await importOriginal()), readOwnAnswers: () => ownAnswersMock() }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: { id: 'event' } }) }));

const { useRegistrationTargets } = await import('./useRegistrationTargets.js');
const user = { uid: 'ada', emailVerified: true, getIdToken: async () => 't' };

beforeEach(() => {
  ticketingRequestMock.mockClear();
  accountLinks = { pending: false };
  catalogRead = Promise.resolve({ provider: 'manual' });
});

describe('useRegistrationTargets', () => {
  it('reads no tickets when the form asks nothing', async () => {
    const { result } = renderHook(() => useRegistrationTargets(user));
    expect(result.current.status).toBe('loading');
    act(() => pushForm({ revision: 1, standard: {}, custom: [] }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.questionCount).toBe(0);
    expect(ticketingRequestMock).not.toHaveBeenCalled();
  });

  it('stays loading until the tickets for a form that asks something are read', async () => {
    const { result } = renderHook(() => useRegistrationTargets(user));
    act(() => pushForm({ revision: 1, standard: { organization: { enabled: true } }, custom: [] }));
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.targets.map((target) => target.id)).toEqual(['t-1']);
    expect(result.current.saved).toEqual({ 't-1': null });
  });

  it('asks for the tickets beside the catalog, not after it', async () => {
    let answerCatalog;
    catalogRead = new Promise((resolve) => { answerCatalog = resolve; });
    const { result } = renderHook(() => useRegistrationTargets(user));
    act(() => pushForm({ revision: 1, standard: { organization: { enabled: true } }, custom: [] }));
    expect(ticketingRequestMock).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('loading');
    await act(async () => answerCatalog({ provider: 'manual' }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(ticketingRequestMock).toHaveBeenCalledTimes(1);
  });

  it('waits for the tickets that the sign-in still claims, and never shows none before that', async () => {
    accountLinks = { pending: true };
    ticketingRequestMock.mockResolvedValueOnce({ tickets: [], nextCursor: null });
    const { result, rerender } = renderHook(() => useRegistrationTargets(user));
    await act(async () => pushForm({ revision: 1, standard: { organization: { enabled: true } }, custom: [] }));
    expect(ticketingRequestMock).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('loading');
    accountLinks = { pending: false };
    rerender();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.targets.map((target) => target.id)).toEqual(['t-1']);
    expect(ticketingRequestMock).toHaveBeenCalledTimes(2);
  });

  it('adds the tickets that the claim finished later, and keeps the ones it shows and their new answers', async () => {
    accountLinks = { pending: true };
    const { result, rerender } = renderHook(() => useRegistrationTargets(user));
    await act(async () => pushForm({ revision: 1, standard: { organization: { enabled: true } }, custom: [] }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => result.current.setSaved('t-1', { answers: { organization: 'Example' } }));
    let answer;
    ticketingRequestMock.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    accountLinks = { pending: false };
    rerender();
    expect(ticketingRequestMock).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('ready');
    await act(async () => answer({ tickets: ['t-1', 't-2'].map((id) => ({ id, status: 'valid', ticketClass: 'General' })), nextCursor: null }));
    await waitFor(() => expect(result.current.targets.map((target) => target.id)).toEqual(['t-1', 't-2']));
    expect(result.current.saved).toEqual({ 't-1': { answers: { organization: 'Example' } }, 't-2': null });
    expect(ticketingRequestMock).toHaveBeenCalledTimes(2);
  });

  it('keeps the tickets it shows when the read after the claim fails, says so, and reads them again on request', async () => {
    accountLinks = { pending: true };
    const { result, rerender } = renderHook(() => useRegistrationTargets(user));
    await act(async () => pushForm({ revision: 1, standard: { organization: { enabled: true } }, custom: [] }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    ticketingRequestMock.mockRejectedValueOnce(new Error('The connection dropped.'));
    accountLinks = { pending: false };
    rerender();
    await waitFor(() => expect(result.current.error).toBe('The connection dropped.'));
    expect(result.current.status).toBe('ready');
    expect(result.current.targets.map((target) => target.id)).toEqual(['t-1']);
    ticketingRequestMock.mockImplementation(async (name) => (name === 'ticketingCatalog' ? { provider: 'manual' }
      : { tickets: ['t-1', 't-2'].map((id) => ({ id, status: 'valid', ticketClass: 'General' })), nextCursor: null }));
    act(() => result.current.retry());
    expect(result.current).toMatchObject({ status: 'ready', error: null, incomplete: true });
    await waitFor(() => expect(result.current.targets.map((target) => target.id)).toEqual(['t-1', 't-2']));
    expect(result.current.incomplete).toBe(false);
  });

  it('names no missing ticket at an event without tickets, when the read after the claim fails', async () => {
    accountLinks = { pending: true };
    catalogRead = Promise.resolve({ provider: 'none' });
    const { result, rerender } = renderHook(() => useRegistrationTargets(user));
    await act(async () => pushForm({ revision: 1, standard: { organization: { enabled: true } }, custom: [] }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const reads = ownAnswersMock.mock.calls.length;
    ownAnswersMock.mockRejectedValueOnce(new Error('unavailable'));
    accountLinks = { pending: false };
    await act(async () => rerender());
    await waitFor(() => expect(ownAnswersMock.mock.calls.length).toBe(reads + 1));
    expect(result.current).toMatchObject({ status: 'ready', error: null, incomplete: false, targets: [{ account: true }] });
  });
});
