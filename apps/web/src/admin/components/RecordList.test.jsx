import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import RecordList from './RecordList.jsx';

const speakers = [
  { id: 'a', name: 'Alicia Bell', org: 'Borealis', hidden: false },
  { id: 'b', name: 'Beth Soja', org: 'Reporters Committee', hidden: true },
  { id: 'c', name: 'Chris Rudisill', org: 'Charlotte Journalism Collaborative', hidden: false },
];

function list(props = {}) {
  return (
    <RecordList
      name="Speakers"
      noun={{ one: 'speaker', other: 'speakers' }}
      items={speakers}
      getKey={(item) => item.id}
      itemName={(item) => item.name}
      columns={[
        { id: 'name', header: 'Name', cell: (item) => item.name, sort: (a, b) => a.name.localeCompare(b.name) },
        { id: 'org', header: 'Organization', cell: (item) => item.org },
      ]}
      search={{ placeholder: 'Search by name or organization', text: (item) => `${item.name} ${item.org}` }}
      filters={[{ id: 'hidden', label: 'Hidden', match: (item) => item.hidden }]}
      card={(item) => item.name}
      empty={<p>No speakers yet.</p>}
      {...props}
    />
  );
}

const rowNames = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0].textContent);

describe('RecordList', () => {
  it('searches, filters with counts and states the result', () => {
    render(list());
    expect(screen.getByRole('table', { name: 'Speakers' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Speakers' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('3 speakers');
    expect(screen.getByRole('button', { name: 'Hidden 1' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Hidden 1' }));
    expect(screen.getByRole('status')).toHaveTextContent('1 of 3 speakers');
    fireEvent.click(screen.getByRole('button', { name: 'All 3' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search speakers' }), { target: { value: 'charlotte' } });
    expect(rowNames()).toEqual(['Chris Rudisill']);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nobody' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(screen.getByRole('status')).toHaveTextContent('3 speakers');
  });

  it('sorts by a column and says the order', () => {
    render(list());
    const table = screen.getByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: 'Name' }));
    expect(within(table).getByRole('button', { name: 'Name A to Z' })).toBeInTheDocument();
    fireEvent.click(within(table).getByRole('button', { name: 'Name A to Z' }));
    expect(screen.getByRole('columnheader', { name: 'Name Z to A' })).toHaveAttribute('aria-sort', 'descending');
    expect(rowNames()).toEqual(['Chris Rudisill', 'Beth Soja', 'Alicia Bell']);
  });

  function expectNoSelection() {
    const bar = screen.getByRole('region', { name: 'Selected records' });
    expect(bar).toHaveTextContent('No speakers selected');
    expect(within(bar).getByRole('button', { name: 'Clear selection' })).toBeEnabled();
  }

  it('opens a row on click but not from its checkbox, and wakes the bulk row above the table for the selection', () => {
    const onOpen = vi.fn();
    const send = vi.fn();
    render(list({ onOpen, bulkActions: (selected) => <button type="button" onClick={() => send(selected.map((item) => item.id))}>Send reminder</button> }));
    const idle = screen.getByRole('region', { name: 'Selected records' });
    expect(idle.compareDocumentPosition(screen.getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(idle).getByRole('button', { name: 'Send reminder' })).toBeEnabled();
    expectNoSelection();
    const [, first] = within(screen.getByRole('table')).getAllByRole('row');
    fireEvent.click(within(first).getAllByRole('cell')[2]);
    expect(onOpen).toHaveBeenCalledWith(speakers[0]);
    const table = screen.getByRole('table');
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Select Alicia Bell' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(within(table).getByRole('checkbox', { name: 'Select all 3 shown' })).toHaveProperty('indeterminate', true);
    const bar = screen.getByRole('region', { name: 'Selected records' });
    expect(bar).toHaveTextContent('1 selected');
    expect(screen.getAllByRole('status')[1]).toHaveTextContent('1 selected');
    fireEvent.click(within(bar).getByRole('button', { name: 'Send reminder' }));
    expect(send).toHaveBeenCalledWith(['a']);
    fireEvent.click(within(bar).getByRole('button', { name: 'Clear selection' }));
    expectNoSelection();
    expect(screen.getAllByRole('status')[1]).toHaveTextContent('No speakers selected');
  });

  it('clears the selection when the search or filter changes, so no action reaches a hidden row', () => {
    render(list({ bulkActions: () => null }));
    const table = screen.getByRole('table');
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Select Alicia Bell' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hidden 1' }));
    expectNoSelection();
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Select Beth Soja' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search speakers' }), { target: { value: 'beth' } });
    expectNoSelection();
  });

  it('drops a selected row that an update hides from the bulk action', () => {
    const { rerender } = render(list({ bulkActions: () => null }));
    fireEvent.click(screen.getByRole('button', { name: 'Hidden 1' }));
    fireEvent.click(within(screen.getByRole('table')).getByRole('checkbox', { name: 'Select Beth Soja' }));
    expect(screen.getByRole('region', { name: 'Selected records' })).toHaveTextContent('1 selected');
    rerender(list({ bulkActions: () => null, items: speakers.map((item) => ({ ...item, hidden: item.id === 'c' })) }));
    expectNoSelection();
    expect(screen.getAllByRole('status')[1]).toHaveTextContent('No speakers selected');
  });

  it('forgets a selected row that leaves the items, so it comes back unselected', () => {
    const { rerender } = render(list({ bulkActions: () => null }));
    fireEvent.click(within(screen.getByRole('table')).getByRole('checkbox', { name: 'Select Beth Soja' }));
    rerender(list({ bulkActions: () => null, items: speakers.filter((item) => item.id !== 'b') }));
    rerender(list({ bulkActions: () => null }));
    expect(within(screen.getByRole('table')).getByRole('checkbox', { name: 'Select Beth Soja' })).not.toBeChecked();
    expectNoSelection();
  });

  it('forgets a selected row that an update moves out of the filter, so it comes back unselected', () => {
    const { rerender } = render(list({ bulkActions: () => null }));
    fireEvent.click(screen.getByRole('button', { name: 'Hidden 1' }));
    fireEvent.click(within(screen.getByRole('table')).getByRole('checkbox', { name: 'Select Beth Soja' }));
    rerender(list({ bulkActions: () => null, items: speakers.map((item) => ({ ...item, hidden: false })) }));
    rerender(list({ bulkActions: () => null }));
    expect(within(screen.getByRole('table')).getByRole('checkbox', { name: 'Select Beth Soja' })).not.toBeChecked();
    expectNoSelection();
  });

  it('keeps rows with no value last in either order', () => {
    const orgSort = { id: 'org', header: 'Organization', cell: (item) => item.org ?? '', sort: (a, b) => a.org.localeCompare(b.org), blank: (item) => !item.org };
    const items = [{ ...speakers[0], org: null }, ...speakers.slice(1)];
    render(list({ items, columns: [{ id: 'name', header: 'Name', cell: (item) => item.name }, orgSort] }));
    const table = screen.getByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: 'Organization' }));
    expect(rowNames()).toEqual(['Chris Rudisill', 'Beth Soja', 'Alicia Bell']);
    fireEvent.click(within(table).getByRole('button', { name: /Organization/ }));
    expect(rowNames()).toEqual(['Beth Soja', 'Chris Rudisill', 'Alicia Bell']);
  });

  it('tints a row with a draft or unpublished changes and not a clean one', () => {
    const draftRowsCss = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'draftRows.css'), 'utf8');
    const tinted = draftRowsCss.match(/([^{}]+)\{\s*opacity: 1;/)[1].split(',\n')[0].trim().replace(/ td::before$/, '');
    const states = { a: 'draft', b: 'dirty', c: 'live' };
    render(list({ columns: [{ id: 'name', header: 'Name', cell: (item) => <span data-record-state={states[item.id]}>{item.name}</span> }] }));
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.matches(tinted))).toEqual([true, true, false]);
  });

  it('gives phone cards the selection and sort the hidden table head carries', () => {
    render(list({ bulkActions: () => null }));
    const cards = screen.getByRole('list');
    fireEvent.click(within(cards).getByRole('checkbox', { name: 'Select Beth Soja' }));
    expect(screen.getByRole('region', { name: 'Selected records' })).toHaveTextContent('1 selected');
    expect(screen.getAllByRole('checkbox', { name: 'Select all 3 shown' })[1]).toHaveProperty('indeterminate', true);
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value: 'name descending' } });
    expect(within(cards).getAllByRole('listitem').map((card) => card.textContent)).toEqual(['Chris Rudisill', 'Beth Soja', 'Alicia Bell']);
    expect(screen.getByRole('columnheader', { name: 'Name Z to A' })).toHaveAttribute('aria-sort', 'descending');
  });

  it('leaves a row that cannot be selected without a tick box, and select all takes only the others', () => {
    const send = vi.fn();
    const { container } = render(list({
      canSelect: (item) => item.id !== 'b',
      bulkActions: (selected) => <button type="button" onClick={() => send(selected.map((item) => item.id))}>Send reminder</button>,
    }));
    const table = screen.getByRole('table');
    expect(within(table).queryByRole('checkbox', { name: 'Select Beth Soja' })).not.toBeInTheDocument();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows[1].querySelector('.admin-record-list__check .admin-record-list__tick')).toHaveAttribute('aria-hidden', 'true');
    expect(rows[1]).not.toHaveAttribute('aria-selected');
    expect(container.querySelectorAll('.admin-record-list__cards li')[1].firstElementChild).toHaveClass('admin-record-list__tick');
    const all = within(table).getByRole('checkbox', { name: 'Select all 2 shown' });
    fireEvent.click(all);
    expect(all).toBeChecked();
    expect(all).toHaveProperty('indeterminate', false);
    fireEvent.click(screen.getByRole('button', { name: 'Send reminder' }));
    expect(send).toHaveBeenCalledWith(['a', 'c']);
  });

  it('disables select all when no shown row can be selected', () => {
    render(list({ canSelect: () => false, bulkActions: () => <button type="button">Send reminder</button> }));
    expect(within(screen.getByRole('table')).getByRole('checkbox', { name: 'Select all 0 shown' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send reminder' })).toBeEnabled();
  });

  it('marks the column a caller sorted by, and an own sort takes over', () => {
    render(list({ sortedBy: { column: 'org', direction: 'descending' } }));
    expect(screen.getByRole('columnheader', { name: 'Organization' })).toHaveAttribute('aria-sort', 'descending');
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Name' }));
    expect(screen.getByRole('columnheader', { name: 'Organization' })).not.toHaveAttribute('aria-sort');
    expect(screen.getByRole('columnheader', { name: 'Name A to Z' })).toHaveAttribute('aria-sort', 'ascending');
  });

  it('reverses a column the caller sorted by on its first press', () => {
    const byName = [...speakers].sort((a, b) => a.name.localeCompare(b.name));
    render(list({ items: byName, sortedBy: { column: 'name', direction: 'ascending' } }));
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Name A to Z' }));
    expect(screen.getByRole('columnheader', { name: 'Name Z to A' })).toHaveAttribute('aria-sort', 'descending');
    expect(rowNames()).toEqual(['Chris Rudisill', 'Beth Soja', 'Alicia Bell']);
  });

  it('tells the caller the rows on screen in screen order when they or the view change', () => {
    const heard = vi.fn();
    const { rerender } = render(list({ onShownChange: heard }));
    const ids = () => heard.mock.calls.at(-1)[0].map((item) => item.id);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0][1]).toEqual({ filter: 'all', searched: false });
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Name' }));
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'Name A to Z' }));
    expect(ids()).toEqual(['c', 'b', 'a']);
    fireEvent.click(screen.getByRole('button', { name: 'Hidden 1' }));
    expect(heard.mock.calls.at(-1)).toEqual([[speakers[1]], { filter: 'hidden', searched: false }]);
    fireEvent.click(screen.getByRole('button', { name: 'All 3' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search speakers' }), { target: { value: 'b' } });
    expect(heard.mock.calls.at(-1)[1]).toEqual({ filter: 'all', searched: true });
    const count = heard.mock.calls.length;
    rerender(list({ onShownChange: heard }));
    rerender(list({ onShownChange: heard, items: speakers.map((item) => ({ ...item })) }));
    expect(heard).toHaveBeenCalledTimes(count);
  });

  it('tells the caller when a shown record changes under the same key', () => {
    const heard = vi.fn();
    const { rerender } = render(list({ onShownChange: heard }));
    const renamed = speakers.map((item) => (item.id === 'a' ? { ...item, name: 'Alicia Bell-Ross' } : item));
    rerender(list({ onShownChange: heard, items: renamed }));
    expect(heard).toHaveBeenCalledTimes(2);
    expect(heard.mock.calls[1][0][0].name).toBe('Alicia Bell-Ross');
  });

  it('shows the empty state when there are no records', () => {
    render(list({ items: [] }));
    expect(screen.getByText('No speakers yet.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
