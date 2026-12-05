import './recordList.css';

/**
 * Filter tabs with counts. "All" comes first; each filter counts the items
 * its `match` accepts, so the numbers always agree with the list.
 */
export default function ListFilters({ label, filters, value, onChange, items }) {
  const tabs = [{ id: 'all', label: 'All', match: () => true }, ...filters];
  return (
    <div role="group" aria-label={label} className="admin-chipset">
      {tabs.map((tab) => (
        <button key={tab.id} type="button" aria-pressed={value === tab.id} onClick={() => onChange(tab.id)}>
          {tab.label}
          <span className="admin-chipset__count">{items.filter(tab.match).length}</span>
        </button>
      ))}
    </div>
  );
}
