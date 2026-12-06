import { afterEach, describe, expect, it } from 'vitest';
import { isTrustedOrigin } from '../../apps/desktop/src/main/security/sender';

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

describe('isTrustedOrigin', () => {
  it('accepts packaged renderer URL with spaces encoded (%20)', () => {
    const spaced =
      'file:///C:/Program%20Files/A6/resources/app.asar/.vite/renderer/main_window/index.html';
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      spaced;
    expect(isTrustedOrigin(spaced)).toBe(true);
    expect(
      isTrustedOrigin(
        'file:///C:/Program%20Files/A6/resources/app.asar/.vite/renderer/main_window/other.html',
      ),
    ).toBe(false);
  });

  it('accepts drive-letter case difference for file URL path', () => {
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      'file:///C:/app/main_window/index.html';
    expect(isTrustedOrigin('file:///c:/app/main_window/index.html')).toBe(true);
  });

  it('accepts a path inside app.asar and rejects different app.asar path', () => {
    const asarUrl =
      'file:///C:/Users/Dell/AppData/Local/A6/resources/app.asar/.vite/renderer/main_window/index.html';
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      asarUrl;
    expect(isTrustedOrigin(asarUrl)).toBe(true);
    expect(
      isTrustedOrigin(
        'file:///C:/Users/Dell/AppData/Local/A6/resources/app.asar/.vite/renderer/main_window/evil.html',
      ),
    ).toBe(false);
  });

  it('rejects dev URL with query or hash', () => {
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      'http://localhost:5173/';
    expect(isTrustedOrigin('http://localhost:5173/')).toBe(true);
    expect(isTrustedOrigin('http://localhost:5173/?x=1')).toBe(false);
    expect(isTrustedOrigin('http://localhost:5173/#hash')).toBe(false);
  });

  it('rejects lookalike origins and paths (no prefix match)', () => {
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      'http://localhost:5173/';
    expect(isTrustedOrigin('http://localhost:5173.evil.example/')).toBe(false);
    expect(isTrustedOrigin('http://localhost:5174/')).toBe(false);
    expect(isTrustedOrigin('https://localhost:5173/')).toBe(false);
    expect(isTrustedOrigin('http://127.0.0.1:5173/')).toBe(false);
    expect(isTrustedOrigin('http://localhost:5173/@evil')).toBe(false);

    const packaged =
      'file:///C:/Users/Dell/AppData/Local/A6/resources/app.asar/.vite/renderer/main_window/index.html';
    (globalThis as { MAIN_WINDOW_VITE_DEV_SERVER_URL?: string }).MAIN_WINDOW_VITE_DEV_SERVER_URL =
      packaged;
    expect(
      isTrustedOrigin(
        'file:///C:/Users/Dell/AppData/Local/A6/resources/app.asar/.vite/renderer/main_window/index.html.evil',
      ),
    ).toBe(false);
    expect(
      isTrustedOrigin(
        'file:///C:/Users/Dell/AppData/Local/A6/resources/app.asar/.vite/renderer/main_window/index.html/../evil.html',
      ),
    ).toBe(false);
  });
});
