import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, callApi } from '../api.js';
import { AppRoutes } from '../App.jsx';
import { AuthContext } from '../auth.jsx';
import { replacePage } from '../setup/leavePage.js';
import { fakeAuth } from '../test/renderPage.jsx';

vi.mock('../api.js', async (importOriginal) => ({ ...(await importOriginal()), callApi: vi.fn() }));
vi.mock('../setup/leavePage.js', () => ({ leavePage: vi.fn(), replacePage: vi.fn() }));

const SITE = 'https://summit.example/admin/ticketing';

function comeBack(query, auth = fakeAuth({ user: null })) {
  render(
    <AuthContext.Provider value={auth}>
      <MemoryRouter initialEntries={[`/connect/stripe/return${query}`]}><AppRoutes /></MemoryRouter>
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  callApi.mockReset();
  replacePage.mockReset();
});

describe('Coming back from Stripe for a client site', () => {
  it.each([
    ['with no Console sign-in', null],
    ['with a Console sign-in', undefined],
  ])('goes to the site once, with the code after the #, %s', async (_name, user) => {
    callApi.mockResolvedValue({ returnUrl: SITE });
    comeBack('?code=c1&state=site_s1', user === null ? undefined : fakeAuth());
    await waitFor(() => expect(replacePage).toHaveBeenCalledTimes(1));
    expect(replacePage).toHaveBeenCalledWith(`${SITE}#state=site_s1&code=c1`);
    expect(callApi.mock.calls).toEqual([['siteStripeReturn', { state: 'site_s1' }]]);
  });

  it('says that the Owner refused, with no code', async () => {
    callApi.mockResolvedValue({ returnUrl: SITE });
    comeBack('?error=access_denied&state=site_s1');
    await waitFor(() => expect(replacePage).toHaveBeenCalledWith(`${SITE}#state=site_s1&denied=1`));
  });

  it('shows what to do when the state is old', async () => {
    callApi.mockRejectedValue(new ApiError(400, 'state-mismatch', 'It took too long.'));
    comeBack('?code=c1&state=site_s1');
    expect(await screen.findByRole('alert')).toHaveTextContent('It took too long.');
    expect(screen.getByText(/connect Stripe again there/)).toBeInTheDocument();
    expect(replacePage).not.toHaveBeenCalled();
  });

  it('still asks for a sign-in when the Console itself started the connection', async () => {
    comeBack('?code=c1&state=s1');
    expect(await screen.findByRole('heading', { name: /sign in/i })).toBeInTheDocument();
    expect(callApi).not.toHaveBeenCalled();
  });
});
