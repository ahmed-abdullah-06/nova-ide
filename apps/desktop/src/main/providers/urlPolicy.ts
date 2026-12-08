/**
 * The URL policy of the providers (spec §10.3, §11.3).
 *
 * A provider URL is never trusted: the renderer may only change it
 * through an explicit, confirmed setting. A local provider must point at
 * the local machine — otherwise the "LOCAL" badge would be a lie and
 * project content would silently leave the computer.
 */

/** The default address of the local Ollama service. */
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';

/**
 * True when the URL points at the local machine.
 *
 * Only the loopback range and `localhost` count as local.
 */
export function isLoopbackUrl(baseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') {
    return true;
  }
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * The safe error shown when Local-only refuses an address that is not on
 * this machine. It also says how the user can proceed.
 */
export const LOCAL_ONLY_EGRESS_MESSAGE =
  'Local-only is on: this address is not on this machine. ' +
  'Turn Local-only off in Settings > Privacy to use an address that is not on this machine.';

/** True when an IPv4 literal belongs to 127.0.0.0/8. */
function isIpv4Loopback(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) {
    return false;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return false;
    }
    const value = Number(part);
    if (value > 255) {
      return false;
    }
    octets.push(value);
  }
  return octets[0] === 127;
}

/**
 * True when a Local-only request may reach this target.
 *
 * Only `localhost`, IPv4 `127.0.0.0/8` and IPv6 `::1` are allowed. Every
 * other hostname is refused without a DNS lookup, so a name cannot be
 * rebound to a non-loopback address between the check and the request.
 * `0.0.0.0`, link-local/LAN/public addresses, IPv4-mapped or mixed IPv6
 * forms and URLs that carry userinfo are all refused.
 */
export function isLoopbackEgressTarget(baseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return false;
  }
  // `http://user:pass@127.0.0.1` still parses to a loopback host; never
  // accept credentials disguised as an address.
  if (url.username !== '' || url.password !== '') {
    return false;
  }
  const raw = url.hostname.toLowerCase();
  const host = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  if (host === 'localhost' || host === '::1') {
    return true;
  }
  return isIpv4Loopback(host);
}

/**
 * Validates a provider URL.
 *
 * @param baseUrl The URL to check.
 * @returns An error message, or null when the URL is acceptable.
 */
export function validateProviderUrl(baseUrl: string): string | null {
  if (baseUrl.trim().length === 0) {
    return 'The address of the provider is empty.';
  }
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return 'The address of the provider is not a valid URL.';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return 'The address of the provider must use http or https.';
  }
  return null;
}

/**
 * Normalizes a base URL (no trailing slash).
 */
export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

/**
 * Exact origin (scheme + host + port) for provider requests.
 * Returns null for invalid/non-http(s) URLs.
 */
export function providerOrigin(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}
