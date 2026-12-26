// Admin speakers list + editor (issue #20). The HTTP seam is mocked, so
// these assert the exact request bodies the server contract expects:
//
//   • Create   → createSpeaker { speaker: {...} }, never a `uid` or
//                `inviteToken` (ADR 0001, decision 8 — both halves of the
//                users.speakerId ↔ speakers.uid pair move server-side).
//   • Update   → updateSpeaker { speakerId, speaker: {...} }.
//   • Delete   → deleteSpeaker { speakerId, soft: false }; a 409
//                too-many-references offers the soft delete, which is the
//                fallback §4.3 names.
//   • Server 400 → surfaced VERBATIM, including each `field: reason`.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, useLocation } from 'react-router';
import { SELF_EDITABLE_SPEAKER_FIELDS } from 'shared/speaker';

vi.mock('../../lib/configSource.js', () => ({ subscribeConfigDoc: () => () => {} }));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));

let speakerDocs = [];
// speaker_logistics/{id} documents the logistics panel reads, by path.
let logisticsDocs = {};
let listenerError = null;
// cmsSchedule and cmsSchedule_drafts documents, by collection name; null
// holds every other listener before its first snapshot.
let sessionDocs = {};
// The live speakers listener, so a test can deliver a teammate's change.
let pushSpeakers = null;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    if (name === 'speakers') {
      pushSpeakers = onNext;
      onNext(speakerDocs);
      if (listenerError) onError?.(listenerError);
    } else if (sessionDocs !== null) {
      onNext(sessionDocs[name] ?? [], { fromCache: false });
    }
    return () => {};
  },
  subscribeAdminDoc: (path, onNext) => {
    onNext(logisticsDocs[path] ?? null);
    return () => {};
  },
}));

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  onAuthStateChanged: (_auth, next) => {
    next({ uid: 'admin-1', email: 'admin@example.org', getIdToken: async () => 'id-token' });
    return () => {};
  },
  signInWithCustomToken: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));
vi.mock('firebase/firestore', () => ({
  collection: vi.fn(() => ({})),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn(() => ({})),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn(() => Promise.resolve({ docs: [], metadata: { fromCache: false } })),
}));

import App from '../../App.jsx';
import { markTourDone } from '../tourState.js';

const RAE = {
  id: 'rae-okonkwo',
  firstName: 'Rae',
  lastName: 'Okonkwo',
  slug: 'rae-okonkwo',
  email: 'rae@example.org',
  bio: 'Community reporter.',
  headshotPath: 'speakers/rae.jpg',
  organization: '[Demo] Cooperative',
  jobTitle: 'Editor',
  socialHandles: {},
  status: 'approved',
  uid: null,
  inviteToken: null,
  approvedAt: 'ignored',
  updatedAt: 'ignored',
};

function okResponse(body = {}) {
  return { ok: true, status: 200, json: async () => body };
}
function errorResponse(status, code, message) {
  return { ok: false, status, json: async () => ({ error: { code, message } }) };
}

async function renderAt(path, children = null) {
  const result = render(
    <MemoryRouter
      initialEntries={[path]}
    >
      <App />
      {children}
    </MemoryRouter>,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  // Three loading lines come and go in turn: the lazy admin chunk, the admin
  // probe the gate holds on ("Checking your access…"), and the page's own
  // chunk ("Loading speakers…"). Waiting until none is left keeps an
  // assertion from running in one of those gaps, a flake under load.
  await waitFor(
    () => {
      expect(document.querySelector('.loading-status__label')).toBeNull();
    },
    // The admin chunk now pulls the whole public app in with it (the theme
    // editor's frame renders real pages), so the first mount in a file can
    // outrun the default budget on a loaded machine.
    { timeout: 5000 },
  );
  return result;
}

let api;
// The list draws each speaker twice, as a table row and as a phone card,
// so list queries look inside the table.
const table = () => within(screen.getByRole('table'));
const bodyOf = (i) => JSON.parse(api.mock.calls[i][1].body);
const urlOf = (i) => String(api.mock.calls[i][0]);

beforeEach(() => {
  // The editor tour (issue #198) opens on a first visit and states the
  // record words this file reads; the account has already ended it.
  markTourDone('admin-1');
  speakerDocs = [];
  logisticsDocs = {};
  listenerError = null;
  sessionDocs = {};
  // The list asks for open invites whenever it mounts, editor routes
  // included, so that call is answered here and `api` sees only the rest.
  api = vi.fn();
  globalThis.fetch = vi.fn(async (url, init) =>
    String(url).endsWith('/listSpeakerInvites') ? okResponse({ invites: [] }) : api(url, init));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('speakers list', () => {
  it('lists every canonical record with one status word for anything not simply live', async () => {
    speakerDocs = [
      RAE,
      { ...RAE, id: 'sam-example', firstName: 'Sam', lastName: 'Example', slug: 'sam-example', status: 'draft', uid: 'u2' },
    ];
    await renderAt('/admin/speakers');

    expect(table().getByRole('button', { name: /^Rae Okonkwo/ })).toBeInTheDocument();
    // The list shows unpublished records too — that is why it reads the
    // canonical store rather than the public projection.
    expect(table().getByRole('button', { name: /^Sam Example/ })).toBeInTheDocument();
    expect(table().getByText('Draft, not invited')).toBeInTheDocument();
    // A live speaker with nothing to review needs no word at all.
    expect(table().getAllByRole('row')[1]).not.toHaveTextContent(/Live|Approved/);
  });

  it('offers reminders to accepted and approved speakers only, and opens the reminders page', async () => {
    speakerDocs = [
      RAE,
      { ...RAE, id: 'sam-example', firstName: 'Sam', lastName: 'Example', slug: 'sam-example', status: 'draft' },
    ];
    await renderAt('/admin/speakers');
    expect(table().getByRole('link', { name: 'Remind Rae Okonkwo' })).toHaveAttribute(
      'href',
      '/admin/speakers/reminders/send?speaker=rae-okonkwo',
    );
    expect(table().queryByRole('link', { name: 'Remind Sam Example' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Send reminders' })).toHaveAttribute('href', '/admin/speakers/reminders/send');
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menuitem', { name: 'Edit email wording' })).toHaveAttribute('href', '/admin/speakers/mail/wording');
  });

  it('counts a speaker as published in a session only when the published revision names them', async () => {
    const sam = { ...RAE, id: 'sam-example', firstName: 'Sam', lastName: 'Example', slug: 'sam-example' };
    speakerDocs = [RAE, sam];
    // The published session names Rae; an unsaved-to-the-site draft swaps
    // her for Sam. The site still shows Rae until the draft is published.
    sessionDocs = {
      cmsSchedule: [{ id: 's1', title: 'Opening session', dayId: 'day-1', speakerIds: ['rae-okonkwo'] }],
      cmsSchedule_drafts: [{ id: 's1', title: 'Opening session, renamed', dayId: 'day-1', speakerIds: ['sam-example'] }],
    };
    await renderAt('/admin/speakers/sam-example');
    const rows = table().getAllByRole('row');
    expect(rows.find((row) => row.textContent.includes('Rae Okonkwo'))).toHaveTextContent('Opening session');
    expect(rows.find((row) => row.textContent.includes('Sam Example'))).toHaveTextContent('Opening session, renamed');
    const where = screen.getByRole('region', { name: 'Where this speaker shows' });
    expect(within(where).getByRole('link', { name: 'Opening session, renamed' }).closest('li')).toHaveTextContent('(not published yet)');
  });

  it('lists a published session hidden from the site as hidden', async () => {
    speakerDocs = [RAE];
    sessionDocs = {
      cmsSchedule: [{ id: 's1', title: 'Opening session', dayId: 'day-1', speakerIds: ['rae-okonkwo'], visible: false }],
      cmsSchedule_drafts: [],
    };
    await renderAt('/admin/speakers/rae-okonkwo');
    const where = screen.getByRole('region', { name: 'Where this speaker shows' });
    expect(within(where).getByRole('link', { name: 'Opening session' }).closest('li')).toHaveTextContent('(hidden from the site)');
  });

  it('says the sessions are not loaded rather than that a speaker has none', async () => {
    speakerDocs = [RAE];
    sessionDocs = null;
    await renderAt('/admin/speakers');
    expect(table().getByText('Loading sessions…')).toBeInTheDocument();
    expect(table().queryByText('Not in a session yet')).toBeNull();
  });

  it('offers an empty state with a way in when there are no speakers', async () => {
    await renderAt('/admin/speakers');
    expect(screen.getByText('No speakers yet')).toBeInTheDocument();
  });

  it('fails soft when the listener errors', async () => {
    speakerDocs = [RAE];
    listenerError = new Error('permission denied');
    await renderAt('/admin/speakers');
    expect(table().getByRole('button', { name: /^Rae Okonkwo/ })).toBeInTheDocument();
    expect(screen.getByText('The list did not refresh. Trying again…')).toBeInTheDocument();
  });
});

describe('speaker editor', () => {
  it('keeps the fields in one reading order with the account link read-only', async () => {
    speakerDocs = [{ ...RAE, uid: 'linked-attendee' }];
    await renderAt('/admin/speakers/rae-okonkwo');
    const form = screen.getByLabelText('First name').closest('form');
    expect(screen.getByRole('dialog', { name: 'Rae Okonkwo' })).toContainElement(form);
    // The words a person sees: a busy label's hidden pending words are aria-hidden.
    const shown = (label) => {
      const copy = label.cloneNode(true);
      copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
      return copy.textContent.trim();
    };
    expect([...form.querySelectorAll('label')].map(shown)).toEqual([
      'First name', 'Last name', 'Pronouns optional', 'Job title', 'Organization',
      'Bio', 'Replace photo', 'None',
      'Default avatar 01', 'Default avatar 02', 'Default avatar 03',
      'Default avatar 04', 'Default avatar 05', 'Default avatar 06',
      'Email', 'Status',
    ]);
    expect(screen.queryByLabelText('Headshot path')).toBeNull();
    expect(screen.getByRole('group', { name: 'Headshot' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /path/i })).toBeNull();
    const upload = screen.getByText('Replace photo').closest('label');
    expect(upload).toHaveClass('border-admin-rule-strong');
    expect(upload).toHaveClass('text-admin-ink');
    expect(upload.className).not.toMatch(/text-text-primary/);
    expect(screen.getByRole('radio', { name: 'None' }).closest('label')).toHaveClass('text-admin-ink');
    const account = within(form).getByRole('heading', { name: 'Linked attendee account' })
      .closest('.admin-object-row');
    expect(account).toHaveTextContent('This speaker has an attendee account.');
    expect(account.querySelector('input, select, textarea, a, button')).toBeNull();
    expect(form).not.toHaveTextContent('linked-attendee');
    expect(api).not.toHaveBeenCalled();
  });

  it('creates a speaker without ever sending the server-owned link fields', async () => {
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/new');

    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Rae' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Okonkwo' } });
    fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Editor' } });
    expect(screen.getByLabelText('Page link')).toHaveValue('');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add speaker' }));
    });

    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(urlOf(0)).toMatch(/createSpeaker$/);
    const body = bodyOf(0);
    expect(body.speaker.firstName).toBe('Rae');
    expect(body.speaker.jobTitle).toBe('Editor');
    expect(body.speaker.slug).toBe('');
    expect(body.speaker).not.toHaveProperty('uid');
    expect(body.speaker).not.toHaveProperty('inviteToken');
    expect(body.speaker).not.toHaveProperty('approvedAt');
    expect(screen.queryByRole('group', { name: 'Headshot' })).toBeNull();
    expect(body.speaker.headshotPath).toBeNull();
  });

  it('sends a slug the operator types when the derived address is already used', async () => {
    api.mockResolvedValueOnce(okResponse({ speakerId: 'spk-2' }));
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Rae' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Okonkwo' } });
    fireEvent.change(screen.getByLabelText('Page link'), { target: { value: 'rae-okonkwo-2' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add speaker' }));
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.slug).toBe('rae-okonkwo-2');
  });

  it('sends an empty optional field as null rather than an empty string', async () => {
    api.mockResolvedValueOnce(okResponse({ speakerId: 'a-b' }));
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'B' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add speaker' }));
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.email).toBeNull();
    expect(bodyOf(0).speaker.headshotPath).toBeNull();
  });

  it('loads an existing record and updates it by id', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    expect(screen.getByLabelText('First name')).toHaveValue('Rae');
    expect(screen.getByLabelText('Bio')).toHaveValue('Community reporter.');

    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Updated bio.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(urlOf(0)).toMatch(/updateSpeaker$/);
    expect(bodyOf(0).speakerId).toBe('rae-okonkwo');
    expect(bodyOf(0).speaker).toEqual({ bio: 'Updated bio.' });
  });

  it('discards the previous profile when moving directly to a second speaker', async () => {
    const sam = { ...RAE, id: 'sam-example', firstName: 'Sam', lastName: 'Example', slug: 'sam-example', bio: 'Second profile.', headshotPath: '' };
    speakerDocs = [RAE, sam];
    api.mockResolvedValue(okResponse({ speakerId: sam.id }));
    await renderAt('/admin/speakers/rae-okonkwo', <Link to={`/admin/speakers/${sam.id}`}>Open second profile</Link>);

    const firstBio = await screen.findByLabelText('Bio');
    await waitFor(() => expect(firstBio).toHaveValue(RAE.bio));
    fireEvent.change(firstBio, { target: { value: 'Discard this first-speaker draft.' } });
    fireEvent.click(screen.getByRole('link', { name: 'Open second profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));

    await waitFor(() => expect(screen.getByLabelText('Bio')).toHaveValue(sam.bio));
    expect(screen.getByLabelText('First name')).toHaveValue('Sam');
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Update the second profile.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Saved. The public directory updates within moments.');
    expect(urlOf(0)).toMatch(/updateSpeaker$/);
    expect(bodyOf(0)).toMatchObject({ speakerId: sam.id, speaker: { bio: 'Update the second profile.' } });
    expect(bodyOf(0).speaker.firstName ?? sam.firstName).toBe(sam.firstName);
  });

  it('shows the speaker logistics to staff and saves pronouns with the profile', async () => {
    speakerDocs = [{ ...RAE, pronouns: 'she/her', profileSubmittedAt: new Date('2026-11-03T15:00:00Z') }];
    logisticsDocs = { 'speaker_logistics/rae-okonkwo': { travel: 'Train from Newark.', accessNeeds: null, avNeeds: 'A clip-on mic.' } };
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    expect(screen.getByRole('heading', { name: 'Logistics' })).toBeInTheDocument();
    expect(screen.getByText('Train from Newark.')).toBeInTheDocument();
    expect(screen.getByText('A clip-on mic.')).toBeInTheDocument();
    expect(screen.getByText('No answer')).toBeInTheDocument();
    // In the event's time zone (Eastern in the fixture config, or the default).
    expect(screen.getByText(/^Profile submitted Nov 3, 2026, \d{1,2}:00 [AP]M [A-Z]{2,4}\.$/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Pronouns/)).toHaveValue('she/her');

    fireEvent.change(screen.getByLabelText(/^Pronouns/), { target: { value: 'they/them' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.pronouns).toBe('they/them');
  });

  it('shows staff the discussion points the speaker saved last, and when', async () => {
    speakerDocs = [{
      ...RAE,
      // Saved within 15 minutes of an earlier save, so no email brought this text.
      discussionPoints: { text: 'Ask about Topic B.\nNot Topic A.', revision: 2, submittedAt: new Date('2026-11-03T15:00:00Z'), notification: { state: 'omitted' } },
    }];
    await renderAt('/admin/speakers/rae-okonkwo');

    const panel = within(screen.getByRole('heading', { name: 'Discussion points' }).closest('section'));
    expect(panel.getByText(/^Ask about Topic B\.\s+Not Topic A\.$/)).toBeInTheDocument();
    expect(panel.getByText(/^Saved Nov 3, 2026, \d{1,2}:00 [AP]M [A-Z]{2,4}\.$/)).toBeInTheDocument();

    act(() => pushSpeakers([RAE]));
    expect(panel.getByText('The speaker has not saved any discussion points yet.')).toBeInTheDocument();
  });

  it('saves a chosen default avatar and keeps that choice when the save fails', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(
      errorResponse(400, 'bad-request', 'bio: must be a string'),
    );
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.click(screen.getByRole('radio', { name: 'Default avatar 01' }));
    expect(screen.getByAltText('Your chosen default avatar')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.headshotPath).toBe('default-avatars/avatar-01.svg');
    expect(screen.getByRole('radio', { name: 'Default avatar 01' })).toBeChecked();
    expect(screen.getByAltText('Your chosen default avatar')).toBeInTheDocument();
  });

  it('clears the headshot on save when staff remove the photo', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(api).not.toHaveBeenCalled();
    expect(screen.getByText('Upload a photo')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.headshotPath).toBeNull();
  });

  it('shows a server rejection verbatim, field by field', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(
      errorResponse(400, 'bad-request', 'firstName: must be a non-empty string; slug: must be lowercase letters, digits, and single hyphens'),
    );
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Edited.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    // Each segment appears twice on purpose: once in the summary, once
    // against the input it names (aria-describedby).
    await waitFor(() =>
      expect(screen.getAllByText('First name: Enter a value.').length).toBeGreaterThan(0),
    );
    expect(screen.getByLabelText('First name')).toHaveAttribute('aria-invalid', 'true');
    expect(
      screen.getAllByText('Page link: must be lowercase letters, digits, and single hyphens').length,
    ).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Page link')).toBeNull();
    // The summary links the shown field (#2551). The page link is not on
    // this form, so its words stay a plain line.
    const alert = screen.getByRole('alert');
    fireEvent.click(within(alert).getByRole('button', { name: 'First name: Enter a value.' }));
    expect(screen.getByLabelText('First name')).toHaveFocus();
    expect(within(alert).getByText('Page link: must be lowercase letters, digits, and single hyphens').tagName).toBe('LI');
  });

  it.each([
    [true, 'They keep their attendee account.'],
    [false, 'Their attendee account stays, but it has no access now. To give access back, approve them in Attendees.'],
  ])('deletes through the atomic unlink endpoint (keptAccess: %s)', async (keptAccess, account) => {
    speakerDocs = [{ ...RAE, uid: 'u1' }];
    api.mockResolvedValueOnce(
      okResponse({ speakerId: 'rae-okonkwo', mode: 'hard', unlinkedSessions: ['s1', 's2'], unlinkedDrafts: [], clearedUid: 'u1', keptAccess }),
    );
    await renderAt('/admin/speakers/rae-okonkwo');
    // Moment 3: the first press states what is lost — the record and every
    // session link — and what the person keeps, and sends nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Delete this speaker' }));
    expect(screen.getByText(/every session that references them is unlinked/)).toHaveTextContent('The person keeps their attendee account. They lose its access if Attendees shows Ticket access ended or Revoked for them.');
    expect(api).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete this speaker' }));
    });

    // The editor returns to the list, which asks for its invites on mount,
    // so only the delete call is counted.
    expect(await screen.findByRole('heading', { level: 1, name: 'Speakers' })).toBeInTheDocument();
    expect(screen.getByText(`Speaker deleted and unlinked from 2 sessions. ${account}`)).toBeInTheDocument();
    const deletes = api.mock.calls.filter(([url]) => String(url).endsWith('/deleteSpeaker'));
    expect(deletes).toHaveLength(1);
    expect(urlOf(0)).toMatch(/deleteSpeaker$/);
    expect(bodyOf(0)).toEqual({ speakerId: 'rae-okonkwo', soft: false, expected: { updatedAt: null } });
  });

  it('offers the soft delete only after the server refuses the full unlink', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(
      errorResponse(409, 'too-many-references', 'This speaker is referenced by 600 session documents…'),
    );
    await renderAt('/admin/speakers/rae-okonkwo');

    // Not offered up front: two delete buttons nobody can tell apart is
    // worse than one plus a named fallback.
    expect(screen.queryByRole('button', { name: 'Mark this speaker removed' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Delete this speaker' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete this speaker' }));
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Mark this speaker removed' })).toBeInTheDocument(),
    );

    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo', mode: 'soft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark this speaker removed' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark this speaker removed' }));
    });
    // The editor returns to the speaker list, which asks for its invites
    // on mount, so only the delete calls are counted.
    expect(await screen.findByRole('heading', { level: 1, name: 'Speakers' })).toBeInTheDocument();
    const deletes = api.mock.calls.filter(([url]) => String(url).endsWith('/deleteSpeaker'));
    expect(deletes).toHaveLength(2);
    expect(JSON.parse(deletes[1][1].body)).toEqual({ speakerId: 'rae-okonkwo', soft: true, expected: { updatedAt: null } });
  });

  // `navigate('..')` resolves against the route tree, and the editor's route
  // is a sibling of the list under the admin layout, so '..' was the admin
  // index (the Overview) rather than the list. Every exit names the list.
  it('returns to the speaker list on Close', async () => {
    speakerDocs = [RAE];
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Speakers' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the public address when the name changes', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');
    expect(screen.queryByLabelText('Page link')).toBeNull();
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Raeanne' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.slug).toBe('rae-okonkwo');
    expect(bodyOf(0).speaker.firstName).toBe('Raeanne');
  });

  it('asks before leaving a speaker form with unsaved edits', async () => {
    speakerDocs = [RAE];
    await renderAt('/admin/speakers/rae-okonkwo');
    const firstName = screen.getByLabelText('First name');
    fireEvent.change(firstName, { target: { value: 'Raeanne' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(firstName).toHaveValue('Raeanne');
  });

  it('does not send a new speaker twice after a lost answer', async () => {
    api.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Rae' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Okonkwo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add speaker' }));
    expect(await screen.findByText(/copy your text, then reload this page and start again/)).toBeInTheDocument();
    fireEvent.submit(screen.getByLabelText('First name').closest('form'));
    expect(screen.getByRole('button', { name: 'Add speaker' })).toBeDisabled();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('keeps the name staff put back before a lost save appears on the listener', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce({ ok: false, status: 504, json: async () => ({}) });
    await renderAt('/admin/speakers/rae-okonkwo');
    const name = screen.getByLabelText('First name');
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    fireEvent.change(name, { target: { value: 'Raeanne' } });
    save();
    await screen.findByText(/could not tell if this was saved/i);
    fireEvent.change(name, { target: { value: 'Rae' } });
    act(() => pushSpeakers([{ ...RAE, firstName: 'Raeanne' }]));
    expect(name).toHaveValue('Rae');
    api.mockResolvedValueOnce(okResponse({ savedAt: 2000 }));
    save();
    await screen.findByText('Saved. The public directory updates within moments.');
    expect(bodyOf(1).speaker).toMatchObject({ firstName: 'Rae' });
  });

  it("opens the new speaker's own editor after a create", async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Rae' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Okonkwo' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add speaker' }));
    });
    // Only the edit form offers the delete.
    expect(await screen.findByRole('button', { name: 'Delete this speaker' })).toBeInTheDocument();
    expect(screen.getByLabelText('Bio')).toHaveValue('Community reporter.');
  });

  it('waits for a created speaker the listener has not delivered yet', async () => {
    speakerDocs = [];
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    function EntryState() {
      return <output data-testid="entry-state">{JSON.stringify(useLocation().state)}</output>;
    }
    await renderAt('/admin/speakers/new', <EntryState />);
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Rae' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Okonkwo' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add speaker' }));
    });
    expect(screen.queryByText('No such speaker')).toBeNull();
    expect(screen.getByText('Loading speaker…')).toBeInTheDocument();
    act(() => pushSpeakers([RAE]));
    expect(await screen.findByRole('button', { name: 'Delete this speaker' })).toBeInTheDocument();
    expect(screen.getByText('Speaker added. Add a headshot now that the record exists.')).toBeInTheDocument();
    // The first sighting clears the marker from the history entry, so a
    // return to this entry never waits again.
    expect(JSON.parse(screen.getByTestId('entry-state').textContent)).toMatchObject({ created: false });
    // Once seen, a removed record reads as missing, not as still loading.
    act(() => pushSpeakers([]));
    expect(await screen.findAllByText('No such speaker')).not.toHaveLength(0);
    expect(screen.queryByText('Loading speaker…')).toBeNull();
  });

  it('has no control for the account link, which is server-owned', async () => {
    speakerDocs = [{ ...RAE, uid: 'u1' }];
    await renderAt('/admin/speakers/rae-okonkwo');
    expect(screen.queryByLabelText(/uid/i)).toBeNull();
    expect(screen.getByText(/This speaker has an attendee account/)).toBeInTheDocument();
  });

  it('offers only the admin-settable statuses', async () => {
    speakerDocs = [RAE];
    await renderAt('/admin/speakers/rae-okonkwo');
    const options = [...screen.getByLabelText('Status').options].map((o) => o.value);
    // `invited` and `accepted` belong to the invite pipeline: they are
    // meaningful only alongside an inviteToken the server issues.
    expect(options).toEqual(['draft', 'approved', 'removed']);
  });

  it('omits status from an edit the admin did not make a status change in', async () => {
    // The regression: the form coerced an unsettable stored status to
    // `draft` and sent it on every save, so editing a bio silently reset
    // the invite pipeline.
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Updated bio.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker).not.toHaveProperty('status');
    expect(bodyOf(0).speaker.bio).toBe('Updated bio.');
  });

  it('asks before a save takes a published speaker off the site, and Go back saves nothing', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValue(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const dialog = screen.getByRole('dialog', { name: 'Take Rae Okonkwo off the site?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    expect(screen.queryByRole('dialog', { name: /off the site/ })).toBeNull();
    expect(screen.getByLabelText('Status')).toHaveValue('draft');
    expect(api).not.toHaveBeenCalled();
  });

  it('sends status only once the admin picks one', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'removed' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take off the site' })); });

    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker).toEqual({ status: 'removed' });
    expect(bodyOf(0).expectedStatus).toBe('approved');
  });

  it("keeps a teammate's newer status and edits when this form saves later", async () => {
    speakerDocs = [RAE];
    api.mockResolvedValue(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    // This tab publishes nothing new; it picks Removed and saves.
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'removed' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take off the site' })); });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toMatchObject({ speaker: { status: 'removed' }, expectedStatus: 'approved' });

    // A teammate restores the speaker to Draft and changes the organization.
    await act(async () => {
      pushSpeakers([{ ...RAE, status: 'draft', organization: 'Newer Org' }]);
    });
    expect(screen.getByLabelText('Status')).toHaveValue('draft');
    expect(screen.getByLabelText('Organization')).toHaveValue('Newer Org');

    // This tab's next save sends only its own edit: no old removal, no old
    // organization.
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Later bio.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toEqual({ speakerId: 'rae-okonkwo', speaker: { bio: 'Later bio.' }, expected: { bio: 'Community reporter.' } });
  });

  it('sends the bio as opened and keeps the typing when someone else changed it', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce(errorResponse(409, 'edit-conflict', 'Someone else changed this.'));
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Mine.' } });
    await act(async () => { pushSpeakers([{ ...RAE, bio: 'Theirs.' }]); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(bodyOf(0)).toMatchObject({ speaker: { bio: 'Mine.' }, expected: { bio: 'Community reporter.' } });
    expect(screen.getByLabelText('Bio')).toHaveValue('Mine.');
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Bio')).toHaveValue('Theirs.');
  });

  it("refuses a change back to the opened bio after a teammate saved theirs, and saves it on purpose", async () => {
    speakerDocs = [RAE];
    api.mockResolvedValue(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Mine.' } });
    await act(async () => { pushSpeakers([{ ...RAE, bio: 'Theirs.' }]); });
    // The server would keep "Theirs." for a bio sent as opened.
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: RAE.bio } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
    expect(screen.queryByText(/^Saved\./)).toBeNull();

    const details = screen.getByRole('alert').querySelector('details');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save mine anyway' })); });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toMatchObject({ speaker: { bio: RAE.bio }, expected: { bio: 'Theirs.' } });
  });

  it('moves the status precondition to the current status when saving a status pick over a conflict', async () => {
    speakerDocs = [RAE];
    api.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'edit-conflict', message: 'Someone else changed this.', fields: ['status'] } }) });
    api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'removed' } });
    await act(async () => { pushSpeakers([{ ...RAE, status: 'draft' }]); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Take off the site' })); });
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(bodyOf(0)).toMatchObject({ speaker: { status: 'removed' }, expectedStatus: 'approved' });
    const details = screen.getByText('See their version').closest('details');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save mine anyway' })); });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toMatchObject({ speaker: { status: 'removed' }, expectedStatus: 'draft', expected: { status: 'draft' } });
  });

  it('marks the status when someone else changed it first (issue 2622)', async () => {
    speakerDocs = [{ ...RAE, status: 'draft' }];
    // profile.cjs updateSpeaker's words; profile.test.cjs pins them.
    const words = 'Someone changed this speaker’s status to Invited. Reload the speaker before you change the status.';
    api.mockResolvedValueOnce(errorResponse(409, 'status-conflict', `status: ${words}`));
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'approved' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    const link = await screen.findByRole('button', { name: `Status: ${words}` });
    const field = screen.getByLabelText('Status');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(link);
    expect(field).toHaveFocus();
  });

  it('sends an unsaved status pick against the status it was made from', async () => {
    speakerDocs = [{ ...RAE, status: 'draft' }];
    api.mockResolvedValueOnce(errorResponse(409, 'status-conflict', 'Someone changed this speaker’s status.'));
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'approved' } });
    // A teammate sends an invitation before this pick is saved.
    await act(async () => {
      pushSpeakers([{ ...RAE, status: 'invited' }]);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0)).toMatchObject({ speaker: { status: 'approved' }, expectedStatus: 'draft' });
  });

  it('keeps an unsaved edit when a teammate changes the same field', async () => {
    speakerDocs = [RAE];
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Mine.' } });
    await act(async () => {
      pushSpeakers([{ ...RAE, bio: 'Theirs.' }]);
    });
    expect(screen.getByLabelText('Bio')).toHaveValue('Mine.');
  });

  for (const status of ['invited', 'accepted']) {
    it(`shows a ${status} speaker's status read-only and never sends it back`, async () => {
      speakerDocs = [{ ...RAE, status }];
      api.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
      await renderAt('/admin/speakers/rae-okonkwo');

      // No control at all — a select showing `draft` would be a lie about
      // what the record holds and an offer the server would reject.
      expect(screen.queryByLabelText('Status')).toBeNull();
      expect(screen.getByText(/Invitation sent|Accepted, awaiting approval/)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Edited.' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
      });

      await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
      expect(bodyOf(0).speaker).not.toHaveProperty('status');
    });
  }

  it('always sends a status when creating, since a new record needs one', async () => {
    api.mockResolvedValueOnce(okResponse({ speakerId: 'a-b' }));
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'B' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add speaker' }));
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.status).toBe('draft');
  });
});

// Invite actions on the list (issue #21). The buttons offered are exactly
// the transitions the server accepts — offering one it will reject is worse
// than offering none — and every action posts { speakerId } and nothing else.
describe('invite actions', () => {
  /**
   * The list calls listSpeakerInvites once on mount, so a test that wants a
   * click's request routes by endpoint rather than counting calls.
   */
  function routeInviteFetch({ invites = [], action } = {}) {
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).endsWith('/listSpeakerInvites')) return okResponse({ invites });
      if (typeof action === 'function') return action();
      return action ?? okResponse({});
    });
  }

  const callTo = (name) => fetch.mock.calls.find(([url]) => String(url).endsWith(`/${name}`));

  it('offers Invite for a draft speaker only', async () => {
    speakerDocs = [
      { ...RAE, id: 'draft-one', firstName: 'Draft', lastName: 'One', status: 'draft' },
      { ...RAE, id: 'published-one', firstName: 'Published', lastName: 'One', status: 'approved' },
    ];
    routeInviteFetch();
    await renderAt('/admin/speakers');

    expect(table().getByRole('button', { name: 'Invite Draft One' })).toBeInTheDocument();
    expect(table().queryByRole('button', { name: 'Invite Published One' })).not.toBeInTheDocument();
    expect(table().queryByRole('button', { name: /^Resend invite/ })).not.toBeInTheDocument();
  });

  it('offers Resend and Cancel for an invited speaker, and no Invite', async () => {
    speakerDocs = [{ ...RAE, id: 'invited-one', firstName: 'Invited', lastName: 'One', status: 'invited' }];
    routeInviteFetch();
    await renderAt('/admin/speakers');

    expect(table().getByRole('button', { name: 'Resend invite Invited One' })).toBeInTheDocument();
    expect(table().getByRole('button', { name: 'Cancel invite Invited One' })).toBeInTheDocument();
    expect(table().queryByRole('button', { name: 'Invite Invited One' })).not.toBeInTheDocument();
  });

  it("keeps a refused action's result in its speaker's row, through another speaker's action, and prevents overlapping requests", async () => {
    speakerDocs = [
      { ...RAE, status: 'invited' },
      { ...RAE, id: 'sam-example', firstName: 'Sam', lastName: 'Example', slug: 'sam-example', uid: 'u2', status: 'invited' },
    ];
    let answer;
    routeInviteFetch({ action: () => new Promise((resolve) => { answer = resolve; }) });
    await renderAt('/admin/speakers');
    const row = table().getByRole('button', { name: /^Rae Okonkwo/ }).closest('tr');
    const resend = within(row).getByRole('button', { name: 'Resend invite Rae Okonkwo' });
    resend.focus();
    fireEvent.click(resend);
    await waitFor(() => expect(callTo('resendSpeakerInvite')).toBeTruthy());
    expect(resend).toHaveAttribute('aria-busy', 'true');
    const cancel = within(row).getByRole('button', { name: 'Cancel invite Rae Okonkwo' });
    expect(cancel).toBeDisabled();
    fireEvent.click(cancel);
    expect(callTo('cancelSpeakerInvite')).toBeFalsy();
    await act(async () => { answer(errorResponse(409, 'invalid-status', 'This invitation is already accepted.')); });
    expect(within(row).getByRole('alert')).toHaveTextContent('This invitation is already accepted.');
    expect(resend).not.toHaveAttribute('aria-busy');
    expect(cancel).not.toBeDisabled();
    const other = table().getByRole('button', { name: /^Sam Example/ }).closest('tr');
    const resendOther = within(other).getByRole('button', { name: 'Resend invite Sam Example' });
    fireEvent.click(resendOther);
    await waitFor(() => expect(resendOther).toHaveAttribute('aria-busy', 'true'));
    await act(async () => { answer(okResponse({})); });
    expect(other.querySelector('.admin-row-result')).toHaveTextContent('Invitation emailed to Sam Example.');
    expect(within(row).getByRole('alert')).toHaveTextContent('This invitation is already accepted.');
  });

  it('names the resend round it shows, and says when another press already sent it', async () => {
    speakerDocs = [{ ...RAE, status: 'invited', inviteResends: 2 }];
    routeInviteFetch({ action: okResponse({ speakerId: RAE.id, status: 'invited', alreadyResent: true }) });
    await renderAt('/admin/speakers');
    const row = table().getByRole('button', { name: /^Rae Okonkwo/ }).closest('tr');
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Resend invite Rae Okonkwo' }));
    });
    await waitFor(() => expect(row.querySelector('.admin-row-result')).toHaveTextContent('A new invitation already went to Rae Okonkwo from another press. This one sent nothing.'));
    expect(JSON.parse(callTo('resendSpeakerInvite')[1].body)).toMatchObject({ speakerId: RAE.id, resendsSeen: 2 });
  });

  it("shows a phone card's result in its own card, even when the press moved no focus", async () => {
    speakerDocs = [{ ...RAE, status: 'invited' }];
    routeInviteFetch({ action: okResponse({}) });
    await renderAt('/admin/speakers');
    const card = document.querySelector('.admin-record-list__cards li');
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = function scrollIntoView() { scrolled(this); };
    try {
      await act(async () => {
        fireEvent.click(within(card).getByRole('button', { name: 'Resend invite Rae Okonkwo' }));
      });
      const result = card.querySelector('.admin-row-result');
      await waitFor(() => expect(result).toHaveTextContent('Invitation emailed to Rae Okonkwo.'));
      // The row and card results are identical markup, so compare identity.
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(scrolled.mock.calls[0][0]).toBe(result);
    } finally {
      delete Element.prototype.scrollIntoView;
    }
  });

  it('keeps the result on screen when the action moves its speaker out of the filter', async () => {
    speakerDocs = [{ ...RAE, status: 'accepted' }];
    routeInviteFetch({ action: okResponse({}) });
    await renderAt('/admin/speakers');
    fireEvent.click(screen.getByRole('button', { name: /^Not on the site/ }));
    const approve = table().getByRole('button', { name: 'Approve Rae Okonkwo' });
    approve.focus();
    await act(async () => { fireEvent.click(approve); });
    await waitFor(() => expect(callTo('updateSpeaker')).toBeTruthy());
    await act(async () => { pushSpeakers([{ ...RAE, status: 'approved' }]); });
    expect(screen.queryByRole('table')).toBeNull();
    const result = screen.getByText('Rae Okonkwo approved — they now appear on the public site.').closest('.admin-row-result');
    expect(result).not.toBeNull();
    await waitFor(() => expect(result).toHaveFocus());
  });

  it('posts sendSpeakerInvite with the speaker id and confirms', async () => {
    speakerDocs = [{ ...RAE, id: 'draft-one', firstName: 'Draft', lastName: 'One', status: 'draft' }];
    routeInviteFetch({ action: okResponse({ speakerId: 'draft-one', status: 'invited' }) });
    await renderAt('/admin/speakers');

    await act(async () => {
      fireEvent.click(table().getByRole('button', { name: 'Invite Draft One' }));
    });

    await waitFor(() => expect(callTo('sendSpeakerInvite')).toBeTruthy());
    expect(JSON.parse(callTo('sendSpeakerInvite')[1].body)).toEqual({ speakerId: 'draft-one' });
    // One result line above the list, and it names the speaker.
    expect(table().getByText(/Invitation emailed to Draft One/).closest('.admin-row-result')).not.toBeNull();
  });

  it('posts cancelSpeakerInvite and says the invitation was cancelled', async () => {
    speakerDocs = [{ ...RAE, id: 'invited-one', firstName: 'Invited', lastName: 'One', status: 'invited' }];
    routeInviteFetch({ action: okResponse({ speakerId: 'invited-one', status: 'draft' }) });
    await renderAt('/admin/speakers');

    await act(async () => {
      fireEvent.click(table().getByRole('button', { name: 'Cancel invite Invited One' }));
    });

    await waitFor(() => expect(callTo('cancelSpeakerInvite')).toBeTruthy());
    expect(table().getByText(/cancelled/)).toBeInTheDocument();
  });

  it('surfaces a refused transition verbatim', async () => {
    speakerDocs = [{ ...RAE, id: 'draft-one', firstName: 'Draft', lastName: 'One', status: 'draft' }];
    routeInviteFetch({
      action: errorResponse(
        409,
        'invalid-status',
        'This speaker already has an outstanding invitation. Resend it, or cancel it first.',
      ),
    });
    await renderAt('/admin/speakers');

    await act(async () => {
      fireEvent.click(table().getByRole('button', { name: 'Invite Draft One' }));
    });

    await waitFor(() =>
      expect(table().getByText(/already has an outstanding invitation/)).toBeInTheDocument(),
    );
  });

  it('offers Approve for an accepted speaker — the last step of the pipeline', async () => {
    // Without this the pipeline dead-ended: the editor shows a mid-pipeline
    // status read-only, so an accepted speaker had no route to `approved`
    // anywhere in the product, and `speakers_public` was unreachable.
    speakerDocs = [{ ...RAE, id: 'accepted-one', firstName: 'Accepted', lastName: 'One', status: 'accepted' }];
    routeInviteFetch({ action: okResponse({ speakerId: 'accepted-one' }) });
    await renderAt('/admin/speakers');

    await act(async () => {
      fireEvent.click(table().getByRole('button', { name: 'Approve Accepted One' }));
    });

    await waitFor(() => expect(callTo('updateSpeaker')).toBeTruthy());
    expect(JSON.parse(callTo('updateSpeaker')[1].body)).toEqual({
      speakerId: 'accepted-one',
      speaker: { status: 'approved' },
      expectedStatus: 'accepted',
    });
    expect(table().getByText(/now appear on the public site/)).toBeInTheDocument();
  });

  it('offers no pipeline action for a published or removed speaker', async () => {
    speakerDocs = [
      { ...RAE, id: 'published-one', firstName: 'Published', lastName: 'One', status: 'approved' },
      { ...RAE, id: 'removed-one', firstName: 'Removed', lastName: 'One', status: 'removed' },
    ];
    routeInviteFetch();
    await renderAt('/admin/speakers');

    for (const name of ['Invite', 'Resend invite', 'Cancel invite', 'Approve']) {
      expect(table().queryByRole('button', { name: new RegExp(`^${name} `) })).not.toBeInTheDocument();
    }
  });

  it('shows an invitation that was recorded but never delivered', async () => {
    const jobTitle = 'A long synthetic job title '.repeat(8).trim();
    const organization = 'A long synthetic organization '.repeat(8).trim();
    speakerDocs = [{ ...RAE, id: 'invited-one', firstName: 'Invited', lastName: 'One', status: 'invited', jobTitle, organization }];
    routeInviteFetch({
      invites: [
        { speakerId: 'invited-one', status: 'pending', sentAt: null, expiresAt: '2026-09-04T12:00:00.000Z' },
      ],
    });
    await renderAt('/admin/speakers');

    await waitFor(() => expect(table().getByText('Invite not sent. Select Resend invite.')).toBeVisible());
    expect(table().getByText(`${jobTitle}, ${organization}`)).toBeVisible();
  });

  it('shows the expiry of a delivered invitation', async () => {
    speakerDocs = [{ ...RAE, id: 'invited-one', firstName: 'Invited', lastName: 'One', status: 'invited' }];
    routeInviteFetch({
      invites: [
        {
          speakerId: 'invited-one',
          status: 'pending',
          sentAt: '2026-08-21T12:00:00.000Z',
          expiresAt: '2026-09-04T12:00:00.000Z',
        },
      ],
    });
    await renderAt('/admin/speakers');

    const expires = new Date('2026-09-04T12:00:00.000Z').toLocaleDateString(undefined, { dateStyle: 'medium' });
    await waitFor(() => expect(table().getByText(`Expires ${expires}`)).toBeInTheDocument());
  });
});

describe('pending-edit review (issue #22 review finding P1-1)', () => {
  function routePendingFetch({ action } = {}) {
    globalThis.fetch = vi.fn(async (url) => {
      if (String(url).endsWith('/listSpeakerInvites')) return okResponse({ invites: [] });
      if (typeof action === 'function') return action(String(url));
      return action ?? okResponse({});
    });
  }
  const callTo = (name) => fetch.mock.calls.find(([url]) => String(url).endsWith(`/${name}`));

  const review = () => screen.getByRole('region', { name: 'Changes to review' });
  /** The words under one field's label: its name, current value and proposed value. */
  const fieldRow = (label) => within(review()).getByText(label, { selector: 'dt' }).parentElement;

  it('shows a chip, the number of changes and a way to read them, and no blind Apply or Discard', async () => {
    speakerDocs = [
      // The step that queued the new organization queued the unchanged name with it.
      { ...RAE, id: 'rae-okonkwo', pendingEdits: { bio: 'new bio', organization: 'New Org', firstName: 'Rae' } },
    ];
    routePendingFetch();
    await renderAt('/admin/speakers');

    expect(table().getByText('Live, changes to review')).toBeInTheDocument();
    expect(table().getByText('2 profile changes from the speaker')).toBeInTheDocument();
    expect(table().queryByRole('button', { name: /^(Apply|Discard) changes/ })).not.toBeInTheDocument();
    fireEvent.click(table().getByRole('link', { name: 'Review changes Rae Okonkwo' }));
    expect(within(await screen.findByRole('dialog', { name: 'Rae Okonkwo' })).getByRole('region', { name: 'Changes to review' })).toBeInTheDocument();
  });

  it('offers no pending-edit affordance when there is nothing queued', async () => {
    speakerDocs = [{ ...RAE, id: 'rae-okonkwo' }];
    routePendingFetch();
    await renderAt('/admin/speakers/rae-okonkwo');

    expect(table().queryByText('Live, changes to review')).not.toBeInTheDocument();
    expect(table().queryByRole('link', { name: /^Review changes/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Changes to review' })).not.toBeInTheDocument();
  });

  it('shows the current and the proposed value of every field a speaker or an import can queue', async () => {
    const proposed = {
      firstName: 'Raeanne', lastName: 'Example', pronouns: 'they/them', email: 'new@example.org',
      bio: 'A new bio.\nIn two lines.', headshotPath: 'default-avatars/avatar-02.svg', organization: 'New Org', jobTitle: 'Publisher',
      socialHandles: { Website: 'https://example.org/rae', Mastodon: '@rae@example.org' },
    };
    expect(Object.keys(proposed)).toEqual(expect.arrayContaining([...SELF_EDITABLE_SPEAKER_FIELDS]));
    speakerDocs = [{
      ...RAE, pronouns: 'she/her', socialHandles: { Website: 'https://example.org/old' },
      pendingEdits: proposed, pendingEditsBy: 'rae@example.org', pendingEditsAt: new Date('2026-11-03T15:00:00Z'),
    }];
    routePendingFetch();
    await renderAt('/admin/speakers/rae-okonkwo');

    expect(review()).toHaveTextContent(/Last sent by rae@example\.org on Nov 3, 2026, \d{1,2}:00 [AP]M [A-Z]{2,4}\./);
    const rows = [
      ['First name', 'Rae', 'Raeanne'], ['Last name', 'Okonkwo', 'Example'], ['Pronouns', 'she/her', 'they/them'],
      ['Email', 'rae@example.org', 'new@example.org'], ['Bio', 'Community reporter.', 'A new bio. In two lines.'],
      ['Organization', '[Demo] Cooperative', 'New Org'], ['Job title', 'Editor', 'Publisher'],
      ['Links', 'Website: https://example.org/old', 'Mastodon: @rae@example.org Website: https://example.org/rae'],
    ];
    for (const [label, current, next] of rows) {
      expect(fieldRow(label)).toHaveTextContent(`${label}Current${current}Proposed${next}`);
    }
    const photos = within(fieldRow('Headshot'));
    expect(photos.getByAltText('Current photo of Rae Okonkwo').src).toContain(encodeURIComponent('speakers/rae.jpg'));
    expect(photos.getByAltText('Proposed default avatar')).toHaveAttribute('src', expect.stringContaining('avatar-02.svg'));
  });

  it('says in words which fields a change empties and which stay the same', async () => {
    speakerDocs = [{ ...RAE, pendingEdits: { bio: '', headshotPath: null, firstName: 'Rae', lastName: 'Okonkwo', pronouns: '' } }];
    routePendingFetch();
    await renderAt('/admin/speakers/rae-okonkwo');

    for (const label of ['Bio', 'Headshot']) expect(fieldRow(label)).toHaveTextContent(/ProposedEmpty\. Apply clears the field\.$/);
    expect(within(review()).getByText('No change in First name, Last name and Pronouns.')).toBeInTheDocument();
  });

  it('applies the changes the panel shows, then puts focus on the result and back on the row', async ({ onTestFinished }) => {
    // Without matchMedia the shell keeps its phone menu open over an inert list.
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const queued = { ...RAE, pendingEdits: { bio: 'new bio' }, pendingEditsAt: { toMillis: () => 1_700_000_000_000 } };
    speakerDocs = [queued];
    routePendingFetch({ action: () => okResponse({ speakerId: 'rae-okonkwo', appliedFields: ['bio'] }) });
    await renderAt('/admin/speakers');
    fireEvent.click(table().getByRole('link', { name: 'Review changes Rae Okonkwo' }));

    const apply = within(await screen.findByRole('region', { name: 'Changes to review' })).getByRole('button', { name: 'Apply changes' });
    apply.focus();
    await act(async () => { fireEvent.click(apply); });
    await waitFor(() => expect(callTo('applySpeakerPendingEdits')).toBeTruthy());
    expect(JSON.parse(callTo('applySpeakerPendingEdits')[1].body)).toEqual({ speakerId: 'rae-okonkwo', pendingEditsAt: 1_700_000_000_000 });

    act(() => pushSpeakers([{ ...queued, bio: 'new bio', pendingEdits: null, pendingEditsAt: null }]));
    expect(screen.queryByRole('region', { name: 'Changes to review' })).toBeNull();
    expect(screen.getByLabelText('Bio')).toHaveValue('new bio');
    expect(document.activeElement).toHaveTextContent(/^Changes applied\./);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(table().getByRole('button', { name: /^Rae Okonkwo/ })).toHaveFocus();
  });

  it('deletes the version its own Apply stored', async () => {
    const at = (ms) => ({ toMillis: () => ms });
    const queued = { ...RAE, updatedAt: at(1_000), pendingEdits: { bio: 'new bio' }, pendingEditsAt: at(2_000) };
    speakerDocs = [queued];
    routePendingFetch({ action: () => okResponse({ speakerId: 'rae-okonkwo', appliedFields: ['bio'], savedAt: 3_000 }) });
    await renderAt('/admin/speakers/rae-okonkwo');
    await act(async () => { fireEvent.click(within(review()).getByRole('button', { name: 'Apply changes' })); });
    act(() => pushSpeakers([{ ...queued, bio: 'new bio', updatedAt: at(3_000), pendingEdits: null, pendingEditsAt: null }]));

    fireEvent.click(screen.getByRole('button', { name: 'Delete this speaker' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete this speaker' })); });
    expect(JSON.parse(callTo('deleteSpeaker')[1].body)).toEqual({ speakerId: 'rae-okonkwo', soft: false, expected: { updatedAt: 3_000 } });
  });

  it('says that the changes are discarded and puts focus on that message', async () => {
    const queued = { ...RAE, pendingEdits: { bio: 'new bio' }, pendingEditsAt: { toMillis: () => 1 } };
    speakerDocs = [queued];
    routePendingFetch({ action: () => okResponse({ speakerId: 'rae-okonkwo' }) });
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.click(within(review()).getByRole('button', { name: 'Discard changes' }));
    const discard = within(review()).getByRole('button', { name: 'Discard pending changes' });
    discard.focus();
    await act(async () => { fireEvent.click(discard); });
    act(() => pushSpeakers([{ ...queued, pendingEdits: null, pendingEditsAt: null }]));

    expect(screen.queryByRole('region', { name: 'Changes to review' })).toBeNull();
    expect(screen.getByLabelText('Bio')).toHaveValue('Community reporter.');
    expect(document.activeElement).toHaveTextContent(/^Changes discarded\. The profile stays as it was\.$/);
  });

  it('names the fields before a discard, and discards only the changes the question named', async () => {
    const queued = { ...RAE, pendingEdits: { bio: 'new bio', headshotPath: 'speaker-photos/rae-okonkwo/queued/rae.png', firstName: 'Rae' }, pendingEditsAt: { toMillis: () => 1 } };
    speakerDocs = [queued];
    routePendingFetch({ action: () => errorResponse(409, 'stale-confirmation', 'The speaker changed these edits after you opened them. Review them again.') });
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.click(within(review()).getByRole('button', { name: 'Discard changes' }));
    expect(within(review()).getByText(/^This removes the proposed changes to Bio and Headshot\. The profile stays as it is\./)).toBeInTheDocument();
    expect(within(review()).getByText(/Cleanup permanently deletes an unused queued photo/)).toHaveTextContent('The photo stays if another speaker or site content uses it.');
    expect(callTo('discardSpeakerPendingEdits')).toBeFalsy();
    // The speaker sends a newer change while the question is open.
    act(() => pushSpeakers([{ ...queued, pendingEditsAt: { toMillis: () => 2 } }]));
    await act(async () => {
      fireEvent.click(within(review()).getByRole('button', { name: 'Discard pending changes' }));
    });

    await waitFor(() => expect(callTo('discardSpeakerPendingEdits')).toBeTruthy());
    expect(JSON.parse(callTo('discardSpeakerPendingEdits')[1].body)).toEqual({ speakerId: 'rae-okonkwo', pendingEditsAt: 1 });
    expect(screen.getByRole('alert')).toHaveTextContent('Review them again.');
  });
});
