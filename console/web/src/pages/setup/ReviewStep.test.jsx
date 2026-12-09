import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { application, fullAnswers, serveApi } from '../../test/application.js';
import { renderSetup } from '../../test/setupPage.jsx';

vi.mock('../../api.js', async (importOriginal) => ({ ...(await importOriginal()), callApi: vi.fn() }));

beforeEach(() => {
  serveApi();
});

describe('Review step', () => {
  it('shows a summary of every step, with a link to change each one', async () => {
    renderSetup('review');
    expect(await screen.findByRole('heading', { level: 2, name: 'Your organization' })).toBeInTheDocument();
    expect(screen.getByText('NC Local News Summit')).toBeInTheDocument();
    expect(screen.getByText('nclocal.eventrunner.org')).toBeInTheDocument();
    expect(screen.getByText('Thursday, 13 May 2027, 9:00 a.m. to 5:00 p.m.')).toBeInTheDocument();
    expect(screen.getByText('Sell with Stripe')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Tickets' })).getByText('NC Local')).toBeInTheDocument();
    expect(screen.getByText('NC Local <hello@nclocal.eventrunner.org>')).toBeInTheDocument();
    expect(screen.getByText('Your team has at least two owners.')).toBeInTheDocument();
    for (const [title, path] of [
      ['your organization', 'organization'], ['your event', 'event'], ['your web address', 'web-address'],
      ['your team', 'team'], ['tickets', 'tickets'], ['email', 'email'],
    ]) {
      expect(screen.getByRole('link', { name: `Edit ${title}` })).toHaveAttribute('href', `/organizations/o1/applications/a1/${path}?from=review`);
    }
  });

  it.each(['', undefined])('marks an unset sender as Not answered (%s)', async (senderName) => {
    const answers = fullAnswers();
    answers.email.senderName = senderName;
    serveApi({ getApplication: { application: application({ answers }) } });
    renderSetup('review');
    const email = await screen.findByRole('region', { name: 'Email' });
    expect(within(email).getByText('From').closest('.summary-row')).toHaveTextContent('Not answered');
  });

  it.each(['', '  \n  '])('distinguishes optional and required blank answers (%j)', async (blank) => {
    const answers = fullAnswers();
    answers.organization = { name: blank, website: blank, address: blank };
    answers.event.tagline = blank;
    answers.event.venue = { name: blank, address: blank };
    serveApi({ getApplication: { application: application({ answers }) } });
    renderSetup('review');
    const organization = await screen.findByRole('region', { name: 'Your organization' });
    const event = screen.getByRole('region', { name: 'Your event' });
    for (const label of ['Name', 'Mailing address']) {
      expect(within(organization).getByText(label).closest('.summary-row')).toHaveTextContent('Not answered');
    }
    expect(within(organization).getByText('Website').closest('.summary-row')).toHaveTextContent('Not provided');
    for (const label of ['Description', 'Venue']) {
      expect(within(event).getByText(label).closest('.summary-row')).toHaveTextContent('Not provided');
    }
  });

  it('moves on with Next, and says what comes next', async () => {
    renderSetup('review');
    expect(await screen.findByRole('button', { name: 'Next: Agreement' })).toBeInTheDocument();
    expect(screen.getByText(/Check your event details, then continue to the hosting agreement/)).toBeInTheDocument();
  });

  it('shows the open problems, and a missing second Owner is not one of them', async () => {
    serveApi({
      getApplication: { application: application({ errors: { 'tickets.choice': 'Choose how you sell tickets.' }, ownersNeeded: 1 }) },
    });
    renderSetup('review');
    const title = await screen.findByRole('heading', { name: 'Answers that need attention' });
    const problems = within(title.closest('section'));
    expect(problems.getByRole('link', { name: 'Choose how you sell tickets.' }))
      .toHaveAttribute('href', '/organizations/o1/applications/a1/tickets?check=1&from=review#f-tickets-choice');
    expect(problems.getByRole('listitem')).toHaveTextContent('Tickets: Choose how you sell tickets.');
    expect(screen.queryByText(/Add a second Owner/)).not.toBeInTheDocument();
    expect(screen.getByText(/A second owner can help manage your team/)).toBeInTheDocument();
    expect(screen.getByText('Finish the answers above first. Then you can continue.')).toBeInTheDocument();
  });
});
