import { vi } from 'vitest';

/**
 * Stand-in for next/navigation. In a test file:
 *
 *   vi.mock('next/navigation', async () => (await import('../helpers/navigation')).navigationMock);
 *   ...
 *   navState.pathname = '/quotes';
 */
export const navState = { pathname: '/dashboard', search: '' };

export const router = {
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  back: vi.fn(),
  prefetch: vi.fn(),
};

export const navigationMock = {
  usePathname: () => navState.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(navState.search),
  useParams: () => ({}),
};

export function resetNavigation(pathname = '/dashboard') {
  navState.pathname = pathname;
  navState.search = '';
  Object.values(router).forEach((fn) => fn.mockClear());
}
