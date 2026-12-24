import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { callApi } from '../api.js';
import { application, team } from '../test/application.js';
import { renderPage } from '../test/renderPage.jsx';
import AcceptedAgreement from './AcceptedAgreement.jsx';
import ApplicationStatus from './ApplicationStatus.jsx';
import Deployments from './review/Deployments.jsx';
import ReviewApplication from './review/ReviewApplication.jsx';
import SiteErrors from './review/SiteErrors.jsx';
import SignupLinks from './review/SignupLinks.jsx';

vi.mock('../api.js', () => ({ callApi: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const requestPage = { path: '/organizations/o1/applications/a1', route: '/organizations/:orgId/applications/:appId' };
const draft = { application: application() };
const reviewTeam = team();

it.each([
  ['accepted agreement', <AcceptedAgreement />, requestPage, 'getAgreement', { accepted: null }, /Open your request to read and accept/],
  ['signup links', <SignupLinks />, { path: '/review/links' }, 'listSignupLinks', { links: [] }, /Create a signup link to invite your first client/],
  ['deployments', <Deployments />, { path: '/review/deployments' }, 'listDeployments', { sites: [] }, /No client sites have started building/],
  ['site errors', <SiteErrors />, { path: '/review/site-errors' }, 'listSiteErrors', { sites: [], waiting: false }, /No client site has been checked yet/],
  ['request under review', <ReviewApplication />, { path: '/review/a1', route: '/review/:appId' }, 'getApplicationForReview',
    { ...draft, organization: reviewTeam.organization, team: reviewTeam, connection: { label: 'Connected' } }, /Decision/],
  ['application status', <ApplicationStatus />, requestPage, 'getApplication', draft, /Continue the setup/],
])('retries %s at ten seconds and ignores the original read while the retry is pending', async (_name, page, route, action, result, content) => {
  vi.useFakeTimers();
  const reads = [];
  callApi.mockImplementation(() => new Promise((resolve, reject) => reads.push({ resolve, reject })));
  renderPage(page, route);
  expect(callApi.mock.calls.map(([name]) => name)).toEqual([action]);

  act(() => vi.advanceTimersByTime(9999));
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1));
  const retry = screen.getByRole('button', { name: 'Try again' });
  fireEvent.click(retry);
  fireEvent.click(retry);
  expect(callApi.mock.calls.map(([name]) => name)).toEqual([action, action]);

  await act(async () => reads[0].reject(new Error('The original read failed.')));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText(content)).not.toBeInTheDocument();
  expect(retry).toHaveAttribute('aria-busy', 'true');

  await act(async () => reads[1].resolve(result));
  expect(screen.getByText(content)).toBeInTheDocument();
  expect(retry).not.toBeInTheDocument();
});

it('repeats a failed agreement read without leaving the page', async () => {
  callApi.mockRejectedValueOnce(new Error('The agreement could not be read.')).mockResolvedValueOnce({ accepted: null });
  renderPage(<AcceptedAgreement />, requestPage);
  expect(await screen.findByRole('alert')).toHaveTextContent('The agreement could not be read.');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/Open your request to read and accept/)).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(callApi).toHaveBeenCalledTimes(2);
});
