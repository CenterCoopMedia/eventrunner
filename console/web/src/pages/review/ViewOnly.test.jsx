// The pages as a view-only person gets them: one plain line, and no control
// that the server would refuse (console/functions/src/viewOnly.test.cjs).
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { callApi } from '../../api.js';
import { application, connections, team } from '../../test/application.js';
import { renderPage } from '../../test/renderPage.jsx';
import ApplicationStatus from '../ApplicationStatus.jsx';
import OrganizationHome from '../OrganizationHome.jsx';
import Organizations from '../Organizations.jsx';
import Team from '../Team.jsx';
import ConsoleSettings from './ConsoleSettings.jsx';
import Deployments from './Deployments.jsx';
import ProblemReportReceipts from './ProblemReportReceipts.jsx';
import ReviewApplication from './ReviewApplication.jsx';
import ReviewQueue from './ReviewQueue.jsx';
import SignupLinks from './SignupLinks.jsx';
import SiteErrors from './SiteErrors.jsx';

vi.mock('../../api.js', () => ({ callApi: vi.fn() }));

const LINE = 'Your account can view the console, but it cannot make changes.';
const AT = '2026-12-01T12:00:00.000Z';
const reader = { operator: false, viewOnly: true, myRole: null };
const org = { id: 'o1', name: 'NC Local', createdAt: AT };
const group = (state) => ({ kind: 'client-error', route: `/admin/${state}`, count: 1, lastSeenAt: AT, resolve: { state } });
const agreement = { version: 2, title: 'Hosting terms', body: 'The agreement text.', savedAt: AT };

const ANSWERS = {
  listOrganizations: { ...reader, organizations: [], allOrganizations: [org] },
  getTeam: team({ ...reader, ownersNeeded: 1, invites: [{ id: 'i1', email: 'eve@example.org', role: 'editor', expiresAt: AT }] }),
  listApplications: { ...reader, applications: [] },
  getApplication: { application: application({ ...reader, status: 'approved', canEdit: false, canAccept: false, canWithdraw: false, connections: connections({ canChange: false, canDisconnect: false }),
    build: { failed: true, needsReconnect: false, needsHelp: true } }) },
  listApplicationsForReview: { viewOnly: true, status: 'approved', applications: [] },
  getApplicationForReview: {
    viewOnly: true, canRetryBuild: false, organization: org, team: { members: [], invites: [] }, connection: { label: 'Not connected yet' }, build: null,
    application: { id: 'a1', orgId: 'o1', status: 'draft', answers: null, ticketChoice: null, history: [], review: null, revision: 1 },
  },
  listDeployments: { viewOnly: true, checkedAt: AT, nextPage: null, sites: [{ id: 'a1', eventName: 'Local Summit', environment: 'nclocal',
    build: { state: 'failed', steps: [] }, canStop: false, canRetry: false, canRedeploy: false, runs: [], health: null }] },
  listSiteErrors: { viewOnly: true, waiting: false, sites: [{ id: 'event-one', name: 'Local Summit', state: 'ok', triedAt: AT, checkedAt: AT,
    open: 2, newInLastDay: 1, listed: 2, groups: [group('open'), group('refused')] }] },
  listSignupLinks: { viewOnly: true, links: [{ id: 'l1', organizationName: 'NC Local', status: 'open', createdAt: AT, expiresAt: AT }] },
  getConsoleSettings: { viewOnly: true, settings: { gcpFolder: 'folders/123456789012', billingAccount: null, region: 'us-central1' }, agreement, smallEventsAgreement: null },
  getProblemReportReceipts: { viewOnly: true, receipts: [] },
};

// Every page of an operator, with the buttons that only read.
const PAGES = [
  ['all organizations', <Organizations key="p" />, '/', '/', ['Refresh organizations']],
  ['an organization', <OrganizationHome key="p" />, '/organizations/:orgId', '/organizations/o1', ['Refresh event sites']],
  ['a team', <Team key="p" />, '/organizations/:orgId/team', '/organizations/o1/team', []],
  ['a request status', <ApplicationStatus key="p" />, '/organizations/:orgId/applications/:appId', '/organizations/o1/applications/a1', []],
  ['the review queue', <ReviewQueue key="p" />, '/review', '/review', ['Refresh requests']],
  ['a request in review', <ReviewApplication key="p" />, '/review/:appId', '/review/a1', ['Refresh request']],
  ['deployments', <Deployments key="p" />, '/review/deployments', '/review/deployments', ['Refresh deployments']],
  ['site errors', <SiteErrors key="p" />, '/review/site-errors', '/review/site-errors', []],
  ['signup links', <SignupLinks key="p" />, '/review/links', '/review/links', ['Refresh links']],
  ['console settings', <ConsoleSettings key="p" />, '/review/settings', '/review/settings', []],
  ['problem reports', <ProblemReportReceipts key="p" />, '/review/problem-reports', '/review/problem-reports', []],
];

describe('a view-only person', () => {
  it.each(PAGES)('reads %s, with one line that says so and no action', async (_, element, route, path, reads) => {
    callApi.mockImplementation(async (name) => ANSWERS[name]);
    renderPage(element, { path, route });
    expect(await screen.findAllByText(LINE)).toHaveLength(1);
    expect(screen.queryAllByRole('button', { hidden: true }).map((node) => node.getAttribute('aria-label') || node.textContent)).toEqual(reads);
    expect(screen.queryAllByRole('textbox')).toEqual([]);
    expect(screen.queryByRole('link', { name: 'Create signup link' })).not.toBeInTheDocument();
  });

  it('reads the settings and the agreement as text', async () => {
    callApi.mockImplementation(async (name) => ANSWERS[name]);
    renderPage(<ConsoleSettings />, { path: '/review/settings', route: '/review/settings' });
    expect(await screen.findByText('folders/123456789012')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Hosting terms' })).toBeInTheDocument();
    expect(screen.getByText('The agreement text.')).toBeInTheDocument();
  });

  it('sees that a build stopped, and is not told to retry it', async () => {
    callApi.mockImplementation(async (name) => ANSWERS[name]);
    renderPage(<ApplicationStatus />, { path: '/organizations/o1/applications/a1', route: '/organizations/:orgId/applications/:appId' });
    expect(await screen.findByText('The site setup did not finish.')).toBeInTheDocument();
    expect(screen.queryByText(/Select Retry|Ask an Owner on your team/)).not.toBeInTheDocument();
  });
});
