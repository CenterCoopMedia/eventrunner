// AdminRecordImport: the staff CSV import for speakers, sessions and
// organizations. Mocks adminApi directly (the AdminTicketing.test.jsx
// convention): the server contract is what matters, not the transport.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const callMock = vi.fn();
vi.mock('../adminApi.js', () => ({ useAdminApi: () => callMock }));
const saveMock = vi.fn();
vi.mock('../downloadFile.js', () => ({ saveTextFile: (...args) => saveMock(...args) }));
const REGISTRATION_FORM = {
  standard: { organization: { enabled: true, required: true } },
  custom: [{ id: 'q_meal', kind: 'one_choice', label: 'Lunch choice', choices: ['Fish', 'Vegetable'] }],
};
vi.mock('../../lib/registrationFormSource.js', () => ({
  subscribeRegistrationForm: (onNext) => { onNext(REGISTRATION_FORM); return () => {}; },
}));

import AdminRecordImport from './AdminRecordImport.jsx';

const SPEAKER_CSV = 'external_id,first_name,last_name,email,phone\nSPK-1,Ada,Lovelace,ada@example.com,555-0100\nSPK-2,Grace,Hopper,,555-0101\n';

const PREVIEW = {
  ok: true,
  type: 'speakers',
  dryRun: true,
  digest: 'a'.repeat(64),
  total: 2,
  summary: { create: 1, update: 0, unchanged: 0, error: 1 },
  rows: [
    { index: 0, verdict: 'create', externalId: 'SPK-1', label: 'Ada Lovelace', changedFields: [], reasons: [], notes: [] },
    { index: 1, verdict: 'error', externalId: 'SPK-2', label: 'Grace Hopper', changedFields: [], reasons: ['slug: "grace-hopper" is already used by another speaker.'], notes: [] },
  ],
};

function csvFile(text, name = 'speakers.csv') {
  const file = new File([text], name, { type: 'text/csv' });
  // jsdom has no File.arrayBuffer().
  file.arrayBuffer = async () => new TextEncoder().encode(text).buffer;
  return file;
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminRecordImport />
    </MemoryRouter>,
  );
}

async function chooseFile(text) {
  const input = screen.getByLabelText('CSV file');
  await act(async () => {
    fireEvent.change(input, { target: { files: [csvFile(text)] } });
    await Promise.resolve();
  });
}

describe('AdminRecordImport', () => {
  beforeEach(() => {
    callMock.mockReset();
    saveMock.mockReset();
  });

  it('names the page and says the import writes drafts and sends no email', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Import records' })).toBeInTheDocument();
    expect(screen.getByText(/saved as drafts only; registrations make tickets\. The import publishes nothing and sends no email\./)).toBeInTheDocument();
    expect(screen.getByLabelText('Record type')).toHaveValue('speakers');
  });

  it('downloads the template for the chosen record type', () => {
    renderPage();
    fireEvent.change(screen.getByLabelText('Record type'), { target: { value: 'sessions' } });
    fireEvent.click(screen.getByRole('button', { name: 'Download session template' }));
    expect(saveMock).toHaveBeenCalledTimes(1);
    const [name, text] = saveMock.mock.calls[0];
    expect(name).toBe('sessions-import-template.csv');
    expect(text.split('\n')[0]).toBe('external_id,title,description,day,start_time,end_time,track,place,location,recording_url,materials_not_needed,speakers,session_id');
  });

  it('maps the template headers, previews with dryRun, and sends only the mapped columns', async () => {
    callMock.mockResolvedValueOnce(PREVIEW);
    renderPage();
    await chooseFile(SPEAKER_CSV);
    expect(await screen.findByText('speakers.csv · 2 rows')).toBeInTheDocument();
    expect(screen.getByLabelText('Reference')).toHaveValue('external_id');
    expect(screen.getByLabelText('First name')).toHaveValue('first_name');
    expect(screen.getByLabelText('Bio')).toHaveValue('');

    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    const [name, body] = callMock.mock.calls[0];
    expect(name).toBe('importRecordsCsv');
    expect(body).toMatchObject({ type: 'speakers', dryRun: true });
    expect(body.mapping).toEqual({ externalId: 'external_id', firstName: 'first_name', lastName: 'last_name', email: 'email' });
    expect(body.rows[0]).toEqual({ external_id: 'SPK-1', first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com' });
    expect(JSON.stringify(body.rows)).not.toContain('555-0100');

    const table = await screen.findByRole('region', { name: /Preview: speakers/ });
    expect(within(table).getByText('Ada Lovelace')).toBeInTheDocument();
    expect(within(table).getByText('New')).toBeInTheDocument();
    expect(within(table).getByText('Error')).toBeInTheDocument();
    expect(within(table).getByText(/is already used by another speaker/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Preview: 1 new, 0 updates, 0 no change, 1 error. Nothing is saved yet.');
    expect(screen.getByRole('button', { name: 'Import 1 speaker as drafts' })).toBeInTheDocument();
  });

  it('imports only on confirmation, sending the preview digest, and reports the drafts', async () => {
    callMock.mockResolvedValueOnce(PREVIEW);
    callMock.mockResolvedValueOnce({ ...PREVIEW, dryRun: false });
    renderPage();
    await chooseFile(SPEAKER_CSV);
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    const confirm = await screen.findByRole('button', { name: 'Import 1 speaker as drafts' });
    expect(callMock).toHaveBeenCalledTimes(1);

    fireEvent.click(confirm);
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(2));
    expect(callMock.mock.calls[1][1]).toMatchObject({ type: 'speakers', dryRun: false, confirmDigest: 'a'.repeat(64) });
    expect(callMock.mock.calls[1][1].rows).toEqual(callMock.mock.calls[0][1].rows);

    expect(await screen.findByText(/Imported: 1 new, 0 updates, 0 no change, 1 error\. New speakers are drafts\. Invite or approve them on the Speakers page\./)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Result: speakers/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open speakers' })).toHaveAttribute('href', '/admin/speakers');
    expect(screen.queryByRole('button', { name: /as drafts/ })).not.toBeInTheDocument();
  });

  it('says why it cannot preview when a required field is not mapped, and calls nothing', async () => {
    renderPage();
    await chooseFile('code,who\nx,Ada Lovelace\n');
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Map the first and last name columns, or a full name column.');
    expect(callMock).not.toHaveBeenCalled();
  });

  it('drops the preview when the mapping changes, so a stale preview cannot be confirmed', async () => {
    callMock.mockResolvedValueOnce(PREVIEW);
    renderPage();
    await chooseFile(SPEAKER_CSV);
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    await screen.findByRole('button', { name: 'Import 1 speaker as drafts' });
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: '' } });
    expect(screen.queryByRole('button', { name: /as drafts/ })).not.toBeInTheDocument();
  });

  it('ignores a preview that finishes after the mapping has changed', async () => {
    let finish;
    callMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderPage();
    await chooseFile(SPEAKER_CSV);
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    fireEvent.change(screen.getByLabelText('First name'), { target: { value: 'last_name' } });
    await act(async () => finish(PREVIEW));
    expect(screen.queryByRole('region', { name: /Preview: speakers/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Import 1 speaker/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText('First name')).toHaveValue('last_name');
  });

  it('keeps confirmed inputs fixed during import and focuses the result', async () => {
    let finish;
    callMock.mockResolvedValueOnce(PREVIEW).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    renderPage();
    await chooseFile(SPEAKER_CSV);
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import 1 speaker as drafts' }));
    expect(screen.getByLabelText('Record type')).toBeDisabled();
    expect(screen.getByLabelText('CSV file')).toBeDisabled();
    expect(screen.getByLabelText('First name')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Record type'), { target: { value: 'organizations' } });
    expect(screen.getByLabelText('Record type')).toHaveValue('speakers');
    await act(async () => finish({ ...PREVIEW, dryRun: false }));
    expect(screen.getByLabelText('Record type')).not.toBeDisabled();
    expect(screen.getByRole('status').parentElement).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Open speakers' })).toBeInTheDocument();
  });

  it('ignores an earlier file read after another file is selected', async () => {
    let finish;
    const older = csvFile(SPEAKER_CSV, 'older.csv');
    older.arrayBuffer = () => new Promise((resolve) => { finish = (text) => resolve(new TextEncoder().encode(text).buffer); });
    renderPage();
    fireEvent.change(screen.getByLabelText('CSV file'), { target: { files: [older] } });
    await chooseFile('external_id,first_name\nNEW,Newer\n');
    await act(async () => finish(SPEAKER_CSV));
    expect(screen.getByText('speakers.csv · 1 row')).toBeInTheDocument();
    expect(screen.queryByText(/older.csv/)).not.toBeInTheDocument();
  });

  it('shows a refused confirm verbatim and asks for a new preview', async () => {
    callMock.mockResolvedValueOnce(PREVIEW);
    const refused = Object.assign(new Error('The file or the column mapping changed after the preview. Preview the import again.'), { status: 409 });
    callMock.mockRejectedValueOnce(refused);
    renderPage();
    await chooseFile(SPEAKER_CSV);
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import 1 speaker as drafts' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Preview the import again.');
    expect(screen.queryByRole('button', { name: /as drafts/ })).not.toBeInTheDocument();
  });

  it('offers no import when every row is unchanged or has an error, and says why', async () => {
    callMock.mockResolvedValueOnce({ ...PREVIEW, summary: { create: 0, update: 0, unchanged: 2, error: 0 } });
    renderPage();
    await chooseFile(SPEAKER_CSV);
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    expect(await screen.findByText('Nothing to import. Every row is unchanged or has an error.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /as drafts/ })).not.toBeInTheDocument();
  });

  it('says a change to a published speaker waits for review, and names a matched record', async () => {
    callMock.mockResolvedValueOnce({
      ...PREVIEW,
      summary: { create: 0, update: 1, unchanged: 0, error: 0 },
      rows: [{
        index: 0,
        verdict: 'update',
        matched: true,
        externalId: 'SPK-1',
        label: 'Ada Lovelace',
        changedFields: ['bio'],
        reasons: [],
        notes: ['Matches the existing speaker "ada-lovelace" by its slug.'],
      }],
    });
    renderPage();
    await chooseFile(SPEAKER_CSV);
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    const preview = await screen.findByRole('region', { name: /Preview: speakers/ });
    expect(within(preview).getByText('Matches existing')).toBeInTheDocument();
    expect(within(preview).getByText(/Matches an existing speaker/)).toBeInTheDocument();
    expect(screen.getByText(/A change to a published speaker waits for review on the Speakers page\./)).toBeInTheDocument();
  });

  it('refuses a file over the size limit without reading it', async () => {
    renderPage();
    const arrayBuffer = vi.fn();
    const input = screen.getByLabelText('CSV file');
    await act(async () => {
      fireEvent.change(input, { target: { files: [{ name: 'huge.csv', size: 6 * 1024 * 1024, arrayBuffer }] } });
      await Promise.resolve();
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('That file is larger than 5 MB. Split the file.');
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it.each([
    ['"unclosed', 'CSV has an unclosed quoted field.'],
    ['John "JJ" Smith', 'CSV quotes must enclose the whole field.'],
    ['"closed" tail', 'CSV quoted fields must end at a comma or line break.'],
  ])('shows the CSV syntax refusal for %s without calling the server', async (name, message) => {
    renderPage();
    await chooseFile(`external_id,name,email\nSPK-1,${name},one@example.test`);
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByRole('button', { name: 'Preview import' })).not.toBeInTheDocument();
    expect(callMock).not.toHaveBeenCalled();
  });

  it('keeps the file-read refusal separate from CSV syntax errors', async () => {
    renderPage();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('CSV file'), { target: { files: [{ name: 'unreadable.csv', size: 100, arrayBuffer: async () => { throw new Error('Device read failed'); } }] } });
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('That file could not be read as text.');
    expect(callMock).not.toHaveBeenCalled();
  });

  it('refuses a file over the row limit before sending it', async () => {
    renderPage();
    const rows = Array.from({ length: 501 }, (_, i) => `S-${i},A,B`).join('\n');
    await chooseFile(`external_id,first_name,last_name\n${rows}\n`);
    expect(await screen.findByRole('alert')).toHaveTextContent('That file has 501 rows. Import at most 500 rows at a time.');
    expect(screen.queryByRole('button', { name: 'Preview import' })).not.toBeInTheDocument();
  });

  it('re-maps the file when the record type changes', async () => {
    renderPage();
    await chooseFile('external_id,title,name\nX,Keynote,Foundation\n');
    fireEvent.change(screen.getByLabelText('Record type'), { target: { value: 'organizations' } });
    expect(screen.getByLabelText('Name (required)')).toHaveValue('name');
    fireEvent.change(screen.getByLabelText('Record type'), { target: { value: 'sessions' } });
    expect(screen.getByLabelText('Title (required)')).toHaveValue('title');
  });

  it('imports registrations with a column per registration question, as tickets, not drafts', async () => {
    callMock.mockResolvedValueOnce({ ...PREVIEW, type: 'registrations', summary: { create: 1, update: 0, unchanged: 0, error: 0 }, rows: [PREVIEW.rows[0]] });
    renderPage();
    fireEvent.change(screen.getByLabelText('Record type'), { target: { value: 'registrations' } });
    await chooseFile('ticket_id,email,first_name,answer_organization,answer_lunch_choice,phone\nREG-1,ada@example.com,Ada,Gazette,Fish,555-0100\n');
    expect(await screen.findByLabelText('Answer: Lunch choice')).toHaveValue('answer_lunch_choice');
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }));
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    const [, body] = callMock.mock.calls[0];
    expect(body.type).toBe('registrations');
    expect(body.mapping).toEqual({
      externalId: 'ticket_id', email: 'email', firstName: 'first_name',
      'answer:organization': 'answer_organization', 'answer:q_meal': 'answer_lunch_choice',
    });
    expect(JSON.stringify(body.rows)).not.toContain('555-0100');
    expect(await screen.findByRole('button', { name: 'Import 1 registration' })).toBeInTheDocument();
  });
});
