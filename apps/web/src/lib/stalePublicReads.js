// Only the saved page's notice asks this, and it loads after the first paint.
import { confirmations } from './savedPublicBuild.js';

export function hasStalePublicReads(datasets, now = Date.now()) {
  return datasets.some((dataset) => {
    const { at, current } = confirmations.get(dataset) ?? {};
    // A server-backed listener remains current until it reports a cached
    // result or loses its subscription. Age applies to a last-known read.
    return !Number.isFinite(at) || at > now || (!current && now - at >= 300_000);
  });
}
