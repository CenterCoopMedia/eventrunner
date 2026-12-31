import { apiPath } from '../../../../functions/src/core/httpLayout.json';

export function siteFunctionOrigin(env, endpoint) {
  if (env.VITE_FUNCTIONS_ORIGIN) return String(env.VITE_FUNCTIONS_ORIGIN).replace(/\/+$/, '');
  const project = env.VITE_FIREBASE_PROJECT_ID;
  if (!project) return null;
  const region = env.VITE_FIREBASE_REGION || 'us-central1';
  const origin = `https://${region}-${project}.cloudfunctions.net`;
  if (!env.VITE_DIRECT_HTTP_ROUTES) return origin;

  const routes = JSON.parse(env.VITE_DIRECT_HTTP_ROUTES);
  const service = Object.hasOwn(routes, endpoint) ? routes[endpoint] : null;
  if (!service) {
    const mounted = env.BASE_URL && env.BASE_URL !== '/';
    return mounted ? `${env.VITE_HTTP_HOSTING_ORIGIN}${apiPath}` : apiPath;
  }
  return service === endpoint ? origin : `${origin}/${service}${apiPath}`;
}
