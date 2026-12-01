/**
 * Picks the backend once, at module load.
 *
 *   demo build (`npm run build:demo`) -> in-browser mock, no server needed
 *   normal build / dev               -> HTTP client against the PHP API
 *
 * `?demo=1` on the URL forces the mock in any build, which is handy for
 * showing the UI when the PHP API is not running.
 */

import { HttpApiClient } from './httpClient';
import { MockApiClient } from './mock/mockClient';
import type { ApiClient } from './types';

declare const __DEMO_MODE__: boolean;

function wantsDemoMode(): boolean {
  if (typeof __DEMO_MODE__ !== 'undefined' && __DEMO_MODE__) {
    return true;
  }
  try {
    return new URLSearchParams(window.location.search).get('demo') === '1';
  } catch {
    return false;
  }
}

export const api: ApiClient = wantsDemoMode() ? new MockApiClient() : new HttpApiClient();

export const isDemoBackend = api.mode === 'demo';

export * from './types';
