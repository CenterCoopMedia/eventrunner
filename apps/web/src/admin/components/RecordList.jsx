import { useEffect, useRef, useState } from 'react';
import AdminIcon from './AdminIcon.jsx';
import ListFilters from './ListFilters.jsx';
import { inputClass, secondaryButtonClass } from './formControls.jsx';
import './recordList.css';

const INTERACTIVE = 'a, button, input, label, select, textarea';

/** Two row lists match when each row is the same object or has the same own values. */
function sameRows(before, after) {
  if (before.length !== after.length) return false;
  return before.every((row, i) => {
    const next = after[i];
    if (row === next) return true;
    const keys = Object.keys(row);
    return keys.length === Object.keys(next).length && keys.every((key) => Object.is(row[key], next[key]));
  });
}

/**
 * The admin's one record list: search, filter tabs with counts, a result
 * sentence, then the table. Rows open on click; the first column's content
 * is the keyboard way in. Row actions show on every row, on one line in a
 * column sized to them. A bulk-action row above the rows wakes when rows are selected;
 * `bulkActions` also renders with nothing selected, and its actions stay enabled
 * and say why. On phones the rows
 * become cards drawn by `card(item)`, and a bar above them carries what the
 * hidden table head did: select all and the sort order. `canSelect(item)`
 * false leaves a row without a tick box, keeping its cell's width, and select
 * all takes only the rows that can be selected. `sortedBy` marks the column a
 * caller sorted the items by itself, with no control, and `onShownChange`
 * hears the rows on screen in screen order whenever they or the view change.
 * `name` is the list's accessible name: the table's caption and the phone
 * cards' label, which screen readers announce.
 *
 * @param {{
 *   name: string,
 *   noun: { one: string, other: string },
 *   items: object[],
 *   getKey: (item: object) => string,
 *   itemName: (item: object) => string,
 *   columns: Array<{ id: string, header: string, cell: (item: object) => import('react').ReactNode,
 *                    sort?: (a: object, b: object) => number, sortWords?: [string, string],
 *                    blank?: (item: object) => boolean,
                    className?: string }>,
 *   search?: { placeholder: string, text: (item: object) => string },
 *   filters?: Array<{ id: string, label: string, match: (item: object) => boolean }>,
 *   initialFilter?: string,
 *   describe?: (counts: { shown: number, total: number, filter: string }) => string,
 *   onOpen?: (item: object) => void,
 *   openKey?: string | null,
 *   rowActions?: (item: object) => import('react').ReactNode,
 *   bulkActions?: (selected: object[], clear: () => void) => import('react').ReactNode,
 *   canSelect?: (item: object) => boolean,
 *   sortedBy?: { column: string, direction: 'ascending' | 'descending' },
 *   onShownChange?: (shown: object[], view: { filter: string, searched: boolean }) => void,
 *   card: (item: object) => import('react').ReactNode,
 *   empty: import('react').ReactNode,
 * }} props
 */
export default function RecordList({
  name, noun, items, getKey, itemName, columns, search, filters, initialFilter = 'all', describe, onOpen, openKey = null,
  rowActions, bulkActions, canSelect = () => true, sortedBy, onShownChange, card, empty, quiet = false,
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState(initialFilter);
  const [sort, setSort] = useState(null);
  const [selected, setSelected] = useState(() => new Set());
  const allBoxes = useRef([]);

  const needle = query.trim().toLowerCase();
  const filterMatch = filters?.find((item) => item.id === filter)?.match ?? (() => true);
  const shown = items.filter((item) => filterMatch(item) && (!needle || search.text(item).toLowerCase().includes(needle)));
  const sortColumn = columns.find((column) => column.id === sort?.column);
  // A descending sort reverses the comparator, so rows with no value would
  // jump to the top; `blank` keeps them last in either order, and `sort`
  // only ever compares two rows that have a value.
  if (sortColumn) shown.sort((a, b) => {
    const blankA = Boolean(sortColumn.blank?.(a));
    const blankB = Boolean(sortColumn.blank?.(b));
    if (blankA || blankB) return Number(blankA) - Number(blankB);
    return (sort.direction === 'ascending' ? 1 : -1) * sortColumn.sort(a, b);
  });
  const ariaSort = sortColumn ? sort : sortedBy;

  // The caller hears the shown rows when a row, their order, the filter or
  // the empty-search state changes, not on every render. A row counts as
  // unchanged when it is the same object or holds the same values, so a
  // caller that rebuilds its items on each render is not told again.
  const reported = useRef(null);
  const searched = needle !== '';
  useEffect(() => {
    const last = reported.current;
    if (last && last.filter === filter && last.searched === searched && sameRows(last.shown, shown)) return;
    reported.current = { shown, filter, searched };
    onShownChange?.(shown, { filter, searched });
  });

  // A key whose row leaves the shown rows leaves the selection too, whether
  // the record left `items` or an update moved it out of the filter, so a row
  // that comes back later starts unselected and no bulk action reaches it
  // unasked.
  const shownKeys = JSON.stringify(shown.map(getKey));
  useEffect(() => {
    const present = new Set(JSON.parse(shownKeys));
    setSelected((current) => {
      const kept = [...current].filter((key) => present.has(key));
      return kept.length === current.size ? current : new Set(kept);
    });
  }, [shownKeys]);

  // Only rows on screen count as chosen, so a row an update hides drops out
  // of every bulk action even while its key stays in `selected`.
  const selectable = shown.filter((item) => canSelect(item));
  const chosen = selectable.filter((item) => selected.has(getKey(item)));
  const shownChosen = chosen.length;
  useEffect(() => {
    for (const box of allBoxes.current) if (box) box.indeterminate = shownChosen > 0 && shownChosen < selectable.length;
  });

  if (items.length === 0) return empty;

  const clear = () => setSelected(new Set());
  // A new search or filter clears the selection, so a bulk action never
  // reaches a row that is not on screen.
  const changeQuery = (value) => { setQuery(value); clear(); };
  const changeFilter = (value) => { setFilter(value); clear(); };
  const orderWords = (column) => column.sortWords ?? ['A to Z', 'Z to A'];
  const toggle = (key) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const toggleShown = () => setSelected((current) => {
    const next = new Set(current);
    const all = shownChosen === selectable.length;
    for (const item of selectable) if (all) next.delete(getKey(item)); else next.add(getKey(item));
    return next;
  });
  // A press reverses the order on screen, which is the caller's until the list sorts.
  const sortBy = (id) => setSort((current) => {
    const from = current ?? sortedBy;
    return { column: id, direction: from?.column === id && from.direction === 'ascending' ? 'descending' : 'ascending' };
  });
  const openRow = (event, item) => {
    if (!onOpen || event.target.closest(INTERACTIVE)) return;
    onOpen(item);
  };
  const sentence = describe
    ? describe({ shown: shown.length, total: items.length, filter })
    : shown.length === items.length
      ? `${items.length} ${items.length === 1 ? noun.one : noun.other}`
      : `${shown.length} of ${items.length} ${noun.other}`;
  const sortable = columns.filter((column) => column.sort);
  const selectAll = (index) => (
    <input ref={(box) => { allBoxes.current[index] = box; }} type="checkbox" aria-label={`Select all ${selectable.length} shown`}
      checked={shownChosen > 0 && shownChosen === selectable.length} disabled={selectable.length === 0} onChange={toggleShown} />
  );
  const tick = (item) => (!canSelect(item) ? <span className="admin-record-list__tick" aria-hidden="true" /> : (
    <label className="admin-record-list__tick">
      <input type="checkbox" checked={selected.has(getKey(item))} onChange={() => toggle(getKey(item))}
        aria-label={`Select ${itemName(item)}`} />
    </label>
  ));
  const first = columns[0];
  const opener = (item) => (onOpen
    ? <button type="button" className="admin-record-list__open" onClick={() => onOpen(item)}>{first.cell(item)}</button>
    : first.cell(item));

  return (
    <div className="admin-record-list flex min-w-0 flex-col gap-sm">
      {search || filters ? (
        <div className="flex flex-wrap items-center gap-xs">
          {search ? (
            <div className="admin-record-list__search">
              <AdminIcon name="search" className="admin-record-list__search-icon" />
              <input type="search" className={inputClass} value={query} placeholder={search.placeholder}
                aria-label={`Search ${noun.other}`} onChange={(event) => changeQuery(event.target.value)} />
            </div>
          ) : null}
          {filters ? <ListFilters label={`Show ${noun.other}`} filters={filters} value={filter} onChange={changeFilter} items={items} /> : null}
        </div>
      ) : null}
      {/* `quiet`: another line on the page is speaking for this change, such
          as a publish run's progress (#1866). */}
      <p role="status" aria-live={quiet ? 'off' : undefined} className="text-admin-sm text-admin-ink-secondary">{sentence}</p>
      {shown.length === 0 ? (
        <div className="flex flex-wrap items-center gap-sm rounded-admin-panel border-admin-hairline border-admin-rule-hairline px-md py-lg">
          <p className="text-admin-base text-admin-ink">No {noun.other} match.</p>
          <button type="button" className={secondaryButtonClass} onClick={() => { changeQuery(''); changeFilter('all'); }}>Clear search and filters</button>
        </div>
      ) : (
        <>
          {/* The bar sits above the rows and holds its line from the first
              frame, so a first tick never moves the list. Its actions stay
              enabled with nothing selected and say why (interface guidelines,
              bulk actions). */}
          {bulkActions ? (
            <div className="admin-record-list__bulk" role="region" aria-label="Selected records" data-active={chosen.length ? '' : undefined}>
              <div className="admin-record-list__bulk-row">
                <p role="status" className="font-bold tabular-nums">
                  {chosen.length ? `${chosen.length} selected` : `No ${noun.other} selected`}
                </p>
                <span className="admin-record-list__bulk-actions">
                  {bulkActions(chosen, clear)}
                  <button type="button" onClick={clear}>Clear selection</button>
                </span>
              </div>
            </div>
          ) : null}
          <table className="admin-record-list__table">
            <caption className="sr-only">{name}</caption>
            <thead>
              <tr>
                {bulkActions ? (
                  <th scope="col" className="admin-record-list__check">
                    <label className="admin-record-list__tick">{selectAll(0)}</label>
                  </th>
                ) : null}
                {columns.map((column) => (
                  <th key={column.id} scope="col" className={column.className}
                    aria-sort={ariaSort?.column === column.id ? ariaSort.direction : undefined}>
                    {column.sort ? (
                      <button type="button" onClick={() => sortBy(column.id)}>
                        {column.header}
                        {ariaSort?.column === column.id
                          ? <span className="font-normal">{orderWords(column)[ariaSort.direction === 'ascending' ? 0 : 1]}</span>
                          : <AdminIcon name="sort" className="h-[14px] w-[14px]" />}
                      </button>
                    ) : column.header}
                  </th>
                ))}
                {rowActions ? <th scope="col" className="admin-record-list__actions"><span className="sr-only">Actions</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {shown.map((item) => {
                const key = getKey(item);
                return (
                  <tr key={key} aria-selected={bulkActions && canSelect(item) ? selected.has(key) : undefined}
                    data-open={openKey === key || undefined} onClick={(event) => openRow(event, item)}>
                    {bulkActions ? (
                      <td className="admin-record-list__check">{tick(item)}</td>
                    ) : null}
                    <td>{opener(item)}</td>
                    {columns.slice(1).map((column) => <td key={column.id}>{column.cell(item)}</td>)}
                    {rowActions ? <td className="admin-record-list__actions"><span>{rowActions(item)}</span></td> : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
          {bulkActions || sortable.length ? (
            <div className="admin-record-list__phone-bar">
              {bulkActions ? <label className="flex min-h-admin-control items-center gap-xs">{selectAll(1)}<span aria-hidden="true">Select all</span></label> : null}
              {sortable.length ? (
                <label className="flex items-center gap-xs">
                  Sort
                  <select className={inputClass} value={sort ? `${sort.column} ${sort.direction}` : ''}
                    onChange={(event) => {
                      const [column, direction] = event.target.value.split(' ');
                      setSort(column ? { column, direction } : null);
                    }}>
                    <option value="">As listed</option>
                    {sortable.flatMap((column) => [
                      <option key={`${column.id}-a`} value={`${column.id} ascending`}>{column.header}, {orderWords(column)[0]}</option>,
                      <option key={`${column.id}-d`} value={`${column.id} descending`}>{column.header}, {orderWords(column)[1]}</option>,
                    ])}
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}
          <ul className="admin-record-list__cards" role="list" aria-label={name}>
            {shown.map((item) => (
              <li key={getKey(item)} data-open={openKey === getKey(item) || undefined}
                data-selected={(bulkActions && canSelect(item) && selected.has(getKey(item))) || undefined}>
                {bulkActions ? tick(item) : null}
                {onOpen
                  ? <button type="button" className="admin-record-list__open" onClick={() => onOpen(item)}>{card(item)}</button>
                  : <div>{card(item)}</div>}
                {rowActions ? <span>{rowActions(item)}</span> : null}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
