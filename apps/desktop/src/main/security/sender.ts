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

function sameOriginAndPath(expected: URL, actual: URL): boolean {
  return actual.origin === expected.origin && actual.pathname === expected.pathname;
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
      return sameOriginAndPath(new URL(devUrl), actual);
    } catch {
      return false;
    }
  }

  return sameOriginAndPath(new URL(getPackagedRendererUrl()), actual);
}
