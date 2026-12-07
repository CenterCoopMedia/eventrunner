import { lazy } from 'react';
import { isChunkLoadError } from './chunkReload.js';

let speculativeLoads = 0;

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
    return load().then((module) => requirePageModule(module, chunkName));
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
