import { appUrlFor, hashFor, routeFromHash, type RouteId } from './routes';

const initial = routeFromHash(location.hash);
let current = $state<RouteId>(initial);

function syncFromLocation(): void {
  current = routeFromHash(location.hash);
}

window.addEventListener('hashchange', syncFromLocation);
window.addEventListener('popstate', syncFromLocation);

// Normalize the address bar (empty or unknown hash) on initial load.
history.replaceState(history.state, '', appUrlFor(initial, location.search));

export const router = {
  get current(): RouteId {
    return current;
  },
  navigate(route: RouteId): void {
    if (route === current && location.hash === hashFor(route)) return;
    history.pushState(null, '', appUrlFor(route, location.search));
    current = route;
  },
};
