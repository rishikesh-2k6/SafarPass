import { useEffect, useState } from 'react';

/** Pages opened by address, so they can be bookmarked and the browser's Back button works. */
export type PageRoute =
  | { page: 'day'; date: string }
  | { page: 'student'; loginId: string; month: string }
  | null;

const DAY = /^#\/day\/(\d{4}-\d{2}-\d{2})$/;
const STUDENT = /^#\/student\/([^/]+)\/(\d{4}-\d{2})$/;

export function parseRoute(hash: string): PageRoute {
  const day = DAY.exec(hash);
  if (day) return { page: 'day', date: day[1] };
  const student = STUDENT.exec(hash);
  if (student) {
    return { page: 'student', loginId: decodeURIComponent(student[1]), month: student[2] };
  }
  return null;
}

export function routeHash(route: Exclude<PageRoute, null>): string {
  return route.page === 'day'
    ? `#/day/${route.date}`
    : `#/student/${encodeURIComponent(route.loginId)}/${route.month}`;
}

/** Opens a page, or returns to the main screens when `route` is null. */
export function navigate(route: PageRoute) {
  if (route) {
    window.location.hash = routeHash(route);
  } else if (window.location.hash) {
    window.history.pushState(null, '', window.location.pathname + window.location.search);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }
}

export function useHashRoute(): PageRoute {
  const [route, setRoute] = useState<PageRoute>(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', onChange);
    window.addEventListener('popstate', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
      window.removeEventListener('popstate', onChange);
    };
  }, []);
  return route;
}

/** "2026-12-09" shifted by whole days, using local dates. */
export function shiftDate(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const next = new Date(y, m - 1, d + days);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-${String(next.getDate()).padStart(2, '0')}`;
}

/** "2026-12" shifted by whole months. */
export function shiftMonth(month: string, months: number): string {
  const [y, m] = month.split('-').map(Number);
  const next = new Date(y, m - 1 + months, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
}
