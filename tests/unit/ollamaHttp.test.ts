/**
 * Tests for the signal handling of the Ollama HTTP layer.
 *
 * The supported runtime has `AbortSignal.any`, but the fallback must also
 * release its listeners when a request ends. The global is stubbed to force
 * that branch without changing the implementation for production.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { combineSignals } from '../../apps/desktop/src/main/providers/ollama/http';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('combine signals', () => {
  it('aborts through the fallback listeners', () => {
    vi.stubGlobal('AbortSignal', {});
    const timeout = new AbortController();
    const external = new AbortController();
    const combined = combineSignals(timeout.signal, external.signal);

    external.abort();

    expect(combined.signal.aborted).toBe(true);
    combined.dispose();
  });

  it('removes the fallback listeners when the request ends', () => {
    vi.stubGlobal('AbortSignal', {});
    const timeout = new AbortController();
    const external = new AbortController();
    const combined = combineSignals(timeout.signal, external.signal);

    combined.dispose();
    external.abort();
    timeout.abort();

    expect(combined.signal.aborted).toBe(false);
  });
});
