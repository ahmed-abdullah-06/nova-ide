/**
 * Navigation allow-list tests (spec §19.1/§19.2).
 *
 * The renderer may only navigate to its own document. The check must compare
 * the parsed origin and the exact path, never a string prefix: lookalike hosts
 * (`localhost:5173.evil.example`) and lookalike paths
 * (`index.html.evil`) must be rejected.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd() },
  BrowserWindow: class {},
}));

import { isAllowedNavigationUrl } from '../../apps/desktop/src/main/window';

const originalDevUrl = (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string })
  .MAIN_WINDOW_VITE_DEV_SERVER_URL;

afterEach(() => {
  if (originalDevUrl === undefined) {
    delete (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string })
      .MAIN_WINDOW_VITE_DEV_SERVER_URL;
  } else {
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      originalDevUrl;
  }
});

describe('isAllowedNavigationUrl', () => {
  it('accepts only the exact dev origin and path', () => {
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      'http://localhost:5173/';
    expect(isAllowedNavigationUrl('http://localhost:5173/')).toBe(true);
    expect(isAllowedNavigationUrl('http://localhost:5173/?x=1')).toBe(false);
    expect(isAllowedNavigationUrl('http://localhost:5173/#hash')).toBe(false);
    expect(isAllowedNavigationUrl('http://localhost:5173/@evil')).toBe(false);
    expect(isAllowedNavigationUrl('http://localhost:5173.evil.example/')).toBe(false);
    expect(isAllowedNavigationUrl('http://localhost:5174/')).toBe(false);
    expect(isAllowedNavigationUrl('https://localhost:5173/')).toBe(false);
    expect(isAllowedNavigationUrl('http://127.0.0.1:5173/')).toBe(false);
  });

  it('rejects lookalike packaged paths', () => {
    const packaged =
      'file:///C:/Users/Dell/AppData/Local/A6/resources/app.asar/.vite/renderer/main_window/index.html';
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      packaged;
    expect(isAllowedNavigationUrl(packaged)).toBe(true);
    expect(
      isAllowedNavigationUrl(
        'file:///C:/Users/Dell/AppData/Local/A6/resources/app.asar/.vite/renderer/main_window/index.html.evil',
      ),
    ).toBe(false);
    expect(
      isAllowedNavigationUrl(
        'file:///C:/Users/Dell/AppData/Local/A6/resources/app.asar/.vite/renderer/main_window/index.html/../evil.html',
      ),
    ).toBe(false);
    expect(isAllowedNavigationUrl('file:///C:/Windows/System32/evil.html')).toBe(false);
  });

  it('rejects malformed and non-URL values', () => {
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      'http://localhost:5173/';
    expect(isAllowedNavigationUrl('')).toBe(false);
    expect(isAllowedNavigationUrl('not a url')).toBe(false);
    expect(isAllowedNavigationUrl('javascript:alert(1)')).toBe(false);
  });
});
