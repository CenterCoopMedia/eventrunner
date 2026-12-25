// EventConfigProvider runtime behavior (ADR 0001, decisions 2 and 10):
// snapshot-first rendering, config doc overlays via fake onSnapshot
// callbacks, the runtime theme style element, and feature-driven nav.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

// Capture each config doc subscription so tests can fire fake snapshots.
const { subscriptions } = vi.hoisted(() => ({ subscriptions: new Map() }));

vi.mock('../lib/configSource.js', () => ({
  subscribeConfigDoc: vi.fn((docId, onNext) => {
    subscriptions.set(docId, onNext);
    return () => subscriptions.delete(docId);
  }),
}));

import {
  EventConfigProvider,
  useEventConfig,
} from './EventConfigContext.jsx';
import Layout from '../components/Layout.jsx';
import AuthContext from './AuthContext.jsx';
import ContentContext from './ContentContext.jsx';
import ProfileContext from './ProfileContext.jsx';
import {
  eventConfig as snapshotEventConfig,
  theme as snapshotTheme,
} from '@generated/eventConfig.js';
import { resolveShape } from 'shared/theme';

// Compose hex test data at runtime — no hex color literals in source (§7.6).
const hex = (digits) => `#${digits}`;

function Probe() {
  const { eventConfig, source, features, theme } = useEventConfig();
  return (
    <>
      <span data-testid="name">{eventConfig.name}</span>
      <span data-testid="source">{source}</span>
      <span data-testid="historical-demo">{String(eventConfig.historicalDemo === true)}</span>
      <span data-testid="schedule-feature">{String(features.schedule)}</span>
      <span data-testid="phone-header">{theme.phoneHeader ?? 'not stored'}</span>
    </>
  );
}

function runtimeStyle() {
  return document.getElementById('event-theme-runtime');
}

beforeEach(() => {
  subscriptions.clear();
  runtimeStyle()?.remove();
});

describe('EventConfigProvider', () => {
  it('reads the deployed historical flag and clears snapshot gating for an older client config', () => {
    render(<EventConfigProvider><Probe /></EventConfigProvider>);
    expect(screen.getByTestId('historical-demo')).toHaveTextContent('true');
    act(() => subscriptions.get('event')({ name: 'Historical fixture', historicalDemo: true }));
    expect(screen.getByTestId('historical-demo')).toHaveTextContent('true');
    act(() => subscriptions.get('event')({ name: 'Ordinary client' }));
    expect(screen.getByTestId('historical-demo')).toHaveTextContent('false');
  });
  it('writes the style, mode and texture on the root before the first paint', () => {
    // A child's passive effect runs before its parent's, so it sees only what
    // the provider wrote before the paint.
    const seen = {};
    function FirstPaint() {
      useEffect(() => {
        Object.assign(seen, document.documentElement.dataset);
      }, []);
      return null;
    }
    const { dataset } = document.documentElement;
    for (const name of ['theme', 'mode', 'texture']) delete dataset[name];
    render(<EventConfigProvider><FirstPaint /></EventConfigProvider>);
    expect(seen.theme).toBe(snapshotTheme.preset);
    expect(seen.mode).toBe('light');
    expect(seen.texture).toBe(resolveShape(snapshotTheme).texture);
  });
  it('serves the snapshot first and subscribes to the four config docs', () => {
    render(
      <EventConfigProvider>
        <Probe />
      </EventConfigProvider>,
    );
    expect(screen.getByTestId('name')).toHaveTextContent(snapshotEventConfig.name);
    expect(screen.getByTestId('source')).toHaveTextContent('snapshot');
    expect([...subscriptions.keys()].sort()).toEqual([
      'badges',
      'event',
      'features',
      'theme',
    ]);
    // The provider owns the runtime style element from mount; it is empty
    // until config/theme arrives, so build-time theme.css stays in charge.
    expect(runtimeStyle()).not.toBeNull();
    expect(runtimeStyle().textContent).toBe('');
  });

  it('updates the runtime style element when config/theme changes', async () => {
    render(
      <EventConfigProvider>
        <Probe />
      </EventConfigProvider>,
    );

    act(() => {
      subscriptions.get('theme')({
        colors: { primary: hex('336699') },
        radius: 'round',
      });
    });
    await waitFor(() => expect(runtimeStyle().textContent).toContain(
      '--brand-primary-rgb: 51 102 153;',
    ));
    expect(runtimeStyle().textContent).toContain('--radius-base: 16px;');
    expect(screen.getByTestId('source')).toHaveTextContent('live');

    // A second theme write replaces the previous override wholesale.
    act(() => {
      subscriptions.get('theme')({ colors: { primary: hex('112233') } });
    });
    await waitFor(() => expect(runtimeStyle().textContent).toContain(
      '--brand-primary-rgb: 17 34 51;',
    ));
    expect(runtimeStyle().textContent).not.toContain('51 102 153');
    expect(runtimeStyle().textContent).not.toContain('--radius-base');
  });

  it('applies and clears the public hyphenation opt-out as the theme changes', async () => {
    render(<EventConfigProvider><Probe /></EventConfigProvider>);
    const root = document.documentElement;
    expect(root).not.toHaveAttribute('data-no-hyphenation');

    act(() => subscriptions.get('theme')({ colors: {}, hyphenateWords: false }));
    await waitFor(() => expect(root).toHaveAttribute('data-no-hyphenation'));

    act(() => subscriptions.get('theme')({ colors: {}, hyphenateWords: true }));
    await waitFor(() => expect(root).not.toHaveAttribute('data-no-hyphenation'));
  });

  it('overlays config/event and config/features on the snapshot', () => {
    render(
      <EventConfigProvider>
        <Probe />
      </EventConfigProvider>,
    );

    act(() => {
      subscriptions.get('event')({ name: '[Demo] Renamed Gathering' });
      subscriptions.get('features')({ schedule: false });
    });
    expect(screen.getByTestId('name')).toHaveTextContent(
      '[Demo] Renamed Gathering',
    );
    expect(document.title).toBe('[Demo] Renamed Gathering');
    expect(screen.getByTestId('schedule-feature')).toHaveTextContent('false');
  });

  it('drops the build’s phone header when the live theme stores none, so an undone choice reaches an open page (issue 2055)', () => {
    render(<EventConfigProvider><Probe /></EventConfigProvider>);
    expect(screen.getByTestId('phone-header')).toHaveTextContent(snapshotTheme.phoneHeader);
    act(() => subscriptions.get('theme')({ colors: {}, phoneHeader: 'two-rows' }));
    expect(screen.getByTestId('phone-header')).toHaveTextContent('two-rows');
    act(() => subscriptions.get('theme')({ colors: {} }));
    expect(screen.getByTestId('phone-header')).toHaveTextContent('not stored');
  });

  it('treats a live config/features doc as authoritative: an omitted flag is false, not the snapshot value', () => {
    render(
      <EventConfigProvider>
        <Probe />
      </EventConfigProvider>,
    );

    // An empty live doc omits every flag; the backend contract says an
    // omitted flag means disabled, so every snapshot-enabled feature (which
    // is all true in the demo snapshot) must flip off rather than inherit.
    act(() => {
      subscriptions.get('features')({});
    });
    expect(screen.getByTestId('schedule-feature')).toHaveTextContent('false');
  });

  it('keeps the snapshot features until a live config/features doc actually arrives', () => {
    render(
      <EventConfigProvider>
        <Probe />
      </EventConfigProvider>,
    );
    // No config/features write yet — the snapshot (schedule: true) stands.
    expect(screen.getByTestId('schedule-feature')).toHaveTextContent('true');
  });

  it('mirrors config/theme.texture onto documentElement.dataset.texture', async () => {
    render(
      <EventConfigProvider>
        <Probe />
      </EventConfigProvider>,
    );
    // Whatever the committed snapshot RESOLVES to, before any live write.
    // Resolved, not raw: a snapshot that names a style and no texture of its
    // own takes the style's, and that is what the page paints.
    const snapshotTexture = resolveShape(snapshotTheme).texture;
    expect(document.documentElement.dataset.texture).toBe(snapshotTexture);

    // Then the other one, so the mirror is proved to follow the doc rather
    // than to repeat the snapshot.
    const other = snapshotTexture === 'paper' ? 'flat' : 'paper';
    act(() => {
      subscriptions.get('theme')({ texture: other });
    });
    await waitFor(() => expect(document.documentElement.dataset.texture).toBe(other));
  });

  it('points the tab icon at the live config/theme favicon, never the build snapshot\'s', async () => {
    const link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    link.href = '/branding/favicon.svg';
    document.head.append(link);
    try {
      render(
        <EventConfigProvider>
          <Probe />
        </EventConfigProvider>,
      );
      expect(link.getAttribute('href')).toBe('/branding/favicon.svg');
      act(() => {
        subscriptions.get('theme')({ logos: { favicon: 'branding/a1b2c3/summit-icon.png' } });
      });
      await waitFor(() => expect(link.getAttribute('href')).toContain('summit-icon.png'));
      expect(link.hasAttribute('type')).toBe(false);
      act(() => {
        subscriptions.get('theme')({ logos: {} });
      });
      await waitFor(() => expect(link.getAttribute('href')).toBe('/branding/favicon.svg'));
    } finally {
      link.remove();
    }
  });

  it('writes the preset\'s texture when the document names no texture of its own', async () => {
    // A preset states its own texture (brief §4); config/theme.texture only
    // overrides it. Every preset is flat by default now (owner review,
    // 2026-08-27), so a document that names one and omits the field must
    // render flat — reading the raw field here left the attribute stale.
    render(
      <EventConfigProvider>
        <Probe />
      </EventConfigProvider>,
    );
    act(() => {
      subscriptions.get('theme')({ preset: 'field-guide' });
    });
    await waitFor(() => expect(document.documentElement.dataset.texture).toBe('flat'));

    // And the override still wins over the preset it overrides.
    act(() => {
      subscriptions.get('theme')({ preset: 'field-guide', texture: 'paper' });
    });
    await waitFor(() => expect(document.documentElement.dataset.texture).toBe('paper'));
  });
});

describe('Layout nav', () => {
  // The navigation is the page list (lib/siteNavigation.js). These tests are
  // about the config subscriptions under it, so the pages are fixed here and
  // only the feature flags move.
  const NAV_PAGES = [
    { id: 'home', label: 'Home', path: '/', order: 0, visible: true, systemPage: true },
    { id: 'schedule', label: 'Schedule', path: '/schedule', order: 1, visible: true, systemPage: true },
    { id: 'speakers', label: 'Speakers', path: '/speakers', order: 2, visible: true, systemPage: true },
    { id: 'sponsors', label: 'Sponsors', path: '/sponsors', order: 3, visible: true, systemPage: true },
  ];

  function renderShell() {
    return render(
      <MemoryRouter
      >
        <EventConfigProvider>
          {/* The shell reads the current URL's page document for the two
              layout variants it owns (brief §6.1). These tests are about
              the config subscriptions, so the page lookup answers nothing
              and the shell keeps its own rule. */}
          <ContentContext.Provider value={{ pages: NAV_PAGES, getPage: () => null, getSectionBlocks: () => [] }}>
            {/* The shell's account control reads the auth state (M7 issue
                2); nobody is signed in in these tests. */}
            <AuthContext.Provider value={{ user: null, loading: false }}>
              <ProfileContext.Provider value={{ profile: null, status: 'signed-out' }}>
                <Layout />
              </ProfileContext.Provider>
            </AuthContext.Provider>
          </ContentContext.Provider>
        </EventConfigProvider>
      </MemoryRouter>,
    );
  }

  it('hides nav items whose feature is disabled at runtime', async () => {
    // Every page link is rendered TWICE — once in the navigation and once in
    // the footer list, which reuses the same builder and therefore the same
    // gate (M7 issue 3) — so these count links rather than expecting one.
    const links = (name) => screen.queryAllByRole('link', { name });

    renderShell();
    await screen.findByRole('navigation', { name: 'Site pages' });
    // Snapshot features enable all three sections.
    expect(links('Speakers')).toHaveLength(2);

    // A live config/features doc is authoritative: any flag it omits (here,
    // schedule) defaults to false along with the flags it explicitly clears.
    act(() => {
      subscriptions.get('features')({ speakers: false, sponsors: false });
    });
    // Gone from both places at once: one gate, read once.
    expect(links('Speakers')).toHaveLength(0);
    expect(links('Sponsors')).toHaveLength(0);
    expect(links('Schedule')).toHaveLength(0);
    // The home page carries no feature flag, so it survives every clearing.
    expect(links('Home')).toHaveLength(2);
  });

  it('applies the page-surface class on the shell', () => {
    const { container } = renderShell();
    expect(container.querySelector('.page-surface')).not.toBeNull();
  });

  it('stays up under a malformed runtime config/event (fail-soft, §2.4)', () => {
    renderShell();
    // A shallow overlay replaces `legal` wholesale — simulate a bad admin
    // write (null legal) that must not white-screen the shell every route
    // wraps.
    expect(() =>
      act(() => {
        subscriptions.get('event')({ legal: null });
      }),
    ).not.toThrow();
    // No operator/support line renders when legal data is unusable, rather
    // than "Operated by undefined" or a broken mailto: link.
    expect(screen.queryByText(/Operated by/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull();

    // A partial legal object renders only the fields it actually has.
    act(() => {
      subscriptions.get('event')({ legal: { operatorName: '[Fixture] Org' } });
    });
    expect(screen.getByText(/Operated by \[Fixture\] Org/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Contact support' })).toBeNull();
  });

  it('stays up under a malformed runtime config/theme.logos.mark', () => {
    const { container } = renderShell();
    expect(() =>
      act(() => {
        subscriptions.get('theme')({ logos: { mark: { not: 'a string' } } });
      }),
    ).not.toThrow();
    // Falls back to rendering no mark image rather than crashing.
    expect(container.querySelector('img')).toBeNull();
  });
});
