import type { IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Base URL the renderer is served from.
 * - Development: the Vite dev server (http://localhost:<port>)
 * - Production: the packaged index.html (file://.../main_window/index.html)
 *
 * `MAIN_WINDOW_VITE_DEV_SERVER_URL` is injected by the Forge Vite plugin.
 */
function getAllowedRendererUrl(): string | null {
  if (typeof MAIN_WINDOW_VITE_DEV_SERVER_URL === 'string') {
    return MAIN_WINDOW_VITE_DEV_SERVER_URL;
  }
  return null;
}

function getPackagedRendererUrl(): string {
  return pathToFileURL(
    path.join(__dirname, '../renderer/main_window/index.html'),
  ).href;
}

function normalizePathname(url: URL): string {
  if (url.protocol !== 'file:') return url.pathname;
  // Windows file URLs may differ only by drive-letter case; normalize for
  // comparison while still requiring exact path segments otherwise.
  return url.pathname.replace(/^\/([a-zA-Z]):\//, (_, drive: string) => `/${drive.toUpperCase()}:/`);
}

function sameTrustedRendererUrl(expected: URL, actual: URL): boolean {
  if (actual.origin !== expected.origin) return false;
  if (normalizePathname(actual) !== normalizePathname(expected)) return false;
  // Dev server URLs must not carry query/hash; packaged file URL has none.
  if (actual.search !== expected.search) return false;
  if (actual.hash !== expected.hash) return false;
  return true;
}

/**
 * Validates that an IPC message originates from the application's own
 * renderer document (spec §19.2 — validate the sender).
 *
 * This is the first line of defence: even if a malicious page somehow loaded
 * in the window, it could not call our privileged handlers.
 */
export function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  return isTrustedOrigin(event.senderFrame?.url);
}

/**
 * True when the URL belongs to the application's own renderer.
 *
 * The same rule is used for the permissions of the browser: a frame of
 * another origin may never ask for the microphone (spec §19.2).
 */
export function isTrustedOrigin(url: string | undefined): boolean {
  if (!url) {
    return false;
  }
  let actual: URL;
  try {
    actual = new URL(url);
  } catch {
    return false;
  }

  const devUrl = getAllowedRendererUrl();
  if (devUrl !== null) {
    try {
      return sameTrustedRendererUrl(new URL(devUrl), actual);
    } catch {
      return false;
    }
  }

  return sameTrustedRendererUrl(new URL(getPackagedRendererUrl()), actual);
}
