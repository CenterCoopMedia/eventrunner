// The organizer profile panel lists what stops a save at the top, each line
// linked to its field (issue 2551).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const callMock = vi.fn();
vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
let stored;
vi.mock('../adminSource.js', async (importOriginal) => ({
  ...(await importOriginal()),
  subscribeAdminDoc: (_path, onDoc) => { onDoc(stored); return () => {}; },
}));

import AdminOrganizerProfile from './AdminOrganizerProfile.jsx';

const panel = () => render(<MemoryRouter><AdminOrganizerProfile /></MemoryRouter>);
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save and publish' }));

beforeEach(() => {
  stored = { name: 'Example Media' };
  callMock.mockReset();
  callMock.mockResolvedValue({ ok: true });
});

describe('AdminOrganizerProfile', () => {
  it('lists a field the page refuses at the top, linked to the field (issue 2551)', async () => {
    panel();
    const name = screen.getByRole('textbox', { name: /^Name/ });
    fireEvent.change(name, { target: { value: '' } });
    save();
    const summary = (await screen.findByText(/^Fix \d+ things? before saving\.$/)).closest('[role="alert"]');
    fireEvent.click(within(summary).getAllByRole('button')[0]);
    expect(name).toHaveFocus();
    expect(callMock).not.toHaveBeenCalled();
  });

  it('announces a server refusal after a page refusal once, in one linked list', async () => {
    callMock.mockRejectedValueOnce(Object.assign(new Error('refused'), {
      status: 400, code: 'invalid-argument', fieldErrors: [{ field: 'website', message: 'Website: must start with http:// or https://' }],
    }));
    panel();
    const name = screen.getByRole('textbox', { name: /^Name/ });
    fireEvent.change(name, { target: { value: '' } });
    save();
    await screen.findByText(/^Fix \d+ things? before saving\.$/);
    fireEvent.change(name, { target: { value: 'Example Media' } });
    save();
    const link = await screen.findByRole('button', { name: 'Website: must start with http:// or https://' });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    fireEvent.click(link);
    expect(screen.getByRole('textbox', { name: /^Website/ })).toHaveFocus();
  });

  it('replaces a server refusal with its own list once the page refuses a field', async () => {
    callMock.mockRejectedValueOnce(Object.assign(new Error('refused'), {
      status: 400, code: 'invalid-argument', fieldErrors: [{ field: 'website', message: 'Website: must start with http:// or https://' }],
    }));
    panel();
    fireEvent.change(screen.getByRole('textbox', { name: /^Website/ }), { target: { value: 'https://example.org' } });
    save();
    expect(await screen.findByRole('button', { name: 'Website: must start with http:// or https://' })).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: /^Name/ }), { target: { value: '' } });
    save();
    await screen.findByText(/^Fix \d+ things? before saving\.$/);
    expect(screen.queryByText('This was not saved')).toBeNull();
  });
});
