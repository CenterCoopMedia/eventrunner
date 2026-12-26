import { Panel, secondaryButtonClass } from './formControls.jsx';
import { StatusBadge } from './adminChrome.jsx';
import { RemoveItemButton } from './listItemControls.jsx';
import AdminTableScroll from './AdminTableScroll.jsx';
import './adminAccessList.css';
import Avatar, { useAvatarStyle } from '../../components/editorial/Avatar.jsx';
import { formatPublishedAt } from '../versionHistory.js';

/** The tier word and its badge tone. The word is always rendered; the tone agrees with it. */
export const TIER_WORDS = Object.freeze({
  operator: { label: 'Operator', tone: 'info' },
  staff: { label: 'Staff', tone: 'neutral' },
  door: { label: 'Door', tone: 'neutral' },
  view: { label: 'View only', tone: 'neutral' },
});

/** The role as a word before "access". */
export const accessWord = (tier) => (tier === 'view' ? 'view-only' : TIER_WORDS[tier].label.toLowerCase());

export function formatEndTime(iso, timeZone) {
  const ms = typeof iso === 'string' ? Date.parse(iso) : Number.NaN;
  return formatPublishedAt(ms, timeZone) ?? 'an unreadable time';
}

/** The roles this page gives an end time. Operator access never ends, and view-only access is given without one. */
export const canEnd = (tier) => tier === 'staff' || tier === 'door';

/** Whether an account row holds access with an end time (readable or not). */
export function isTemporary(account) {
  return typeof account?.expiryState === 'string';
}

/**
 * The words under the tier badge for a grant with an end time. The
 * server decided the state by its own clock.
 */
function EndTimeLine({ account, timeZone }) {
  if (!isTemporary(account)) return null;
  const text = account.expiryState === 'active'
    ? `Access ends ${formatEndTime(account.expiresAt, timeZone)}.`
    : account.expiryState === 'expired'
      ? `Access ended ${formatEndTime(account.expiresAt, timeZone)}. No access now.`
      : 'The end time cannot be read. No access now.';
  return <p className="mt-2xs text-admin-sm text-admin-ink-secondary">{text}</p>;
}

function GalleyHead({ children, align = 'start' }) {
  return (
    <th
      scope="col"
      className={`border-b-admin-strong border-admin-rule-strong bg-admin-ground-soft px-md py-xs text-admin-xs font-semibold text-admin-ink-secondary ${
        align === 'end' ? 'text-end' : 'text-start'
      }`}
    >
      {children}
    </th>
  );
}

/**
 * The account table; its controller owns changes, confirmations and focus.
 * Two columns, the account (address, role, end time) and its actions, so a
 * phone needs no sideways scroll: below 40rem each row stacks into a card
 * with its actions under the account (adminAccessList.css). Every action is
 * a word; the role change names the role it gives.
 */
export default function AdminAccessList({ accounts, callerEmail, busy, onOpen, listRef, timeZone }) {
  // The site's drawn faces (#1830), seeded by the address; none by default.
  const drawsFaces = useAvatarStyle() !== 'none';
  return (
  <Panel flush>
    <AdminTableScroll role="region" aria-label="Admin accounts and their roles" tabIndex={0} className="overflow-auto rounded-admin-panel">
    <table ref={listRef} tabIndex={-1} className="admin-access-table w-full border-collapse text-admin-sm">
      <caption className="sr-only">Admin accounts and their roles</caption>
      <thead>
        <tr>
          <GalleyHead>Account</GalleyHead>
          <GalleyHead align="end">Actions</GalleyHead>
        </tr>
      </thead>
      <tbody>
        {accounts.map((account) => {
          const isSelf = account.email === callerEmail;
          const word = TIER_WORDS[account.tier] ?? { label: 'Team member', tone: 'neutral' };
          const otherTier = account.tier === 'staff' ? 'operator' : 'staff';
          const otherWord = TIER_WORDS[otherTier].label.toLowerCase();
          return (
            <tr
              key={account.email}
              className="border-b-admin-hairline border-admin-rule-hairline last:border-b-0"
            >
              <td className="px-md py-sm align-top">
                <div className="flex flex-wrap items-center gap-x-xs gap-y-3xs">
                  {drawsFaces ? <Avatar name={account.email} size="sm" /> : null}
                  <span className="font-admin-data text-admin-base text-admin-ink wrap-anywhere">
                    {account.email}
                  </span>
                  {isSelf ? (
                    <span className="text-admin-sm text-admin-ink-secondary">(you)</span>
                  ) : null}
                  {account.support ? (
                    <span className="text-admin-sm text-admin-ink-secondary">CCM support</span>
                  ) : null}
                </div>
                <div className="mt-2xs flex flex-wrap items-center gap-xs">
                  <StatusBadge tone={word.tone}>{word.label}</StatusBadge>
                  {isTemporary(account) && account.expiryState !== 'active' ? (
                    <StatusBadge tone="caution">
                      {account.expiryState === 'expired' ? 'Ended' : 'No access'}
                    </StatusBadge>
                  ) : null}
                </div>
                <EndTimeLine account={account} timeZone={timeZone} />
              </td>
              <td className="admin-access-table__actions px-md py-sm text-end align-top">
                <div className="flex flex-wrap items-center justify-end gap-xs">
                  <button
                    type="button"
                    className={`${secondaryButtonClass} whitespace-nowrap`}
                    aria-label={`Change to ${otherWord}: ${account.email}`}
                    disabled={busy}
                    onClick={(event) => onOpen(
                      {
                        email: account.email,
                        tier: otherTier,
                        previousTier: account.tier,
                        previousTemporary: isTemporary(account),
                        previousExpiresAt: account.expiresAt ?? null,
                      },
                      event.currentTarget,
                    )}
                  >
                    Change to {otherWord}
                  </button>
                  {!isTemporary(account) || account.expiryState === 'active' ? (
                    <button
                      type="button"
                      className={`${secondaryButtonClass} whitespace-nowrap`}
                      aria-label={`Send sign-in instructions to ${account.email}`}
                      disabled={busy}
                      onClick={(event) => onOpen({ email: account.email, action: 'resend' }, event.currentTarget)}
                    >
                      Send sign-in instructions
                    </button>
                  ) : null}
                  <RemoveItemButton
                    name={`Remove access for ${account.email}`}
                    unavailable={busy}
                    onClick={(event) => onOpen(
                      { email: account.email, tier: 'none', previousTier: account.tier, previousExpiresAt: account.expiresAt ?? null },
                      event.currentTarget,
                    )}
                  />
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </AdminTableScroll>
  </Panel>
  );
}

