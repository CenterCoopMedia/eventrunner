import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import ContentContext from '../contexts/ContentContext.jsx';
import EventConfigContext from '../contexts/EventConfigContext.jsx';
import { ViewportProvider } from '../lib/viewport.js';
import PublicWebMcpRegistration, { publicToolsEnabled } from './PublicWebMcpRegistration.jsx';

describe('public WebMCP feature gate', () => {
  it('enables the demo or the explicit client feature', () => {
    expect(publicToolsEnabled({
      demoMode: true,
      features: {},
      readSource: 'published',
    })).toBe(true);
    expect(publicToolsEnabled({
      demoMode: false,
      features: { webmcpPublic: true },
      readSource: 'published',
    })).toBe(true);
  });

  it('defaults off for client deployments and never registers over draft preview', () => {
    expect(publicToolsEnabled({
      demoMode: false,
      features: {},
      readSource: 'published',
    })).toBe(false);
    expect(publicToolsEnabled({
      demoMode: true,
      features: { webmcpPublic: true },
      readSource: 'draft',
    })).toBe(false);
  });
});


describe('public WebMCP registration target', () => {
  afterEach(() => { delete document.modelContext; });

  function renderTools(view) {
    const tree = (
      <MemoryRouter>
        <EventConfigContext.Provider value={{ eventConfig: {}, features: { webmcpPublic: true }, theme: {}, source: 'published' }}>
          <ContentContext.Provider value={{ pages: [], scheduleData: null, readSource: 'published', source: 'published' }}>
            <PublicWebMcpRegistration />
          </ContentContext.Provider>
        </EventConfigContext.Provider>
      </MemoryRouter>
    );
    return render(view ? <ViewportProvider view={view}>{tree}</ViewportProvider> : tree);
  }

  it('registers in the window the page is drawn in', async () => {
    document.modelContext = { registerTool: vi.fn() };
    renderTools();
    await waitFor(() => expect(document.modelContext.registerTool).toHaveBeenCalled());
  });

  it('registers nothing in the admin document from a preview frame', async () => {
    document.modelContext = { registerTool: vi.fn() };
    renderTools({ document: {}, navigator: {} });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    expect(document.modelContext.registerTool).not.toHaveBeenCalled();
  });
});
