// Invoices (issue #208): the list, the draft editor and the settings page,
// through the real App at the admin routes. The admin listeners
// (adminSource.js) and fetch are mocked, so every invoiceAdmin call is read
// off the wire the page would send.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';

const adminSubscriptions = new Map();
const adminRows = new Map();
const heldCollections = new Set();
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext) => {
    adminSubscriptions.set(name, onNext);
    if (!heldCollections.has(name)) onNext(adminRows.get(name) ?? []);
    return () => adminSubscriptions.delete(name);
  },
}));
vi.mock('../../lib/configSource.js', () => ({
  subscribeConfigDoc: () => () => {},
}));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));
const savedFiles = [];
vi.mock('../../lib/materialsSource.js', async (importOriginal) => ({
  ...(await importOriginal()),
  saveBlobAs: (blob, filename) => savedFiles.push({ blob, filename }),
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
import { INVOICE_LIMITS, validateInvoiceSend, validatePayment, validateVoidReason } from 'shared/invoice';

// A refusal in the server's own words: functions/src/admin/invoices.cjs and
// invoiceEmail.cjs join the shared validator's issues this way.
function serverRefusal(noun, verdict) {
  return response({ error: { code: 'bad-request', message: `Invalid ${noun}: ${verdict.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}` } }, 400);
}

function response(body, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

let currentPath = null;
let goBack;
function LocationProbe() {
  const navigate = useNavigate();
  currentPath = useLocation().pathname;
  goBack = () => navigate(-1);
  return null;
}

/** invoiceAdmin answers by action; `answers[action]` is a body or a function of the request. */
let answers = {};
const invoiceCalls = () => fetch.mock.calls
  .filter(([url]) => String(url).endsWith('/invoiceAdmin'))
  .map(([, init]) => JSON.parse(init.body));

// Each test's first wait allows five seconds: it covers the lazy page chunk,
// which a cold run can take more than a second to load.
async function renderAt(path) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <LocationProbe />
    </MemoryRouter>,
  );
  await waitFor(() => {
    expect(screen.queryByText('Checking your access…', { selector: '.loading-status__label' })).not.toBeInTheDocument();
  }, { timeout: 10_000 });
}

const SETTINGS = {
  settings: { prefix: 'INV', currency: '', issuerName: '', issuerAddress: '', issuerEmail: '', taxId: '', paymentInstructions: '' },
  revision: 0, invoiceCurrency: 'usd', catalogCurrency: null, nextNumber: 'INV-0001', canEdit: false,
};
const STORED = {
  id: 'inv_0123456789abcdef0123', status: 'draft', number: null, currency: 'usd',
  billTo: { organizationId: 'example-press', name: 'Example Press', contactName: '', email: 'billing@example.org', address: '' },
  reference: '', dueDate: '2026-11-30', notes: '',
  lines: [{ description: 'Presenting', quantity: 2, unitAmount: 250000, amount: 500000 }],
  adjustments: [{ kind: 'discount', label: 'Early', amount: 50000 }],
  totals: { subtotal: 500000, discountTotal: 50000, taxTotal: 0, total: 450000 },
  revision: 3, createdAt: '2026-10-20T12:00:00.000Z', updatedAt: '2026-10-20T12:00:00.000Z',
};

beforeEach(() => {
  markTourDone('admin-1');
  adminSubscriptions.clear();
  adminRows.clear();
  heldCollections.clear();
  currentPath = null;
  answers = { settings: SETTINGS, list: { invoices: [], nextCursor: null } };
  savedFiles.length = 0;
  globalThis.fetch = vi.fn(async (url, init) => {
    if (String(url).endsWith('/invoicePdf')) {
      return { ok: true, status: 200, json: async () => ({}), blob: async () => new Blob(['%PDF-'], { type: 'application/pdf' }) };
    }
    if (!String(url).endsWith('/invoiceAdmin')) return response({});
    const body = JSON.parse(init.body);
    const answer = answers[body.action];
    if (typeof answer === 'function') return answer(body);
    return response(answer ?? { error: { code: 'bad-request', message: 'Unexpected action.' } }, answer ? 200 : 400);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('the invoice list', () => {
  it('shows each invoice with its status in words and its total', async () => {
    answers.list = { invoices: [STORED, { ...STORED, id: 'inv_fedcba98765432100000', status: 'paid', number: 'INV-0004' }], nextCursor: null };
    await renderAt('/admin/invoices');
    expect(await screen.findByRole('heading', { level: 1, name: 'Invoices' }, { timeout: 5000 })).toBeInTheDocument();
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('link', { name: 'Draft for Example Press' })).toHaveAttribute('href', `/admin/invoices/${STORED.id}`);
    expect(within(table).getByRole('link', { name: 'INV-0004' })).toBeInTheDocument();
    expect(within(table).getByText('Paid')).toHaveAttribute('data-invoice-status', 'paid');
    expect(within(table).getAllByText('$4,500.00')).toHaveLength(2);
    expect(screen.getByText('Showing 2 invoices.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('link', { name: 'Invoices' })).toHaveAttribute('aria-current', 'page');
  });

  it('filters by status and searches on the server', async () => {
    await renderAt('/admin/invoices');
    expect(await screen.findByRole('heading', { name: 'No invoices yet' }, { timeout: 5000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Paid' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({ action: 'list', limit: 25, status: 'paid' }));
    expect(screen.getByRole('button', { name: 'Paid' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('Search invoices'), { target: { value: 'press' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({ action: 'list', limit: 25, status: 'paid', search: 'press' }));
    expect(await screen.findByText('There are no Paid invoices that match “press”.')).toBeInTheDocument();
  });

  it('opens on the invoices that need review from the Overview link', async () => {
    await renderAt('/admin/invoices?status=review');
    expect(await screen.findByRole('heading', { level: 1, name: 'Invoices' }, { timeout: 5000 })).toBeInTheDocument();
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({ action: 'list', limit: 25, needsReview: true }));
    expect(screen.getByRole('button', { name: 'Needs review' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('the invoice list pages', () => {
  const row = (index, status = 'draft') => ({
    ...STORED, id: `inv_${String(index).padStart(20, '0')}`, status,
    number: status === 'draft' ? null : `INV-${String(index).padStart(4, '0')}`,
    billTo: { ...STORED.billTo, name: `Sponsor ${index}` },
  });

  it('drops a Show more answer that arrives after the filter changed', async () => {
    let releaseOld;
    answers.list = (body) => {
      if (body.cursor === 'old-cursor') {
        return new Promise((resolve) => {
          releaseOld = () => resolve(response({ invoices: [row(9)], nextCursor: 'stale-cursor' }));
        });
      }
      if (body.status === 'paid') return response({ invoices: [row(5, 'paid')], nextCursor: null });
      return response({ invoices: [row(1)], nextCursor: 'old-cursor' });
    };
    await renderAt('/admin/invoices');
    // The list draws a table and phone cards, so each link is found in the table.
    await within(await screen.findByRole('table', {}, { timeout: 5000 })).findByRole('link', { name: 'Draft for Sponsor 1' });
    fireEvent.click(screen.getByRole('button', { name: 'Show more invoices' }));
    await waitFor(() => expect(invoiceCalls().some((body) => body.cursor === 'old-cursor')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'Paid' }));
    await waitFor(() => expect(within(screen.getByRole('table')).getByRole('link', { name: 'INV-0005' })).toBeInTheDocument());
    await act(async () => releaseOld());
    expect(screen.queryAllByRole('link', { name: 'Draft for Sponsor 9' })).toHaveLength(0);
    expect(screen.queryAllByRole('link', { name: 'Draft for Sponsor 1' })).toHaveLength(0);
    // The new filter has no further page, and the old answer's cursor is not taken.
    expect(screen.queryByRole('button', { name: /Show more|Show older/ })).toBeNull();
  });

  it('keeps paging when a scan found no match but more invoices remain', async () => {
    answers.list = (body) => (body.cursor === 'older'
      ? response({ invoices: [row(2)], nextCursor: null })
      : response({ invoices: [], nextCursor: 'older' }));
    await renderAt('/admin/invoices?q=sponsor');
    expect(await screen.findByText(/No matches in the newest 250 invoices/, {}, { timeout: 5000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show older invoices' }));
    expect(await within(await screen.findByRole('table')).findByRole('link', { name: 'Draft for Sponsor 2' })).toBeInTheDocument();
    expect(invoiceCalls().at(-1)).toEqual({ action: 'list', limit: 25, search: 'sponsor', cursor: 'older' });
  });
});

describe('the invoice editor', () => {
  it('fills a new draft from an organization and its package, shows live totals, and saves minor units', async () => {
    adminRows.set('cmsOrganizations', [{ id: 'example-press', name: 'Example Press', tier: 'Presenting', order: 1 }]);
    adminRows.set('cmsContent', [{ id: 'pkg', blockType: 'sponsor_package', section: 'packages', values: { name: 'Presenting', price: '$5,000' } }]);
    answers.saveDraft = (body) => response({ invoice: {
      ...STORED, id: body.invoiceId, revision: 1,
      billTo: { ...STORED.billTo, email: '' },
      lines: [{ description: 'Presenting', quantity: 2, unitAmount: 500000, amount: 1000000 }],
      adjustments: [{ kind: 'tax', label: 'Tax', amount: 1250 }],
      totals: { subtotal: 1000000, discountTotal: 0, taxTotal: 1250, total: 1001250 },
    } });
    await renderAt('/admin/invoices/new/invoice');
    expect(await screen.findByRole('heading', { level: 1, name: 'New invoice' }, { timeout: 5000 })).toBeInTheDocument();

    // The organizations and packages load apart from the settings that draw the heading.
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Organization', exact: true })).toBeEnabled());
    fireEvent.change(screen.getByRole('combobox', { name: 'Organization', exact: true }), { target: { value: 'example-press' } });
    expect(screen.getByLabelText('Name to bill')).toHaveValue('Example Press');
    expect(screen.getByLabelText('Line 1 description')).toHaveValue('Presenting');
    expect(screen.getByLabelText('Line 1 unit price')).toHaveValue('5000.00');
    expect(screen.getByText('Filled the name and a line for the Presenting package.')).toBeInTheDocument();

    const total = screen.getByTestId('invoice-total');
    expect(total).toHaveAttribute('aria-live', 'polite');
    expect(total).toHaveTextContent('Total: $5,000.00');
    fireEvent.change(screen.getByLabelText('Line 1 quantity'), { target: { value: '2' } });
    expect(total).toHaveTextContent('Total: $10,000.00');
    fireEvent.click(screen.getByRole('button', { name: 'Add a tax' }));
    expect(screen.getByLabelText('Tax row 1 kind')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Tax row 1 amount'), { target: { value: '12.50' } });
    expect(total).toHaveTextContent('Total: $10,012.50');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoiceCalls().some((body) => body.action === 'saveDraft')).toBe(true));
    const sent = invoiceCalls().find((body) => body.action === 'saveDraft');
    expect(sent.invoiceId).toMatch(/^inv_[a-z0-9]{16,40}$/);
    expect(sent.expectedRevision).toBe(0);
    expect(sent.invoice.billTo).toMatchObject({ organizationId: 'example-press', name: 'Example Press' });
    expect(sent.invoice.lines).toEqual([{ description: 'Presenting', quantity: 2, unitAmount: 500000 }]);
    expect(sent.invoice.adjustments).toEqual([{ kind: 'tax', label: 'Tax', amount: 1250 }]);
    expect('totals' in sent.invoice).toBe(false);
    await waitFor(() => expect(currentPath).toBe(`/admin/invoices/${sent.invoiceId}`));
    // The status line states it; the toast repeats it without a live role.
    expect((await screen.findAllByText('Draft saved. It has no number until it is issued.'))[0]).toHaveAttribute('role', 'status');
  });

  it('opens the organization list only after the packages load', async () => {
    adminRows.set('cmsOrganizations', [{ id: 'example-press', name: 'Example Press', tier: 'Presenting', order: 1 }]);
    heldCollections.add('cmsContent');
    await renderAt('/admin/invoices/new/invoice');
    await screen.findByRole('option', { name: 'Example Press (Presenting)' }, { timeout: 5000 });
    const picker = screen.getByRole('combobox', { name: 'Organization', exact: true });
    expect(picker).toBeDisabled();
    expect(picker).toHaveAccessibleDescription('Loading organizations…');
    act(() => adminSubscriptions.get('cmsContent')([{ id: 'pkg', blockType: 'sponsor_package', section: 'packages', values: { name: 'Presenting', price: '$5,000' } }]));
    expect(picker).toBeEnabled();
    fireEvent.change(picker, { target: { value: 'example-press' } });
    expect(screen.getByLabelText('Line 1 description')).toHaveValue('Presenting');
  });

  it('marks a price it cannot read, moves focus there and sends nothing', async () => {
    await renderAt('/admin/invoices/new/invoice');
    await screen.findByRole('heading', { level: 1, name: 'New invoice' }, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Name to bill'), { target: { value: 'Example Press' } });
    fireEvent.change(screen.getByLabelText('Line 1 description'), { target: { value: 'Booth' } });
    fireEvent.change(screen.getByLabelText('Line 1 unit price'), { target: { value: '12.345' } });
    expect(screen.getByTestId('invoice-total')).toHaveTextContent('1 row is not counted');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const price = screen.getByLabelText('Line 1 unit price');
    await waitFor(() => expect(price).toHaveFocus());
    expect(price).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Use at most 2 digits after the decimal point.', { selector: 'p' })).toBeInTheDocument();
    expect(invoiceCalls().some((body) => body.action === 'saveDraft')).toBe(false);
  });

  it('lists every refused field at the top, each linked to its field (issue 2551)', async () => {
    await renderAt('/admin/invoices/new/invoice');
    await screen.findByRole('heading', { level: 1, name: 'New invoice' }, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Line 1 description'), { target: { value: 'Booth' } });
    fireEvent.change(screen.getByLabelText('Line 1 unit price'), { target: { value: '12.345' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const summary = (await screen.findByText(/^Fix \d+ things? before saving\.$/)).closest('[role="alert"]');
    const link = within(summary).getByRole('button', { name: 'Use at most 2 digits after the decimal point.' });
    fireEvent.click(link);
    expect(screen.getByLabelText('Line 1 unit price')).toHaveFocus();
    expect(invoiceCalls().some((body) => body.action === 'saveDraft')).toBe(false);
  });

  it('refuses a total below zero in words', async () => {
    await renderAt('/admin/invoices/new/invoice');
    await screen.findByRole('heading', { level: 1, name: 'New invoice' }, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Line 1 description'), { target: { value: 'Booth' } });
    fireEvent.change(screen.getByLabelText('Line 1 unit price'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add a discount' }));
    fireEvent.change(screen.getByLabelText('Discount row 1 label'), { target: { value: 'Too much' } });
    fireEvent.change(screen.getByLabelText('Discount row 1 amount'), { target: { value: '11' } });
    expect(screen.getByTestId('invoice-total')).toHaveTextContent('No total: The discounts take it below zero.');
  });

  it('reopens a saved draft with its figures and sends its revision', async () => {
    answers.get = { invoice: STORED };
    answers.saveDraft = () => response({ error: { code: 'conflict', message: 'The invoice changed since you opened it. Reload it before saving.' } }, 409);
    await renderAt(`/admin/invoices/${STORED.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByLabelText('Line 1 unit price')).toHaveValue('2500.00');
    expect(screen.getByLabelText('Discount row 1 amount')).toHaveValue('500.00');
    expect(screen.getByTestId('invoice-total')).toHaveTextContent('Total: $4,500.00');
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Thank you.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The invoice changed since you opened it.');
    expect(invoiceCalls().find((body) => body.action === 'saveDraft').expectedRevision).toBe(3);
    expect(screen.getByRole('button', { name: 'Reload the saved invoice' })).toBeInTheDocument();
  });

  it('returns to the loaded draft after its source invoice fails to load', async () => {
    const draft = {
      ...STORED,
      id: 'inv_abcdef0123456789abcd',
      duplicatedFrom: { invoiceId: ISSUED.id, number: ISSUED.number },
    };
    answers.get = ({ invoiceId }) => invoiceId === draft.id
      ? response({ invoice: draft })
      : response({ error: { code: 'unavailable', message: 'The invoice is temporarily unavailable.' } }, 503);
    answers.saveDraft = ({ invoice }) => response({ invoice: { ...draft, notes: invoice.notes } });
    await renderAt(`/admin/invoices/${draft.id}`);

    fireEvent.click(await screen.findByRole('link', { name: ISSUED.number, exact: true }, { timeout: 5000 }));
    await screen.findByText('The invoice could not be loaded');
    expect(currentPath).toBe(`/admin/invoices/${ISSUED.id}`);

    await act(async () => goBack());
    expect(currentPath).toBe(`/admin/invoices/${draft.id}`);
    expect(screen.queryByText('The invoice could not be loaded')).not.toBeInTheDocument();
    expect(invoiceCalls().filter(({ action }) => action === 'get').map(({ invoiceId }) => invoiceId))
      .toEqual([draft.id, ISSUED.id]);
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Ready for review.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toMatchObject({
      action: 'saveDraft', invoiceId: draft.id, expectedRevision: draft.revision,
      invoice: { notes: 'Ready for review.' },
    }));
  });

  it('recovers a new draft the server already saved when a retry meets a conflict', async () => {
    let savedId = null;
    answers.saveDraft = (body) => {
      savedId = body.invoiceId;
      return response({ error: { code: 'conflict', message: 'The invoice changed since you opened it. Reload it before saving.' } }, 409);
    };
    answers.get = (body) => response({ invoice: { ...STORED, id: body.invoiceId, revision: 1, notes: 'Saved before the answer was lost.' } });
    await renderAt('/admin/invoices/new/invoice');
    await screen.findByRole('heading', { level: 1, name: 'New invoice' }, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Name to bill'), { target: { value: 'Example Press' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The invoice changed since you opened it.');
    fireEvent.click(screen.getByRole('button', { name: 'Reload the saved invoice' }));
    await waitFor(() => expect(currentPath).toBe(`/admin/invoices/${savedId}`));
    expect(invoiceCalls().at(-1)).toEqual({ action: 'get', invoiceId: savedId });
    expect(await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' })).toBeInTheDocument();
    expect(screen.getByLabelText('Notes')).toHaveValue('Saved before the answer was lost.');
  });

  it('requires a new confirmation after reloading a draft with a newer revision', async () => {
    let stored = STORED;
    answers.get = () => response({ invoice: stored });
    answers.settings = { ...SETTINGS, nextNumber: 'INV-0004' };
    const conflict = () => response({ error: { code: 'conflict', message: 'The invoice changed since you opened it. Reload it before saving.' } }, 409);
    answers.saveDraft = ({ expectedRevision }) => expectedRevision === stored.revision
      ? response({ invoice: stored })
      : conflict();
    answers.issue = ({ expectedRevision }) => expectedRevision === stored.revision
      ? response({ invoice: { ...stored, number: 'INV-0005', status: 'issued', revision: expectedRevision + 1 } })
      : conflict();
    await renderAt(`/admin/invoices/${STORED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' }, { timeout: 5000 });

    fireEvent.click(screen.getByRole('button', { name: 'Issue invoice' }));
    await screen.findByText(/The next number is INV-0004\./);
    stored = { ...STORED, revision: STORED.revision + 1, billTo: { ...STORED.billTo, name: 'Updated Press' } };
    answers.settings = { ...SETTINGS, nextNumber: 'INV-0005' };
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('The invoice changed since you opened it. Reload it before saving.');
    expect(invoiceCalls().find((body) => body.action === 'saveDraft')).toMatchObject({ expectedRevision: STORED.revision });
    expect(screen.getByRole('button', { name: 'Issue this invoice' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reload the saved invoice' }));
    await screen.findByRole('heading', { level: 1, name: 'Draft for Updated Press' });
    expect(screen.getByText('Reloaded the saved invoice. Your unsaved changes were discarded.')).toBeInTheDocument();
    const oldConfirmation = screen.queryByRole('button', { name: 'Issue this invoice' });
    if (oldConfirmation) {
      fireEvent.click(oldConfirmation);
      await screen.findByRole('heading', { level: 1, name: 'INV-0005' });
    }
    expect(invoiceCalls().filter((body) => body.action === 'issue')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Issue this invoice' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Issue invoice' }));
    await screen.findByText(/The next number is INV-0005\./);
    fireEvent.click(screen.getByRole('button', { name: 'Issue this invoice' }));
    await screen.findByRole('heading', { level: 1, name: 'INV-0005' });
    expect(invoiceCalls().filter((body) => body.action === 'issue')).toEqual([
      { action: 'issue', invoiceId: STORED.id, expectedRevision: stored.revision },
    ]);
  });

  it('keeps an unsaved invoice and allows retry when the reload fails', async () => {
    answers.get = { invoice: STORED };
    answers.saveDraft = () => response({ error: { code: 'conflict', message: 'The invoice changed since you opened it.' } }, 409);
    await renderAt(`/admin/invoices/${STORED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' }, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Keep these notes.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const reload = await screen.findByRole('button', { name: 'Reload the saved invoice' });
    answers.get = () => response({ error: { code: 'unavailable', message: 'The invoice is temporarily unavailable.' } }, 503);
    fireEvent.click(reload);
    await screen.findByText('The invoice is temporarily unavailable. Your edits are still here.');
    expect(screen.getByLabelText('Notes')).toHaveValue('Keep these notes.');
    expect(reload).toBeEnabled();
  });

  it('opens an invoice that is not a draft read-only', async () => {
    answers.get = { invoice: { ...STORED, status: 'issued', number: 'INV-0001' } };
    await renderAt(`/admin/invoices/${STORED.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'INV-0001' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText('This invoice is issued. Its details cannot change.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByLabelText('Name to bill')).toBeNull();
    expect(screen.getByText(STORED.billTo.name)).toBeInTheDocument();
  });
});

describe('invoice settings', () => {
  it('locks replace-on-save fields until the response arrives and clears stale success after editing', async () => {
    let finish;
    answers.settings = { ...SETTINGS, canEdit: true };
    answers.saveSettings = (body) => new Promise((resolve) => { finish = () => resolve(response({ ...SETTINGS, canEdit: true, revision: 1, settings: body.settings })); });
    await renderAt('/admin/invoices/settings');
    const instructions = await screen.findByLabelText('Payment instructions');
    fireEvent.change(instructions, { target: { value: 'Pay by bank transfer.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoiceCalls().some((body) => body.action === 'saveSettings')).toBe(true));
    expect(instructions).toBeDisabled();
    await act(async () => finish());
    expect(instructions).not.toBeDisabled();
    const saved = screen.getAllByText('Invoice settings saved. Invoices issued from now on use them.').find((node) => node.getAttribute('role') === 'status');
    expect(saved).toBeInTheDocument();
    fireEvent.change(instructions, { target: { value: 'New unsaved instructions.' } });
    expect(saved).not.toBeInTheDocument();
  });

  it('retries a failed settings load', async () => {
    answers.settings = () => Promise.reject(new Error('offline'));
    await renderAt('/admin/invoices/settings');
    const retry = await screen.findByRole('button', { name: 'Try again' });
    answers.settings = { ...SETTINGS, canEdit: true };
    fireEvent.click(retry);
    expect(await screen.findByLabelText('Payment instructions')).toBeInTheDocument();
  });
  it('shows staff the settings read-only', async () => {
    await renderAt('/admin/invoices/settings');
    expect(await screen.findByRole('heading', { level: 1, name: 'Invoice settings' }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText(/An operator can update billing and bank details/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('INV-0001')).toBeInTheDocument();
  });

  it('lets an operator save, with the revision it read', async () => {
    answers.settings = { ...SETTINGS, canEdit: true };
    answers.saveSettings = (body) => response({ ...SETTINGS, canEdit: true, revision: 1, settings: body.settings, nextNumber: 'SPONSOR-0001' });
    await renderAt('/admin/invoices/settings');
    await screen.findByRole('heading', { level: 1, name: 'Invoice settings' }, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Number prefix'), { target: { value: 'sponsor' } });
    fireEvent.change(screen.getByLabelText('Payment instructions'), { target: { value: 'Account 000000.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(invoiceCalls().some((body) => body.action === 'saveSettings')).toBe(true));
    const sent = invoiceCalls().find((body) => body.action === 'saveSettings');
    expect(sent.expectedRevision).toBe(0);
    expect(sent.settings).toMatchObject({ prefix: 'SPONSOR', paymentInstructions: 'Account 000000.' });
    expect(await screen.findByText('Next number SPONSOR-0001')).toBeInTheDocument();
    await act(async () => {});
  });

  it('lists a refused setting at the top and links it to its field (issue 2551)', async () => {
    answers.settings = { ...SETTINGS, canEdit: true };
    await renderAt('/admin/invoices/settings');
    await screen.findByRole('heading', { level: 1, name: 'Invoice settings' }, { timeout: 5000 });
    const prefix = screen.getByLabelText('Number prefix');
    fireEvent.change(prefix, { target: { value: 'not a prefix!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const summary = (await screen.findByText(/^Fix \d+ things? before saving\.$/)).closest('[role="alert"]');
    fireEvent.click(within(summary).getAllByRole('button')[0]);
    expect(prefix).toHaveFocus();
    expect(invoiceCalls().some((body) => body.action === 'saveSettings')).toBe(false);
  });
});

const ISSUED = {
  ...STORED, status: 'issued', number: 'INV-0004', revision: 4, issueDate: '2026-10-20',
  issuer: { name: 'Example Events', address: '2 High Street', email: 'events@example.org', taxId: 'TAX-1', paymentInstructions: 'Account 000000.' },
  payment: null, paymentHistory: [], voided: null, duplicatedFrom: null,
};

describe('issuing an invoice', () => {
  it('issues a saved draft after a confirmation that names the next number', async () => {
    answers.get = { invoice: STORED, canVoid: false };
    answers.settings = { ...SETTINGS, nextNumber: 'INV-0004' };
    answers.issue = (body) => response({ invoice: { ...ISSUED, id: body.invoiceId }, canVoid: false });
    await renderAt(`/admin/invoices/${STORED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Issue invoice' }));
    expect(await screen.findByRole('heading', { name: 'Issue this invoice?' })).toBeInTheDocument();
    expect(await screen.findByText(/The next number is INV-0004\./)).toBeInTheDocument();
    expect(invoiceCalls().some((body) => body.action === 'issue')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Issue this invoice' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({ action: 'issue', invoiceId: STORED.id, expectedRevision: 3 }));
    expect(await screen.findByRole('heading', { level: 1, name: 'INV-0004' })).toBeInTheDocument();
    expect((await screen.findAllByText('Issued as INV-0004. Its details are now locked.'))[0]).toHaveAttribute('role', 'status');
    expect(screen.queryByLabelText('Name to bill')).toBeNull();
    expect(screen.getByText(STORED.billTo.name)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('asks for a save first when the form has changes, and sends nothing', async () => {
    answers.get = { invoice: STORED, canVoid: false };
    await renderAt(`/admin/invoices/${STORED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' }, { timeout: 5000 });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Changed.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Issue invoice' }));
    expect(await screen.findByText('Save your changes before issuing this invoice.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Issue this invoice' })).toBeNull();
    expect(invoiceCalls().some((body) => body.action === 'issue')).toBe(false);
  });

  it('does not issue when the form changed after the confirmation opened', async () => {
    answers.get = { invoice: STORED, canVoid: false };
    await renderAt(`/admin/invoices/${STORED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Issue invoice' }));
    const confirm = await screen.findByRole('button', { name: 'Issue this invoice' });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Changed after.' } });
    fireEvent.click(confirm);
    expect(await screen.findByText('Save your changes before issuing this invoice.')).toBeInTheDocument();
    expect(invoiceCalls().some((body) => body.action === 'issue')).toBe(false);
  });

  it('states a refused issue and marks the field it names', async () => {
    answers.get = { invoice: { ...STORED, dueDate: '2026-10-01' }, canVoid: false };
    answers.issue = () => response({ error: { code: 'bad-request', message: 'Invalid invoice: dueDate: The due date is before the issue date (2026-10-20). Change the due date.; settings.issuerName: The invoice settings have no issuer name. Ask an operator to fill in the invoice settings.' } }, 400);
    await renderAt(`/admin/invoices/${STORED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Issue invoice' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Issue this invoice' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The invoice was not issued');
    expect(alert).toHaveTextContent('Ask an operator to fill in the invoice settings.');
    expect(screen.getByLabelText('Due date', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('an issued invoice', () => {
  it('shows the frozen record and downloads its PDF', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const record = screen.getByRole('region', { name: 'Invoice record' });
    expect(within(record).getByText('Oct 20, 2026')).toBeInTheDocument();
    expect(within(record).getByText('Example Events')).toBeInTheDocument();
    expect(within(record).getByText('Account 000000.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download PDF' }));
    await waitFor(() => expect(savedFiles).toHaveLength(1));
    expect(savedFiles[0].filename).toBe('INV-0004.pdf');
    const [url, init] = fetch.mock.calls.find(([target]) => String(target).endsWith('/invoicePdf'));
    expect(String(url)).toMatch(/\/invoicePdf$/);
    expect(JSON.parse(init.body)).toEqual({ invoiceId: ISSUED.id });
    expect(init.headers.Authorization).toBe('Bearer id-token');
  });

  it('marks the invoice paid with a date, a method and a note', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    answers.markPaid = (body) => response({
      invoice: { ...ISSUED, status: 'paid', revision: 5, payment: { ...body.payment, recordedAt: '2026-10-20T12:00:00.000Z', recordedBy: 'admin-1' } },
      canVoid: false,
    });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Mark paid' }));
    const date = await screen.findByLabelText('Date paid', { exact: true });
    await waitFor(() => expect(date).toHaveFocus());
    expect(date.value).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    fireEvent.change(date, { target: { value: '2026-10-19' } });
    fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'check' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Payment note', exact: true }), { target: { value: 'Check 1042' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({
      action: 'markPaid', invoiceId: ISSUED.id, expectedRevision: 4, payment: { paidOn: '2026-10-19', method: 'check', note: 'Check 1042' },
    }));
    expect(await screen.findByText('Paid', { selector: '[data-invoice-status]' })).toBeInTheDocument();
    const record = screen.getByRole('region', { name: 'Invoice record' });
    expect(within(record).getByText('Oct 19, 2026')).toBeInTheDocument();
    expect(within(record).getByText('Check')).toBeInTheDocument();
    expect(within(record).getByText('Check 1042')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark paid' })).toBeNull();
  });

  it('lists the payment fields its own check refuses in one alert', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Mark paid' }));
    const date = await screen.findByLabelText('Date paid', { exact: true });
    fireEvent.change(date, { target: { value: '' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Payment note', exact: true }), { target: { value: 'x'.repeat(INVOICE_LIMITS.paymentNote + 1) } });
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    const summary = await screen.findByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent('Fix 2 things before saving.');
    fireEvent.click(within(summary).getByRole('button', { name: 'Enter the date the payment arrived.' }));
    expect(date).toHaveFocus();
    expect(invoiceCalls().some((body) => body.action === 'markPaid')).toBe(false);
  });

  it('links the payment fields the server refuses, in its own words, in one alert', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    // The server's day can be behind the browser's: it refuses a date the form allowed.
    const verdict = validatePayment({ paidOn: '2026-10-21', method: 'check', note: 'x'.repeat(INVOICE_LIMITS.paymentNote + 1) }, { today: '2026-10-20' });
    expect(verdict.issues.map((issue) => issue.path)).toEqual(['paidOn', 'note']);
    answers.markPaid = () => serverRefusal('payment', verdict);
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Mark paid' }));
    const date = await screen.findByLabelText('Date paid', { exact: true });
    fireEvent.change(date, { target: { value: '2026-10-19' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record payment' }));
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert).toHaveTextContent('The payment was not recorded');
    expect(within(alert).getAllByRole('button')).toHaveLength(2);
    const note = screen.getByRole('textbox', { name: 'Payment note', exact: true });
    expect(note).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(within(alert).getByRole('button', { name: `Use ${INVOICE_LIMITS.paymentNote} characters or fewer for the payment note.` }));
    expect(note).toHaveFocus();
    expect(date).toHaveAttribute('aria-invalid', 'true');
    expect(invoiceCalls().at(-1)).toMatchObject({ action: 'markPaid', payment: { paidOn: '2026-10-19', method: 'bank-transfer', note: '' } });
  });

  it('offers Void to an operator only, and a void needs a reason', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    expect(screen.queryByRole('button', { name: 'Void this invoice' })).toBeNull();
    expect(screen.getByText(/Only an operator can void an invoice or reopen a paid one\./)).toBeInTheDocument();
  });

  it('voids with the reason an operator gives, and the number stays used', async () => {
    answers.get = { invoice: ISSUED, canVoid: true };
    answers.void = (body) => response({
      invoice: { ...ISSUED, status: 'void', revision: 5, voided: { reason: body.reason, from: 'issued', at: '2026-10-20T12:00:00.000Z', by: 'admin-1' } },
      canVoid: true,
    });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Void this invoice' }));
    await waitFor(() => expect(screen.getByLabelText('Reason')).toHaveFocus());
    fireEvent.click(await screen.findByRole('button', { name: 'Void INV-0004' }));
    const reason = screen.getByLabelText('Reason');
    await waitFor(() => expect(reason).toHaveFocus());
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(invoiceCalls().some((body) => body.action === 'void')).toBe(false);
    fireEvent.change(reason, { target: { value: 'Wrong amount' } });
    fireEvent.click(screen.getByRole('button', { name: 'Void INV-0004' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({ action: 'void', invoiceId: ISSUED.id, expectedRevision: 4, reason: 'Wrong amount' }));
    expect(await screen.findByText('Void', { selector: '[data-invoice-status]' })).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Invoice record' })).getByText('Wrong amount')).toBeInTheDocument();
    expect(screen.getByText(/INV-0004 stays used/)).toBeInTheDocument();
  });

  it('lets an operator reopen a paid invoice with a reason, and keeps the payment in the history', async () => {
    const payment = { paidOn: '2026-10-19', method: 'check', note: 'Check 1042', recordedAt: '2026-10-19T12:00:00.000Z', recordedBy: 'admin-1' };
    answers.get = { invoice: { ...ISSUED, status: 'paid', revision: 5, payment }, canVoid: true, canReopen: true };
    answers.reopen = (body) => response({
      invoice: {
        ...ISSUED, status: 'issued', revision: 6, payment: null,
        paymentHistory: [{ ...payment, reopenedAt: '2026-10-20T12:00:00.000Z', reopenedBy: 'admin-1', reason: body.reason }],
      },
      canVoid: true, canReopen: true,
    });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Reopen this invoice' }));
    const reason = await screen.findByRole('textbox', { name: 'Reason for reopening', exact: true });
    await waitFor(() => expect(reason).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Reopen INV-0004' }));
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(invoiceCalls().some((body) => body.action === 'reopen')).toBe(false);
    fireEvent.change(reason, { target: { value: 'Check bounced' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reopen INV-0004' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({ action: 'reopen', invoiceId: ISSUED.id, expectedRevision: 5, reason: 'Check bounced' }));
    expect(await screen.findByText('Issued', { selector: '[data-invoice-status]' })).toBeInTheDocument();
    const history = screen.getByRole('list', { name: 'Earlier payments' });
    expect(history).toHaveTextContent('Oct 19, 2026');
    expect(history).toHaveTextContent('Check 1042');
    expect(history).toHaveTextContent('Reopened: Check bounced');
    expect(screen.getByRole('button', { name: 'Mark paid' })).toBeInTheDocument();
  });

  it('marks the reason and links to it when the server refuses the reason (issue 2622)', async () => {
    answers.get = { invoice: ISSUED, canVoid: true };
    const words = validateVoidReason('').issues[0].message;
    answers.void = () => serverRefusal('void', validateVoidReason(''));
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Void this invoice' }));
    const reason = await screen.findByRole('textbox', { name: /^Reason/ });
    fireEvent.change(reason, { target: { value: 'Wrong amount' } });
    fireEvent.click(screen.getByRole('button', { name: 'Void INV-0004' }));
    const link = await screen.findByRole('button', { name: words });
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    reason.blur();
    fireEvent.click(link);
    expect(reason).toHaveFocus();
  });

  it('does not offer Reopen to staff', async () => {
    answers.get = { invoice: { ...ISSUED, status: 'paid', payment: { paidOn: '2026-10-19', method: 'cash', note: '' } }, canVoid: false, canReopen: false };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    expect(screen.queryByRole('button', { name: 'Reopen this invoice' })).toBeNull();
    expect(screen.getByText(/Only an operator can void an invoice or reopen a paid one\./)).toBeInTheDocument();
  });

  it('duplicates into a new draft and opens it', async () => {
    answers.get = (body) => response({
      invoice: body.invoiceId === ISSUED.id
        ? { ...ISSUED, status: 'void', voided: { reason: 'Wrong amount', from: 'issued', at: null, by: null } }
        : { ...STORED, id: body.invoiceId, revision: 1, duplicatedFrom: { invoiceId: ISSUED.id, number: 'INV-0004' } },
      canVoid: false,
    });
    answers.duplicate = (body) => response({
      invoice: { ...STORED, id: body.newInvoiceId, revision: 1, duplicatedFrom: { invoiceId: ISSUED.id, number: 'INV-0004' } },
      canVoid: false,
    });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate as a new draft' }));
    await waitFor(() => expect(invoiceCalls().some((body) => body.action === 'duplicate')).toBe(true));
    const sent = invoiceCalls().find((body) => body.action === 'duplicate');
    expect(sent.invoiceId).toBe(ISSUED.id);
    expect(sent.newInvoiceId).toMatch(/^inv_[a-z0-9]{16,40}$/);
    await waitFor(() => expect(currentPath).toBe(`/admin/invoices/${sent.newInvoiceId}`));
    expect(await screen.findByRole('heading', { level: 1, name: 'Draft for Example Press' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'INV-0004' })).toHaveAttribute('href', `/admin/invoices/${ISSUED.id}`);
    expect(screen.getByLabelText('Name to bill')).not.toBeDisabled();
  });
});

describe('emailing an invoice', () => {
  const RECEIPT = 'a'.repeat(64);
  function previewAnswer(extra = {}) {
    return (body) => response({
      preview: {
        to: 'billing@example.org',
        cc: body.cc ? body.cc.trim().toLowerCase() : null,
        replyTo: 'events@example.org',
        subject: 'Invoice INV-0004 from Example Events',
        text: `Hello,\n\nInvoice INV-0004 for $4,500.00 is attached as a PDF.${body.note ? `\n\n${body.note}` : ''}`,
        html: '<p>Hello,</p>',
        filename: 'INV-0004.pdf',
      },
      receipt: RECEIPT, canSend: true, cannotSendReason: null, recentSend: null, resendWindowMinutes: 15,
      ...extra,
    });
  }

  it('previews the email, then sends it to the billing email with a copy and a note', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    answers.previewSend = previewAnswer();
    answers.send = (body) => response({
      outcome: 'sent',
      invoice: { ...ISSUED, emailSends: [{ sendId: body.sendId, status: 'sent', to: 'billing@example.org', cc: 'finance@example.org', at: '2026-10-20T12:05:00.000Z', by: 'admin-1', providerMessageId: 'console-1' }] },
      canVoid: false,
    });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Email invoice' }));
    const form = await screen.findByRole('region', { name: 'Email INV-0004' });
    expect(within(form).getByText('billing@example.org')).toBeInTheDocument();
    await waitFor(() => expect(within(form).getByRole('textbox', { name: 'Copy to', exact: true })).toHaveFocus());
    fireEvent.change(within(form).getByRole('textbox', { name: 'Copy to', exact: true }), { target: { value: 'Finance@Example.org' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note', exact: true }), { target: { value: 'Thanks again.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({
      action: 'previewSend', invoiceId: ISSUED.id, cc: 'finance@example.org', note: 'Thanks again.',
    }));
    const preview = await within(form).findByRole('region', { name: 'Email preview' });
    expect(within(preview).getByText('Invoice INV-0004 from Example Events')).toBeInTheDocument();
    expect(within(preview).getByText('INV-0004.pdf')).toBeInTheDocument();
    expect(within(preview).getByText(/Thanks again\./)).toBeInTheDocument();

    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toMatchObject({
      action: 'send', invoiceId: ISSUED.id, receipt: RECEIPT, cc: 'finance@example.org', note: 'Thanks again.', confirmResend: false,
    }));
    expect(invoiceCalls().at(-1).sendId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    await waitFor(() => expect(screen.getAllByText('Emailed INV-0004 to billing@example.org, with a copy to finance@example.org.').length).toBeGreaterThan(0));
    const history = screen.getByRole('list', { name: 'Emails sent' });
    expect(within(history).getByText(/billing@example\.org/)).toBeInTheDocument();
    expect(within(history).getByText(/Sent/)).toBeInTheDocument();
  });

  it('asks for a new preview when the note changes after the preview', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    answers.previewSend = previewAnswer();
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Email invoice' }));
    const form = await screen.findByRole('region', { name: 'Email INV-0004' });
    fireEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    await within(form).findByRole('region', { name: 'Email preview' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note', exact: true }), { target: { value: 'Changed.' } });
    expect(within(form).queryByRole('region', { name: 'Email preview' })).toBeNull();
    expect(within(form).queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('drops a preview answer that arrives after the note changed, so Send cannot use old input', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    let release;
    const answer = previewAnswer();
    answers.previewSend = (body) => new Promise((resolve) => { release = () => resolve(answer(body)); });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Email invoice' }));
    const form = await screen.findByRole('region', { name: 'Email INV-0004' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note', exact: true }), { target: { value: 'First.' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(typeof release).toBe('function'));
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note', exact: true }), { target: { value: 'Second.' } });
    await act(async () => { release(); });
    expect(within(form).queryByRole('region', { name: 'Email preview' })).toBeNull();
    expect(within(form).queryByRole('button', { name: 'Send' })).toBeNull();
    expect(invoiceCalls().some((body) => body.action === 'send')).toBe(false);
  });

  it('needs a confirmation to send again to an address emailed a few minutes ago', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    answers.previewSend = previewAnswer({ recentSend: { at: '2026-10-20T12:00:00.000Z', to: 'billing@example.org' } });
    answers.send = (body) => response({ outcome: 'sent', invoice: { ...ISSUED, emailSends: [] }, canVoid: false, echo: body });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Email invoice' }));
    const form = await screen.findByRole('region', { name: 'Email INV-0004' });
    fireEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    await within(form).findByRole('region', { name: 'Email preview' });
    expect(within(form).getByText(/was emailed to billing@example\.org less than 15 minutes ago/)).toBeInTheDocument();
    const again = within(form).getByLabelText('Send it again anyway');
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(again).toHaveFocus());
    expect(invoiceCalls().some((body) => body.action === 'send')).toBe(false);
    fireEvent.click(again);
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toMatchObject({ action: 'send', confirmResend: true }));
  });

  it('marks a copy address the rules refuse and sends nothing', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    answers.previewSend = previewAnswer();
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Email invoice' }));
    const form = await screen.findByRole('region', { name: 'Email INV-0004' });
    const cc = within(form).getByRole('textbox', { name: 'Copy to', exact: true });
    fireEvent.change(cc, { target: { value: 'not an address' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note', exact: true }), { target: { value: 'x'.repeat(INVOICE_LIMITS.sendNote + 1) } });
    fireEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    // One alert lists both fields and takes the focus (#2616).
    const summary = await within(form).findByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent('Fix 2 things before previewing.');
    expect(cc).toHaveAttribute('aria-invalid', 'true');
    expect(invoiceCalls().some((body) => body.action === 'previewSend')).toBe(false);
    fireEvent.click(within(summary).getByRole('button', { name: 'Enter a valid email for the copy, or leave it empty.' }));
    expect(cc).toHaveFocus();
  });

  it('marks the copy address when the email service cannot send a copy (issue 2622)', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    const reason = 'This site\'s email provider cannot send a copy. Leave the copy address empty.';
    answers.previewSend = previewAnswer({ canSend: false, copyRefused: true, cannotSendReason: reason });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Email invoice' }));
    const form = await screen.findByRole('region', { name: 'Email INV-0004' });
    const cc = within(form).getByRole('textbox', { name: 'Copy to', exact: true });
    fireEvent.change(cc, { target: { value: 'finance@example.org' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    const link = await within(form).findByRole('button', { name: reason });
    expect(cc).toHaveAttribute('aria-invalid', 'true');
    expect(within(form).getByRole('alert')).toHaveTextContent('Fix 1 thing before sending.');
    expect(within(form).queryByRole('button', { name: 'Send' })).toBeNull();
    fireEvent.click(link);
    expect(cc).toHaveFocus();
  });

  it('links the field a refused preview names, in the server\'s words, in one alert', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    answers.previewSend = () => serverRefusal('email', validateInvoiceSend({ cc: 'BILLING@example.org', note: '' }, { to: 'billing@example.org' }));
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Email invoice' }));
    const form = await screen.findByRole('region', { name: 'Email INV-0004' });
    const cc = within(form).getByRole('textbox', { name: 'Copy to', exact: true });
    // The server checks against the billing email it has stored, which the form's own check may not know.
    fireEvent.change(cc, { target: { value: 'finance@example.org' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    const words = 'The billing email already gets the invoice. Enter a different address for the copy, or leave it empty.';
    const alert = await within(form).findByRole('alert');
    expect(within(form).getAllByRole('alert')).toHaveLength(1);
    expect(alert).toHaveTextContent('The invoice was not emailed');
    await waitFor(() => expect(cc).toHaveFocus());
    expect(cc).toHaveAccessibleDescription(expect.stringContaining(words));
    const link = within(alert).getByRole('button', { name: words });
    cc.blur();
    fireEvent.click(link);
    expect(cc).toHaveFocus();
    expect(invoiceCalls().at(-1)).toMatchObject({ action: 'previewSend', cc: 'finance@example.org' });
  });

  it('states why the site cannot send the invoice, and offers no send', async () => {
    answers.get = { invoice: ISSUED, canVoid: false };
    answers.previewSend = previewAnswer({ canSend: false, cannotSendReason: 'This site\'s email provider cannot send attachments.' });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Email invoice' }));
    const form = await screen.findByRole('region', { name: 'Email INV-0004' });
    fireEvent.click(within(form).getByRole('button', { name: 'Preview' }));
    expect(await within(form).findByText(/cannot send attachments/)).toBeInTheDocument();
    expect(within(form).queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('offers no email for a void invoice', async () => {
    answers.get = { invoice: { ...ISSUED, status: 'void', voided: { reason: 'Wrong', from: 'issued', at: null, by: null } }, canVoid: true };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    expect(screen.queryByRole('button', { name: 'Email invoice' })).toBeNull();
  });
});

describe('paying an invoice by card (issue 519)', () => {
  const STRIPE = { available: true, reason: null, testMode: true };
  const PAY_URL = 'https://checkout.stripe.com/c/pay/cs_test_0001#fragment';
  const OPEN = {
    linkId: 'pl_000000000000000000000001', status: 'open', sessionId: 'cs_test_0001', url: PAY_URL,
    amount: 450000, currency: 'usd', livemode: false, createdAt: '2026-10-20T12:00:00.000Z', createdBy: 'admin-1',
    expiresAt: '2099-10-21T15:30:00.000Z', closedAt: null, closedReason: null, stripeClosed: null,
  };

  it('says why there is no card link when Stripe is not set up, and offers none', async () => {
    answers.get = {
      invoice: { ...ISSUED, payLinks: [] }, canVoid: false,
      cardPayments: { available: false, reason: 'Payment links need Stripe. This site does not take payments through Stripe.', testMode: false },
    };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const card = screen.getByRole('region', { name: 'Pay online' });
    expect(within(card).getByText(/Payment links need Stripe\./)).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Create payment link' })).toBeNull();
  });

  it('makes a link from the invoice alone and shows it with when it ends', async () => {
    answers.get = { invoice: { ...ISSUED, payLinks: [] }, canVoid: false, cardPayments: STRIPE };
    answers.createPayLink = () => response({ invoice: { ...ISSUED, payLinks: [OPEN] }, repeated: false, canVoid: false, cardPayments: STRIPE });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const card = screen.getByRole('region', { name: 'Pay online' });
    expect(within(card).getByText(/Stripe test mode/)).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'Create payment link' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({ action: 'createPayLink', invoiceId: ISSUED.id, expectedRevision: ISSUED.revision }));
    const link = await within(card).findByRole('link', { name: /Open the payment link/ });
    expect(link.getAttribute('href') === PAY_URL).toBe(true);
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(card).getByText(/Works until/)).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Create payment link' })).toBeNull();
    expect(screen.getAllByText('Made a payment link for INV-0004.').length).toBeGreaterThan(0);
  });

  it('states a refused link in place', async () => {
    answers.get = { invoice: { ...ISSUED, payLinks: [] }, canVoid: false, cardPayments: STRIPE };
    answers.createPayLink = () => response({ error: { code: 'stripe-unavailable', message: 'Stripe did not answer. Try again.' } }, 503);
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const card = screen.getByRole('region', { name: 'Pay online' });
    fireEvent.click(within(card).getByRole('button', { name: 'Create payment link' }));
    expect(await within(card).findByText('Stripe did not answer. Try again.')).toBeInTheDocument();
  });

  it('shows a card payment through Stripe as Card (Stripe), with its Stripe payment id', async () => {
    const payment = {
      paidOn: '2026-10-20', method: 'card', via: 'stripe', note: '', recordedAt: '2026-10-20T12:00:00.000Z', recordedBy: null,
      stripe: { sessionId: 'cs_test_0001', paymentIntentId: 'pi_test_0001' },
    };
    answers.get = { invoice: { ...ISSUED, status: 'paid', payment, payLinks: [{ ...OPEN, status: 'paid', url: null }] }, canVoid: false, cardPayments: STRIPE };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const record = screen.getByRole('region', { name: 'Invoice record' });
    expect(within(record).getByText('Card (Stripe)')).toBeInTheDocument();
    expect(within(record).queryByText('pi_test_0001')).toBeNull();
    expect(within(record).queryByRole('button', { name: 'Create payment link' })).toBeNull();
  });

  it('says that a bank payment is on its way, offers no new link, and warns before a payment by hand', async () => {
    const settling = { ...OPEN, status: 'settling', url: null, settlingAt: '2026-10-20T13:00:00.000Z' };
    answers.get = { invoice: { ...ISSUED, payLinks: [settling] }, canVoid: true, cardPayments: STRIPE };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const pay = screen.getByRole('region', { name: 'Pay online' });
    expect(within(pay).getByText(/^A bank payment of .+ is on its way\. .+ up to four business days\. When Stripe confirms it, the invoice is marked paid\./)).toBeInTheDocument();
    expect(within(pay).queryByRole('button', { name: 'Create payment link' })).toBeNull();
    expect(within(pay).queryByRole('list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Mark paid' }));
    expect(within(screen.getByRole('region', { name: 'Record a payment' })).getByText(/^A bank payment through Stripe is on its way\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Void this invoice' }));
    expect(screen.getByText(/A bank payment is on its way and cannot be stopped here\./)).toBeInTheDocument();
  });

  it('says that the bank refused a payment and offers a new link', async () => {
    const refused = { ...OPEN, status: 'failed', url: null, closedReason: 'bank-refused', closedAt: '2026-10-23T13:00:00.000Z' };
    answers.get = { invoice: { ...ISSUED, payLinks: [refused] }, canVoid: false, cardPayments: STRIPE };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const pay = screen.getByRole('region', { name: 'Pay online' });
    expect(within(pay).getByText(/^The bank refused the last payment/)).toBeInTheDocument();
    expect(within(pay).getByRole('listitem')).toHaveTextContent(/^Not paid: made .+\. The bank refused the payment\.$/);
    expect(within(pay).getByRole('button', { name: 'Create payment link' })).toBeEnabled();
  });

  it('flags a card payment for review, and an operator closes it with a note', async () => {
    const review = {
      reviewId: 'rv_0000000000000000000000000001', code: 'invoice-void', sessionId: 'cs_test_0001', paymentIntentId: 'pi_test_0001',
      amount: 450000, currency: 'usd', at: '2026-10-20T13:00:00.000Z', invoiceStatus: 'void', resolved: false, resolvedAt: null, note: '',
    };
    const voided = { ...ISSUED, status: 'void', voided: { reason: 'Wrong', from: 'issued', at: null, by: null }, payLinks: [], paymentReviews: [review], needsReview: true };
    answers.get = { invoice: voided, canVoid: true, canReopen: true, cardPayments: STRIPE };
    answers.resolvePaymentReview = (body) => response({
      invoice: { ...voided, needsReview: false, paymentReviews: [{ ...review, resolved: true, note: body.note, resolvedAt: '2026-10-20T14:00:00.000Z' }] },
      canVoid: true, canReopen: true, cardPayments: STRIPE,
    });
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const panel = screen.getByRole('region', { name: 'A payment needs review' });
    expect(within(panel).getByText(/Stripe took \$4,500\.00 for this invoice after it was voided\./)).toBeInTheDocument();
    expect(within(panel).getByText(/Stripe payment reference: pi_test_0001\. Received /)).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole('button', { name: 'Mark reviewed' }));
    const note = await within(panel).findByRole('textbox', { name: 'Review note', exact: true });
    await waitFor(() => expect(note).toHaveFocus());
    fireEvent.click(within(panel).getByRole('button', { name: 'Save review' }));
    await waitFor(() => expect(note).toHaveAttribute('aria-invalid', 'true'));
    expect(invoiceCalls().some((body) => body.action === 'resolvePaymentReview')).toBe(false);
    fireEvent.change(note, { target: { value: 'Refunded in Stripe' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save review' }));
    await waitFor(() => expect(invoiceCalls().at(-1)).toEqual({
      action: 'resolvePaymentReview', invoiceId: ISSUED.id, reviewId: review.reviewId, note: 'Refunded in Stripe',
    }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'A payment needs review' })).toBeNull());
    expect(screen.getByText(/Reviewed: Refunded in Stripe/)).toBeInTheDocument();
  });

  it('tells staff that an operator reviews a flagged payment', async () => {
    const review = {
      reviewId: 'rv_0000000000000000000000000001', code: 'currency-mismatch', sessionId: 'cs_test_0001', paymentIntentId: 'pi_test_0001',
      amount: 450000, currency: 'cad', at: '2026-10-20T13:00:00.000Z', invoiceStatus: 'issued', resolved: false, resolvedAt: null, note: '',
    };
    answers.get = { invoice: { ...ISSUED, payLinks: [], paymentReviews: [review], needsReview: true }, canVoid: false, cardPayments: STRIPE };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const panel = screen.getByRole('region', { name: 'A payment needs review' });
    expect(within(panel).getByText(/in a different currency/)).toBeInTheDocument();
    expect(within(panel).getByText(/Stripe payment reference: pi_test_0001\. Received /)).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
    expect(within(panel).getByText(/An operator reviews it\./)).toBeInTheDocument();
  });

  it('switches to the ended state and offers a new link when the open link runs out, without a reload', async () => {
    const ending = { ...OPEN, expiresAt: new Date(Date.now() + 1500).toISOString() };
    answers.get = { invoice: { ...ISSUED, payLinks: [ending] }, canVoid: false, cardPayments: STRIPE };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const card = screen.getByRole('region', { name: 'Pay online' });
    expect(within(card).getByRole('link', { name: /Open the payment link/ })).toBeInTheDocument();
    expect(await within(card).findByRole('button', { name: 'Create payment link' }, { timeout: 4000 })).toBeInTheDocument();
    expect(within(card).queryByRole('link', { name: /Open the payment link/ })).toBeNull();
  });

  it('keeps the amount of a flagged payment in a currency the formatter does not know', async () => {
    const review = {
      reviewId: 'rv_0000000000000000000000000002', code: 'currency-mismatch', sessionId: 'cs_test_0002', paymentIntentId: 'pi_test_0002',
      amount: 450000, currency: 'jpy', at: '2026-10-20T13:00:00.000Z', invoiceStatus: 'issued', resolved: false, resolvedAt: null, note: '',
    };
    answers.get = { invoice: { ...ISSUED, payLinks: [], paymentReviews: [review], needsReview: true }, canVoid: false, cardPayments: STRIPE };
    await renderAt(`/admin/invoices/${ISSUED.id}`);
    await screen.findByRole('heading', { level: 1, name: 'INV-0004' }, { timeout: 5000 });
    const panel = screen.getByRole('region', { name: 'A payment needs review' });
    expect(within(panel).getByText(/Stripe took 450000 JPY \(in the currency's smallest unit\) for this invoice in a different currency \(JPY\)\./)).toBeInTheDocument();
  });

  it('marks an invoice that needs review in the list', async () => {
    answers.list = { invoices: [{ ...ISSUED, status: 'void', needsReview: true }], nextCursor: null };
    await renderAt('/admin/invoices');
    const table = await screen.findByRole('table', {}, { timeout: 5000 });
    expect(within(table).getByText('Needs review')).toBeInTheDocument();
  });
});
