import { routePage } from './routePage.jsx';

let loaded = null;
const chunk = routePage(() => import('../components/routeFrames.jsx'), { chunkName: 'routeFrames' });

/**
 * The boxes a route draws while its code loads (components/routeFrames.jsx,
 * components/PageShape.jsx). Home draws none, so they load after its first
 * paint. An address that opens on another page has them before its first
 * render (main.jsx). Never rejects: without them a wait is a plain status.
 */
export const loadPageFrames = () => chunk.prefetch().then((module) => { loaded = module ?? null; });
export const pageFrames = () => loaded;
