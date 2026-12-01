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
import { Link, MemoryRouter } from 'react-router';

vi.mock('../../lib/configSource.js', () => ({ subscribeConfigDoc: () => () => {} }));
vi.mock('../../lib/contentSource.js', () => ({
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));

let speakerDocs = [];
// speaker_logistics/{id} documents the logistics panel reads, by path.
let logisticsDocs = {};
let listenerError = null;
// The live speakers listener, so a test can deliver a teammate's change.
let pushSpeakers = null;
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext, onError) => {
    if (name === 'speakers') {
      pushSpeakers = onNext;
      onNext(speakerDocs);
      if (listenerError) onError?.(listenerError);
    } else {
      onNext([]);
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
  // Two waits, not one: the lazy admin chunk, and then the admin probe the
  // gate holds on (AdminGate renders "Checking your access…" until it
  // answers). Waiting only for the chunk lets an assertion run while the
  // gate is still checking, which is a flake under load, not a bug.
  await waitFor(
    () => {
      expect(screen.queryByText('Loading admin…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
      expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
    },
    // The admin chunk now pulls the whole public app in with it (the theme
    // editor's frame renders real pages), so the first mount in a file can
    // outrun the default budget on a loaded machine.
    { timeout: 5000 },
  );
  return result;
}

const bodyOf = (i) => JSON.parse(fetch.mock.calls[i][1].body);
const urlOf = (i) => String(fetch.mock.calls[i][0]);

beforeEach(() => {
  // The editor tour (issue #198) opens on a first visit and states the
  // record words this file reads; the account has already ended it.
  markTourDone('admin-1');
  speakerDocs = [];
  logisticsDocs = {};
  listenerError = null;
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('speakers list', () => {
  it('lists every canonical record with its record state and its pipeline status', async () => {
    speakerDocs = [
      RAE,
      { ...RAE, id: 'sam-example', firstName: 'Sam', lastName: 'Example', slug: 'sam-example', status: 'draft', uid: 'u2' },
    ];
    await renderAt('/admin/speakers');

    expect(await screen.findByRole('link', { name: 'Rae Okonkwo' })).toBeInTheDocument();
    // Two axes, two words: the record's state in the admin's three-word
    // vocabulary (brief §5.2), and where the speaker is in the invitation
    // pipeline, which is a different question.
    expect(screen.getByText('Live')).toBeInTheDocument();
    expect(screen.getByText('Approved')).toBeInTheDocument();
    // The list shows unpublished records too — that is why it reads the
    // canonical store rather than the public projection.
    expect(screen.getByRole('link', { name: 'Sam Example' })).toBeInTheDocument();
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByText('Not invited')).toBeInTheDocument();
    expect(screen.getByText('Account linked')).toBeInTheDocument();
  });

  it('offers reminders to accepted and approved speakers only, and opens the reminders page', async () => {
    speakerDocs = [
      RAE,
      { ...RAE, id: 'sam-example', firstName: 'Sam', lastName: 'Example', slug: 'sam-example', status: 'draft' },
    ];
    await renderAt('/admin/speakers');
    expect(await screen.findByRole('link', { name: 'Remind Rae Okonkwo' })).toHaveAttribute(
      'href',
      '/admin/speakers/reminders/send?speaker=rae-okonkwo',
    );
    expect(screen.queryByRole('link', { name: 'Remind Sam Example' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Send reminders' })).toHaveAttribute('href', '/admin/speakers/reminders/send');
    expect(screen.getByRole('link', { name: 'Edit email wording' })).toHaveAttribute('href', '/admin/speakers/mail/wording');
  });

  it('offers an empty state with a way in when there are no speakers', async () => {
    await renderAt('/admin/speakers');
    expect(screen.getByText('No speakers yet')).toBeInTheDocument();
  });

  it('fails soft when the listener errors', async () => {
    speakerDocs = [RAE];
    listenerError = new Error('permission denied');
    await renderAt('/admin/speakers');
    expect(screen.getByRole('link', { name: 'Rae Okonkwo' })).toBeInTheDocument();
    expect(screen.getByText('The list did not refresh. Trying again…')).toBeInTheDocument();
  });
});

describe('speaker editor', () => {
  it('groups identity and contact before the public profile with the account link read-only', async () => {
    speakerDocs = [{ ...RAE, uid: 'linked-attendee' }];
    await renderAt('/admin/speakers/rae-okonkwo');
    const form = screen.getByLabelText('First name').closest('form');
    const layout = form.querySelector('.admin-editor-layout--speaker');
    expect(within(layout).getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent))
      .toEqual(['Name', 'Contact and status', 'Logistics', 'Profile', 'Sessions']);
    expect([...layout.querySelectorAll('label')].map((label) => label.textContent.trim())).toEqual([
      'First name', 'Last name', 'Email', 'Status', 'Pronouns', 'Job title', 'Organization',
      'Bio', 'Replace photo', 'None',
      'Default avatar 01', 'Default avatar 02', 'Default avatar 03',
      'Default avatar 04', 'Default avatar 05', 'Default avatar 06',
    ]);
    expect(screen.queryByLabelText('Headshot path')).toBeNull();
    expect(screen.getByRole('group', { name: 'Headshot' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /path/i })).toBeNull();
    const upload = screen.getByText('Replace photo');
    expect(upload).toHaveClass('border-admin-rule-strong');
    expect(upload).toHaveClass('text-admin-ink');
    expect(upload.className).not.toMatch(/text-text-primary/);
    expect(screen.getByRole('radio', { name: 'None' }).closest('label')).toHaveClass('text-admin-ink');
    const account = within(layout).getByRole('heading', { name: 'Linked attendee account' })
      .closest('.admin-object-row');
    expect(account).toHaveTextContent('This speaker has an attendee account.');
    expect(account.querySelector('input, select, textarea, a')).toBeNull();
    expect(within(account).getAllByRole('button')).toEqual([
      within(account).getByRole('button', { name: 'Help with Linked attendee account' }),
    ]);
    expect(form).not.toHaveTextContent('linked-attendee');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('creates a speaker without ever sending the server-owned link fields', async () => {
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/new');

    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Rae' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Okonkwo' } });
    fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Editor' } });
    expect(screen.getByLabelText('Page link')).toHaveValue('');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    });

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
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
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'spk-2' }));
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Rae' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Okonkwo' } });
    fireEvent.change(screen.getByLabelText('Page link'), { target: { value: 'rae-okonkwo-2' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.slug).toBe('rae-okonkwo-2');
  });

  it('sends an empty optional field as null rather than an empty string', async () => {
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'a-b' }));
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'B' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.email).toBeNull();
    expect(bodyOf(0).speaker.headshotPath).toBeNull();
  });

  it('loads an existing record and updates it by id', async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    expect(screen.getByLabelText('First name')).toHaveValue('Rae');
    expect(screen.getByLabelText('Bio')).toHaveValue('Community reporter.');

    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Updated bio.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(urlOf(0)).toMatch(/updateSpeaker$/);
    expect(bodyOf(0).speakerId).toBe('rae-okonkwo');
    expect(bodyOf(0).speaker).toEqual({ bio: 'Updated bio.' });
  });

  it('discards the previous profile when moving directly to a second speaker', async () => {
    const sam = { ...RAE, id: 'sam-example', firstName: 'Sam', lastName: 'Example', slug: 'sam-example', bio: 'Second profile.', headshotPath: '' };
    speakerDocs = [RAE, sam];
    fetch.mockResolvedValue(okResponse({ speakerId: sam.id }));
    await renderAt('/admin/speakers/rae-okonkwo', <Link to={`/admin/speakers/${sam.id}`}>Open second profile</Link>);

    const firstBio = await screen.findByLabelText('Bio');
    await waitFor(() => expect(firstBio).toHaveValue(RAE.bio));
    fireEvent.change(firstBio, { target: { value: 'Discard this first-speaker draft.' } });
    fireEvent.click(screen.getByRole('link', { name: 'Open second profile' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));

    await waitFor(() => expect(screen.getByLabelText('Bio')).toHaveValue(sam.bio));
    expect(screen.getByLabelText('First name')).toHaveValue('Sam');
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Update the second profile.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved. The public directory updates within moments.');
    expect(urlOf(0)).toMatch(/updateSpeaker$/);
    expect(bodyOf(0)).toMatchObject({ speakerId: sam.id, speaker: { bio: 'Update the second profile.' } });
    expect(bodyOf(0).speaker.firstName ?? sam.firstName).toBe(sam.firstName);
  });

  it('shows the speaker logistics to staff and saves pronouns with the profile', async () => {
    speakerDocs = [{ ...RAE, pronouns: 'she/her', profileSubmittedAt: new Date('2026-11-03T15:00:00Z') }];
    logisticsDocs = { 'speaker_logistics/rae-okonkwo': { travel: 'Train from Newark.', accessNeeds: null, avNeeds: 'A clip-on mic.' } };
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    expect(screen.getByRole('heading', { name: 'Logistics' })).toBeInTheDocument();
    expect(screen.getByText('Train from Newark.')).toBeInTheDocument();
    expect(screen.getByText('A clip-on mic.')).toBeInTheDocument();
    expect(screen.getByText('No answer')).toBeInTheDocument();
    // In the event's time zone (Eastern in the fixture config, or the default).
    expect(screen.getByText(/^Profile submitted Nov 3, 2026, \d{1,2}:00 [AP]M [A-Z]{2,4}\.$/)).toBeInTheDocument();
    expect(screen.getByLabelText('Pronouns')).toHaveValue('she/her');

    fireEvent.change(screen.getByLabelText('Pronouns'), { target: { value: 'they/them' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.pronouns).toBe('they/them');
  });

  it('saves a chosen default avatar and keeps that choice when the save fails', async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(
      errorResponse(400, 'bad-request', 'bio: must be a string'),
    );
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.click(screen.getByRole('radio', { name: 'Default avatar 01' }));
    expect(screen.getByAltText('Your chosen default avatar')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.headshotPath).toBe('default-avatars/avatar-01.svg');
    expect(screen.getByRole('radio', { name: 'Default avatar 01' })).toBeChecked();
    expect(screen.getByAltText('Your chosen default avatar')).toBeInTheDocument();
  });

  it('clears the headshot on save when staff remove the photo', async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByText('Upload a photo')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.headshotPath).toBeNull();
  });

  it('shows a server rejection verbatim, field by field', async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(
      errorResponse(400, 'bad-request', 'firstName: must be a non-empty string; slug: must be lowercase letters, digits, and single hyphens'),
    );
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Edited.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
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
  });

  it('deletes through the atomic unlink endpoint', async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(
      okResponse({ speakerId: 'rae-okonkwo', mode: 'hard', unlinkedSessions: ['s1'], unlinkedDrafts: [] }),
    );
    await renderAt('/admin/speakers/rae-okonkwo');
    // Moment 3: the first press states what is lost — the record and every
    // session link — and sends nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Delete this speaker' }));
    expect(screen.getByText(/every session that references them is unlinked/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete this speaker' }));
    });

    // The editor returns to the list, which asks for its invites on mount,
    // so only the delete call is counted.
    expect(await screen.findByRole('heading', { level: 1, name: 'Speakers' })).toBeInTheDocument();
    const deletes = fetch.mock.calls.filter(([url]) => String(url).endsWith('/deleteSpeaker'));
    expect(deletes).toHaveLength(1);
    expect(urlOf(0)).toMatch(/deleteSpeaker$/);
    expect(bodyOf(0)).toEqual({ speakerId: 'rae-okonkwo', soft: false });
  });

  it('offers the soft delete only after the server refuses the full unlink', async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(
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

    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo', mode: 'soft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Mark this speaker removed' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark this speaker removed' }));
    });
    // The editor returns to the speaker list, which asks for its invites
    // on mount, so only the delete calls are counted.
    expect(await screen.findByRole('heading', { level: 1, name: 'Speakers' })).toBeInTheDocument();
    const deletes = fetch.mock.calls.filter(([url]) => String(url).endsWith('/deleteSpeaker'));
    expect(deletes).toHaveLength(2);
    expect(JSON.parse(deletes[1][1].body)).toEqual({ speakerId: 'rae-okonkwo', soft: true });
  });

  // `navigate('..')` resolves against the route tree, and the editor's route
  // is a sibling of the list under the admin layout, so '..' was the admin
  // index (the Overview) rather than the list. Every exit names the list.
  it('returns to the speaker list on Cancel', async () => {
    speakerDocs = [RAE];
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.click(screen.getByRole('link', { name: 'Cancel' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Speakers' })).toBeInTheDocument();
  });

  it('keeps the public address when the name changes', async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');
    expect(screen.queryByLabelText('Page link')).toBeNull();
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Raeanne' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker.slug).toBe('rae-okonkwo');
    expect(bodyOf(0).speaker.firstName).toBe('Raeanne');
  });

  it('asks before leaving a speaker form with unsaved edits', async () => {
    speakerDocs = [RAE];
    await renderAt('/admin/speakers/rae-okonkwo');
    const firstName = screen.getByLabelText('First name');
    fireEvent.change(firstName, { target: { value: 'Raeanne' } });
    fireEvent.click(screen.getByRole('link', { name: 'Cancel' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(firstName).toHaveValue('Raeanne');
  });

  it("opens the new speaker's own editor after a create", async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'Rae' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Okonkwo' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    });
    // Only the edit form offers the delete.
    expect(await screen.findByRole('button', { name: 'Delete this speaker' })).toBeInTheDocument();
    expect(screen.getByLabelText('Bio')).toHaveValue('Community reporter.');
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
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Updated bio.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker).not.toHaveProperty('status');
    expect(bodyOf(0).speaker.bio).toBe('Updated bio.');
  });

  it('sends status only once the admin picks one', async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'removed' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(bodyOf(0).speaker).toEqual({ status: 'removed' });
    expect(bodyOf(0).expectedStatus).toBe('approved');
  });

  it("keeps a teammate's newer status and edits when this form saves later", async () => {
    speakerDocs = [RAE];
    fetch.mockResolvedValue(okResponse({ speakerId: 'rae-okonkwo' }));
    await renderAt('/admin/speakers/rae-okonkwo');

    // This tab publishes nothing new; it picks Removed and saves.
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'removed' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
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
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(bodyOf(1)).toEqual({ speakerId: 'rae-okonkwo', speaker: { bio: 'Later bio.' } });
  });

  it('sends an unsaved status pick against the status it was made from', async () => {
    speakerDocs = [{ ...RAE, status: 'draft' }];
    fetch.mockResolvedValueOnce(errorResponse(409, 'status-conflict', 'Someone changed this speaker’s status.'));
    await renderAt('/admin/speakers/rae-okonkwo');
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'approved' } });
    // A teammate sends an invitation before this pick is saved.
    await act(async () => {
      pushSpeakers([{ ...RAE, status: 'invited' }]);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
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
      fetch.mockResolvedValueOnce(okResponse({ speakerId: 'rae-okonkwo' }));
      await renderAt('/admin/speakers/rae-okonkwo');

      // No control at all — a select showing `draft` would be a lie about
      // what the record holds and an offer the server would reject.
      expect(screen.queryByLabelText('Status')).toBeNull();
      expect(screen.getByText(/Invitation sent|Accepted, awaiting approval/)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Bio'), { target: { value: 'Edited.' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      });

      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      expect(bodyOf(0).speaker).not.toHaveProperty('status');
    });
  }

  it('always sends a status when creating, since a new record needs one', async () => {
    fetch.mockResolvedValueOnce(okResponse({ speakerId: 'a-b' }));
    await renderAt('/admin/speakers/new');
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'B' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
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

    expect(screen.getAllByRole('button', { name: 'Invite' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Resend invite' })).not.toBeInTheDocument();
  });

  it('offers Resend and Cancel for an invited speaker, and no Invite', async () => {
    speakerDocs = [{ ...RAE, id: 'invited-one', firstName: 'Invited', lastName: 'One', status: 'invited' }];
    routeInviteFetch();
    await renderAt('/admin/speakers');

    expect(screen.getByRole('button', { name: 'Resend invite' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel invite' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument();
  });

  it('keeps a refused row action beside its speaker and prevents overlapping requests', async () => {
    speakerDocs = [{ ...RAE, status: 'invited' }];
    let answer;
    routeInviteFetch({ action: () => new Promise((resolve) => { answer = resolve; }) });
    await renderAt('/admin/speakers');
    const row = (await screen.findByRole('link', { name: 'Rae Okonkwo', exact: true })).closest('li');
    const resend = within(row).getByRole('button', { name: 'Resend invite' });
    resend.focus();
    fireEvent.click(resend);
    await waitFor(() => expect(callTo('resendSpeakerInvite')).toBeTruthy());
    expect(resend).toHaveAttribute('aria-busy', 'true');
    const cancel = within(row).getByRole('button', { name: 'Cancel invite' });
    expect(cancel).toBeDisabled();
    fireEvent.click(cancel);
    expect(callTo('cancelSpeakerInvite')).toBeFalsy();
    await act(async () => { answer(errorResponse(409, 'invalid-status', 'This invitation is already accepted.')); });
    expect(within(row).getByRole('alert')).toHaveTextContent('This invitation is already accepted.');
    expect(resend).not.toHaveAttribute('aria-busy');
    expect(cancel).not.toBeDisabled();
  });

  it('posts sendSpeakerInvite with the speaker id and confirms', async () => {
    speakerDocs = [{ ...RAE, id: 'draft-one', firstName: 'Draft', lastName: 'One', status: 'draft' }];
    routeInviteFetch({ action: okResponse({ speakerId: 'draft-one', status: 'invited' }) });
    await renderAt('/admin/speakers');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    });

    await waitFor(() => expect(callTo('sendSpeakerInvite')).toBeTruthy());
    expect(JSON.parse(callTo('sendSpeakerInvite')[1].body)).toEqual({ speakerId: 'draft-one' });
    // The result shows in the speaker's row, not at the page top.
    expect(screen.getByText(/Invitation emailed to Draft One/).closest('li')).toHaveTextContent('Draft One');
  });

  it('posts cancelSpeakerInvite and says the invitation was cancelled', async () => {
    speakerDocs = [{ ...RAE, id: 'invited-one', firstName: 'Invited', lastName: 'One', status: 'invited' }];
    routeInviteFetch({ action: okResponse({ speakerId: 'invited-one', status: 'draft' }) });
    await renderAt('/admin/speakers');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Cancel invite' }));
    });

    await waitFor(() => expect(callTo('cancelSpeakerInvite')).toBeTruthy());
    expect(screen.getByText(/cancelled/)).toBeInTheDocument();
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
      fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    });

    await waitFor(() =>
      expect(screen.getByText(/already has an outstanding invitation/)).toBeInTheDocument(),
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
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    });

    await waitFor(() => expect(callTo('updateSpeaker')).toBeTruthy());
    expect(JSON.parse(callTo('updateSpeaker')[1].body)).toEqual({
      speakerId: 'accepted-one',
      speaker: { status: 'approved' },
      expectedStatus: 'accepted',
    });
    expect(screen.getByText(/now appear on the public site/)).toBeInTheDocument();
  });

  it('offers no pipeline action for a published or removed speaker', async () => {
    speakerDocs = [
      { ...RAE, id: 'published-one', firstName: 'Published', lastName: 'One', status: 'approved' },
      { ...RAE, id: 'removed-one', firstName: 'Removed', lastName: 'One', status: 'removed' },
    ];
    routeInviteFetch();
    await renderAt('/admin/speakers');

    for (const name of ['Invite', 'Resend invite', 'Cancel invite', 'Approve']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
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

    await waitFor(() => expect(screen.getByText(/Invite not sent\. Select Resend invite\./)).toBeInTheDocument());
    expect(screen.getByText(`${jobTitle}, ${organization} · Invite not sent. Select Resend invite.`)).toBeVisible();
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
    await waitFor(() => expect(screen.getByText(new RegExp(`Expires ${expires}`))).toBeInTheDocument());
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

  it('shows a chip and the queued field names for an approved speaker with pendingEdits', async () => {
    speakerDocs = [
      { ...RAE, id: 'rae-okonkwo', pendingEdits: { bio: 'new bio', organization: 'New Org' } },
    ];
    routePendingFetch();
    await renderAt('/admin/speakers');

    expect(screen.getByText('Changes pending review')).toBeInTheDocument();
    expect(screen.getByText(/2 profile changes/)).toBeInTheDocument();
  });

  it('offers no pending-edit affordance when there is nothing queued', async () => {
    speakerDocs = [{ ...RAE, id: 'rae-okonkwo' }];
    routePendingFetch();
    await renderAt('/admin/speakers');

    expect(screen.queryByText('Changes pending review')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
  });

  it('posts applySpeakerPendingEdits and confirms the changes are live', async () => {
    speakerDocs = [{ ...RAE, id: 'rae-okonkwo', pendingEdits: { bio: 'new bio' } }];
    routePendingFetch({ action: () => okResponse({ speakerId: 'rae-okonkwo', appliedFields: ['bio'] }) });
    await renderAt('/admin/speakers');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));
    });

    await waitFor(() => expect(callTo('applySpeakerPendingEdits')).toBeTruthy());
    expect(JSON.parse(callTo('applySpeakerPendingEdits')[1].body)).toEqual({ speakerId: 'rae-okonkwo' });
    expect(screen.getByText(/changes are now live/)).toBeInTheDocument();
  });

  it('posts discardSpeakerPendingEdits and confirms the discard', async () => {
    speakerDocs = [{ ...RAE, id: 'rae-okonkwo', pendingEdits: { bio: 'new bio' } }];
    routePendingFetch({ action: () => okResponse({ speakerId: 'rae-okonkwo' }) });
    await renderAt('/admin/speakers');

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(callTo('discardSpeakerPendingEdits')).toBeFalsy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Discard pending changes' }));
    });

    await waitFor(() => expect(callTo('discardSpeakerPendingEdits')).toBeTruthy());
    expect(JSON.parse(callTo('discardSpeakerPendingEdits')[1].body)).toEqual({ speakerId: 'rae-okonkwo' });
    expect(screen.getByText(/pending changes were discarded/)).toBeInTheDocument();
  });
});
