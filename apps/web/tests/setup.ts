import '@testing-library/jest-dom/vitest';

import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// Node-environment files (middleware, service worker) have no DOM to set up.
if (typeof window !== 'undefined') {
  // jsdom has no <dialog> behaviour. Model the parts the app relies on.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };

  Element.prototype.scrollIntoView = function scrollIntoView() {};

  // Used by the bottom sheet (vaul) and responsive helpers.
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }

  if (!('ResizeObserver' in window)) {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver =
      ResizeObserverStub;
  }

  // Settings uses it to highlight the section in view; jsdom has no layout.
  if (!('IntersectionObserver' in window)) {
    class IntersectionObserverStub {
      root = null;
      rootMargin = '';
      thresholds: number[] = [];
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    (window as unknown as { IntersectionObserver: unknown })
      .IntersectionObserver = IntersectionObserverStub;
  }

  afterEach(() => {
    cleanup();
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}
