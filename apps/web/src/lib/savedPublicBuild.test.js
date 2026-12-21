import { expect, it, vi } from 'vitest';
import { recordPublicRead, reloadPublicPageFromNetwork } from './savedPublicBuild.js';
import { hasStalePublicReads } from './stalePublicReads.js';
import { isNetworkOnlyPath, needsNetworkDocument } from './offlineRoutes.js';

it('tracks current server confirmation for each dataset and ages interrupted reads', () => {
  const marker = document.createElement('meta');
  marker.name = 'eventrunner-saved-build';
  marker.content = 'revision|2026-11-22T15:00:00Z|2026-11-22T14:00:00Z';
  document.head.append(marker);
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const start = Date.parse('2026-11-22T15:00:00Z');
    vi.setSystemTime(start);
    recordPublicRead('cmsSchedule', 'server');
    expect(hasStalePublicReads(['cmsSchedule', 'cmsUpdates'])).toBe(true);
    recordPublicRead('cmsUpdates', 'server');
    expect(hasStalePublicReads(['cmsSchedule', 'cmsUpdates'], start + 300_000)).toBe(false);
    recordPublicRead('cmsSchedule', 'interrupted');
    expect(hasStalePublicReads(['cmsSchedule'], start + 299_999)).toBe(false);
    expect(hasStalePublicReads(['cmsSchedule'], start + 300_000)).toBe(true);
    recordPublicRead('cmsUpdates', 'cache');
    expect(hasStalePublicReads(['cmsUpdates'])).toBe(true);
    expect(hasStalePublicReads(['cmsSchedule'], start - 1)).toBe(true);
  } finally {
    recordPublicRead('cmsSchedule', 'cache');
    recordPublicRead('cmsUpdates', 'cache');
    vi.useRealTimers();
    marker.remove();
  }
});

it('uses the network for account routes and keeps My schedule in the saved app', () => {
  for (const path of ['/signin', '/tickets', '/profile/organization', '/schedule/user/reader', '/admin/content']) {
    expect(needsNetworkDocument(path, '')).toBe(true);
  }
  expect(needsNetworkDocument('/schedule/session', '?preview=1')).toBe(true);
  expect(needsNetworkDocument('/schedule/session', '?lang=es')).toBe(false);
  expect(isNetworkOnlyPath('/schedule/mine')).toBe(false);
  expect(needsNetworkDocument('/schedule/mine', '')).toBe(false);
});

it('reloads from the network, even when the address already asks for it', () => {
  const navigate = (href) => {
    const location = { href, replace: vi.fn(), reload: vi.fn() };
    vi.stubGlobal('location', location);
    reloadPublicPageFromNetwork();
    return location;
  };
  try {
    const first = navigate('https://event.example/sessionpitch#faq');
    expect(String(first.replace.mock.calls[0][0])).toBe('https://event.example/sessionpitch?eventrunner-live=1#faq');
    expect(first.reload).not.toHaveBeenCalled();
    // Replacing a fragment URL with itself only scrolls, so it reloads.
    const again = navigate('https://event.example/sessionpitch?eventrunner-live=1#faq');
    expect(again.replace).not.toHaveBeenCalled();
    expect(again.reload).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
