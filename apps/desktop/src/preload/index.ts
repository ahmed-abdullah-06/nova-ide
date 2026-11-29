import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IpcChannels,
  IpcPushChannels,
  type CloseRequest,
  type ExternalChange,
  type IpcInvokeMap,
  type NovaApi,
  type TaskOutput,
  type TaskStatusEvent,
  type SearchResults,
  type TerminalData,
  type TerminalExit,
  type WindowStateSnapshot,
} from '../shared/ipc-types';
import type { AIStreamEvent } from '../shared/ai-types';
import type { LocalDownloadProgress } from '../shared/local-model-types';
import type { AgentEvent, AgentState } from '../shared/agent-types';

/** Typed `ipcRenderer.invoke` restricted to the shared channel contract. */
function invoke<C extends keyof IpcInvokeMap & string>(
  channel: C,
  ...args: IpcInvokeMap[C]['args']
): Promise<IpcInvokeMap[C]['result']> {
  return ipcRenderer.invoke(channel, ...args) as Promise<
    IpcInvokeMap[C]['result']
  >;
}

/**
 * Subscribes to a push channel and returns an unsubscribe function.
 *
 * The payload is passed through unchanged; the main process is the only
 * producer, so no additional validation is required here.
 */
function subscribe<T>(
  channel: string,
  listener: (payload: T) => void,
): () => void {
  const handler = (_event: IpcRendererEvent, payload: T): void => {
    listener(payload);
  };
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

/**
 * Secure preload bridge (spec §19.1).
 *
 * Exposes only the narrow, typed A6 API to the renderer via contextBridge.
 * The renderer never gets access to ipcRenderer, Node.js, or any other
 * privileged Electron/OS API — only the functions declared in `NovaApi`.
 */
const novaApi: NovaApi = {
  getAppInfo: () => invoke(IpcChannels.appGetInfo),
  openExternal: (url) => invoke(IpcChannels.appOpenExternal, url),
  localOnly: () => invoke(IpcChannels.appLocalOnly),
  setLocalOnly: (enabled) => invoke(IpcChannels.appLocalOnlySet, enabled),

  window: {
    state: () => invoke(IpcChannels.windowState),
    setTitleBarOverlay: (colors) =>
      invoke(IpcChannels.windowSetTitleBarOverlay, colors),
    minimize: () => invoke(IpcChannels.windowMinimize),
    toggleMaximize: () => invoke(IpcChannels.windowToggleMaximize),
    toggleFullScreen: () => invoke(IpcChannels.windowToggleFullScreen),
    close: () => invoke(IpcChannels.windowClose),
    confirmClose: (token, confirmed) =>
      invoke(IpcChannels.windowConfirmClose, token, confirmed),
    zoomIn: () => invoke(IpcChannels.windowZoomIn),
    zoomOut: () => invoke(IpcChannels.windowZoomOut),
    resetZoom: () => invoke(IpcChannels.windowZoomReset),
    onStateChanged: (listener) =>
      subscribe<WindowStateSnapshot>(
        IpcPushChannels.windowStateChanged,
        listener,
      ),
    onCloseRequest: (listener) =>
      subscribe<CloseRequest>(IpcPushChannels.closeRequest, listener),
  },
  system: {
    quit: () => invoke(IpcChannels.appQuit),
    toggleDevTools: () => invoke(IpcChannels.devToolsToggle),
    openLogsFolder: () => invoke(IpcChannels.appOpenLogs),
  },
  edit: {
    webContentsAction: (action) =>
      invoke(IpcChannels.editWebContentsAction, action),
  },

  workspace: {
    open: (pathValue?: string) =>
      pathValue === undefined
        ? invoke(IpcChannels.workspaceOpen)
        : invoke(IpcChannels.workspaceOpen, pathValue),
    close: () => invoke(IpcChannels.workspaceClose),
    recent: () => invoke(IpcChannels.workspaceRecent),
    active: () => invoke(IpcChannels.workspaceActive),
    onExternalChange: (listener) =>
      subscribe<ExternalChange>(
        IpcPushChannels.fsExternalChange,
        listener,
      ),
  },

  fs: {
    readDirectory: (pathValue) => invoke(IpcChannels.fsReadDir, pathValue),
    readFile: (pathValue) => invoke(IpcChannels.fsReadFile, pathValue),
    openFileDialog: () => invoke(IpcChannels.fsOpenFile),
    readExternal: (grantId) => invoke(IpcChannels.fsReadExternal, grantId),
    writeExternal: (grantId, content, expectedMtimeMs) =>
      invoke(IpcChannels.fsWriteExternal, grantId, content, expectedMtimeMs),
    writeFile: (pathValue, content, expectedMtimeMs) =>
      invoke(IpcChannels.fsWriteFile, pathValue, content, expectedMtimeMs),
    saveAs: (suggestedPath, content) =>
      invoke(IpcChannels.fsSaveAs, suggestedPath, content),
    createFile: (pathValue) => invoke(IpcChannels.fsCreateFile, pathValue),
    createFolder: (pathValue) => invoke(IpcChannels.fsCreateFolder, pathValue),
    rename: (pathValue, newName) =>
      invoke(IpcChannels.fsRename, pathValue, newName),
    delete: (pathValue) => invoke(IpcChannels.fsDelete, pathValue),
    syncOpenFiles: (paths) => invoke(IpcChannels.fsSyncOpenFiles, paths),
  },

  search: {
    query: (requestId, mode, pattern) =>
      invoke(IpcChannels.searchQuery, requestId, mode, pattern),
    cancel: (requestId) => invoke(IpcChannels.searchCancel, requestId),
    onResults: (listener) =>
      subscribe<SearchResults>(IpcPushChannels.searchResults, listener),
  },

  git: {
    status: () => invoke(IpcChannels.gitStatus),
    stage: (path) => invoke(IpcChannels.gitStage, path),
    unstage: (path) => invoke(IpcChannels.gitUnstage, path),
    discard: (path) => invoke(IpcChannels.gitDiscard, path),
    commit: (message) => invoke(IpcChannels.gitCommit, message),
    diff: (path, staged) => invoke(IpcChannels.gitDiff, path, staged),
    branches: () => invoke(IpcChannels.gitBranches),
    switchBranch: (name) => invoke(IpcChannels.gitSwitchBranch, name),
  },

  agent: {
    start: (task, providerId, model, approveCloudContext) =>
      invoke(
        IpcChannels.agentStart,
        task,
        providerId,
        model,
        approveCloudContext,
      ),
    cancel: (runId) => invoke(IpcChannels.agentCancel, runId),
    state: () => invoke(IpcChannels.agentState),
    approve: (runId, approvalId, approved) =>
      invoke(IpcChannels.agentApprove, runId, approvalId, approved),
    answerPlan: (runId, planId, decision, edits) =>
      invoke(IpcChannels.agentPlanAnswer, runId, planId, decision, edits),
    acceptProposal: (runId, proposalId) =>
      invoke(IpcChannels.agentAcceptProposal, runId, proposalId),
    rejectProposal: (runId, proposalId) =>
      invoke(IpcChannels.agentRejectProposal, runId, proposalId),
    acceptAll: (runId) => invoke(IpcChannels.agentAcceptAll, runId),
    rejectAll: (runId) => invoke(IpcChannels.agentRejectAll, runId),
    previewRevert: (runId, dirtyPaths) =>
      invoke(IpcChannels.agentRevertPreview, runId, dirtyPaths),
    revert: (runId, confirmedPaths, dirtyPaths) =>
      invoke(IpcChannels.agentRevert, runId, confirmedPaths, dirtyPaths),
    audit: () => invoke(IpcChannels.agentAudit),
    permissionSettings: () => invoke(IpcChannels.agentPermissionSettings),
    updatePermission: (category, allowed) =>
      invoke(IpcChannels.agentPermissionUpdate, category, allowed),
    setAllowAll: (enabled) => invoke(IpcChannels.agentAllowAll, enabled),
    onEvent: (listener) =>
      subscribe<{ runId: string; event: AgentEvent }>(
        IpcPushChannels.agentEvent,
        listener,
      ),
    onState: (listener) =>
      subscribe<AgentState>(IpcPushChannels.agentStateChanged, listener),
  },

  task: {
    list: () => invoke(IpcChannels.taskList),
    run: (name) => invoke(IpcChannels.taskRun, name),
    cancel: (taskId) => invoke(IpcChannels.taskCancel, taskId),
    onOutput: (listener) =>
      subscribe<TaskOutput>(IpcPushChannels.taskOutput, listener),
    onStatus: (listener) =>
      subscribe<TaskStatusEvent>(IpcPushChannels.taskStatus, listener),
  },

  ai: {
    providers: () => invoke(IpcChannels.aiProviders),
    models: (providerId) => invoke(IpcChannels.aiModels, providerId),
    status: (providerId) => invoke(IpcChannels.aiStatus, providerId),
    onStream: (listener) =>
      subscribe<{ requestId: string; event: AIStreamEvent }>(
        IpcPushChannels.aiStream,
        listener,
      ),
    chat: (requestId, providerId, model, messages, attachments, approved) =>
      invoke(
        IpcChannels.aiChat,
        requestId,
        providerId,
        model,
        messages,
        attachments,
        approved,
      ),
    cancel: (requestId) => invoke(IpcChannels.aiCancel, requestId),
    setKey: (providerId, key) => invoke(IpcChannels.aiSetKey, providerId, key),
    clearKey: (providerId) => invoke(IpcChannels.aiClearKey, providerId),
    conversations: () => invoke(IpcChannels.aiConversations),
    saveConversation: (conversation) =>
      invoke(IpcChannels.aiConversationSave, conversation),
    deleteConversation: (id) => invoke(IpcChannels.aiConversationDelete, id),
    updateProvider: (providerId, settings) =>
      invoke(IpcChannels.aiProviderUpdate, providerId, settings),
    confirmRemoteProvider: (providerId) =>
      invoke(IpcChannels.aiProviderConfirmRemote, providerId),
    removeProvider: (providerId) =>
      invoke(IpcChannels.aiProviderRemove, providerId),
    pickFiles: () => invoke(IpcChannels.aiPickFiles),
    previewContext: (attachments) =>
      invoke(IpcChannels.aiContextPreview, attachments),
  },

  terminal: {
    create: (cwd) => invoke(IpcChannels.terminalCreate, cwd),
    write: (sessionId, data) =>
      invoke(IpcChannels.terminalWrite, sessionId, data),
    resize: (sessionId, cols, rows) =>
      invoke(IpcChannels.terminalResize, sessionId, cols, rows),
    kill: (sessionId) => invoke(IpcChannels.terminalKill, sessionId),
    onData: (listener) => subscribe<TerminalData>(IpcPushChannels.terminalData, listener),
    onExit: (listener) => subscribe<TerminalExit>(IpcPushChannels.terminalExit, listener),
  },

  localModels: {
    catalog: () => invoke(IpcChannels.aiLocalModels),
    details: (model) => invoke(IpcChannels.aiLocalModelDetails, model),
    pull: (model, confirmed) =>
      invoke(IpcChannels.aiLocalModelPull, model, confirmed),
    cancelPull: (downloadId) =>
      invoke(IpcChannels.aiLocalModelCancelPull, downloadId),
    delete: (model) => invoke(IpcChannels.aiLocalModelDelete, model),
    unload: (model) => invoke(IpcChannels.aiLocalModelUnload, model),
    defaults: () => invoke(IpcChannels.aiLocalModelDefaults),
    setDefaults: (defaults) =>
      invoke(IpcChannels.aiLocalModelDefaultsSet, defaults),
    onProgress: (listener) =>
      subscribe<LocalDownloadProgress>(
        IpcPushChannels.aiLocalModelProgress,
        listener,
      ),
  },

  voice: {
    openSession: () => invoke(IpcChannels.voiceSessionOpen),
    closeSession: (sessionId) =>
      invoke(IpcChannels.voiceSessionClose, sessionId),
    settings: () => invoke(IpcChannels.voiceSettings),
    saveSettings: (settings) =>
      invoke(IpcChannels.voiceSettingsSet, settings),
    pickFile: (kind) => invoke(IpcChannels.voicePickFile, kind),
    transcribe: (sessionId, audio, cloudApproved) =>
      invoke(
        IpcChannels.voiceTranscribe,
        sessionId,
        audio,
        cloudApproved,
      ),
    cancelTranscription: () => invoke(IpcChannels.voiceCancel),
  },

};

contextBridge.exposeInMainWorld('nova', novaApi);
