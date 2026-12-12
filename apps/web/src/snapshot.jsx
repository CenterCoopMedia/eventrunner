import React from 'react';
import { Writable } from 'node:stream';
import { Buffer } from 'node:buffer';
import { renderToPipeableStream } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { Router, createPath } from 'react-router';
import AppRoot from './AppRoot.jsx';
import { theme } from '@generated/eventConfig.js';
import { resolveRootAttributes } from './lib/themeAttributes.js';
import { readDemoDisplay } from './components/DemoBanner.jsx';
import { ViewportProvider, WIDE_VIEWPORT } from './lib/viewport.js';

// Hash links must be identical to HashRouter's links at hydration. A hosted
// build's links are BrowserRouter's: the path under the event's base.
const hashNavigator = { createHref: (to) => `#${typeof to === 'string' ? to : createPath(to)}` };
const pathNavigator = { createHref: (to) => typeof to === 'string' ? to : createPath(to) };

function renderRoute(route, viewport, basename) {
  const view = { matchMedia: (query) => ({ matches:
    query === '(max-width: 639px)' ? viewport === 'compact'
      : query === WIDE_VIEWPORT && viewport === 'wide',
  }) };
  return new Promise((resolve, reject) => {
    const parts = [];
    const sink = new Writable({ write(chunk, encoding, done) { parts.push(chunk); done(); } });
    sink.on('finish', () => resolve(Buffer.concat(parts).toString('utf8')));
    sink.on('error', reject);
    const stream = renderToPipeableStream(
      <React.StrictMode>
        <Router location={route} navigator={basename ? pathNavigator : hashNavigator} basename={basename} static>
          <ViewportProvider view={view}>
            <AppRoot />
          </ViewportProvider>
        </Router>
      </React.StrictMode>,
      {
        onAllReady() { stream.pipe(sink); },
        onShellError: reject,
        onError(error) { reject(error); stream.abort(); },
      },
    );
  });
}

export async function renderSnapshots({ routes: paths = ['/', '/schedule', '/speakers'], basename } = {}) {
  const routes = [];
  // The same rich-text sanitizer runs here and in the browser. Supplying
  // just its DOM primitives avoids treating this build as a browser app.
  const dom = new JSDOM('');
  const previous = { DOMParser: globalThis.DOMParser, Node: globalThis.Node };
  Object.assign(globalThis, { DOMParser: dom.window.DOMParser, Node: dom.window.Node });
  try {
    for (const route of paths) {
      for (const viewport of ['compact', 'standard', 'wide']) {
        routes.push({ route, viewport, html: await renderRoute(basename ? `${basename.replace(/\/$/, '')}${route}` : route, viewport, basename) });
      }
    }
  } finally {
    Object.assign(globalThis, previous);
    dom.window.close();
  }
  const attributes = resolveRootAttributes(theme);
  return {
    routes,
    display: readDemoDisplay('', theme),
    attributes: {
      'data-theme': attributes.theme,
      'data-motif-set': attributes.motifSet,
      ...(attributes.imageTreatment ? { 'data-image-treatment': attributes.imageTreatment } : {}),
      ...(attributes.themeOptions ? { 'data-theme-options': attributes.themeOptions } : {}),
      'data-texture': theme.texture,
      'data-density': theme.density,
      'data-mode': theme.mode === 'dark' ? 'dark' : 'light',
    },
  };
}
