import { createElement, lazy, useLayoutEffect } from 'react';
import { isChunkLoadError } from './chunkReload.js';

let speculativeLoads = 0;
let pagesRendering = 0;
const shownWaiters = [];

function pageShown() {
  pagesRendering -= 1;
  if (!pagesRendering) for (const waiter of shownWaiters.splice(0)) waiter();
}

/**
 * Runs callback once no page the router asked to render is still loading
 * its code: at once, or when the last one commits or fails. The hero of a
 * code-split page is in the document then (#625).
 */
export function afterPagesShown(callback) {
  if (pagesRendering) shownWaiters.push(callback);
  else callback();
}

// The first commit of a page whose code the router waited for.
function counted(Page) {
  let pending = true;
  function ShownPage(props) {
    useLayoutEffect(() => {
      if (pending) { pending = false; pageShown(); }
    }, []);
    return createElement(Page, props);
  }
  return ShownPage;
}

export function isRoutePrefetchPending() {
  return speculativeLoads > 0;
}

function chunkError(message, chunkName, cause) {
  return Object.assign(new Error(message, { cause }), { name: 'ChunkLoadError', chunkName });
}

function rethrowImportFailure(chunkName) {
  return (error) => {
    // Safari can report a failed module script without its URL.
    if (chunkName && isChunkLoadError(error)) throw chunkError(error.message, chunkName, error);
    throw error;
  };
}

function requirePageModule(module, chunkName) {
  if (module?.default == null) {
    throw chunkError('The page module did not load.', chunkName);
  }
  return module;
}

export function lazyPage(importer, chunkName) {
  return lazy(() => importer().then(
    (module) => requirePageModule(module, chunkName),
    rethrowImportFailure(chunkName),
  ));
}

// Navigation and intent share one import. A fulfilled thenable lets React
// use warmed code synchronously.
export function routePage(importer, { chunkName } = {}) {
  let loaded;
  let pending;
  let speculation;
  function load() {
    // Prefetch also serves named-export helpers; only rendering needs default.
    return pending ||= importer().then((module) => (loaded = module), rethrowImportFailure(chunkName));
  }
  const Component = lazy(() => {
    if (loaded) {
      const page = requirePageModule(loaded, chunkName);
      return { then(resolve) { resolve(page); } };
    }
    pagesRendering += 1;
    return load().then((module) => requirePageModule(module, chunkName)).then(
      (module) => ({ default: counted(module.default) }),
      (error) => { pageShown(); throw error; },
    );
  });
  function prefetch() {
    if (loaded || speculation) return speculation;
    speculativeLoads += 1;
    speculation = load().then(
      (module) => { speculativeLoads -= 1; return module; },
      () => { speculativeLoads -= 1; pending = null; },
    );
    return speculation;
  }
  return { Component, prefetch };
}
