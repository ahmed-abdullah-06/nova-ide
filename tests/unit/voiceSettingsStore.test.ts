/**
 * Tests for the store of the voice settings (Milestone 8).
 *
 * The store keeps the main-owned engine arguments when the renderer saves
 * the settings. The renderer never supplies those arguments; a save must
 * not discard the template that the main process established.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The directory the store writes into. */
let userData = '';

/** The mocked Electron module. */
vi.mock('electron', () => ({
  app: {
    getPath: () => userData,
  },
}));

const { VoiceSettingsStore } = await import(
  '../../apps/desktop/src/main/voice/voiceSettings'
);

beforeEach(async () => {
  userData = await mkdtemp(path.join(tmpdir(), 'nova-voice-settings-'));
  vi.stubEnv('NOVA_VERIFY', '1');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(userData, { recursive: true, force: true });
});

describe('the voice settings store', () => {
  it('keeps the main-owned engine arguments when the renderer saves', async () => {
    const engineArgs = ['/c', 'echo NOVA_VERIFY_TRANSCRIPT'];
    await writeFile(
      path.join(userData, 'voice-settings.json'),
      JSON.stringify({
        version: 2,
        settings: {
          enabled: true,
          engine: 'local',
          voice: '',
          rate: 1,
          pushToTalkKey: 'F8',
          engineGrant: null,
          modelGrant: null,
          engineArgs,
          maxRecordingSeconds: 5,
          readCodeBlocks: false,
          needsRepick: false,
        },
      }),
      'utf8',
    );

    const store = new VoiceSettingsStore();
    expect((await store.getStored()).engineArgs).toEqual(engineArgs);
    await store.setGrant('engine', {
      id: 'engine-grant',
      label: 'cmd.exe',
      path: path.join(userData, 'cmd.exe'),
    });
    await store.setGrant('model', {
      id: 'model-grant',
      label: 'model.bin',
      path: path.join(userData, 'model.bin'),
    });

    const saved = await store.save({
      ...(await store.get()),
      enabled: true,
      engine: 'local',
    });
    expect(saved.engineGrant?.id).toBe('engine-grant');
    expect(saved.modelGrant?.id).toBe('model-grant');

    const stored = await store.getStored();
    expect(stored.engineArgs).toEqual(engineArgs);
    expect(stored.engineArgs).not.toEqual(['-m', '{model}', '-f', '-', '-nt']);

    // A restart reads the wrapper and keeps the grants and the args.
    const reopened = new VoiceSettingsStore();
    const reloaded = await reopened.get();
    expect(reloaded.enabled).toBe(true);
    expect(reloaded.engine).toBe('local');
    expect(reloaded.engineGrant?.id).toBe('engine-grant');
    expect(reloaded.modelGrant?.id).toBe('model-grant');
    expect((await reopened.getStored()).engineArgs).toEqual(engineArgs);
  });
});
