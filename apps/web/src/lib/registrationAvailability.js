import { getEventPhase } from 'shared/config/lifecycle';
import { resolveRegistrationAction } from 'shared/registration';
import { safeUrlHref } from 'shared/urlSafety';
import { internalRoutePath } from 'shared/languageUrls';

export function registrationEnded(eventConfig, now) {
  const phase = getEventPhase(eventConfig, now);
  return phase === 'ended' || phase === 'archived';
}

export function closedRegistrationLinkFilter(eventConfig) {
  if (!registrationEnded(eventConfig)) return undefined;
  const externalUrl = resolveRegistrationAction(eventConfig)?.url;
  return (url) => {
    return internalRoutePath(url) === '/tickets' || (externalUrl !== undefined && safeUrlHref(url) === externalUrl);
  };
}
