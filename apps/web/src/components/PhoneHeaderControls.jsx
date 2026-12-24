// What stands beside the identity in the header (#2055). In the classic header,
// and from 640px, that is the Menu control alone. The phone layouts place the
// ticket button and the languages here too, in one order for the eye and for
// the keyboard: One row with tickets has the button before Menu, Two rows has
// both under it. The open menu follows them all.
import { RegistrationLink, useHeaderRegistrationAction } from './RegistrationAction.jsx';

/**
 * @param {{
 *   layout: 'classic'|'row'|'row-tickets'|'two-rows',
 *   menu: (iconOnly: boolean) => import('react').ReactNode,
 *   languages: import('react').ReactNode, // null on a site with one language
 * }} props
 */
export default function PhoneHeaderControls({ layout, menu, languages }) {
  const action = useHeaderRegistrationAction();
  const ticketsInRow = layout === 'row-tickets' && Boolean(action);
  const twoRows = layout === 'two-rows';
  // With no ticket button the languages move up beside Menu, and the page
  // spends no second row on them.
  const languagesInRow = twoRows && !action && languages;
  if (layout === 'classic') return menu(false);
  // One group, so the controls go to the next line together when the name
  // needs their room. The group wraps too: at 200% text a narrow phone has no
  // room for two controls side by side (#2681). Every slot keeps its place in the list, so Menu is one
  // element (and keeps the keyboard's focus) when a neighbour comes or goes.
  return (
    <>
      <div className="site-header-controls no-print ms-auto flex flex-wrap items-center justify-end gap-xs">
        {languagesInRow ? <div className="site-header-language">{languages}</div> : null}
        {ticketsInRow ? <RegistrationLink action={action} placement="header" short /> : null}
        {menu(ticketsInRow || Boolean(languagesInRow))}
      </div>
      {twoRows && action ? (
        <div className="site-header-second-row no-print flex w-full flex-wrap gap-xs">
          <RegistrationLink action={action} placement="header" />
          {languages ? <div className="site-header-language">{languages}</div> : null}
        </div>
      ) : null}
    </>
  );
}
