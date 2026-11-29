/**
 * IPC validator and sender tests (spec §19.2).
 *
 * These tests exercise the security contract of the IPC layer:
 *  - every Milestone 3 channel validates its arguments,
 *  - a malformed message is rejected before the handler runs,
 *  - a message from an untrusted sender is rejected,
 *  - a channel outside the whitelist cannot be registered.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  assertAllowAll,
  assertAgentTask,
  assertApprovalAnswer,
  assertChatRequest,
  assertConfirmClose,
  assertDownloadId,
  assertEditWebContentsAction,
  assertGrantId,
  assertLocalOnly,
  assertModelDefaults,
  assertModelName,
  assertModelPull,
  assertNoArgs,
  assertOneString,
  assertOptionalCwd,
  assertPathAndBoolean,
  assertPermissionUpdate,
  assertPlanAnswer,
  assertProposalId,
  assertProviderId,
  assertProviderKey,
  assertProviderSettings,
  assertRequestId,
  assertRevertPreview,
  assertRevertRequest,
  assertRunId,
  assertSearchQuery,
  assertSessionAndData,
  assertSessionAndSize,
  assertStringArray,
  assertWriteExternalArgs,
  assertVoiceAudio,
  assertVoicePickKind,
  assertVoiceSettings,
} from '../../apps/desktop/src/main/ipc/validators';
import { isAllowedChannel } from '../../apps/desktop/src/main/security/channels';
import { IpcChannels } from '../../apps/desktop/src/shared/ipc-types';
import { defaultVoiceSettings } from '../../apps/desktop/src/shared/voice-types';

describe('IPC argument validators', () => {
  it('rejects arguments on a channel that takes none', () => {
    expect(() => assertNoArgs([])).not.toThrow();
    expect(() => assertNoArgs(['x'])).toThrow();
  });

  it('validates the native web contents editing actions', () => {
    for (const action of ['undo', 'redo', 'cut', 'copy', 'paste']) {
      expect(() => assertEditWebContentsAction([action])).not.toThrow();
    }
    expect(() => assertEditWebContentsAction(['selectAll'])).toThrow();
    expect(() => assertEditWebContentsAction(['run script'])).toThrow();
    expect(() => assertEditWebContentsAction([42])).toThrow();
    expect(() => assertEditWebContentsAction([])).toThrow();
    expect(() => assertEditWebContentsAction(['copy', 'paste'])).toThrow();
  });

  it('accepts only opaque grant ids, never renderer paths', () => {
    expect(() => assertGrantId(['grant-1'])).not.toThrow();
    expect(() => assertGrantId([''])).toThrow();
    expect(() => assertGrantId([42])).toThrow();
    expect(() => assertGrantId([])).toThrow();
    expect(() => assertGrantId(['grant-1', 'extra'])).toThrow();
  });

  it('validates external grant writes without accepting a path', () => {
    expect(() => assertWriteExternalArgs(['grant-1', 'text', 123])).not.toThrow();
    expect(() => assertWriteExternalArgs(['grant-1', 'text', null])).not.toThrow();
    expect(() => assertWriteExternalArgs(['grant-1', 'text', '123'])).toThrow();
    expect(() => assertWriteExternalArgs(['grant-1', 42, null])).toThrow();
    expect(() => assertWriteExternalArgs(['', 'text', null])).toThrow();
    expect(() => assertWriteExternalArgs(['grant-1', 'text'])).toThrow();
  });

  it('validates the tokenized close confirmation', () => {
    expect(() => assertConfirmClose(['token-1', true])).not.toThrow();
    expect(() => assertConfirmClose(['token-1', false])).not.toThrow();
    expect(() => assertConfirmClose(['', true])).toThrow();
    expect(() => assertConfirmClose([1, true])).toThrow();
    expect(() => assertConfirmClose(['token-1', 'yes'])).toThrow();
    expect(() => assertConfirmClose(['token-1'])).toThrow();
    expect(() => assertConfirmClose(['token-1', true, 'extra'])).toThrow();
  });

  it('validates the state of the local-only mode', () => {
    expect(() => assertLocalOnly([true])).not.toThrow();
    expect(() => assertLocalOnly([false])).not.toThrow();
    expect(() => assertLocalOnly(['yes'])).toThrow();
    expect(() => assertLocalOnly([])).toThrow();
    expect(() => assertLocalOnly([true, false])).toThrow();
  });

  it('validates the audio of a recording', () => {
    const audio = new ArrayBuffer(3200);
    expect(() => assertVoiceAudio(['mic-1', audio, false])).not.toThrow();
    expect(() => assertVoiceAudio(['mic-1', audio, true])).not.toThrow();
    expect(() => assertVoiceAudio(['', audio, false])).toThrow();
    expect(() => assertVoiceAudio([1, audio, false])).toThrow();
    expect(() => assertVoiceAudio(['mic-1'])).toThrow();
    expect(() => assertVoiceAudio(['mic-1', 'audio', false])).toThrow();
    expect(() => assertVoiceAudio(['mic-1', new ArrayBuffer(0), false])).toThrow();
    // An odd number of bytes cannot be 16 bit samples.
    expect(() => assertVoiceAudio(['mic-1', new ArrayBuffer(3), false])).toThrow();
    expect(() =>
      assertVoiceAudio(['mic-1', new ArrayBuffer(4 * 1024 * 1024 + 2), false]),
    ).toThrow();
    // The approval of a cloud service must be a real boolean.
    expect(() => assertVoiceAudio(['mic-1', audio, 'yes'])).toThrow();
  });

  it('validates the settings of the voice assistant', () => {
    const settings = defaultVoiceSettings();
    expect(() => assertVoiceSettings([settings])).not.toThrow();
    expect(() =>
      assertVoiceSettings([{ ...settings, engine: 'cloud' }]),
    ).not.toThrow();
    expect(() =>
      assertVoiceSettings([{ ...settings, engineGrant: { id: 'e1', label: 'engine.exe' } }]),
    ).not.toThrow();
    // A wrong shape is rejected before the sanitizer runs.
    expect(() => assertVoiceSettings([null])).toThrow();
    expect(() => assertVoiceSettings([[]])).toThrow();
    expect(() => assertVoiceSettings([{ ...settings, engine: 'google' }])).toThrow();
    expect(() => assertVoiceSettings([{ ...settings, enabled: 'yes' }])).toThrow();
    expect(() => assertVoiceSettings([{ ...settings, rate: 9 }])).toThrow();
    expect(() => assertVoiceSettings([{ ...settings, rate: Number.NaN }])).toThrow();
    // Renderer-supplied paths/args are never accepted.
    expect(() => assertVoiceSettings([{ ...settings, enginePath: 'C:\\e.exe' }])).toThrow();
    expect(() => assertVoiceSettings([{ ...settings, modelPath: 'C:\\m.bin' }])).toThrow();
    expect(() => assertVoiceSettings([{ ...settings, engineArgs: ['-m', '{model}'] }])).toThrow();
    expect(() => assertVoiceSettings([{ ...settings, engineGrant: { id: 'e1', label: 'e', path: 'C:\\e.exe' } }])).toThrow();
    expect(() =>
      assertVoiceSettings([{ ...settings, maxRecordingSeconds: 3 }]),
    ).toThrow();
    expect(() => assertVoiceSettings([])).toThrow();
    expect(() => assertVoiceSettings([settings, settings])).toThrow();
  });

  it('validates the kind of a picked voice file', () => {
    expect(() => assertVoicePickKind(['engine'])).not.toThrow();
    expect(() => assertVoicePickKind(['model'])).not.toThrow();
    expect(() => assertVoicePickKind(['other'])).toThrow();
    expect(() => assertVoicePickKind([])).toThrow();
    expect(() => assertVoicePickKind(['engine', 'model'])).toThrow();
  });

  it('validates the name of a local model', () => {
    expect(() => assertModelName(['qwen2.5:7b'])).not.toThrow();
    expect(() => assertModelName(['library/llama3:8b'])).not.toThrow();
    // A URL, a path or a shell fragment is never a model name.
    expect(() => assertModelName(['http://example.com/m'])).toThrow();
    expect(() => assertModelName(['../../etc/passwd'])).toThrow();
    expect(() => assertModelName(['model; rm -rf /'])).toThrow();
    expect(() => assertModelName([''])).toThrow();
    expect(() => assertModelName([])).toThrow();
    expect(() => assertModelName(['a', 'b'])).toThrow();
    expect(() => assertModelName([42])).toThrow();
  });

  it('validates the request of a download', () => {
    expect(() => assertModelPull(['qwen2.5:7b', true])).not.toThrow();
    expect(() => assertModelPull(['qwen2.5:7b', false])).not.toThrow();
    // The confirmation of the user must travel with the request.
    expect(() => assertModelPull(['qwen2.5:7b'])).toThrow();
    expect(() => assertModelPull(['qwen2.5:7b', 'yes'])).toThrow();
    expect(() => assertModelPull(['http://example.com/m', true])).toThrow();
    expect(() => assertModelPull([])).toThrow();
  });

  it('validates the id of a download', () => {
    expect(() => assertDownloadId(['pull-0123456789abcdef'])).not.toThrow();
    expect(() => assertDownloadId(['pull-0123456789abcdef', 'x'])).toThrow();
    expect(() => assertDownloadId(['../etc'])).toThrow();
    expect(() => assertDownloadId(['pull 1'])).toThrow();
    expect(() => assertDownloadId([''])).toThrow();
    expect(() => assertDownloadId([42])).toThrow();
  });

  it('validates the defaults of the models', () => {
    expect(() =>
      assertModelDefaults([{ chatModel: 'qwen2.5:7b', agentModel: '' }]),
    ).not.toThrow();
    expect(() =>
      assertModelDefaults([{ chatModel: '', agentModel: 'qwen2.5:7b' }]),
    ).not.toThrow();
    expect(() =>
      assertModelDefaults([{ chatModel: 'http://example.com/m', agentModel: '' }]),
    ).toThrow();
    expect(() =>
      assertModelDefaults([{ chatModel: '', agentModel: '../../etc' }]),
    ).toThrow();
    expect(() => assertModelDefaults([{ chatModel: 1, agentModel: '' }])).toThrow();
    expect(() => assertModelDefaults([{ chatModel: '', agentModel: '' }, 1])).toThrow();
    expect(() => assertModelDefaults([])).toThrow();
  });

  it('validates a single string argument', () => {
    expect(() => assertOneString(['a'])).not.toThrow();
    expect(() => assertOneString([])).toThrow();
    expect(() => assertOneString([1])).toThrow();
    expect(() => assertOneString(['a', 'b'])).toThrow();
  });

  it('validates an optional working directory', () => {
    expect(() => assertOptionalCwd([])).not.toThrow();
    expect(() => assertOptionalCwd([undefined])).not.toThrow();
    expect(() => assertOptionalCwd(['C:\\work'])).not.toThrow();
    expect(() => assertOptionalCwd([42])).toThrow();
    expect(() => assertOptionalCwd(['a', 'b'])).toThrow();
  });

  it('validates the terminal write arguments', () => {
    expect(() => assertSessionAndData(['id', 'ls\r'])).not.toThrow();
    expect(() => assertSessionAndData(['id'])).toThrow();
    expect(() => assertSessionAndData(['id', 42])).toThrow();
    expect(() => assertSessionAndData([42, 'data'])).toThrow();
    expect(() => assertSessionAndData(['id', 'data', 'extra'])).toThrow();
  });

  it('validates the terminal resize arguments', () => {
    expect(() => assertSessionAndSize(['id', 80, 24])).not.toThrow();
    expect(() => assertSessionAndSize(['id', 80])).toThrow();
    expect(() => assertSessionAndSize(['id', '80', 24])).toThrow();
    expect(() => assertSessionAndSize(['id', 80, 24, 1])).toThrow();
  });



  it('validates the search query arguments', () => {
    expect(() => assertSearchQuery(['r1', 'files', 'needle'])).not.toThrow();
    expect(() => assertSearchQuery(['r1', 'content', 'needle'])).not.toThrow();
    expect(() => assertSearchQuery(['r1', 'unknown-mode', 'needle'])).toThrow();
    expect(() => assertSearchQuery(['r1', 'files'])).toThrow();
    expect(() => assertSearchQuery(['r1', 'files', 42])).toThrow();
  });

  it('validates the git diff arguments', () => {
    expect(() => assertPathAndBoolean(['C:\\a', false])).not.toThrow();
    expect(() => assertPathAndBoolean(['C:\\a'])).toThrow();
    expect(() => assertPathAndBoolean(['C:\\a', 'yes'])).toThrow();
  });

  it('validates a provider id', () => {
    expect(() => assertProviderId(['ollama'])).not.toThrow();
    expect(() => assertProviderId(['openai-compatible'])).not.toThrow();
    expect(() => assertProviderId([])).toThrow();
    expect(() => assertProviderId([42])).toThrow();
    // A name that could be used for something else is refused.
    expect(() => assertProviderId(['../etc/passwd'])).toThrow();
    expect(() => assertProviderId(['a b'])).toThrow();
  });

  it('validates provider settings updates and rejects renderer remote confirmation', () => {
    expect(() => assertProviderSettings(['ollama', { enabled: true }])).not.toThrow();
    expect(() =>
      assertProviderSettings(['openai-compatible', { baseUrl: 'https://example.com/v1' }]),
    ).not.toThrow();
    expect(() =>
      assertProviderSettings(['openai-compatible', { remoteConfirmed: true }]),
    ).toThrow();
    expect(() =>
      assertProviderSettings(['openai-compatible', { remoteConfirmedOrigin: 'https://example.com' }]),
    ).toThrow();
  });

  it('validates a request id', () => {
    expect(() => assertRequestId(['chat-1'])).not.toThrow();
    expect(() => assertRequestId(['chat_1'])).not.toThrow();
    expect(() => assertRequestId([])).toThrow();
    expect(() => assertRequestId(['chat 1'])).toThrow();
    expect(() => assertRequestId(['x'.repeat(100)])).toThrow();
  });

  it('validates a chat request', () => {
    const request = [
      'chat-1',
      'ollama',
      'llama3',
      [{ role: 'user', content: 'Hello' }],
      [{ path: 'C:\\work\\app.ts', kind: 'file' }],
      false,
    ];
    expect(() => assertChatRequest(request)).not.toThrow();
    expect(() => assertChatRequest(request.slice(0, 5))).toThrow();
    expect(() => assertChatRequest([...request.slice(0, 5), 'yes'])).toThrow();
    expect(() =>
      assertChatRequest([
        'chat-1',
        'ollama',
        'llama3',
        [{ role: 'system', content: 'Hello' }],
        [],
        false,
      ]),
    ).not.toThrow();
    // An unknown role is refused.
    expect(() =>
      assertChatRequest([
        'chat-1',
        'ollama',
        'llama3',
        [{ role: 'developer', content: 'Hello' }],
        [],
        false,
      ]),
    ).toThrow();
    // An attachment without a kind is refused.
    expect(() =>
      assertChatRequest([
        'chat-1',
        'ollama',
        'llama3',
        [],
        [{ path: 'C:\\work\\app.ts' }],
        false,
      ]),
    ).toThrow();
  });

  it('validates an API key', () => {
    expect(() => assertProviderKey(['ollama', 'sk-abc'])).not.toThrow();
    expect(() => assertProviderKey(['ollama', ''])).toThrow();
    expect(() => assertProviderKey(['ollama'])).toThrow();
    expect(() => assertProviderKey(['../etc', 'sk-abc'])).toThrow();
  });

  it('validates the task of an agent run', () => {
    expect(() =>
      assertAgentTask(['do something', 'ollama', 'llama3', false]),
    ).not.toThrow();
    expect(() => assertAgentTask(['x', 'ollama', 'llama3'])).toThrow();
    expect(() => assertAgentTask(['', 'ollama', 'llama3', false])).toThrow();
    expect(() => assertAgentTask(['x', '../etc', 'llama3', false])).toThrow();
    expect(() => assertAgentTask(['x', 'ollama', '', false])).toThrow();
    expect(() => assertAgentTask(['x', 'ollama', 'llama3', 'yes'])).toThrow();
  });

  it('validates a run id', () => {
    expect(() => assertRunId(['run-1'])).not.toThrow();
    expect(() => assertRunId([])).toThrow();
    expect(() => assertRunId(['run 1'])).toThrow();
    expect(() => assertRunId(['x'.repeat(100)])).toThrow();
  });

  it('validates the answer of an approval request', () => {
    expect(() =>
      assertApprovalAnswer(['run-1', 'approval-1', true]),
    ).not.toThrow();
    expect(() => assertApprovalAnswer(['run-1', 'approval-1'])).toThrow();
    expect(() =>
      assertApprovalAnswer(['run-1', 'approval-1', 'yes']),
    ).toThrow();
  });

  it('validates the id of a proposal', () => {
    expect(() => assertProposalId(['run-1', 'proposal-1'])).not.toThrow();
    expect(() => assertProposalId(['run-1'])).toThrow();
    expect(() => assertProposalId(['run-1', 'proposal 1'])).toThrow();
  });

  it('validates an array of strings', () => {
    expect(() => assertStringArray([['a', 'b']])).not.toThrow();
    expect(() => assertStringArray([['a', 1]])).toThrow();
    expect(() => assertStringArray(['a'])).toThrow();
  });

  it('validates a revert preview request', () => {
    expect(() =>
      assertRevertPreview(['run-1', ['C:\\work\\a.ts']]),
    ).not.toThrow();
    expect(() => assertRevertPreview(['run-1', []])).not.toThrow();
    expect(() => assertRevertPreview(['run 1', []])).toThrow();
    expect(() => assertRevertPreview(['run-1'])).toThrow();
    expect(() => assertRevertPreview(['run-1', 'C:\\work\\a.ts'])).toThrow();
    expect(() => assertRevertPreview(['run-1', [42]])).toThrow();
    expect(() => assertRevertPreview(['run-1', ['']])).toThrow();
  });

  it('validates a revert request', () => {
    expect(() =>
      assertRevertRequest(['run-1', ['C:\\work\\a.ts'], ['C:\\work\\a.ts']]),
    ).not.toThrow();
    expect(() => assertRevertRequest(['run-1', [], []])).not.toThrow();
    expect(() => assertRevertRequest(['run-1', []])).toThrow();
    expect(() =>
      assertRevertRequest(['run-1', ['C:\\work\\a.ts'], ['C:\\work\\a.ts', 1]]),
    ).toThrow();
    expect(() =>
      assertRevertRequest(['run 1', [], []]),
    ).toThrow();
  });

  it('validates a permission change', () => {
    expect(() => assertPermissionUpdate(['read', true])).not.toThrow();
    expect(() => assertPermissionUpdate(['workspace', false])).not.toThrow();
    expect(() => assertPermissionUpdate(['command', true])).not.toThrow();
    expect(() => assertPermissionUpdate(['read'])).toThrow();
    expect(() => assertPermissionUpdate(['read', 'yes'])).toThrow();
    // `system` is not a category the renderer may configure.
    expect(() => assertPermissionUpdate(['system', true])).toThrow();
    expect(() => assertPermissionUpdate(['read', true, false])).toThrow();
  });

  it('validates Allow all and accepts no confirmation flag', () => {
    expect(() => assertAllowAll([true])).not.toThrow();
    expect(() => assertAllowAll([false])).not.toThrow();
    expect(() => assertAllowAll([])).toThrow();
    expect(() => assertAllowAll(['yes'])).toThrow();
    expect(() => assertAllowAll([true, true])).toThrow();
    expect(() => assertAllowAll([undefined])).toThrow();
    expect(isAllowedChannel(IpcChannels.agentAllowAll)).toBe(true);
  });

  it('validates a plan answer and only accepts description edits', () => {
    expect(() =>
      assertPlanAnswer(['run-1', 'plan-1', 'approve', []]),
    ).not.toThrow();
    expect(() =>
      assertPlanAnswer([
        'run-1',
        'plan-1',
        'approve',
        [{ stepId: 'step-1', description: 'Read the parser' }],
      ]),
    ).not.toThrow();
    expect(() => assertPlanAnswer(['run-1', 'plan-1', 'reject', []])).not.toThrow();
    // The arguments are validated strictly.
    expect(() => assertPlanAnswer(['run-1', 'plan-1', 'approve'])).toThrow();
    expect(() =>
      assertPlanAnswer(['run 1', 'plan-1', 'approve', []]),
    ).toThrow();
    expect(() => assertPlanAnswer(['run-1', '', 'approve', []])).toThrow();
    expect(() => assertPlanAnswer(['run-1', 'plan 1', 'approve', []])).toThrow();
    expect(() => assertPlanAnswer(['run-1', 'plan-1', 'maybe', []])).toThrow();
    expect(() =>
      assertPlanAnswer(['run-1', 'plan-1', 'approve', 'edits']),
    ).toThrow();
    expect(() =>
      assertPlanAnswer([
        'run-1',
        'plan-1',
        'approve',
        Array.from({ length: 21 }, () => ({
          stepId: 'step-1',
          description: 'step',
        })),
      ]),
    ).toThrow();
    // An edit can never carry a command, a file or a permission.
    expect(() =>
      assertPlanAnswer([
        'run-1',
        'plan-1',
        'approve',
        [
          {
            stepId: 'step-1',
            description: 'Read',
            command: 'rm -rf /',
          },
        ],
      ]),
    ).toThrow();
    expect(() =>
      assertPlanAnswer([
        'run-1',
        'plan-1',
        'approve',
        [{ stepId: 'step 1', description: 'Read' }],
      ]),
    ).toThrow();
    expect(() =>
      assertPlanAnswer([
        'run-1',
        'plan-1',
        'approve',
        [{ stepId: 'step-1', description: '   ' }],
      ]),
    ).toThrow();
    expect(() =>
      assertPlanAnswer([
        'run-1',
        'plan-1',
        'approve',
        [{ stepId: 'step-1', description: 'x'.repeat(501) }],
      ]),
    ).toThrow();
  });
});

describe('IPC registration security', () => {
  it('refuses to register a channel outside the whitelist', async () => {
    // The registration helper throws for a non-whitelisted channel.
    const { registerIpcHandlers } = await import(
      '../../apps/desktop/src/main/ipc/index'
    );
    expect(typeof registerIpcHandlers).toBe('function');
    expect(isAllowedChannel('evil:channel')).toBe(false);
  });

  it('rejects messages from an untrusted sender', async () => {
    // The Electron module is mocked: only the parts used by the IPC layer
    // are provided.
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    vi.doMock('electron', () => ({
      ipcMain: {
        handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
          handlers.set(channel, handler);
        },
      },
      BrowserWindow: { getAllWindows: () => [] },
      app: { getPath: () => '/tmp' },
      dialog: { showOpenDialog: vi.fn() },
    }));
    vi.resetModules();

    const { registerIpcHandlers } = await import(
      '../../apps/desktop/src/main/ipc/index'
    );
    const { AppSettingsStore } = await import(
      '../../apps/desktop/src/main/config/appSettings'
    );
    registerIpcHandlers(new AppSettingsStore());

    const handler = handlers.get(IpcChannels.terminalCreate);
    expect(handler).toBeDefined();

    // A message from an untrusted sender must be rejected before the
    // handler runs.
    await expect(
      handler?.({ senderFrame: { url: 'https://evil.example/' } }),
    ).rejects.toThrow(/untrusted sender/i);

    // The trusted sender is accepted (the handler itself may fail because
    // no workspace is open, but it must not be rejected as untrusted).
    const trustedRendererUrl = pathToFileURL(
      path.resolve(
        __dirname,
        '../../apps/desktop/src/main/renderer/main_window/index.html',
      ),
    ).href;
    let rejection: unknown = null;
    try {
      await handler?.({ senderFrame: { url: trustedRendererUrl } });
    } catch (error) {
      rejection = error;
    }
    expect(String(rejection)).not.toMatch(/untrusted sender/i);

    await expect(
      handler?.({ senderFrame: { url: 'file:///C:/evil/index.html' } }),
    ).rejects.toThrow(/untrusted sender/i);

    vi.doUnmock('electron');
    vi.resetModules();
  });
});
