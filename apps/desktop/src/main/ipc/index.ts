import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  type IpcMainInvokeEvent,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  LOCAL_ONLY_EGRESS_MESSAGE,
  isLoopbackEgressTarget,
  isLoopbackUrl,
  providerOrigin,
} from '../providers/urlPolicy';
import {
  IpcChannels,
  IpcPushChannels,
  type IpcInvokeMap,
} from '../../shared/ipc-types';
import type { AgentPermissionCategory } from '../../shared/agent-types';
import { isAllowedChannel } from '../security/channels';
import { isTrustedSender } from '../security/sender';
import { FileSystemService } from '../services/fileSystemService';
import { OpenFileWatcher } from '../services/fileWatcher';
import { WorkspaceService } from '../services/workspaceService';
import { createAppInfoHandler } from './app-info';
import { createFileHandlers } from './files';
import { createExternalFileHandlers } from './externalFiles';
import { createWorkspaceHandlers } from './workspace';
import { createTerminalHandlers } from './terminal';
import { createSearchHandlers } from './search';
import { createGitHandlers } from './git';
import { createTaskHandlers } from './tasks';
import { createAiHandlers } from './ai';
import { createAgentHandlers } from './agent';
import { createLocalModelHandlers } from './localModels';
import { createWindowHandlers } from './window';
import { createEditHandlers } from './edit';
import { CloseFlow } from '../closeFlow';
import {
  assertAllowAll,
  assertNoArgs,
  assertOneString,
  assertOptionalCwd,
  assertAgentTask,
  assertApprovalAnswer,
  assertChatRequest,
  assertConfirmClose,
  assertContextAttachments,
  assertEditWebContentsAction,
  assertConversation,
  assertConversationId,
  assertDownloadId,
  assertExternalUrl,
  assertGrantId,
  assertLocalOnly,
  assertModelDefaults,
  assertModelName,
  assertModelPull,
  assertOptionalString,
  assertPermissionUpdate,
  assertPlanAnswer,
  assertProviderId,
  assertProposalId,
  assertProviderKey,
  assertProviderSettings,
  assertRequestId,
  assertRevertPreview,
  assertRevertRequest,
  assertRunId,
  assertSaveAsArgs,
  assertPathAndBoolean,
  assertSearchQuery,
  assertSessionAndData,
  assertSessionAndSize,
  assertStringArray,
  assertTitleBarOverlay,
  assertTwoStrings,
  assertVoiceAudio,
  assertVoicePickKind,
  assertVoiceSettings,
  assertWriteExternalArgs,
  assertWriteFileArgs,
  type ArgsValidator,
} from './validators';
import { ExternalFileService } from '../services/externalFileService';
import { TerminalService } from '../services/terminalService';
import { SearchService } from '../services/searchService';
import { GitService } from '../services/gitService';
import { TaskService } from '../services/taskService';
import { ChildWatchdog } from '../services/childWatchdog';
import { ChatService } from '../providers/chatService';
import { ConversationStore } from '../providers/conversationStore';
import { CredentialStore } from '../providers/credentials';
import { ProviderService } from '../providers/providerService';
import { ProviderSettingsStore } from '../providers/settings';
import { AppSettingsStore } from '../config/appSettings';
import { LocalModelService } from '../providers/localModels/localModelService';
import { ModelDefaultsStore } from '../providers/localModels/modelDefaultsStore';
import { AgentService } from '../agent/agentService';
import { AuditStore } from '../agent/auditStore';
import { ToolExecutor } from '../agent/toolExecutor';
import {
  DEFAULT_PERMISSION_SETTINGS,
  type AgentPermissionSettings,
} from '../agent/permissions';
import { PermissionController } from '../agent/permissionController';
import { PermissionSettingsStore } from '../agent/permissionStore';
import { recordingSessions } from '../voice/recording';
import { VoiceService } from '../voice/voiceService';
import {
  createVoiceFileGrant,
  isUnsafeVoicePickBasename,
  VoiceSettingsStore,
} from '../voice/voiceSettings';

/** Channels that take exactly one string argument. */
const assertOneStringArg = assertOneString;

/**
 * Registers a single IPC handler with full validation (spec §19.2):
 *  - channel must be on the whitelist,
 *  - sender must be the application renderer,
 *  - arguments must match the channel's schema.
 */
function registerChannel<C extends keyof IpcInvokeMap & string>(
  channel: C,
  validateArgs: ArgsValidator<C>,
  handler: (...args: IpcInvokeMap[C]['args']) => Promise<IpcInvokeMap[C]['result']>,
): void {
  registerChannelWithSender(channel, validateArgs, (_event, ...args) =>
    handler(...args),
  );
}

/**
 * Same guarantees as `registerChannel`, but passes the invoking event to the
 * handler. Used only where the sender itself is the privilege boundary (the
 * native Edit actions act on `event.sender.webContents`).
 */
function registerChannelWithSender<C extends keyof IpcInvokeMap & string>(
  channel: C,
  validateArgs: ArgsValidator<C>,
  handler: (
    event: IpcMainInvokeEvent,
    ...args: IpcInvokeMap[C]['args']
  ) => Promise<IpcInvokeMap[C]['result']>,
): void {
  if (!isAllowedChannel(channel)) {
    // Defensive: prevents registering handlers outside the whitelist.
    throw new Error(`Refusing to register non-whitelisted IPC channel: ${channel}`);
  }

  ipcMain.handle(channel, async (event, ...rawArgs: unknown[]) => {
    if (!isTrustedSender(event)) {
      throw new Error(`Rejected IPC message on "${channel}" from untrusted sender`);
    }
    validateArgs(rawArgs);
    return handler(event, ...(rawArgs as IpcInvokeMap[C]['args']));
  });
}

/**
 * Asks the user to confirm a wider permission (spec §12.3).
 *
 * The dialog is shown by the main process, so the renderer can never
 * supply the confirmation itself. The safe answer is the default.
 */
async function confirmPermissionWidening(
  category: AgentPermissionCategory,
): Promise<boolean> {
  const actions: Record<AgentPermissionCategory, string> = {
    read: 'read files of the workspace without asking',
    workspace: 'prepare changes of the workspace without asking',
    command: 'run commands of the workspace without asking',
  };
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options = {
    type: 'warning' as const,
    title: 'Allow a wider permission?',
    message: `Allow the agent to ${actions[category]}?`,
    detail:
      'Every change of a file still needs your acceptance. Forbidden ' +
      'operations (delete, install, git commit/push, shells and anything ' +
      'outside the workspace) stay blocked.',
    buttons: ['Allow', 'Keep the current setting'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const result =
    window === undefined
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(window, options);
  return result.response === 0;
}

/**
 * Asks the user to turn on the session-wide master switch (LF8-1).
 *
 * Cancel is the default and the cancel action, so a dismissed dialog never
 * widens the policy. The renderer cannot pass a "confirmed" flag through
 * IPC; this dialog is the only confirmation.
 */
async function confirmAllowAll(): Promise<boolean> {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  const options = {
    type: 'warning' as const,
    title: 'Turn on Allow all?',
    message:
      'Allow the agent to read, prepare file changes and run commands ' +
      'without asking for the rest of this session?',
    detail:
      'File changes will be applied automatically, but they still get a ' +
      'checkpoint and stay revertible. Forbidden operations, path ' +
      'containment, the privacy gate and Local-only mode stay enforced. ' +
      'The switch resets when the application restarts.',
    buttons: ['Allow all for this session', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
  const result =
    window === undefined
      ? await dialog.showMessageBox(options)
      : await dialog.showMessageBox(window, options);
  return result.response === 0;
}

/** Registers every validated IPC handler. Call once during app startup. */
/**
 * Registers every IPC handler.
 *
 * @returns A function that terminates every child process of the
 *   application. The promise resolves when the process trees are gone.
 */
export function registerIpcHandlers(
  appSettings: AppSettingsStore,
  closeFlow: CloseFlow = new CloseFlow({
    sendRequest: () => undefined,
    onConfirmed: () => undefined,
  }),
): () => Promise<void> {
  const windowHandlers = createWindowHandlers(closeFlow);
  const editHandlers = createEditHandlers();
  const watcher = new OpenFileWatcher((change) => {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.send(IpcPushChannels.fsExternalChange, change);
    }
  });
  const workspaceService = new WorkspaceService();
  const fileService = new FileSystemService(
    () => workspaceService.getActiveRoot(),
    watcher,
  );

  const fileHandlers = createFileHandlers(fileService);
  const externalFileHandlers = createExternalFileHandlers(
    new ExternalFileService(fileService, () => workspaceService.getActiveRoot()),
  );

  // The watchdog terminates the children when the main process dies
  // unexpectedly (a crash skips every cleanup handler).
  const watchdog = new ChildWatchdog();
  watchdog.start();

  const terminalService = new TerminalService({
    getRoot: () => workspaceService.getActiveRoot(),
    onData: (sessionId, data) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.terminalData, {
          sessionId,
          data,
        });
      }
    },
    onExit: (exit) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.terminalExit, exit);
      }
    },
    onProcessStart: (pid) => {
      watchdog.track(pid);
    },
    onProcessEnd: (pid) => {
      watchdog.untrack(pid);
    },
  });
  const terminalHandlers = createTerminalHandlers(terminalService);

  const searchService = new SearchService({
    getRoot: () => workspaceService.getActiveRoot(),
    onResults: (results) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.searchResults, results);
      }
    },
  });
  const searchHandlers = createSearchHandlers(searchService);

  const gitService = new GitService({
    getRoot: () => workspaceService.getActiveRoot(),
  });
  const gitHandlers = createGitHandlers(gitService);

  const taskService = new TaskService({
    getRoot: () => workspaceService.getActiveRoot(),
    onOutput: (output) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.taskOutput, output);
      }
    },
    onStatus: (status) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.taskStatus, status);
      }
    },
    onProcessStart: (pid) => {
      watchdog.track(pid);
    },
    onProcessEnd: (pid) => {
      watchdog.untrack(pid);
    },
  });
  const taskHandlers = createTaskHandlers(taskService);

  // The provider layer: the settings live in the main process, so the
  // renderer never sees a key. The providers are created from the
  // settings when they are used, so a changed address takes effect at
  // once.
  const providerSettings = new ProviderSettingsStore();
  const credentialStore = new CredentialStore(providerSettings);
  const providerService = new ProviderService(
    providerSettings,
    (providerId) => credentialStore.getKey(providerId),
    () => appSettings.localOnly,
  );

  // The global settings of the application (Milestone 8): the
  // local-only mode blocks every cloud provider and every cloud voice
  // service in the main process.
  const isLocalOnly = (): boolean => appSettings.localOnly;

  // The voice assistant (Milestone 8). The settings and the engine live
  // here; the renderer only sends the samples of its own recording.
  const voiceSettings = new VoiceSettingsStore();
  const voiceService = new VoiceService({ settings: voiceSettings, isLocalOnly });

  // The management of the local models (Milestone 7). The service talks
  // to the local Ollama service; the renderer only sends the name of a
  // model and never gains network access.
  //
  // The list of the models that a running request uses is filled in
  // below, when the chat service and the agent service exist.
  let activeModels: () => string[] = () => [];
  const localModelService = new LocalModelService({
    target: async () => {
      const settings = await providerService.settingsOf('ollama');
      const confirmed =
        settings.remoteConfirmed &&
        !settings.remoteConfirmationRequired &&
        settings.remoteConfirmedOrigin !== null;
      return {
        baseUrl: settings.baseUrl,
        remoteConfirmed: confirmed,
        confirmedOrigin: confirmed ? settings.remoteConfirmedOrigin : null,
      };
    },
    getActiveModels: () => activeModels(),
    isLocalOnly: () => appSettings.localOnly,
    onProgress: (progress) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.aiLocalModelProgress, progress);
      }
    },
  });
  const chatService = new ChatService({
    providers: providerService,
    credentials: credentialStore,
    getRoot: () => workspaceService.getActiveRoot(),
    onEvent: (requestId, event) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.aiStream, { requestId, event });
      }
    },
    beforeLocalRequest: (model) =>
      localModelService.ensureSingleLoadedModel(model),
    isLocalOnly,
  });
  const conversationStore = new ConversationStore();

  // The coding agent (spec §9, §12). The agent shares the services of the
  // application: it reads through the file service, it searches with the
  // search service, it inspects the repository with the git service and it
  // runs commands through the task runner.
  const agentSearch = new SearchService({
    getRoot: () => workspaceService.getActiveRoot(),
    onResults: () => undefined,
  });
  const agentExecutor = new ToolExecutor({
    files: fileService,
    search: agentSearch,
    git: gitService,
    tasks: taskService,
  });
  // The permission preferences live in the main process; the object below
  // is shared by the service and the tool context, so a change takes
  // effect for the following tool calls (spec §12.3, §18.8).
  const permissionStore = new PermissionSettingsStore();
  const permissionSettings: AgentPermissionSettings = {
    allowedLevels: [...DEFAULT_PERMISSION_SETTINGS.allowedLevels],
    allowCloudContext: DEFAULT_PERMISSION_SETTINGS.allowCloudContext,
    // Session-only: a new process starts with Allow all off.
    allowAll: DEFAULT_PERMISSION_SETTINGS.allowAll,
  };
  const permissionController = new PermissionController({
    store: permissionStore,
    settings: permissionSettings,
    confirmWidening: confirmPermissionWidening,
    confirmAllowAll,
  });
  const agentService = new AgentService({
    providers: providerService,
    credentials: credentialStore,
    files: fileService,
    executor: agentExecutor,
    getRoot: () => workspaceService.getActiveRoot(),
    permissions: permissionSettings,
    audit: new AuditStore(
      path.join(app.getPath('userData'), 'agent-audit.json'),
    ),
    onEvent: (runId, event) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.agentEvent, { runId, event });
      }
    },
    onState: (state) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.agentStateChanged, state);
      }
    },
    onFileChanged: (path) => {
      for (const window of BrowserWindow.getAllWindows()) {
        window.webContents.send(IpcPushChannels.fsExternalChange, {
          path,
          kind: 'changed',
          mtimeMs: null,
        });
      }
    },
    beforeLocalRequest: (model) =>
      localModelService.ensureSingleLoadedModel(model),
    isLocalOnly,
  });
  const agentHandlers = createAgentHandlers(agentService, permissionController);
  const aiHandlers = createAiHandlers(
    providerService,
    chatService,
    credentialStore,
    conversationStore,
  );
  const localModelHandlers = createLocalModelHandlers(
    localModelService,
    new ModelDefaultsStore(),
  );

  // The models that a running request uses are known now: a model that
  // is in use cannot be deleted or unloaded.
  activeModels = () => [
    ...chatService.runningModels(),
    ...agentService.runningModels(),
  ];




  const workspaceHandlers = createWorkspaceHandlers(workspaceService, watcher, {
    onClose: () => {
      // Closing the workspace terminates every child process it owns
      // (spec §19.6 "Terminate running processes").
      void stopChildProcesses();
    },
  });

  registerChannel(IpcChannels.appGetInfo, assertNoArgs, createAppInfoHandler());

  // Window and shell commands. Every argument list is either empty or a
  // close token issued by this process; no renderer path is ever accepted.
  registerChannel(IpcChannels.windowState, assertNoArgs, windowHandlers.state);
  registerChannel(
    IpcChannels.windowSetTitleBarOverlay,
    assertTitleBarOverlay,
    windowHandlers.setTitleBarOverlay,
  );
  registerChannel(IpcChannels.windowMinimize, assertNoArgs, windowHandlers.minimize);
  registerChannel(
    IpcChannels.windowToggleMaximize,
    assertNoArgs,
    windowHandlers.toggleMaximize,
  );
  registerChannel(
    IpcChannels.windowToggleFullScreen,
    assertNoArgs,
    windowHandlers.toggleFullScreen,
  );
  registerChannel(IpcChannels.windowClose, assertNoArgs, windowHandlers.close);
  registerChannel(
    IpcChannels.windowConfirmClose,
    assertConfirmClose,
    windowHandlers.confirmClose,
  );
  registerChannel(IpcChannels.windowZoomIn, assertNoArgs, windowHandlers.zoomIn);
  registerChannel(IpcChannels.windowZoomOut, assertNoArgs, windowHandlers.zoomOut);
  registerChannel(IpcChannels.windowZoomReset, assertNoArgs, windowHandlers.zoomReset);
  registerChannel(IpcChannels.appQuit, assertNoArgs, windowHandlers.quit);
  registerChannel(
    IpcChannels.devToolsToggle,
    assertNoArgs,
    windowHandlers.toggleDevTools,
  );
  registerChannel(
    IpcChannels.appOpenLogs,
    assertNoArgs,
    windowHandlers.openLogsFolder,
  );
  registerChannelWithSender(
    IpcChannels.editWebContentsAction,
    assertEditWebContentsAction,
    editHandlers.webContentsAction,
  );

  // The local-only mode (Milestone 8). The rule is enforced in the main
  // process: the renderer can only switch the mode on or off.
  registerChannel(
    IpcChannels.appLocalOnly,
    assertNoArgs,
    async () => appSettings.localOnly,
  );
  registerChannel(
    IpcChannels.appLocalOnlySet,
    assertLocalOnly,
    async (enabled: boolean) => {
      await appSettings.setLocalOnly(enabled);
      return appSettings.localOnly;
    },
  );

  // The recording sessions (Milestone 8). The microphone is only granted
  // while a session is open; the id is generated by the main process, so
  // the renderer cannot keep a permission alive on its own.
  registerChannel(
    IpcChannels.voiceSessionOpen,
    assertNoArgs,
    async () => {
      const sessionId = recordingSessions.open();
      return { sessionId };
    },
  );
  registerChannel(
    IpcChannels.voiceSessionClose,
    assertOneStringArg,
    async (sessionId: string) => {
      recordingSessions.close(sessionId);
    },
  );

  // The recognition (Milestone 8B/8D). The audio belongs to a recording
  // session that the user opened, and it is bounded by the validator. A
  // cloud engine additionally needs the approval of the user for this
  // recording; the local-only mode refuses it before it is considered.
  registerChannel(IpcChannels.voiceSettings, assertNoArgs, async () =>
    voiceSettings.get(),
  );
  registerChannel(
    IpcChannels.voiceSettingsSet,
    assertVoiceSettings,
    async (settings) => {
      return voiceSettings.save(settings);
    },
  );
  registerChannel(
    IpcChannels.voicePickFile,
    assertVoicePickKind,
    async (kind: 'engine' | 'model') => {
      try {
        let picked: string | null = null;
        if (process.env.NOVA_VERIFY === '1') {
          const picksFile = path.join(app.getPath('userData'), 'voice-verify-picks.json');
          try {
            const raw = JSON.parse(await fs.promises.readFile(picksFile, 'utf8')) as Record<string, unknown>;
            const candidate = raw[kind];
            picked = typeof candidate === 'string' && candidate.length > 0 ? candidate : null;
          } catch {
            picked = null;
          }
        } else {
          const result = await dialog.showOpenDialog({
            title:
              kind === 'engine'
                ? 'Choose the local speech engine'
                : 'Choose the speech model',
            message:
              kind === 'engine'
                ? 'The selected executable will be run by A6 to transcribe recordings. Only pick a trusted local speech engine.'
                : 'The selected speech model file will be used by the local speech engine.',
            properties: ['openFile'],
            filters:
              kind === 'engine'
                ? [{ name: 'Executables', extensions: ['exe', 'bin'] }]
                : [{ name: 'Speech models', extensions: ['bin', 'gguf', 'ggml'] }],
          });
          if (result.canceled || result.filePaths.length === 0) {
            return { ok: true as const, value: null };
          }
          picked = result.filePaths[0] ?? null;
        }
        if (typeof picked !== 'string' || picked.length === 0) {
          return { ok: true as const, value: null };
        }
        if (!path.isAbsolute(picked)) {
          return {
            ok: false as const,
            code: 'INVALID_PATH' as const,
            message: 'The selected file path is invalid.',
          };
        }
        if (isUnsafeVoicePickBasename(picked)) {
          return {
            ok: false as const,
            code: 'INVALID_PATH' as const,
            message: 'The selected file name must not start with "-".',
          };
        }
        const grant = createVoiceFileGrant(picked);
        await voiceSettings.setGrant(kind, grant);
        return {
          ok: true as const,
          value: { id: grant.id, label: grant.label },
        };
      } catch (error) {
        console.error(
          '[voice] the file could not be picked:',
          error instanceof Error ? error.message : 'unknown error',
        );
        return {
          ok: false as const,
          code: 'UNKNOWN' as const,
          message: 'The file could not be picked.',
        };
      }
    },
  );
  registerChannel(
    IpcChannels.voiceTranscribe,
    assertVoiceAudio,
    async (
      sessionId: string,
      audio: ArrayBuffer,
      cloudApproved: boolean,
    ) => {
      if (!recordingSessions.isOpen(sessionId)) {
        return {
          ok: false as const,
          code: 'no-session' as const,
          message:
            'The recording session has ended. Record the message again.',
        };
      }
      return voiceService.transcribe(new Int16Array(audio), { cloudApproved });
    },
  );
  registerChannel(IpcChannels.voiceCancel, assertNoArgs, async () => {
    voiceService.cancel();
  });

  // A link of the chat is opened in the browser of the user — only http
  // and https are accepted (the output of a model is untrusted).
  registerChannel(
    IpcChannels.appOpenExternal,
    assertExternalUrl,
    async (url: string) => {
      try {
        await shell.openExternal(url);
      } catch (error) {
        console.error(
          '[app] the link could not be opened:',
          error instanceof Error ? error.message : 'unknown error',
        );
        return { ok: false, code: 'UNKNOWN', message: 'The link could not be opened.' };
      }
      return { ok: true, value: undefined };
    },
  );

  // Workspace
  registerChannel(
    IpcChannels.workspaceOpen,
    assertOptionalString,
    workspaceHandlers.open,
  );
  registerChannel(
    IpcChannels.workspaceClose,
    assertNoArgs,
    workspaceHandlers.close,
  );
  registerChannel(
    IpcChannels.workspaceRecent,
    assertNoArgs,
    workspaceHandlers.recent,
  );
  registerChannel(
    IpcChannels.workspaceActive,
    assertNoArgs,
    workspaceHandlers.active,
  );

  // Filesystem
  registerChannel(IpcChannels.fsReadDir, assertOneString, fileHandlers.readDir);
  registerChannel(IpcChannels.fsReadFile, assertOneString, fileHandlers.readFile);
  // The dialog takes no path; external reads/writes take only an opaque grant.
  registerChannel(IpcChannels.fsOpenFile, assertNoArgs, externalFileHandlers.open);
  registerChannel(
    IpcChannels.fsReadExternal,
    assertGrantId,
    externalFileHandlers.read,
  );
  registerChannel(
    IpcChannels.fsWriteExternal,
    assertWriteExternalArgs,
    externalFileHandlers.write,
  );
  registerChannel(
    IpcChannels.fsWriteFile,
    assertWriteFileArgs,
    fileHandlers.writeFile,
  );
  registerChannel(IpcChannels.fsSaveAs, assertSaveAsArgs, fileHandlers.saveAs);
  registerChannel(
    IpcChannels.fsCreateFile,
    assertOneString,
    fileHandlers.createFile,
  );
  registerChannel(
    IpcChannels.fsCreateFolder,
    assertOneString,
    fileHandlers.createFolder,
  );
  registerChannel(IpcChannels.fsRename, assertTwoStrings, fileHandlers.rename);
  registerChannel(IpcChannels.fsDelete, assertOneString, fileHandlers.delete);
  registerChannel(
    IpcChannels.fsSyncOpenFiles,
    assertStringArray,
    fileHandlers.syncOpenFiles,
  );

  // Terminal
  registerChannel(
    IpcChannels.terminalCreate,
    assertOptionalCwd,
    terminalHandlers.create,
  );
  registerChannel(
    IpcChannels.terminalWrite,
    assertSessionAndData,
    terminalHandlers.write,
  );
  registerChannel(
    IpcChannels.terminalResize,
    assertSessionAndSize,
    terminalHandlers.resize,
  );
  registerChannel(
    IpcChannels.terminalKill,
    assertOneStringArg,
    terminalHandlers.kill,
  );

  // Search
  registerChannel(
    IpcChannels.searchQuery,
    assertSearchQuery,
    searchHandlers.query,
  );
  registerChannel(
    IpcChannels.searchCancel,
    assertOneStringArg,
    searchHandlers.cancel,
  );

  // Git
  registerChannel(IpcChannels.gitStatus, assertNoArgs, gitHandlers.status);
  registerChannel(
    IpcChannels.gitStage,
    assertOneStringArg,
    gitHandlers.stage,
  );
  registerChannel(
    IpcChannels.gitUnstage,
    assertOneStringArg,
    gitHandlers.unstage,
  );
  registerChannel(
    IpcChannels.gitDiscard,
    assertOneStringArg,
    gitHandlers.discard,
  );
  registerChannel(
    IpcChannels.gitCommit,
    assertOneStringArg,
    gitHandlers.commit,
  );
  registerChannel(
    IpcChannels.gitDiff,
    assertPathAndBoolean,
    gitHandlers.diff,
  );
  registerChannel(IpcChannels.gitBranches, assertNoArgs, gitHandlers.branches);
  registerChannel(
    IpcChannels.gitSwitchBranch,
    assertOneStringArg,
    gitHandlers.switchBranch,
  );

  // Tasks
  registerChannel(IpcChannels.taskList, assertNoArgs, taskHandlers.list);
  registerChannel(
    IpcChannels.taskRun,
    assertOneStringArg,
    taskHandlers.run,
  );
  registerChannel(
    IpcChannels.taskCancel,
    assertOneStringArg,
    taskHandlers.cancel,
  );

  // The coding agent
  registerChannel(
    IpcChannels.agentStart,
    assertAgentTask,
    agentHandlers.start,
  );
  registerChannel(
    IpcChannels.agentCancel,
    assertRunId,
    agentHandlers.cancel,
  );
  registerChannel(IpcChannels.agentState, assertNoArgs, agentHandlers.state);
  registerChannel(
    IpcChannels.agentApprove,
    assertApprovalAnswer,
    agentHandlers.approve,
  );
  registerChannel(
    IpcChannels.agentPlanAnswer,
    assertPlanAnswer,
    agentHandlers.answerPlan,
  );
  registerChannel(
    IpcChannels.agentAcceptProposal,
    assertProposalId,
    agentHandlers.acceptProposal,
  );
  registerChannel(
    IpcChannels.agentRejectProposal,
    assertProposalId,
    agentHandlers.rejectProposal,
  );
  registerChannel(
    IpcChannels.agentAcceptAll,
    assertRunId,
    agentHandlers.acceptAll,
  );
  registerChannel(
    IpcChannels.agentRejectAll,
    assertRunId,
    agentHandlers.rejectAll,
  );
  registerChannel(
    IpcChannels.agentRevertPreview,
    assertRevertPreview,
    agentHandlers.previewRevert,
  );
  registerChannel(
    IpcChannels.agentRevert,
    assertRevertRequest,
    agentHandlers.revert,
  );
  registerChannel(IpcChannels.agentAudit, assertNoArgs, agentHandlers.audit);
  registerChannel(
    IpcChannels.agentPermissionSettings,
    assertNoArgs,
    agentHandlers.permissionSettings,
  );
  registerChannel(
    IpcChannels.agentPermissionUpdate,
    assertPermissionUpdate,
    agentHandlers.updatePermission,
  );
  registerChannel(
    IpcChannels.agentAllowAll,
    assertAllowAll,
    agentHandlers.setAllowAll,
  );

  // AI providers
  registerChannel(IpcChannels.aiProviders, assertNoArgs, aiHandlers.providers);
  registerChannel(
    IpcChannels.aiModels,
    assertProviderId,
    aiHandlers.models,
  );
  registerChannel(
    IpcChannels.aiStatus,
    assertProviderId,
    aiHandlers.status,
  );
  registerChannel(
    IpcChannels.aiChat,
    assertChatRequest,
    aiHandlers.chat,
  );
  registerChannel(
    IpcChannels.aiCancel,
    assertRequestId,
    aiHandlers.cancel,
  );
  registerChannel(
    IpcChannels.aiSetKey,
    assertProviderKey,
    aiHandlers.setKey,
  );
  registerChannel(
    IpcChannels.aiClearKey,
    assertProviderId,
    aiHandlers.clearKey,
  );
  registerChannel(
    IpcChannels.aiConversations,
    assertNoArgs,
    aiHandlers.conversations,
  );
  registerChannel(
    IpcChannels.aiConversationSave,
    assertConversation,
    aiHandlers.saveConversation,
  );
  registerChannel(
    IpcChannels.aiConversationDelete,
    assertConversationId,
    aiHandlers.deleteConversation,
  );
  registerChannel(
    IpcChannels.aiProviderUpdate,
    assertProviderSettings,
    aiHandlers.updateProvider,
  );
  registerChannelWithSender(
    IpcChannels.aiProviderConfirmRemote,
    assertProviderId,
    async (event, providerId) => {
      const settings = await providerService.settingsOf(providerId);
      if (appSettings.localOnly && !isLoopbackEgressTarget(settings.baseUrl)) {
        return {
          ok: false,
          error: { code: 'disabled', message: LOCAL_ONLY_EGRESS_MESSAGE },
        };
      }
      const origin = providerOrigin(settings.baseUrl);
      if (origin === null || isLoopbackUrl(settings.baseUrl)) {
        return providerService.confirmRemote(providerId);
      }
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = {
        type: 'warning' as const,
        buttons: ['Confirm', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: 'Confirm remote provider',
        message: `Allow requests to ${origin}?`,
        detail:
          'This address is not on this machine. API keys and request data will be sent only to this exact origin after confirmation. If the URL changes, confirmation will be required again.',
      };
      const result = win
        ? await dialog.showMessageBox(win, options)
        : await dialog.showMessageBox(options);
      if (result.response !== 0) {
        return {
          ok: false,
          error: {
            code: 'cancelled',
            message: 'Remote provider confirmation was cancelled.',
          },
        };
      }
      return providerService.confirmRemote(providerId);
    },
  );
  registerChannel(
    IpcChannels.aiProviderRemove,
    assertProviderId,
    aiHandlers.removeProvider,
  );
  registerChannel(
    IpcChannels.aiPickFiles,
    assertNoArgs,
    aiHandlers.pickFiles,
  );
  registerChannel(
    IpcChannels.aiContextPreview,
    assertContextAttachments,
    aiHandlers.previewContext,
  );

  // The management of the local models (Milestone 7). The renderer only
  // sends the name of a model; the main process builds the request and
  // sends it to the configured Ollama host.
  registerChannel(
    IpcChannels.aiLocalModels,
    assertNoArgs,
    localModelHandlers.catalog,
  );
  registerChannel(
    IpcChannels.aiLocalModelDetails,
    assertModelName,
    localModelHandlers.details,
  );
  registerChannel(
    IpcChannels.aiLocalModelPull,
    assertModelPull,
    localModelHandlers.pull,
  );
  registerChannel(
    IpcChannels.aiLocalModelCancelPull,
    assertDownloadId,
    localModelHandlers.cancelPull,
  );
  registerChannel(
    IpcChannels.aiLocalModelDelete,
    assertModelName,
    localModelHandlers.delete,
  );
  registerChannel(
    IpcChannels.aiLocalModelUnload,
    assertModelName,
    localModelHandlers.unload,
  );
  registerChannel(
    IpcChannels.aiLocalModelDefaults,
    assertNoArgs,
    localModelHandlers.defaults,
  );
  registerChannel(
    IpcChannels.aiLocalModelDefaultsSet,
    assertModelDefaults,
    localModelHandlers.setDefaults,
  );




  /**
   * Terminates every child process the application owns.
   *
   * Called when the app quits, so no terminal shell or task survives the
   * main process (spec §19.6 "Terminate running processes").
   *
   * The promise resolves when the process trees are really gone, so the
   * application can wait for it before it quits — otherwise a task could
   * outlive the application.
   */
  const stopChildProcesses = async (): Promise<void> => {
    // The running requests are aborted, so the providers stop generating.
    chatService.cancelAll();
    agentService.cancelAll();
    // A running download is aborted too: no request outlives the
    // application (spec §19.6).
    localModelService.cancelAll();
    // No microphone permission outlives the application (spec §19.6).
    recordingSessions.closeAll();
    // No speech engine outlives the application either.
    voiceService.cancel();
    await Promise.all([
      terminalService.killAll(),
      taskService.killAll(),
      agentService.flushAudit(),
    ]);
    watchdog.stop();
    watcher.clear();
  };

  return stopChildProcesses;
}
