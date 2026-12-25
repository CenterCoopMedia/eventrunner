import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import AdminNavigationLinkEditor from './AdminNavigationLinkEditor.jsx';
import { DeletionUndoProvider, DeletedRecordResult } from '../deletionUndo.jsx';

const { call } = vi.hoisted(() => ({ call: vi.fn().mockResolvedValue({ status: 'dirty' }) }));
const MAP_LINK = { id: 'map', label: 'Map', url: '/travel', order: 4, visible: true };
let mapLink;
let mapRevision;
vi.mock('../adminApi.js', () => ({ useAdminApi: () => call }));
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
/** The list's rows, as AdminPagesList hands them to the panel. */
const pagesNow = () => ({
  ready: true, loading: false,
  rows: [
    { id: 'travel', current: { id: 'travel', label: 'Travel', path: '/travel', order: 5, visible: true } },
    { id: 'map', current: mapLink, live: { ...mapLink, revision: mapRevision }, draft: null, state: { id: 'live', label: 'Live' } },
  ],
});
function Panel() {
  return <AdminNavigationLinkEditor pages={pagesNow()} linkId={useParams().linkId} />;
}

beforeEach(() => {
  call.mockClear();
  mapLink = MAP_LINK;
  mapRevision = 3;
});

function renderEditor(id) {
  const view = () => <MemoryRouter initialEntries={[`/admin/pages/links/${id}`]}>
    <DeletionUndoProvider>
      <Routes>
        <Route path="/admin/pages/links/:linkId" element={<Panel />} />
        <Route path="/admin/pages" element={<><h1>Pages</h1><DeletedRecordResult /></>} />
      </Routes>
    </DeletionUndoProvider>
  </MemoryRouter>;
  const { rerender } = render(view());
  return () => rerender(view());
}

it('chooses a site page and saves its navigation link through the Pages draft flow', async () => {
  renderEditor('new');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Visitor information' } });
  fireEvent.change(screen.getByLabelText('Link destination'), { target: { value: 'external' } });
  fireEvent.change(screen.getByLabelText('HTTPS URL'), { target: { value: 'http://example.org/' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(screen.getByText(/enter a valid https URL/i)).toBeInTheDocument();
  expect(call).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('Link destination'), { target: { value: 'internal' } });
  fireEvent.change(screen.getByLabelText('Page'), { target: { value: '/travel' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(call).toHaveBeenCalledWith('cmsSavePage', {
    create: true,
    expectedRevision: null,
    page: { id: 'visitor-information', label: 'Visitor information', url: '/travel', visible: true, systemPage: false, order: 6 },
  }, { alreadyDone: 'unconfirmed' }));
  expect(await screen.findByRole('heading', { name: 'Pages' })).toBeInTheDocument();
});

it('saves a rename without resending the earlier destination or visibility', async () => {
  const refresh = renderEditor('map');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Getting here' } });
  mapLink = { ...MAP_LINK, url: 'https://example.org/map', visible: false };
  refresh();

  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(call).toHaveBeenCalledWith('cmsSavePage', {
    navigationLink: { id: 'map', label: 'Getting here' },
    expected: { label: 'Map' },
  }, { alreadyDone: 'unconfirmed' }));
  expect(await screen.findByRole('heading', { name: 'Pages' })).toBeInTheDocument();
});

it('keeps the typed label on an edit conflict and loads theirs on request', async () => {
  const refresh = renderEditor('map');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Getting here' } });
  mapLink = { ...MAP_LINK, label: 'Their map' };
  refresh();
  call.mockRejectedValueOnce(Object.assign(new Error('label: changed.'), {
    status: 409, code: 'edit-conflict', conflict: { fields: ['label'], updatedBy: null, updatedAt: null },
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
  expect(call).toHaveBeenLastCalledWith('cmsSavePage', { navigationLink: { id: 'map', label: 'Getting here' }, expected: { label: 'Map' } }, { alreadyDone: 'unconfirmed' });
  expect(screen.getByLabelText('Menu label')).toHaveValue('Getting here');

  fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
  expect(screen.getByLabelText('Menu label')).toHaveValue('Their map');
  expect(screen.queryByText('Someone else changed this while you were editing')).toBeNull();
});

it('does not send a new link twice after a lost answer, and saves a stored link again', async () => {
  const lost = Object.assign(new Error('lost'), { code: 'unconfirmed', status: 409 });
  call.mockRejectedValueOnce(lost);
  renderEditor('new');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Visitor information' } });
  fireEvent.change(screen.getByLabelText('Page'), { target: { value: '/travel' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(await screen.findByText(/copy your text, then reload this page and start again/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(call).toHaveBeenCalledTimes(1);
  cleanup();

  call.mockRejectedValueOnce(lost);
  renderEditor('map');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Getting here' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByText(/could not tell if this was saved/i);
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(await screen.findByRole('heading', { name: 'Pages' })).toBeInTheDocument();
  expect(call.mock.calls[2]).toEqual(call.mock.calls[1]);
});

it('sends a label put back to its opened text after a lost answer, because the lost one may be stored', async () => {
  call.mockRejectedValueOnce(Object.assign(new Error('lost'), { code: 'unconfirmed', status: 409 }));
  renderEditor('map');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Getting here' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await screen.findByText(/could not tell if this was saved/i);
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Map' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  expect(call.mock.calls[1][1]).toEqual({ navigationLink: { id: 'map', label: 'Map' }, expected: { label: 'Getting here' } });
});

it('names the save while it runs, keeps focus and refuses a second press', async () => {
  let finish;
  call.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  renderEditor('map');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Getting here' } });
  const save = screen.getByRole('button', { name: 'Save draft' });
  save.focus();
  fireEvent.click(save);

  const saving = await screen.findByRole('button', { name: 'Saving the link…' });
  expect(saving).toBe(save);
  expect(saving).toHaveFocus();
  expect(saving).toHaveAttribute('aria-disabled', 'true');
  expect(saving).toHaveAttribute('aria-busy', 'true');
  fireEvent.click(saving);
  expect(call).toHaveBeenCalledTimes(1);

  finish({ status: 'dirty' });
  expect(await screen.findByRole('heading', { name: 'Pages' })).toBeInTheDocument();
});

it('removes a saved navigation link through the Pages recovery flow', async () => {
  renderEditor('map');
  fireEvent.click(screen.getByRole('button', { name: 'Delete this link' }));
  const confirm = await screen.findByRole('region', { name: 'Delete Map' });
  fireEvent.click(within(confirm).getByRole('button', { name: 'Delete this link' }));
  await waitFor(() => expect(call).toHaveBeenCalledWith('cmsDeletePage', { id: 'map', expected: { edit: 'live:3', live: 3 } }));
  expect(await screen.findByText('Navigation link deleted.')).toBeVisible();
});

it('names the link it opened in a delete, and the stored one after a refusal', async () => {
  const update = renderEditor('map');
  mapRevision = 4;
  update();
  const message = 'Someone changed this since you opened it, so nothing was changed. “Map” is published now. Check it, then try again.';
  const refuse = Object.assign(new Error(message), { status: 409, code: 'stale-confirmation' });
  call.mockImplementation((name) => (name === 'cmsDeletePage' ? Promise.reject(refuse) : Promise.resolve({ entries: [] })));
  const press = async () => {
    const confirm = screen.queryByRole('region', { name: 'Delete Map' });
    if (!confirm) fireEvent.click(screen.getByRole('button', { name: 'Delete this link' }));
    fireEvent.click(within(await screen.findByRole('region', { name: 'Delete Map' })).getByRole('button', { name: 'Delete this link' }));
  };
  const sent = () => call.mock.calls.filter(([name]) => name === 'cmsDeletePage').map(([, body]) => body.expected);
  await press();
  expect(await screen.findByText(message)).toBeInTheDocument();
  expect(sent()).toEqual([{ edit: 'live:3', live: 3 }]);
  await press();
  await waitFor(() => expect(sent()[1]).toEqual({ edit: 'live:4', live: 4 }));
  call.mockReset().mockResolvedValue({ status: 'dirty' });
});

it('asks before closing with unsaved words, and closes at once when there are none', async () => {
  renderEditor('map');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Getting here' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
  expect(screen.getByLabelText('Menu label')).toHaveValue('Getting here');
  fireEvent.change(screen.getByLabelText('Menu label'), { target: { value: 'Map' } });
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(await screen.findByRole('heading', { name: 'Pages' })).toBeInTheDocument();
  expect(call).not.toHaveBeenCalled();
});

it('says so when the link is not in the list', () => {
  renderEditor('gone');
  expect(screen.getByRole('dialog', { name: 'Navigation link unavailable' })).toHaveTextContent('It may have been deleted.');
});
