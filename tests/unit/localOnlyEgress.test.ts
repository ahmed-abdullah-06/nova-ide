/**
 * S-007: Local-only means no network egress off this machine.
 *
 * While the mode is on, every provider kind — including the "local" Ollama
 * provider — may only talk to `localhost`, an address in `127.0.0.0/8` or
 * `::1`. The check runs in the main process at request time, so a saved
 * or confirmed remote address stops working the moment the switch is on.
 */
import { describe, expect, it, vi } from 'vitest';
import { checkPrivacyGate } from '../../apps/desktop/src/main/providers/privacy';
import { ollamaRequest } from '../../apps/desktop/src/main/providers/ollama/http';
import { OpenAiCompatibleProvider } from '../../apps/desktop/src/main/providers/openai/openaiCompatibleProvider';
import {
  LOCAL_ONLY_EGRESS_MESSAGE,
  isLoopbackEgressTarget,
} from '../../apps/desktop/src/main/providers/urlPolicy';

function jsonAnswer(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('the local-only egress classifier', () => {
  it('allows only the loopback forms', () => {
    for (const url of [
      'http://localhost:11434',
      'http://localhost',
      'http://127.0.0.1:11434',
      'http://127.255.255.254:11434',
      'http://127.1:11434',
      'http://0x7f.0.0.1:11434',
      'http://[::1]:11434',
      'http://[0:0:0:0:0:0:0:1]:11434',
    ]) {
      expect(isLoopbackEgressTarget(url), url).toBe(true);
    }
  });

  it('refuses LAN, WSL2/Docker, public, mapped and trick forms', () => {
    for (const url of [
      'http://10.0.0.5:11434',
      'http://172.17.0.1:11434',
      'http://172.30.0.1:11434',
      'http://192.168.1.5:11434',
      'http://8.8.8.8:11434',
      'http://0.0.0.0:11434',
      'http://169.254.1.1:11434',
      'http://[fe80::1]:11434',
      'http://[::ffff:127.0.0.1]:11434',
      'http://[::ffff:7f00:1]:11434',
      'http://[::]:11434',
      'http://[::2]:11434',
      'http://127.0.0.1@evil.com:11434',
      'http://user:pass@127.0.0.1:11434',
      'http://example.com:11434',
      'http://localhost.:11434',
      'ftp://127.0.0.1:11434',
      'not a url',
    ]) {
      expect(isLoopbackEgressTarget(url), url).toBe(false);
    }
  });

  it('says how to proceed in the safe error', () => {
    expect(LOCAL_ONLY_EGRESS_MESSAGE).toContain(
      'Turn Local-only off in Settings > Privacy to use an address that is not on this machine.',
    );
  });
});

describe('the privacy gate enforces local-only for local providers', () => {
  it('allows a loopback target', () => {
    expect(
      checkPrivacyGate('local', true, false, true, true, true, 'http://127.0.0.1:11434'),
    ).toBeNull();
    expect(
      checkPrivacyGate('local', true, false, true, true, true, 'http://[::1]:11434'),
    ).toBeNull();
  });

  it('refuses a non-loopback target regardless of confirmation', () => {
    const refusal = checkPrivacyGate(
      'local',
      true,
      false,
      true,
      true,
      true,
      'http://10.0.0.5:11434',
    );
    expect(refusal).not.toBeNull();
    expect(refusal?.code).toBe('disabled');
    expect(refusal?.message).toContain('not on this machine');
    expect(refusal?.message).toContain('Turn Local-only off in Settings > Privacy');
  });

  it('changes nothing when the mode is off', () => {
    expect(
      checkPrivacyGate('local', true, false, true, true, false, 'http://10.0.0.5:11434'),
    ).toBeNull();
  });
});

describe('the Ollama request layer refuses egress while local-only is on', () => {
  it('does not call fetch for a LAN address', async () => {
    const fetchImpl = vi.fn(async () => jsonAnswer('{"models":[]}'));
    const result = await ollamaRequest({
      baseUrl: 'http://10.0.0.5:11434',
      remoteConfirmed: true,
      confirmedOrigin: 'http://10.0.0.5:11434',
      method: 'GET',
      endpoint: '/api/tags',
      isLocalOnly: () => true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('disabled');
      expect(result.error.message).toContain('Turn Local-only off in Settings > Privacy');
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('still calls a loopback address', async () => {
    const fetchImpl = vi.fn(async () => jsonAnswer('{"models":[]}'));
    const result = await ollamaRequest({
      baseUrl: 'http://127.0.0.1:11434',
      remoteConfirmed: false,
      method: 'GET',
      endpoint: '/api/tags',
      isLocalOnly: () => true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('never follows a redirect to a non-loopback host', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'http://10.0.0.5:11434/api/tags' },
        }),
    );
    const result = await ollamaRequest({
      baseUrl: 'http://127.0.0.1:11434',
      remoteConfirmed: false,
      method: 'GET',
      endpoint: '/api/tags',
      isLocalOnly: () => true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(result.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('the cloud request layer refuses egress while local-only is on', () => {
  it('does not call fetch for a confirmed LAN address', async () => {
    const fetchImpl = vi.fn(async () => jsonAnswer('{"data":[]}'));
    const provider = new OpenAiCompatibleProvider({
      baseUrl: 'http://192.168.1.5:8080/v1',
      apiKey: 'test-key',
      remoteConfirmed: true,
      confirmedOrigin: 'http://192.168.1.5:8080',
      isLocalOnly: () => true,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxRetries: 0,
    });
    const result = await provider.listModels();
    expect(result.ok).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reads the switch at request time, not only when the address is saved', async () => {
    let localOnly = false;
    const fetchImpl = vi.fn(async () => jsonAnswer('{"data":[]}'));
    const provider = new OpenAiCompatibleProvider({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      remoteConfirmed: true,
      confirmedOrigin: 'https://api.example.com',
      isLocalOnly: () => localOnly,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxRetries: 0,
    });

    const before = await provider.listModels();
    expect(before.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    localOnly = true;
    const after = await provider.listModels();
    expect(after.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
