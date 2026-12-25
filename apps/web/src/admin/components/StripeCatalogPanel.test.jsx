import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StripeCatalogPanel from './StripeCatalogPanel.jsx';

const TYPE = { id: 'general', name: 'General admission', description: '', unitAmount: 2500, capacity: 100, active: true, visibility: 'public', minPerOrder: 1, maxPerOrder: 10, salesStartAt: null, salesEndAt: null };
const CATALOG = { schemaVersion: 1, revision: 1, published: true, salesPaused: true, currency: 'usd', capacity: 100, maxPerOrder: 10, refundPolicy: 'Contact the organizer.', taxTreatment: 'inclusive', commercialTermsConfirmed: true, salesStartAt: null, salesEndAt: null, ticketTypes: [TYPE] };

function CatalogSurface({ call, catalog = CATALOG }) {
  const [data, setData] = useState({ catalog, mode: 'test' });
  return <StripeCatalogPanel call={call} data={data} isOperator timezone="UTC" onSaved={setData} />;
}

describe('catalog save reconciliation', () => {
  it.each([
    ['The save response was lost.', true, 'Saved version', 3000],
    ['The saved catalog changed.', false, 'Saved by another operator', 4500],
  ])('recovers after %s without overwriting the server with a stale revision', async (message, committed, savedName, savedPrice) => {
    let saved = CATALOG;
    let saves = 0;
    let resolveReload;
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'catalog') return new Promise((resolve) => { resolveReload = () => resolve({ catalog: saved, mode: 'test' }); });
      if (body.action === 'saveCatalog') {
        expect(body.expectedRevision).toBe(saved.revision);
        saves += 1;
        saved = saves === 1 && !committed
          ? { ...CATALOG, revision: 2, ticketTypes: [{ ...TYPE, name: savedName, unitAmount: savedPrice }] }
          : { ...body.catalog, revision: saved.revision + 1 };
        if (saves === 1) throw new Error(message);
        return { catalog: saved, mode: 'test' };
      }
      throw new Error(`Unexpected action: ${body.action}`);
    });
    render(<CatalogSurface call={call} />);
    fireEvent.change(screen.getByLabelText('Ticket name'), { target: { value: 'Saved version' } });
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    await screen.findByText(message);
    expect(screen.getByLabelText('Ticket name')).toHaveValue('Saved version');
    fireEvent.change(screen.getByLabelText('Ticket name'), { target: { value: 'Unsaved later edit' } });
    fireEvent.change(screen.getByLabelText('Price (USD)'), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    expect(saves).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved edits and reload catalog' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', { action: 'catalog' }));
    expect(screen.getByLabelText('Ticket name')).toHaveValue('Unsaved later edit');
    await act(async () => resolveReload());
    expect(screen.getByLabelText('Ticket name')).toHaveValue(savedName);
    expect(screen.getByLabelText('Price (USD)')).toHaveValue(String(savedPrice / 100));
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Ticket name'), { target: { value: 'New intentional edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    await screen.findByText('Catalog saved. Existing orders keep the prices they were issued with.');
    const writes = call.mock.calls.filter(([, body]) => body.action === 'saveCatalog').map(([, body]) => body);
    expect(writes.map((body) => body.expectedRevision)).toEqual([1, 2]);
    expect(writes[1].catalog.ticketTypes[0]).toMatchObject({ name: 'New intentional edit', unitAmount: savedPrice });
  });

  it('preserves the draft when reconciliation fails and retries the read before allowing another save', async () => {
    let reads = 0;
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'saveCatalog') throw new Error('The save outcome is unknown.');
      if (body.action === 'catalog') {
        reads += 1;
        if (reads === 1) throw new Error('The catalog reload failed.');
        return { catalog: { ...CATALOG, revision: 4, ticketTypes: [{ ...TYPE, name: 'Latest server version', unitAmount: 4000 }] } };
      }
      throw new Error(`Unexpected action: ${body.action}`);
    });
    render(<CatalogSurface call={call} />);
    fireEvent.change(screen.getByLabelText('Ticket name'), { target: { value: 'Retained draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    await screen.findByText('The save outcome is unknown.');
    fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved edits and reload catalog' }));
    await screen.findByText('The catalog reload failed.');
    expect(screen.getByLabelText('Ticket name')).toHaveValue('Retained draft');
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    expect(call.mock.calls.filter(([, body]) => body.action === 'saveCatalog')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved edits and reload catalog' }));
    await waitFor(() => expect(screen.getByLabelText('Ticket name')).toHaveValue('Latest server version'));
    expect(screen.getByLabelText('Price (USD)')).toHaveValue('40');
    expect(screen.queryByRole('button', { name: 'Discard unsaved edits and reload catalog' })).not.toBeInTheDocument();
  });

  it('follows a revision that lands while a reload is in flight once the reload ends', async () => {
    let resolveReload;
    const call = vi.fn(async (_name, body) => {
      if (body.action === 'catalog') return new Promise((resolve) => { resolveReload = resolve; });
      throw new Error(`Unexpected action: ${body.action}`);
    });
    const props = { call, isOperator: true, timezone: 'UTC', onSaved: vi.fn() };
    const { rerender } = render(<StripeCatalogPanel {...props} data={{ catalog: CATALOG }} />);
    fireEvent.change(screen.getByLabelText('Ticket name'), { target: { value: 'Local unsaved change' } });
    rerender(<StripeCatalogPanel {...props} data={{ catalog: { ...CATALOG, revision: 2 } }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved edits and reload catalog' }));
    // A sales change saves revision 3 while the reload still reads revision 2.
    rerender(<StripeCatalogPanel {...props} data={{ catalog: { ...CATALOG, revision: 3, salesPaused: false } }} />);
    await act(async () => resolveReload({ catalog: { ...CATALOG, revision: 2 } }));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Ticket sales' })).toBeChecked());
    expect(screen.getByText('The editor now shows the current saved catalog.')).toBeInTheDocument();
    expect(screen.queryByText(/The saved catalog has changed/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save ticket settings' })).toHaveAttribute('aria-disabled', 'false');
  });
});

describe('catalog add-ons', () => {
  it('saves an add-on with its price in minor units, capacity, acknowledgement and ticket types', async () => {
    const call = vi.fn(async (_name, body) => ({ catalog: { ...body.catalog, revision: 2 }, mode: 'test' }));
    render(<CatalogSurface call={call} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add add-on' }));
    fireEvent.change(screen.getByLabelText('Add-on name'), { target: { value: 'Evening reception' } });
    fireEvent.change(screen.getByLabelText('Add-on price (USD)'), { target: { value: '15' } });
    fireEvent.change(screen.getByLabelText('Add-on capacity'), { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText('Add-on description'), { target: { value: 'Two drinks and appetizers.' } });
    fireEvent.change(screen.getByLabelText('Required acknowledgement'), { target: { value: 'I am 21 or older.' } });
    expect(screen.getByRole('checkbox', { name: 'General admission' })).toBeChecked();
    fireEvent.click(screen.getByRole('switch', { name: 'Add-on is on sale' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'saveCatalog' }), { alreadyDone: 'unconfirmed' }));
    const [addOn] = call.mock.calls.at(-1)[1].catalog.addOns;
    expect(addOn).toMatchObject({ name: 'Evening reception', unitAmount: 1500, capacity: 80, description: 'Two drinks and appetizers.',
      acknowledgement: 'I am 21 or older.', ticketTypeIds: ['general'], active: true });
    expect(await screen.findByText('To stop selling this add-on, turn it off. Orders keep the add-ons they were sold with.')).toBeInTheDocument();
  });
});

describe('catalog email endings', () => {
  it('saves a ticket type’s email endings without dots and shows them with dots again', async () => {
    const call = vi.fn(async (_name, body) => ({ catalog: { ...body.catalog, revision: 2 }, mode: 'test' }));
    render(<CatalogSurface call={call} />);
    const field = screen.getByLabelText('Only these email endings');
    expect(field).toHaveValue('');
    fireEvent.change(field, { target: { value: '.EDU, school.org, ' } });
    expect(field).toHaveValue('.EDU, school.org, ');
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'saveCatalog' }), { alreadyDone: 'unconfirmed' }));
    expect(call.mock.calls.at(-1)[1].catalog.ticketTypes[0].emailEndings).toEqual(['edu', 'school.org']);
    await waitFor(() => expect(screen.getByLabelText('Only these email endings')).toHaveValue('.edu, .school.org'));
  });

  it('keeps public tickets hidden before sign-in until the organizer turns the switch on', async () => {
    const call = vi.fn(async (_name, body) => ({ catalog: { ...body.catalog, revision: body.expectedRevision + 1 }, mode: 'test' }));
    render(<CatalogSurface call={call} />);
    // The fixture predates the setting, as every existing site's catalog does.
    const toggle = screen.getByRole('switch', { name: 'Show public tickets before sign-in' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    // A repeat that the server already took keeps this page and its unsaved text.
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'saveCatalog' }), { alreadyDone: 'unconfirmed' }));
    expect(call.mock.calls.at(-1)[1].catalog.showBeforeSignIn).toBe(true);
  });

  it('shows public tickets before sign-in for an event with no saved catalog', async () => {
    const call = vi.fn(async (_name, body) => ({ catalog: { ...body.catalog, revision: body.expectedRevision + 1 }, mode: 'test' }));
    render(<CatalogSurface call={call} catalog={null} />);
    expect(screen.getByRole('switch', { name: 'Show public tickets before sign-in' })).toBeChecked();
  });

  it('saves the home page price switch and a regular price, and refuses one that is not higher', async () => {
    const call = vi.fn(async (_name, body) => ({ catalog: { ...body.catalog, revision: body.expectedRevision + 1 }, mode: 'test' }));
    render(<CatalogSurface call={call} />);
    const toggle = screen.getByRole('switch', { name: 'Show the price on the home page' });
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    const regular = screen.getAllByLabelText(/^Regular price/)[0];
    expect(regular).toHaveValue('');
    fireEvent.change(regular, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    expect(await screen.findAllByText(/The regular price must be higher than the price/)).not.toHaveLength(0);
    expect(call).not.toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'saveCatalog' }), { alreadyDone: 'unconfirmed' });
    fireEvent.change(regular, { target: { value: '9000.50' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'saveCatalog' }), { alreadyDone: 'unconfirmed' }));
    const saved = call.mock.calls.at(-1)[1].catalog;
    expect(saved.showHomePrice).toBe(true);
    expect(saved.ticketTypes[0].regularAmount).toBe(900050);
  });

  it('saves a ticket group and suggests the groups already in use', async () => {
    const call = vi.fn(async (_name, body) => ({ catalog: { ...body.catalog, revision: body.expectedRevision + 1 }, mode: 'test' }));
    render(<CatalogSurface call={call} />);
    const group = screen.getAllByLabelText('Ticket group')[0];
    fireEvent.change(group, { target: { value: 'Student' } });
    expect([...group.list.options].map((option) => option.value)).toEqual(['Student']);
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'saveCatalog' }), { alreadyDone: 'unconfirmed' }));
    expect(call.mock.calls.at(-1)[1].catalog.ticketTypes[0].group).toBe('Student');
  });

  it('holds the save when an ending is not a domain ending', async () => {
    const call = vi.fn();
    render(<CatalogSurface call={call} />);
    fireEvent.change(screen.getByLabelText('Only these email endings'), { target: { value: 'not a domain' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    expect(await screen.findAllByText(/List up to 10 domain endings/)).not.toHaveLength(0);
    expect(call).not.toHaveBeenCalledWith('ticketingCommerceAdmin', expect.objectContaining({ action: 'saveCatalog' }), { alreadyDone: 'unconfirmed' });
  });
});

describe('catalog validation messages', () => {
  it('names the unticked commercial terms next to the checkbox and does not send the save', async () => {
    const call = vi.fn();
    function Surface() {
      return <StripeCatalogPanel call={call} data={{ catalog: { ...CATALOG, published: false, commercialTermsConfirmed: false }, mode: 'live' }} isOperator timezone="UTC" onSaved={() => {}} />;
    }
    render(<Surface />);
    fireEvent.click(screen.getByRole('switch', { name: 'Publish tickets' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    const message = 'Tick “Commercial terms are approved for this event” before you publish tickets.';
    // The checkbox is marked and named in the one alert at the top (#2616).
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Fix 1 thing before saving.');
    const terms = screen.getByRole('checkbox', { name: 'Commercial terms are approved for this event' });
    expect(terms).toHaveAttribute('aria-invalid', 'true');
    expect(terms).toHaveAccessibleDescription(message);
    fireEvent.click(within(summary).getByRole('button', { name: message }));
    expect(terms).toHaveFocus();
    expect(call).not.toHaveBeenCalled();
  });

  it('marks the ticket field a server refusal names and keeps the edits saveable', async () => {
    const { AdminApiError } = await import('../adminApi.js');
    let saves = 0;
    const call = vi.fn(async (_name, body) => {
      saves += 1;
      if (saves === 1) throw new AdminApiError({ code: 'bad-request', status: 400, message: 'Invalid catalog: ticketTypes.0.capacity: Use a positive ticket capacity.' });
      return { catalog: { ...body.catalog, revision: 2 }, mode: 'test' };
    });
    render(<CatalogSurface call={call} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    // The server's refusal links the field it names, in one alert (#2616).
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(alert).toHaveTextContent('This was not saved');
    expect(screen.getByLabelText('Ticket-type capacity')).toHaveAttribute('aria-invalid', 'true');
    fireEvent.click(within(alert).getByRole('button', { name: 'Use a positive ticket capacity.' }));
    expect(screen.getByLabelText('Ticket-type capacity')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Discard unsaved edits and reload catalog' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    await screen.findByText('Catalog saved. Existing orders keep the prices they were issued with.');
    expect(saves).toBe(2);
  });

  it('marks event capacity for the server\'s refusal below the held and sold seats (issue 2616)', async () => {
    const { AdminApiError } = await import('../adminApi.js');
    // commerceAdmin.cjs saveCatalog's words; commerceAdmin.test.cjs pins them.
    const message = 'Invalid catalog: capacity: Use at least 2, the seats already held or sold.';
    const call = vi.fn(async () => { throw new AdminApiError({ code: 'bad-request', status: 400, message }); });
    render(<CatalogSurface call={call} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const field = screen.getByLabelText('Event capacity');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(expect.stringContaining('Use at least 2, the seats already held or sold.'));
    fireEvent.click(within(alert).getByRole('button', { name: 'Use at least 2, the seats already held or sold.' }));
    expect(field).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Discard unsaved edits and reload catalog' })).not.toBeInTheDocument();
  });
});

describe('the event days of a ticket type', () => {
  const DAYS = [{ id: 'day-1', label: 'Workshops', date: '2027-05-13' }, { id: 'day-2', label: 'Main day', date: '2027-05-14' }, { id: 'day-3', label: 'Closing', date: '2027-05-15' }];
  const panel = ({ days = DAYS, type = TYPE, sold = 0, call = vi.fn() } = {}) => {
    function Surface() {
      const [data, setData] = useState({ catalog: { ...CATALOG, ticketTypes: [type] }, inventory: { types: { general: { sold } } }, mode: 'test' });
      return <StripeCatalogPanel call={call} data={data} isOperator timezone="UTC" days={days} onSaved={setData} />;
    }
    render(<Surface />);
    return call;
  };
  const saved = (call) => call.mock.calls.filter(([, body]) => body.action === 'saveCatalog').map(([, body]) => body.catalog.ticketTypes[0].dayIds);
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save ticket settings' }));

  it('saves the chosen days in event order, and the whole event again', async () => {
    const call = panel({ call: vi.fn(async (_name, body) => ({ catalog: { ...body.catalog, revision: 2 }, mode: 'test' })) });
    expect(screen.getByRole('radio', { name: 'The whole event' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Only these days' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Saturday, May 15' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Thursday, May 13' }));
    save();
    await waitFor(() => expect(saved(call)).toEqual([['day-1', 'day-3']]));
    await screen.findByText('Catalog saved. Existing orders keep the prices they were issued with.');
    fireEvent.click(screen.getByRole('radio', { name: 'The whole event' }));
    save();
    await waitFor(() => expect(saved(call)).toEqual([['day-1', 'day-3'], null]));
  });

  it('does not save a day ticket without a day', () => {
    const call = panel();
    fireEvent.click(screen.getByRole('radio', { name: 'Only these days' }));
    save();
    expect(screen.getAllByText(/Choose at least one event day, or the whole event\./).length).toBeGreaterThan(0);
    expect(saved(call)).toEqual([]);
  });

  it('says that sold tickets keep their days', () => {
    panel({ type: { ...TYPE, dayIds: ['day-2'] }, sold: 12 });
    expect(screen.getByRole('checkbox', { name: 'Friday, May 14' })).toBeChecked();
    expect(screen.getByText(/The 12 tickets sold so far keep the days they were sold with\./)).toBeInTheDocument();
  });

  it('offers no choice for an event with one day', () => {
    panel({ days: DAYS.slice(0, 1) });
    expect(screen.queryByRole('group', { name: 'Valid on' })).not.toBeInTheDocument();
  });
});
