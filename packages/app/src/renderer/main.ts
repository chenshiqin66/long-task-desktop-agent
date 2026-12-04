import {
  appendAskCard,
  appendMessage,
  applyMessageMedia,
  ensureMessageTime,
  removeTranscriptMessage,
  appendTaskNotice,
  appendReaskButton,
  CANCELLED_TURN_NOTICE,
  isCancelledNotice,
  appendPermissionCard,
  appendToolStep,
  refreshToolGroup,
  removeLastTranscriptNodes,
  escapeHtml,
  renderEmptyState,
  rerenderAllAssistantMarkdown,
  refreshStickyTurns,
  setRichText,
  setToolDetailContent,
  appendMessageMap,
  mediaSrcOf,
  type MediaSrc,
} from "./ui.js";
import type { MapPayload } from "./mapData.js";
import { defaultMediaFileName, parseDataUrl } from "../mediaExport.js";
import { beginRun, decideEvent, idleGate, type RunGate } from "./runEventGate.js";
import {
  discardStreamPaint,
  paintStream,
  resetStreamTarget as resetStreamPaintTarget,
  type StreamPaintEnv,
} from "./streamPaint.js";
import { EMPTY_TASK_PANEL, renderTaskPanel, type TaskPanelView } from "./taskPanelView.js";
import {
  isTaskPanelCloseTarget,
  taskPanelAfterLoad,
  taskPanelCloseAppliesAt,
  taskPanelOnToggleOpen,
} from "./taskPanelEvents.js";
import { attachSkillLibrary, attachSkillMenu, onSkillMenuKey } from "./skills.js";
import { attachMcpLibrary } from "./mcp.js";
import { attachModelsLibrary, composerKindOf, parseComposerKind } from "./models.js";
import {
  VIDEO_GEN_MODE_OPTIONS,
  defaultVideoModelOptions,
  type VideoGenMode,
  type VideoModelOptions,
} from "./videoModelForm.js";
import {
  DEFAULT_IMAGE_PRESET,
  defaultImageModelOptions,
  imageBackgroundForTurn,
  imageOptionsSummary,
  inferImagePresetFromModel,
  mergeImageOptions,
  parseImagePresetId,
  type ImageModelOptions,
} from "./imageModelForm.js";
import { showHomeLabelPrompt, showSettingsModal } from "./homeLabel.js";
import { escapeAction } from "./escapeKey.js";
import { installImageViewer, isImageViewerOpen } from "./imageViewer.js";
import { mountFavoriteFolders, mountMenuToggle, mountWorkbench, mountWorkbenchNav, type WorkbenchPage } from "./workbench.js";
import { mountBrowser } from "./browserView.js";
import { mountBrowserExplain, type BrowserExplain } from "./browserExplain.js";
import { EXPLAIN_DRAG_MIME } from "./explainDrag.js";
import { appendMemorySaved, mountMemoryPage, type MemoryTab } from "./memory.js";
import {
  plainError,
  type MemoryActionResult,
  type MemoryPageData,
  type MemorySavedEvent,
  type MemoryScope,
} from "./memoryView.js";
import { mountExplainPane, type ExplainPane } from "./explainPane.js";
import { paintSendButton } from "./sendButton.js";
import { createThinkingHint, thinkingComposerLabel, thinkingLabel } from "./thinkingHint.js";
import {
  MSG_RUN_STATUS_CLASS,
  assistantRunPhase,
  clearMessageRunStatus,
  hideMessageRunReasoning,
  isAssistantWaitPhase,
  paintMessageRunReasoning,
  paintMessageRunStatus,
  settleMessageRunReasoning,
  shouldShowRunReasoning,
} from "./runStatus.js";
import { paintAddButtons } from "./addButton.js";
import { sessionSidebarMark } from "./sessionSidebarMark.js";
import { installTooltips } from "./tooltip.js";
import { attachComposerResize } from "./composerResize.js";
import { attachComposerCollapse, type ComposerCollapse } from "./composerCollapse.js";
import { composerTasksButtonVisible, paintComposerToolbarVisibility } from "./composerToolVisibility.js";
import {
  MIC_DICTATION_STATUS,
  applyMicAsrTranscript,
  beginMicDictation,
  createMicDictationState,
  shouldClearDictationStatus,
} from "./micDictation.js";
import {
  bindQuestionBubbleToggle,
  expandTurnForQuestion,
  isQuestionFilterHidden,
  questionsOnly,
  setFilterState,
  setQuestionsOnly as setBoardQuestionsOnly,
} from "./questionsOnly.js";
import { mountQuestionNav } from "./questionNav.js";
import {
  planReaskComposerFill,
  readMessageComposerKind,
  stampMessageComposerKind,
} from "./reaskComposer.js";

type SubagentToolRow = {
  parent_tool_call_id: string;
  name: string;
  content: string;
  is_error: boolean;
  arguments?: string;
};

declare global {
  interface Window {
    agent: {
      getWorkspace(): Promise<string | null>;
      restoreWorkspace(): Promise<{
        active: string | null;
        paths: string[];
        labels: Record<string, string>;
        collapsed?: string[];
      }>;
      setWorkspaceExpanded(path: string, open: boolean): Promise<void>;
      addWorkspace(): Promise<{
        active: string | null;
        paths: string[];
        added: string;
        already: boolean;
      } | null>;
      activateWorkspace(path: string): Promise<string>;
      listWorkspaceSessions(path: string): Promise<Array<{ session_id: string; title?: string }>>;
      loadWorkspaceMessages(
        path: string,
        sessionId: string,
      ): Promise<
        Array<{
          id?: string;
          role: string;
          content: string;
          name?: string;
          is_error?: boolean;
          tool_call_id?: string;
          tool_call_arguments?: string;
          images?: Array<{ id?: string; mime?: string; path: string }>;
          videos?: Array<{ id?: string; mime?: string; path: string }>;
          audios?: Array<{ id?: string; mime?: string; path: string }>;
          map?: MapPayload;
          created_at?: string;
        }>
      >;
      loadWorkspaceSubagentSteps(
        path: string,
        sessionId: string,
      ): Promise<SubagentToolRow[]>;
      loadWorkspaceArtifacts(
        path: string,
        sessionId: string,
        part: StoreTab,
      ): Promise<Partial<{
        meta: Record<string, unknown>;
        messages: unknown[];
        traces: unknown[];
        context: unknown[];
      }>>;
      readWorkspaceImage(path: string, sessionId: string, relativePath: string): Promise<string>;
      readWorkspaceVideo(path: string, sessionId: string, relativePath: string): Promise<string>;
      readWorkspaceAudio(path: string, sessionId: string, relativePath: string): Promise<string>;
      renameWorkspaceSession(
        path: string,
        sessionId: string,
        title: string,
        opts?: { source?: "user" | "auto" },
      ): Promise<{ title?: string }>;
      deleteWorkspaceSession(path: string, sessionId: string): Promise<void>;
      openWorkspaceFolder(path: string): Promise<void>;
      renameWorkspace(path: string, name: string): Promise<{ path: string; labels: Record<string, string> }>;
      removeWorkspace(path: string): Promise<{
        paths: string[];
        active: string | null;
        labels: Record<string, string>;
      }>;
      createSession(title?: string, workspace?: string): Promise<{ session_id: string; title?: string }>;
      listSessions(): Promise<Array<{ session_id: string; title?: string; updated_at?: string }>>;
      loadMessages(sessionId: string): Promise<
        Array<{
          id?: string;
          role: string;
          content: string;
          name?: string;
          is_error?: boolean;
          tool_call_id?: string;
          tool_call_arguments?: string;
          images?: Array<{ id?: string; mime?: string; path: string }>;
          videos?: Array<{ id?: string; mime?: string; path: string }>;
          audios?: Array<{ id?: string; mime?: string; path: string }>;
          map?: MapPayload;
          created_at?: string;
        }>
      >;
      loadSubagentSteps(sessionId: string): Promise<SubagentToolRow[]>;
      loadTasks(sessionId: string): Promise<TaskPanelView>;
      loadWorkspaceTasks(path: string, sessionId: string): Promise<TaskPanelView>;
      loadSessionArtifacts(
        sessionId: string,
        part: StoreTab,
      ): Promise<Partial<{
        meta: Record<string, unknown>;
        messages: unknown[];
        traces: unknown[];
        context: unknown[];
      }>>;
      renameSession(
        sessionId: string,
        title: string,
        opts?: { source?: "user" | "auto" },
      ): Promise<{ session_id: string; title?: string }>;
      deleteSession(sessionId: string): Promise<void>;
      submit(
        sessionId: string,
        text: string,
        images?: Array<{ mime: string; base64: string }>,
        videos?: Array<{ mime: string; base64: string }>,
        workspace?: string,
        audios?: Array<{ mime: string; base64: string }>,
        options?: {
          video?: Partial<VideoModelOptions>;
          image?: Partial<ImageModelOptions>;
        },
      ): Promise<void>;
      replay(
        sessionId: string,
        text: string,
        images: Array<{ id: string; mime: string; path: string }>,
        videos?: Array<{ id: string; mime: string; path: string }>,
        workspace?: string,
        audios?: Array<{ id: string; mime: string; path: string }>,
        options?: {
          video?: Partial<VideoModelOptions>;
          image?: Partial<ImageModelOptions>;
        },
      ): Promise<void>;
      readSessionAudio(sessionId: string, relativePath: string): Promise<string>;
      readWorkspaceAudio(path: string, sessionId: string, relativePath: string): Promise<string>;
      asrMicStart(): Promise<{ ok: true }>;
      asrMicChunk(pcm: ArrayBuffer | Uint8Array): Promise<void>;
      asrMicStop(): Promise<void>;
      onAsrPartial(cb: (text: string) => void): () => void;
      onAsrFinal(cb: (text: string) => void): () => void;
      onAsrError(cb: (message: string) => void): () => void;
      onAsrClosed(cb: () => void): () => void;
      watchSession(sessionId: string | null, workspace?: string): Promise<void>;
      listSkills(): Promise<Array<{ name: string; description: string; enabled: boolean }>>;
      skillTokens(text: string): Promise<string[]>;
      installSkill(): Promise<{ name: string; description: string; enabled: boolean } | null>;
      setSkillEnabled(name: string, enabled: boolean): Promise<void>;
      uninstallSkill(name: string): Promise<void>;
      openSkillFolder(name: string): Promise<void>;
      listMcpServers(): Promise<{
        servers: Array<{
          name: string;
          label: string;
          enabled: boolean;
          autoAllow: boolean;
          transport: "stdio" | "http";
          summary: string;
          state: "disabled" | "connecting" | "connected" | "error";
          tools: Array<{ name: string; description?: string }>;
          error?: string;
          note?: string;
          command?: string;
          args?: string[];
          envKeys?: string[];
          cwd?: string;
        }>;
        fileError?: string;
      }>;
      addMcpServer(input: unknown): Promise<unknown>;
      updateMcpServer(name: string, input: unknown): Promise<unknown>;
      removeMcpServer(name: string): Promise<void>;
      setMcpEnabled(name: string, enabled: boolean): Promise<unknown>;
      setMcpAutoAllow(name: string, autoAllow: boolean): Promise<unknown>;
      reconnectMcpServer(name: string): Promise<unknown>;
      onMcpStatus(cb: (snapshot: {
        servers: Array<{ name: string }>;
        fileError?: string;
      }) => void): () => void;
      readSessionImage(sessionId: string, relativePath: string): Promise<string>;
      readSessionVideo(sessionId: string, relativePath: string): Promise<string>;
      cancel(sessionId?: string, workspace?: string): Promise<void>;
      explainLoad(
        workspace: string,
        sessionId: string,
      ): Promise<{ open: boolean; messages: Array<{ id?: string; role: string; content: string; name?: string; is_error?: boolean; tool_call_id?: string; tool_call_arguments?: string; images?: Array<{ path: string }>; videos?: Array<{ path: string }>; created_at?: string }> }>;
      explainSetOpen(workspace: string, sessionId: string, open: boolean): Promise<void>;
      explainSubmit(
        workspace: string,
        sessionId: string,
        text: string,
        images?: Array<{ mime: string; base64: string }>,
        sourceMessageIds?: string[] | null,
        videos?: Array<{ mime: string; base64: string }>,
      ): Promise<void>;
      explainCancel(): Promise<void>;
      explainReadImage(workspace: string, sessionId: string, relativePath: string): Promise<string>;
      explainReadVideo(workspace: string, sessionId: string, relativePath: string): Promise<string>;
      onExplainEvent(cb: (e: any) => void): () => void;
      respondPermission(requestId: string, decision: "allow" | "allow_once" | "deny"): Promise<boolean>;
      answerAsk(requestId: string, text: string): Promise<boolean>;
      getHomeInfo(): Promise<{
        path: string;
        key: string;
        label: string;
        decided: boolean;
        repoRoot: string | null;
        siblings: Array<{ key: string; path: string; label: string }>;
        needsLabel: boolean;
      }>;
      setHomeLabel(label: string): Promise<{
        path: string;
        key: string;
        label: string;
        decided: boolean;
        repoRoot: string | null;
        siblings: Array<{ key: string; path: string; label: string }>;
        needsLabel: boolean;
      }>;
      openHomeDir(): Promise<void>;
      getConfig(): Promise<any>;
      saveConfig(cfg: any): Promise<void>;
      getAmapKey(): Promise<string | null>;
      localTargetsExist(targets: string[]): Promise<Record<string, boolean>>;
      openExternal(target: string): Promise<{ ok: boolean; error?: string }>;
      browserShow(box: { x: number; y: number; width: number; height: number }): void;
      browserMove(box: { x: number; y: number; width: number; height: number }): void;
      browserHide(): void;
      browserSelect(id: string): void;
      browserNewTab(): void;
      browserOpenDeepseek(): void;
      browserCloseTab(id: string): void;
      browserBack(): void;
      browserForward(): void;
      browserReload(): void;
      browserGo(text: string): Promise<boolean>;
      onBrowserExplain(cb: (text: string) => void): () => void;
      onBrowserState(cb: (state: unknown) => void): () => void;
      addFavoriteFolder(): Promise<string[] | null>;
      removeFavoriteFolder(path: string): Promise<string[]>;
      reorderFavoriteFolders(paths: string[]): Promise<string[]>;
      memoryLoad(workspace: string | null): Promise<MemoryPageData>;
      memorySave(
        workspace: string | null,
        scope: MemoryScope,
        name: string,
        change: { description: string; body: string },
      ): Promise<MemoryActionResult>;
      memoryDelete(workspace: string | null, scope: MemoryScope, name: string): Promise<MemoryActionResult>;
      memoryUndo(workspace: string | null, scope: MemoryScope, journalId: string): Promise<MemoryActionResult>;
      memoryOpenDir(workspace: string | null, scope: MemoryScope): Promise<void>;
      memoryRevealInstructions(workspace: string | null, scope: MemoryScope): Promise<void>;
      setAutoMemory(on: boolean): Promise<void>;
      popupAppMenu(index: number, x: number, y: number): Promise<void>;
      setTaskbarPrompt(open: boolean, inView: boolean): Promise<void>;
      copyImage(payload: {
        dataUrl?: string;
        relativePath?: string;
        sessionId?: string;
        workspace?: string | null;
      }): Promise<{ ok: true }>;
      saveMedia(payload: {
        kind: "image" | "video";
        defaultName?: string;
        mime?: string;
        dataUrl?: string;
        relativePath?: string;
        sessionId?: string;
        workspace?: string | null;
      }): Promise<{ saved: boolean }>;
      onEvent(cb: (e: any) => void): () => void;
      onSkillsChanged(cb: () => void): () => void;
      onMemoryEvent(cb: (e: MemorySavedEvent) => void): () => void;
    };
  }
}

const messagesEl = document.getElementById("messages")!;
const treesEl = document.getElementById("workspace-trees")!;
const statusEl = document.getElementById("status")!;
const toastEl = document.getElementById("app-toast")!;
const inputEl = document.getElementById("input") as HTMLTextAreaElement;
const composerLockNote = document.getElementById("composer-lock-note") as HTMLElement;
const composerKindEl = document.getElementById("composer-kind") as HTMLElement;
const composerVideoChip = document.getElementById("composer-video-chip") as HTMLElement;
const composerVideoSummary = document.getElementById("composer-video-summary") as HTMLButtonElement;
const composerVideoPop = document.getElementById("composer-video-pop") as HTMLElement;
const composerImageChip = document.getElementById("composer-image-chip") as HTMLElement;
const composerImageSummary = document.getElementById("composer-image-summary") as HTMLButtonElement;
const composerImagePop = document.getElementById("composer-image-pop") as HTMLElement;
const btnNew = document.getElementById("btn-new") as HTMLButtonElement;
const btnSend = document.getElementById("btn-send") as HTMLButtonElement;
const btnImage = document.getElementById("btn-image") as HTMLButtonElement;
const btnVideo = document.getElementById("btn-video") as HTMLButtonElement;
const btnAudio = document.getElementById("btn-audio") as HTMLButtonElement;
const btnMic = document.getElementById("btn-mic") as HTMLButtonElement;
const btnTasks = document.getElementById("btn-tasks") as HTMLButtonElement;
const taskCountEl = document.getElementById("task-count")!;
const taskPanelEl = document.getElementById("task-panel")!;
const imageInput = document.getElementById("image-input") as HTMLInputElement;
const videoInput = document.getElementById("video-input") as HTMLInputElement;
const audioInput = document.getElementById("audio-input") as HTMLInputElement;
const composerEl = document.getElementById("composer")!;
const composerImages = document.getElementById("composer-images")!;
const mainTitle = document.getElementById("main-title")!;
const mainBar = document.getElementById("main-bar")!;
const viewTabs = document.getElementById("view-tabs")!;
const conversationEl = document.getElementById("conversation")!;
const permissionDock = document.getElementById("permission-dock")!;
const composerDock = document.querySelector(".composer-dock") as HTMLElement;
const storeDock = document.getElementById("store-dock")!;
const storeTabs = document.getElementById("store-tabs")!;
const logsBtn = document.getElementById("logs-tab") as HTMLButtonElement;
const questionsBtn = document.getElementById("questions-toggle") as HTMLButtonElement;
const storeView = document.getElementById("store-view")!;
const storeHint = document.getElementById("store-meta-hint")!;
const findBar = document.getElementById("find-bar")!;
const findInput = document.getElementById("find-input") as HTMLInputElement;
const findCount = document.getElementById("find-count")!;
const skillsPage = document.getElementById("skills-page") as HTMLElement;
const btnSkills = document.getElementById("btn-skills") as HTMLButtonElement;
const mcpPage = document.getElementById("mcp-page") as HTMLElement;
const btnMcp = document.getElementById("btn-mcp") as HTMLButtonElement;
const memoryPageEl = document.getElementById("memory-page") as HTMLElement;
const btnMemory = document.getElementById("btn-memory") as HTMLButtonElement;
const modelsPage = document.getElementById("models-page") as HTMLElement;
const btnConfig = document.getElementById("btn-config") as HTMLButtonElement;
const libraryHeadSlot = document.getElementById("library-head") as HTMLElement;
const composerModel = document.getElementById("composer-model") as HTMLSelectElement;
const composerModelEmpty = document.getElementById("composer-model-empty") as HTMLButtonElement;
const favoriteFolders = mountFavoriteFolders(
  document.getElementById("workbench-view") as HTMLElement,
  document.getElementById("folder-add") as HTMLButtonElement,
  document.getElementById("folder-note") as HTMLElement,
);
const memoryPage = mountMemoryPage(
  document.getElementById("memory-view") as HTMLElement,
  document.getElementById("memory-note") as HTMLElement,
  {
    workspace: () => activeWorkspace,
    knownWorkspaces: () => workspacePaths,
    workspaceLabel,
    openSession: (workspace, sessionId) => openMemorySource(workspace, sessionId),
  },
);
const browser = mountBrowser({
  tabs: document.getElementById("browser-tabs") as HTMLElement,
  form: document.getElementById("browser-bar") as HTMLFormElement,
  input: document.getElementById("browser-address") as HTMLInputElement,
  back: document.getElementById("browser-back") as HTMLButtonElement,
  forward: document.getElementById("browser-forward") as HTMLButtonElement,
  reload: document.getElementById("browser-reload") as HTMLButtonElement,
  host: document.getElementById("browser-host") as HTMLElement,
  empty: document.getElementById("browser-empty") as HTMLElement,
  deepseek: document.getElementById("browser-open-deepseek") as HTMLButtonElement,
  api: () => window.agent,
});
const workbenchNav = mountWorkbenchNav({
  nav: document.getElementById("workbench-nav") as HTMLElement,
  stage: document.getElementById("workbench-stage") as HTMLElement,
  title: document.getElementById("workbench-title") as HTMLElement,
  onShow: (page) => reloadWorkbenchPage(page),
});
const workbench = mountWorkbench(
  document.getElementById("btn-workbench") as HTMLButtonElement,
  document.getElementById("workbench-sheet") as HTMLElement,
  document.getElementById("workbench-close") as HTMLButtonElement,
  () => reloadWorkbenchPage(workbenchNav.current()),
  () => {
    browser.hide();
    browserExplain?.leave();
  },
);
mountMenuToggle(
  document.getElementById("browser-menu-toggle") as HTMLButtonElement,
  document.getElementById("workbench-sheet") as HTMLElement,
);
/** Set once the explain pane exists, further down. The browser page borrows that pane. */
let browserExplain: BrowserExplain | null = null;

paintAddButtons();
installTooltips();
attachComposerResize(
  composerEl,
  inputEl,
  composerEl.querySelector(".composer-resize") as HTMLElement,
);


function reloadWorkbenchPage(page?: WorkbenchPage): void {
  // A web page is a native view over the window: it shows on its own page and nowhere else.
  if (page === "browser") {
    browserExplain?.enter();
    browser.show();
    return;
  }
  browser.hide();
  browserExplain?.leave();
  void favoriteFolders.reload().catch((err: unknown) => {
    const note = document.getElementById("folder-note");
    if (!note) return;
    note.hidden = false;
    note.textContent = err instanceof Error ? err.message : "读不到常用文件夹";
  });
}

async function openMemorySource(workspace: string, sessionId: string): Promise<string | null> {
  let title = "";
  try {
    const found = (await window.agent.listWorkspaceSessions(workspace)).find((session) => session.session_id === sessionId);
    if (!found) return "这条会话已经不在了";
    title = found.title ?? "";
  } catch (err) {
    return plainError(err);
  }
  await showSession(workspace, sessionId, title);
  return null;
}
const skillMenu = document.getElementById("skill-menu") as HTMLElement;
const pageCtxMenu = document.getElementById("page-ctx-menu")!;
const pageCtxCopy = pageCtxMenu.querySelector('[data-ctx="copy"]') as HTMLButtonElement;
const pageCtxSave = pageCtxMenu.querySelector('[data-ctx="save"]') as HTMLButtonElement;
const pageCtxExplain = pageCtxMenu.querySelector('[data-ctx="explain"]') as HTMLButtonElement;
let explainApi: ExplainPane | null = null;
let ctxSource: "main" | "explain" | "file" = "main";
type CtxMedia =
  | { kind: "image"; img: HTMLImageElement }
  | { kind: "video"; video: HTMLVideoElement };
let ctxMedia: CtxMedia | null = null;

let currentSessionId: string | null = null;
let taskPanel: TaskPanelView = { ...EMPTY_TASK_PANEL };
let selectedTaskBatch: number | null = null;
let taskPanelOpen = false;
let taskLoad = 0;
let currentSessionTitle = "";
let hasWorkspace = false;
let workspacePaths: string[] = [];
let workspaceLabels: Record<string, string> = {};
/**
 * The sidebar-selected workspace: its row is lit, 新建 creates sessions in it, and the main process's
 * default workspace follows it. Not necessarily the workspace of the session on screen (see viewWorkspace).
 */
let activeWorkspace: string | null = null;
/** Workspace of the session currently shown. May differ while another workspace's turn is running. */
let viewWorkspace: string | null = null;
const workspaceExpanded = new Map<string, boolean>();
const MAX_PENDING_IMAGES = 4;
/** Raised when the composer model is 生视频 · 参考素材 (MiniMax r2va caps). */
const MAX_PENDING_IMAGES_VIDEO_REF = 9;
const MAX_PENDING_VIDEOS = 1;
const MAX_PENDING_VIDEOS_VIDEO_REF = 3;
const MAX_PENDING_AUDIOS = 1;
const MAX_PENDING_AUDIOS_VIDEO_REF = 3;
const MAX_IMAGE_EDGE = 1600;
const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
type PendingImage = { previewUrl: string; mime: "image/png" | "image/jpeg"; base64: string };
type PendingVideo = { previewUrl: string; mime: "video/mp4" | "video/webm" | "video/quicktime"; base64: string };
type PendingAudio = {
  previewUrl: string;
  mime: "audio/mpeg" | "audio/wav" | "audio/webm" | "audio/mp4" | "audio/ogg";
  base64: string;
};
type ComposerDraft = { text: string; images: PendingImage[]; videos: PendingVideo[]; audios: PendingAudio[] };
/** Folds the main box to one row until it is used. Set once the box is wired up; see below. */
let composerCollapse: ComposerCollapse | null = null;
let pendingImages: PendingImage[] = [];
let pendingVideos: PendingVideo[] = [];
let pendingAudios: PendingAudio[] = [];
let hasAsrModel = false;
let micListening = false;
let micStream: MediaStream | null = null;
let micAudioCtx: AudioContext | null = null;
let micProcessor: ScriptProcessorNode | null = null;
const micDictation = createMicDictationState();
let unsubAsr: Array<() => void> = [];
/** Drafts belong to one page: the blank「新建会话」page, or one session. Not the global box. */
const composerDrafts = new Map<string, ComposerDraft>();
/**
 * Composer kind per session page (incl. blank「新建会话」). Missing → Chat.
 * Only lives for this run, same idea as questionsOnly.
 */
const composerKindByView = new Map<string, "text" | "image" | "tts" | "video">();
/** One rendered transcript per opened session. Switching reattaches it instead of parsing again. */
const SESSION_VIEW_LIMIT = 8;
/** `questionsOnly`: the session's own "只看用户问题" state, so switching sessions does not carry it over. */
type StashedSessionView = { holder: HTMLElement; scrollTop: number; followTail: boolean; questionsOnly: boolean };
const sessionViews = new Map<string, StashedSessionView>();
const sessionLoads = new Map<string, Promise<void>>();
let statusIsRun = false;
/**
 * The main agent is working and not waiting for you: the composer is folded to one row and its
 * placeholder carries the phase ("思考中……"), so the status line above it stays hidden.
 * Asking (`ask_user`) opens it again; stopping unfolds to the normal placeholder (still disabled).
 */
let composerThinking = false;
const thinkingHint = createThinkingHint(inputEl);
let creatingSession = false;

type RunPrompt =
  | { kind: "permission"; requestId: string; tool: string; summary: string; command?: string; once?: boolean }
  | { kind: "ask"; requestId: string; question: string; options: string[] };

/** Paint state for one live session. Several of these can stream at once. */
type RunPaint = {
  workspace: string;
  sessionId: string;
  gate: RunGate;
  liveStatus: string;
  stopRequested: boolean;
  wakeAcceptsInput: boolean;
  pendingAsk: { requestId: string } | null;
  prompt: RunPrompt | null;
  /** Pool still holds this session, including a deferred subagent after the turn. */
  slotHeld: boolean;
  streamBuffer: string;
  streamingEl: HTMLElement | null;
  streamRaf: number;
  reasoningBuffer: string;
  currentRequestHasVisible: boolean;
  openToolDetail: HTMLElement | null;
  openTools: Map<string, HTMLElement>;
  toolStepNodes: Map<string, HTMLElement>;
  nestedTails: Map<string, HTMLElement>;
  generatedImages?: Array<{ id?: string; mime?: string; path: string }>;
  generatedVideos?: Array<{ id?: string; mime?: string; path: string }>;
  generatedAudios?: Array<{ id?: string; mime?: string; path: string }>;
  generatedMessageId?: string;
  generatedFill?: Promise<void>;
};

const runs = new Map<string, RunPaint>();
/** session_idle already dropped this key. Late events must not light the spinner again. */
const releasedRuns = new Set<string>();
/** Set while an event is being painted, so tool maps belong to that session. */
let drawing: RunPaint | null = null;

function runKeyOf(workspace: string, sessionId: string): string {
  return sessionViewKey(workspace, sessionId) ?? "";
}

function ensureRun(workspace: string, sessionId: string): RunPaint {
  const key = runKeyOf(workspace, sessionId);
  const found = runs.get(key);
  if (found) return found;
  const created: RunPaint = {
    workspace,
    sessionId,
    gate: idleGate(),
    liveStatus: "",
    stopRequested: false,
    wakeAcceptsInput: false,
    pendingAsk: null,
    prompt: null,
    slotHeld: false,
    streamBuffer: "",
    streamingEl: null,
    streamRaf: 0,
    reasoningBuffer: "",
    currentRequestHasVisible: false,
    openToolDetail: null,
    openTools: new Map(),
    toolStepNodes: new Map(),
    nestedTails: new Map(),
  };
  runs.set(key, created);
  return created;
}

function pageRun(): RunPaint | null {
  if (!currentSessionId) return null;
  const workspace = viewWorkspace ?? activeWorkspace;
  if (!workspace) return null;
  return runs.get(runKeyOf(workspace, currentSessionId)) ?? null;
}

function dropRun(workspace: string | null, sessionId: string | null): void {
  if (!workspace || !sessionId) return;
  const run = runs.get(runKeyOf(workspace, sessionId));
  if (run?.streamRaf) cancelAnimationFrame(run.streamRaf);
  runs.delete(runKeyOf(workspace, sessionId));
}

function sessionStillHeld(run: RunPaint | undefined): boolean {
  return Boolean(run && (run.gate.isRunning || run.slotHeld));
}

function releaseHeldRun(workspace: string, sessionId: string): void {
  const key = runKeyOf(workspace, sessionId);
  const run = runs.get(key);
  if (run?.gate.isRunning) return;
  releasedRuns.add(key);
  dropRun(workspace, sessionId);
  updateChrome();
  void refreshSessions();
}

function workspaceHasRun(path: string): boolean {
  for (const run of runs.values()) {
    if (sessionStillHeld(run) && sameWorkspace(run.workspace, path)) return true;
  }
  return false;
}

function sessionRun(workspace: string, sessionId: string): RunPaint | undefined {
  return runs.get(runKeyOf(workspace, sessionId));
}

const FILE_TABS = ["meta", "messages", "trace", "context"] as const;
type StoreTab = (typeof FILE_TABS)[number];
type MainView = "chat" | StoreTab;

function isFileTab(value: string | undefined): value is StoreTab {
  return !!value && (FILE_TABS as readonly string[]).includes(value);
}
let activeView: MainView = "chat";
/** Keep the transcript pinned to the latest line until the user scrolls up to read. */
let followTail = true;
let tailAnchor = 0;
let skillsPageOpen = false;
let mcpPageOpen = false;
let memoryPageOpen = false;
let modelsPageOpen = false;
let activeStoreTab: StoreTab = "meta";
let sessionArtifacts: {
  sessionId: string;
  workspace: string | null;
  meta: Record<string, unknown> | null;
  messages: unknown[] | null;
  traces: unknown[] | null;
  context: unknown[] | null;
} | null = null;
let storeDockEpoch = 0;
let storeLoading = false;
const storeInflight = new Map<string, object>();
let sessionListEpoch = 0;
const STORE_STRING_PREVIEW = 1600;

const streamPaintEnv: StreamPaintEnv<HTMLElement> = {
  requestFrame: (callback) => requestAnimationFrame(callback),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
  render: (el, text) => {
    const stick = followTail && !!el.closest("#messages");
    setRichText(el, text, true);
    if (stick) revealTail();
  },
};

function cancelStreamRichPaint(run: RunPaint | null = drawing): void {
  if (run) discardStreamPaint(run, streamPaintEnv);
}

function distanceFromTail(): number {
  return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
}

let applyingTailScroll = false;

/** Jump to the latest line. Callers decide whether the user is still following. */
function revealTail(): void {
  if (conversationEl.hidden || activeView !== "chat") return;
  const previous = messagesEl.style.scrollBehavior;
  messagesEl.style.scrollBehavior = "auto";
  applyingTailScroll = true;
  messagesEl.scrollTop = messagesEl.scrollHeight;
  applyingTailScroll = false;
  messagesEl.style.scrollBehavior = previous;
  tailAnchor = messagesEl.scrollTop;
}

/** Grow the transcript, then stay put when the user has scrolled up to read. */
function keepTail(mutate: () => void): void {
  const stick = followTail;
  mutate();
  refreshStickyTurns(messagesEl);
  if (stick) revealTail();
}

function paintStreamRich(immediate = false, run: RunPaint | null = drawing): void {
  if (run) paintStream(run, streamPaintEnv, immediate);
}

/** Paints a still-pending frame before dropping it, so the tail of a reply is never lost. */
function resetStreamTarget(el: HTMLElement | null = null, run: RunPaint | null = drawing): void {
  if (run) resetStreamPaintTarget(run, streamPaintEnv, el);
}

/** Soft-truncate long strings so jsonl dumps stay readable in the dock. */
function previewForStore(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.length <= STORE_STRING_PREVIEW) return value;
    return `${value.slice(0, STORE_STRING_PREVIEW)}\n…(+${value.length - STORE_STRING_PREVIEW} chars)`;
  }
  if (Array.isArray(value)) return value.map((v) => previewForStore(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = previewForStore(v);
    }
    return out;
  }
  return value;
}

function formatStorePayload(data: unknown): string {
  try {
    return JSON.stringify(previewForStore(data), null, 2);
  } catch {
    return String(data);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function recordString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value : "";
}

/** Colorize a JSON string: keys teal, string values green, numbers amber. */
function highlightJsonHtml(json: string): string {
  const escaped = json.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return escaped.replace(
    /("(?:[^"\\]|\\.)*")(\s*:)?|\b(\d+)\b/g,
    (_m, str: string | undefined, colon: string | undefined, num: string | undefined) => {
      if (str) {
        return colon
          ? `<span class="json-key">${str}</span>${colon}`
          : `<span class="json-str">${str}</span>`;
      }
      return `<span class="json-num">${num}</span>`;
    },
  );
}

/** Pretty-print one message; paint user role + content lines in accent green. */
function formatMessageStoreHtml(msg: unknown): string {
  let json: string;
  try {
    json = JSON.stringify(previewForStore(msg), null, 2);
  } catch {
    return escapeHtml(String(msg));
  }
  const isUser = isRecord(msg) && msg.role === "user";
  if (!isUser) return highlightJsonHtml(json);
  return json
    .split("\n")
    .map((line) => {
      const t = line.trimStart();
      if (/^"role"\s*:\s*"user"\b/.test(t) || /^"content"\s*:\s*"/.test(t)) {
        return `<span class="store-user-line">${highlightJsonHtml(line)}</span>`;
      }
      return highlightJsonHtml(line);
    })
    .join("\n");
}

function storeJsonPre(item: unknown, highlightUser = false): HTMLPreElement {
  const pre = document.createElement("pre");
  pre.className = "context-entry-body";
  pre.innerHTML = highlightUser
    ? formatMessageStoreHtml(item)
    : highlightJsonHtml(formatStorePayload(item));
  return pre;
}

function storeTabButtons(): HTMLButtonElement[] {
  return Array.from(storeTabs.querySelectorAll(".store-tab")) as HTMLButtonElement[];
}

function setLogsAvailable(on: boolean): void {
  storeTabs.hidden = !on;
  logsBtn.hidden = !on;
  syncQuestionsToggle();
}

/** The filter belongs to the session page. It shows only while that title is selected. */
function syncQuestionsToggle(): void {
  questionsBtn.hidden = storeTabs.hidden || libraryOpen() || activeView !== "chat";
  paintQuestionsButton();
}

/** The button shows the open session's own state. */
function paintQuestionsButton(): void {
  const state = questionsOnly(messagesEl);
  questionsBtn.setAttribute("aria-pressed", state ? "true" : "false");
  const label = state ? "显示全部消息" : "只看用户问题";
  questionsBtn.title = label;
  questionsBtn.setAttribute("aria-label", label);
}

function clearLogsSelection(): void {
  logsBtn.classList.remove("active");
  logsBtn.setAttribute("aria-selected", "false");
  for (const tab of storeTabButtons()) {
    tab.classList.remove("active");
    tab.setAttribute("aria-selected", "false");
  }
}

/** The title and the log chip share the top row. File buttons live on the black page. */
function setMainView(view: MainView): void {
  if (view !== "chat" && storeTabs.hidden) view = "chat";
  activeView = view;
  const chatOn = view === "chat";
  mainTitle.classList.toggle("active", chatOn);
  mainTitle.setAttribute("aria-selected", chatOn ? "true" : "false");
  logsBtn.classList.toggle("active", !chatOn);
  logsBtn.setAttribute("aria-selected", !chatOn ? "true" : "false");
  for (const btn of storeTabButtons()) {
    const on = !chatOn && btn.dataset.storeTab === view;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  }
  if (view !== "chat") activeStoreTab = view;
  conversationEl.hidden = !chatOn;
  composerDock.hidden = !chatOn;
  if (!chatOn && document.activeElement === inputEl) inputEl.blur();
  storeDock.hidden = chatOn || storeTabs.hidden;
  viewTabs.classList.toggle("has-files", !storeTabs.hidden);
  if (!chatOn && isFileTab(view)) {
    if (currentSessionId) void refreshStorePart(currentSessionId, view);
    paintStoreView();
  }
  if (libraryOpen()) {
    coverStageWithSkills();
    mainTitle.classList.remove("active");
    mainTitle.setAttribute("aria-selected", "false");
    clearLogsSelection();
  }
  if (!findBar.hidden) runFind(true);
  else if (!conversationEl.hidden && followTail) revealTail();
  syncQuestionsToggle();
  syncTaskChrome();
}

function coverStageWithSkills(): void {
  conversationEl.hidden = true;
  composerDock.hidden = true;
  storeDock.hidden = true;
  mainBar.classList.add("is-covered");
  if (document.activeElement === inputEl) inputEl.blur();
  syncTaskChrome();
}

function libraryOpen(): boolean {
  return skillsPageOpen || mcpPageOpen || memoryPageOpen || modelsPageOpen;
}

/* Library pages (技能 / 连接 / 记忆 / 模型) lift their title row into the main bar
   while open, and put it back into the page on close. */
let libraryHeadHome: { el: HTMLElement; parent: Node; next: Node | null } | null = null;

function mountLibraryHead(page: HTMLElement): void {
  const head = page.querySelector<HTMLElement>(":scope > .skills-page-head");
  if (!head) return;
  if (libraryHeadHome?.el === head) {
    libraryHeadSlot.hidden = false;
    return;
  }
  unmountLibraryHead();
  libraryHeadHome = { el: head, parent: head.parentNode as Node, next: head.nextSibling };
  libraryHeadSlot.append(head);
  libraryHeadSlot.hidden = false;
}

function unmountLibraryHead(): void {
  const home = libraryHeadHome;
  libraryHeadHome = null;
  libraryHeadSlot.hidden = true;
  if (!home) return;
  if (home.next && home.next.parentNode === home.parent) home.parent.insertBefore(home.el, home.next);
  else home.parent.appendChild(home.el);
}

function clearMcpChrome(): void {
  mcpPageOpen = false;
  mcpPage.hidden = true;
  btnMcp.classList.remove("is-current");
  btnMcp.setAttribute("aria-pressed", "false");
}

function clearSkillsChrome(): void {
  skillsPageOpen = false;
  skillsPage.hidden = true;
  btnSkills.classList.remove("is-current");
  btnSkills.setAttribute("aria-pressed", "false");
}

function clearMemoryChrome(): void {
  memoryPageOpen = false;
  memoryPageEl.hidden = true;
  btnMemory.classList.remove("is-current");
  btnMemory.setAttribute("aria-pressed", "false");
}

function clearModelsChrome(): void {
  modelsPageOpen = false;
  modelsPage.hidden = true;
  btnConfig.classList.remove("is-current");
  btnConfig.setAttribute("aria-pressed", "false");
}

function leaveSkillsPage(): void {
  unmountLibraryHead();
  const open = libraryOpen();
  clearSkillsChrome();
  clearMcpChrome();
  clearMemoryChrome();
  clearModelsChrome();
  if (!open) return;
  mainBar.classList.remove("is-covered");
  syncHomeBar();
}

function closeSkillsPage(): void {
  if (!skillsPageOpen) return;
  leaveSkillsPage();
  setMainView(activeView);
}

function markLibraryButton(button: HTMLButtonElement): void {
  button.classList.add("is-current");
  button.setAttribute("aria-pressed", "true");
  mainTitle.classList.remove("active");
  mainTitle.setAttribute("aria-selected", "false");
  clearLogsSelection();
  coverStageWithSkills();
  syncHomeBar();
  syncQuestionsToggle();
}

function openSkillsPage(): void {
  clearMcpChrome();
  clearMemoryChrome();
  clearModelsChrome();
  skillsPageOpen = true;
  skillsPage.hidden = false;
  mountLibraryHead(skillsPage);
  markLibraryButton(btnSkills);
}

function closeMcpPage(): void {
  if (!mcpPageOpen) return;
  leaveSkillsPage();
  setMainView(activeView);
}

function openMcpPage(): void {
  clearSkillsChrome();
  clearMemoryChrome();
  clearModelsChrome();
  mcpPageOpen = true;
  mcpPage.hidden = false;
  mountLibraryHead(mcpPage);
  markLibraryButton(btnMcp);
}

function closeMemoryPage(): void {
  if (!memoryPageOpen) return;
  leaveSkillsPage();
  setMainView(activeView);
}

/** From the 已记住 line, or the sidebar 记忆 button. */
function openMemoryPage(tab?: MemoryTab): void {
  clearSkillsChrome();
  clearMcpChrome();
  clearModelsChrome();
  memoryPageOpen = true;
  memoryPageEl.hidden = false;
  mountLibraryHead(memoryPageEl);
  markLibraryButton(btnMemory);
  void memoryPage.open(tab ? { tab } : undefined);
}

function closeModelsPage(): void {
  if (!modelsPageOpen) return;
  leaveSkillsPage();
  setMainView(activeView);
}

function openModelsPage(): void {
  clearSkillsChrome();
  clearMcpChrome();
  clearMemoryChrome();
  modelsPageOpen = true;
  modelsPage.hidden = false;
  mountLibraryHead(modelsPage);
  markLibraryButton(btnConfig);
}

function paintStoreView(): void {
  if (!isFileTab(activeView)) return;
  const value = loadedStorePart(activeView);
  if (value == null) {
    storeView.textContent = "";
    storeHint.textContent = storeLoading ? "正在读取日志…" : "未加载会话数据";
    return;
  }
  if (activeView === "meta") {
    storeView.innerHTML = highlightJsonHtml(formatStorePayload(value));
    storeHint.textContent = "会话元数据 · JSON";
    return;
  }
  const file = activeView === "messages" ? "messages.jsonl" : activeView === "trace" ? "trace.jsonl" : "context.jsonl";
  const render =
    activeView === "messages" ? renderMessageEntry : activeView === "trace" ? renderTraceEntry : renderContextEntry;
  paintStoreEntries(value as unknown[], file, render);
}

/** One log row: leading number, a role pill, then the human-readable remainder. */
type StoreEntryParts = { index: number; role: string; rest: string; className: string };

function paintStoreEntries(
  items: unknown[],
  fileLabel: string,
  render: (item: unknown, index: number) => StoreEntryParts,
): void {
  storeHint.textContent = `${items.length} 条 · ${fileLabel} · 默认折叠`;
  storeView.replaceChildren();
  if (!items.length) return;
  const list = document.createElement("div");
  list.className = "context-list";
  items.forEach((item, index) => {
    const parts = render(item, index);
    const entry = document.createElement("details");
    entry.className = parts.className ? `context-entry ${parts.className}` : "context-entry";
    const summary = document.createElement("summary");

    const num = document.createElement("span");
    num.className = "entry-index";
    num.textContent = String(parts.index);
    summary.append(num);

    if (parts.role) {
      const pill = document.createElement("span");
      pill.className = "entry-role";
      pill.textContent = parts.role;
      summary.append(pill);
    }
    if (parts.rest) {
      const rest = document.createElement("span");
      rest.className = "entry-rest";
      rest.textContent = parts.rest;
      summary.append(rest);
    }

    const highlightUser = parts.className.includes("is-user") && fileLabel === "messages.jsonl";
    entry.append(summary, storeJsonPre(item, highlightUser));
    list.append(entry);
  });
  storeView.append(list);
}

function messageRecordParts(row: Record<string, unknown>, index: number): StoreEntryParts {
  const role = recordString(row, "role") || "未知";
  const name = recordString(row, "name");
  const who = name ? `${role} ${name}` : role;
  const flags: string[] = [];
  if (row.is_error === true) flags.push("错误");
  if (row.interrupted === true) flags.push("已中断");
  const images = Array.isArray(row.images) ? row.images.length : 0;
  if (images) flags.push(`${images} 张图`);
  const calls = toolCallNames(row.tool_calls);
  const content = recordString(row, "content");
  const preview = oneLinePreview(content);
  const tail = [preview, calls.join(", ")].filter(Boolean).join(" · ");
  return {
    index: index + 1,
    role: who,
    rest: [flags.join(" · "), tail].filter(Boolean).join(" · "),
    className: "",
  };
}

function renderMessageEntry(item: unknown, index: number): StoreEntryParts {
  if (!isRecord(item)) return { index: index + 1, role: "", rest: "无法解析", className: "" };
  const className =
    item.name === "task-notification" ? "is-notice" : item.role === "user" ? "is-user" : item.is_error === true ? "is-error" : "";
  return { ...messageRecordParts(item, index), className };
}

function traceRecordParts(row: Record<string, unknown>, index: number): StoreEntryParts {
  const type = recordString(row, "type") || "未知";
  const detail = isRecord(row.detail) ? row.detail : {};
  const bits: string[] = [];
  if (type === "llm_request") {
    const id = recordString(detail, "context_id") || recordString(row, "id");
    if (id) bits.push(`context_id ${id}`);
    if (typeof detail.message_count === "number") bits.push(`${detail.message_count} 条消息`);
    const model = recordString(detail, "model");
    if (model) bits.push(model);
    return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
  }
  if (type === "user_message") {
    if (typeof detail.content_chars === "number") bits.push(`${detail.content_chars} 字`);
    if (typeof detail.image_count === "number" && detail.image_count > 0) {
      bits.push(`${detail.image_count} 张图`);
    }
    return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
  }
  if (type === "llm_response" || type === "max_steps") {
    if (detail.interrupted === true) bits.push("已中断");
    const calls = toolCallNames(detail.tool_calls);
    const preview = oneLinePreview(recordString(detail, "content"));
    const tail = [preview, calls.join(", ")].filter(Boolean).join(" · ");
    if (tail) bits.push(tail);
    return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
  }
  if (type === "llm_error") {
    const preview = oneLinePreview(recordString(row, "error"));
    if (preview) bits.push(preview);
    return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
  }
  if (type === "tool_call") {
    const tool = recordString(detail, "tool");
    if (tool) bits.push(tool);
    bits.push("开始");
    return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
  }
  if (type === "tool_result") {
    const tool = recordString(detail, "tool");
    if (tool) bits.push(tool);
    if (typeof detail.duration_ms === "number") bits.push(formatDuration(detail.duration_ms));
    if (detail.denied === true) bits.push("已拒绝");
    else if (detail.cancelled === true) bits.push("已终止");
    else if (detail.is_error === true) bits.push("错误");
    const preview = oneLinePreview(recordString(detail, "content"));
    if (preview) bits.push(preview);
    return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
  }
  if (type === "cancel") bits.push("用户取消");
  return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
}

function renderTraceEntry(item: unknown, index: number): StoreEntryParts {
  if (!isRecord(item)) return { index: index + 1, role: "", rest: "无法解析", className: "" };
  const detail = isRecord(item.detail) ? item.detail : {};
  const className =
    item.type === "user_message"
      ? "is-user"
      : item.type === "llm_error" || (item.type === "tool_result" && detail.is_error === true)
        ? "is-error"
        : "";
  return { ...traceRecordParts(item, index), className };
}

function contextRecordParts(row: Record<string, unknown>, index: number): StoreEntryParts {
  const type = recordString(row, "type") || "未知";
  const bits: string[] = [];
  if (type === "tools") {
    const sha = recordString(row, "sha256");
    if (sha) bits.push(sha.slice(0, 12));
    if (Array.isArray(row.tools)) bits.push(`${row.tools.length} 个工具`);
    return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
  }
  if (type === "request") {
    const id = recordString(row, "id");
    if (id) bits.push(id);
    if (Array.isArray(row.messages)) bits.push(`${row.messages.length} 条消息`);
    const model = recordString(row, "model");
    if (model) bits.push(model);
    return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
  }
  return { index: index + 1, role: type, rest: bits.join(" · "), className: "" };
}

function renderContextEntry(item: unknown, index: number): StoreEntryParts {
  if (!isRecord(item)) return { index: index + 1, role: "", rest: "无法解析", className: "" };
  return contextRecordParts(item, index);
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} 毫秒`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} 秒`;
  return `${Math.round(ms / 1000)} 秒`;
}

function oneLinePreview(text: string, max = 48): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line) return "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function toolCallNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const call of value) {
    if (!call || typeof call !== "object") continue;
    const fn = (call as { function?: { name?: unknown } }).function;
    if (typeof fn?.name === "string" && fn.name) names.push(fn.name);
  }
  return names;
}

function setStoreTabLabel(name: StoreTab, text: string): void {
  const tab = storeTabs.querySelector(`[data-store-tab="${name}"]`);
  if (!(tab instanceof HTMLElement)) return;
  const label = tab.querySelector(".view-tab-label");
  if (label) label.textContent = text;
  else tab.textContent = text;
  // The tab already shows its name and count. A toast that repeats that text adds nothing.
  tab.removeAttribute("title");
  tab.removeAttribute("data-tip");
}

function resetStoreLabels(): void {
  for (const name of FILE_TABS) setStoreTabLabel(name, name);
}

function sameViewWorkspace(workspace: string | null): boolean {
  if (workspace == null) return viewWorkspace == null;
  return sameWorkspace(viewWorkspace, workspace);
}

/** The part already read for the session on screen. Null means it has not been read. */
function loadedStorePart(part: StoreTab): Record<string, unknown> | unknown[] | null {
  const bundle = sessionArtifacts;
  if (!bundle || bundle.sessionId !== currentSessionId || !sameViewWorkspace(bundle.workspace)) return null;
  if (part === "meta") return bundle.meta;
  if (part === "messages") return bundle.messages;
  if (part === "trace") return bundle.traces;
  return bundle.context;
}

function clearStoreCache(): void {
  storeDockEpoch += 1;
  storeInflight.clear();
  storeLoading = false;
  sessionArtifacts = null;
  storeView.textContent = "";
  storeHint.textContent = "";
  resetStoreLabels();
}

function hideStoreDock(): void {
  clearStoreCache();
  setLogsAvailable(false);
  setMainView("chat");
}

/** Read one log file. Opening a session does not call this. */
async function refreshStorePart(sessionId: string, part: StoreTab): Promise<void> {
  if (!sessionId || !window.agent?.loadSessionArtifacts) return;
  const workspace = viewWorkspace;
  if (loadedStorePart(part) != null && sessionArtifacts?.sessionId === sessionId && sameViewWorkspace(workspace)) return;
  const key = `${workspace ?? ""}\0${sessionId}\0${part}`;
  if (storeInflight.has(key)) return;
  const ticket = {};
  storeInflight.set(key, ticket);
  storeLoading = true;
  const epoch = storeDockEpoch;
  try {
    const piece =
      workspace && !sameWorkspace(workspace, activeWorkspace)
        ? await window.agent.loadWorkspaceArtifacts(workspace, sessionId, part)
        : await window.agent.loadSessionArtifacts(sessionId, part);
    if (epoch !== storeDockEpoch || currentSessionId !== sessionId || !sameViewWorkspace(workspace)) return;
    const bundle =
      sessionArtifacts && sessionArtifacts.sessionId === sessionId && sameViewWorkspace(sessionArtifacts.workspace)
        ? sessionArtifacts
        : {
            sessionId,
            workspace,
            meta: null,
            messages: null,
            traces: null,
            context: null,
          };
    sessionArtifacts = bundle;
    if (part === "meta") bundle.meta = piece.meta ?? {};
    else if (part === "messages") bundle.messages = piece.messages ?? [];
    else if (part === "trace") bundle.traces = piece.traces ?? [];
    else bundle.context = piece.context ?? [];
    const count =
      part === "messages"
        ? bundle.messages?.length
        : part === "trace"
          ? bundle.traces?.length
          : part === "context"
            ? bundle.context?.length
            : null;
    setStoreTabLabel(part, count == null ? part : `${part} (${count})`);
    setLogsAvailable(true);
    if (activeView === part) paintStoreView();
  } catch (err) {
    if (epoch !== storeDockEpoch || currentSessionId !== sessionId) return;
    const message = `加载失败：${errText(err)}`;
    if (activeView === "chat") setStatus(`会话文件加载失败：${errText(err)}`, true);
    else if (activeView === part) {
      storeView.textContent = message;
      storeHint.textContent = "";
    }
  } finally {
    if (storeInflight.get(key) === ticket) storeInflight.delete(key);
    storeLoading = storeInflight.size > 0;
  }
}

mainTitle.addEventListener("click", () => {
  leaveSkillsPage();
  setMainView("chat");
});
logsBtn.addEventListener("click", () => {
  if (logsBtn.hidden) return;
  // Read before leaving the skills page: coming from there is a first click, not a second one.
  const alreadyOnLogs = !libraryOpen() && activeView !== "chat";
  leaveSkillsPage();
  // A second click on 日志 while a log file is showing goes back to the session title.
  setMainView(alreadyOnLogs ? "chat" : activeStoreTab);
});
for (const btn of storeTabButtons()) {
  btn.addEventListener("click", () => {
    if (!isFileTab(btn.dataset.storeTab)) return;
    leaveSkillsPage();
    setMainView(btn.dataset.storeTab);
  });
}

/* ← / → follow the row the user is looking at, and each row cycles inside its own
   group only: the four log pages, the four library pages, the model categories,
   or the composer kinds. No group hands off to another one. */
const VIEW_CYCLE: MainView[] = [...FILE_TABS];
const LIBRARY_CYCLE: { isOpen: () => boolean; button: HTMLButtonElement }[] = [
  { isOpen: () => mcpPageOpen, button: btnMcp },
  { isOpen: () => skillsPageOpen, button: btnSkills },
  { isOpen: () => memoryPageOpen, button: btnMemory },
  { isOpen: () => modelsPageOpen, button: btnConfig },
];
/** Last slot reached with ↑ / ↓ in the workspace tree. */
let sessionNavIndex = -1;
/** Workspace under the keyboard cursor, so Enter can fold / unfold it. */
let sessionNavPath: string | null = null;
/** The tree only answers ↑ / ↓ after the user clicked into it. */
let treeKeysActive = false;
document.addEventListener("keydown", (ev) => {
  if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
  if (ev.key === "Enter") {
    // Enter on the folder under the keyboard cursor folds / unfolds it.
    const focus = document.activeElement;
    if (focus instanceof HTMLElement && focus !== document.body && !treesEl.contains(focus)) return;
    if (libraryOpen() || !findBar.hidden) return;
    if (document.querySelector("dialog[open], .image-viewer:not([hidden])")) return;
    const focusedRow = focus instanceof HTMLElement ? focus.closest<HTMLElement>(".workspace-path-row") : null;
    const path = focusedRow?.dataset.workspace ?? sessionNavPath;
    if (!path) return;
    ev.preventDefault();
    toggleWorkspaceList(path, workspaceExpanded.get(path) !== false);
    return;
  }
  const horizontal = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
  const vertical = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
  if (!horizontal && !vertical) return;
  if (!findBar.hidden) return;
  if (document.querySelector("dialog[open], .image-viewer:not([hidden])")) return;
  const el = document.activeElement;
  if (el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;

  if (vertical) {
    // ↑ / ↓ only once the tree has the cursor (clicked into it), so a stray press
    // while working elsewhere never swaps the session under the user.
    if (!treeKeysActive && !(el instanceof HTMLElement && el.closest("#workspace-trees"))) return;
    // ↑ / ↓ walk the whole tree — workspace rows and their sessions — wrapping at both ends.
    const rows = Array.from(treesEl.querySelectorAll<HTMLElement>(".workspace-path-row, .session-item"));
    if (rows.length < 2) return;
    let at = -1;
    const remembered = sessionNavIndex >= 0 ? rows[sessionNavIndex] : undefined;
    // Only trust the remembered slot while it is still the highlighted row.
    if (remembered && (remembered.classList.contains("active") || remembered.classList.contains("is-active"))) {
      at = sessionNavIndex;
    }
    if (at < 0) at = rows.findIndex((row) => row.classList.contains("active"));
    if (at < 0) at = rows.findIndex((row) => row.classList.contains("is-active"));
    if (at < 0) at = vertical > 0 ? -1 : 0;
    const nextIndex = (at + vertical + rows.length) % rows.length;
    const next = rows[nextIndex]!;
    ev.preventDefault();
    sessionNavIndex = nextIndex;
    next.scrollIntoView({ block: "nearest" });
    if (next.classList.contains("workspace-path-row")) {
      const path = next.dataset.workspace;
      sessionNavPath = path ?? null;
      // Select without folding, so the list keeps its shape for the next press.
      if (path) void selectWorkspace(path).catch(showStatusError);
      return;
    }
    sessionNavPath = null;
    next.querySelector<HTMLElement>(".session-label")?.click();
    return;
  }

  const step = horizontal;
  // On the 模型 page the category row owns the arrows only once focus is inside
  // the page; otherwise ← / → keep walking the library pages (so 模型 → 连接 wraps).
  const focusInModelsPage =
    modelsPageOpen && document.activeElement instanceof Element && document.activeElement.closest("#models-page") !== null;
  if (focusInModelsPage) {
    ev.preventDefault();
    modelsApi.cycleTab(step);
    return;
  }
  // 记忆 has its own two tabs; they answer once focus is inside that page.
  const focusInMemoryPage =
    memoryPageOpen && document.activeElement instanceof Element && document.activeElement.closest("#memory-page") !== null;
  if (focusInMemoryPage) {
    ev.preventDefault();
    memoryPage.cycleTab(step);
    return;
  }
  if (libraryOpen()) {
    const at = LIBRARY_CYCLE.findIndex((page) => page.isOpen());
    if (at < 0) return;
    ev.preventDefault();
    // Go through the sidebar button so the page loads its data, exactly as a click would.
    LIBRARY_CYCLE[(at + step + LIBRARY_CYCLE.length) % LIBRARY_CYCLE.length].button.click();
    return;
  }
  if (activeView === "chat") {
    // The kind row only answers once the cursor is on it (clicked one of the tabs).
    const onKindTab = el instanceof HTMLElement && el.closest(".composer-kind-tab") !== null;
    if (!onKindTab) return;
    const tabs = Array.from(composerKindEl.querySelectorAll<HTMLButtonElement>(".composer-kind-tab")).filter(
      (btn) => !btn.hidden && !btn.disabled,
    );
    const at = tabs.findIndex((btn) => parseComposerKind(btn.dataset.kind) === activeComposerKind);
    if (at >= 0 && tabs.length > 1) {
      const nextTab = tabs[(at + step + tabs.length) % tabs.length]!;
      ev.preventDefault();
      void setActiveComposerKind(parseComposerKind(nextTab.dataset.kind)).catch(showStatusError);
    }
    return;
  }
  if (storeTabs.hidden) return;
  const index = VIEW_CYCLE.indexOf(activeView);
  if (index < 0) return;
  const next = VIEW_CYCLE[(index + step + VIEW_CYCLE.length) % VIEW_CYCLE.length];
  if (next === activeView) return;
  ev.preventDefault();
  setMainView(next);
});

for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>("[data-app-menu]"))) {
  btn.addEventListener("click", () => {
    const index = Number(btn.dataset.appMenu);
    if (!Number.isInteger(index) || !window.agent?.popupAppMenu) return;
    const rect = btn.getBoundingClientRect();
    // Content-relative. Electron adds the window origin itself; adding
    // screenX/screenY again detaches the menu whenever the window is not at (0, 0).
    void window.agent.popupAppMenu(index, Math.round(rect.left), Math.round(rect.bottom));
  });
}
for (const el of Array.from(document.querySelectorAll<HTMLButtonElement>("#btn-settings, [data-settings]"))) {
  el.addEventListener("click", () => {
    void showSettingsModal().catch(showStatusError);
  });
}

function hidePageCtxMenu(): void {
  pageCtxMenu.hidden = true;
}

function selectionTextIn(root: HTMLElement): string {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return "";
  const range = sel.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const anchor =
    common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
  if (!anchor || !root.contains(anchor)) return "";
  return sel.toString();
}

function pageCopyText(): string {
  const root =
    ctxSource === "explain" && explainApi?.searchRoot()
      ? explainApi.searchRoot()!
      : activeView === "chat"
        ? messagesEl
        : storeView;
  const selected = selectionTextIn(root);
  if (selected) return selected;
  if (ctxSource === "file") return (storeView.textContent || "").trim();
  return (root.innerText || root.textContent || "").trim();
}

function selectedMessageIds(root: HTMLElement): string[] {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return [];
  const range = sel.getRangeAt(0);
  const ids: string[] = [];
  root.querySelectorAll<HTMLElement>(".msg[data-message-id]").forEach((node) => {
    if (!range.intersectsNode(node)) return;
    const id = node.dataset.messageId;
    if (id) ids.push(id);
  });
  return ids;
}

function conversationMediaFromTarget(target: EventTarget | null): CtxMedia | null {
  if (!(target instanceof Element)) return null;
  const imageBtn = target.closest(".msg-image-btn");
  if (imageBtn instanceof HTMLElement && imageBtn.closest(".msg-images")) {
    const img = imageBtn.querySelector("img");
    if (img instanceof HTMLImageElement) return { kind: "image", img };
  }
  const img = target.closest(".msg-images img");
  if (img instanceof HTMLImageElement) return { kind: "image", img };
  const video = target.closest(".msg-videos video");
  if (video instanceof HTMLVideoElement) return { kind: "video", video };
  return null;
}

function mediaElementOf(media: CtxMedia): HTMLImageElement | HTMLVideoElement {
  return media.kind === "image" ? media.img : media.video;
}

async function blobToDataUrl(blob: Blob): Promise<string | null> {
  return await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

function rasterizeImage(img: HTMLImageElement): string | null {
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  try {
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

async function resolveMediaDataUrl(el: HTMLImageElement | HTMLVideoElement): Promise<string | null> {
  const src = el.currentSrc || el.src;
  if (!src) return null;
  if (src.startsWith("data:")) return src;
  try {
    const res = await fetch(src);
    if (!res.ok) throw new Error("fetch failed");
    return await blobToDataUrl(await res.blob());
  } catch {
    return el instanceof HTMLImageElement ? rasterizeImage(el) : null;
  }
}

function flashCopied(): void {
  setStatus("已复制", true);
  window.setTimeout(() => {
    if (statusEl.textContent === "已复制") setStatus("", false);
  }, 1200);
}

function flashSaved(): void {
  setStatus("已保存", true);
  window.setTimeout(() => {
    if (statusEl.textContent === "已保存") setStatus("", false);
  }, 1200);
}

async function copyConversationImage(img: HTMLImageElement): Promise<void> {
  if (!window.agent?.copyImage) {
    setStatus("没有可复制的内容", true);
    return;
  }
  const relativePath = img.dataset.mediaPath;
  const sessionId = img.dataset.mediaSession;
  const workspace = img.dataset.mediaWorkspace || null;
  const dataUrl = relativePath && sessionId ? undefined : await resolveMediaDataUrl(img);
  if (!((relativePath && sessionId) || dataUrl)) {
    setStatus("没有可复制的内容", true);
    return;
  }
  await window.agent.copyImage({
    dataUrl: dataUrl ?? undefined,
    relativePath,
    sessionId,
    workspace,
  });
  flashCopied();
}

async function saveConversationMedia(media: CtxMedia): Promise<void> {
  if (!window.agent?.saveMedia) {
    setStatus(media.kind === "video" ? "没有可保存的视频" : "没有可保存的图片", true);
    return;
  }
  const el = mediaElementOf(media);
  const relativePath = el.dataset.mediaPath;
  const sessionId = el.dataset.mediaSession;
  const workspace = el.dataset.mediaWorkspace || null;
  let dataUrl: string | undefined;
  if (!(relativePath && sessionId)) {
    dataUrl = (await resolveMediaDataUrl(el)) ?? undefined;
    if (!dataUrl) {
      setStatus(media.kind === "video" ? "没有可保存的视频" : "没有可保存的图片", true);
      return;
    }
  }
  const result = await window.agent.saveMedia({
    kind: media.kind,
    relativePath,
    sessionId,
    workspace,
    dataUrl,
    mime: dataUrl ? parseDataUrl(dataUrl)?.mime : undefined,
    defaultName: defaultMediaFileName({
      relativePath,
      mime: dataUrl ? parseDataUrl(dataUrl)?.mime : undefined,
      kind: media.kind,
    }),
  });
  if (result?.saved) flashSaved();
}

async function copyPageContent(): Promise<void> {
  if (ctxMedia?.kind === "image") {
    try {
      await copyConversationImage(ctxMedia.img);
    } catch (err) {
      showStatusError(err);
    }
    return;
  }
  const text = pageCopyText();
  if (!text) {
    setStatus("没有可复制的内容", true);
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    flashCopied();
  } catch (err) {
    showStatusError(err);
  }
}

function showPageCtxMenu(clientX: number, clientY: number): void {
  pageCtxMenu.hidden = false;
  const pad = 6;
  const rect = pageCtxMenu.getBoundingClientRect();
  const x = Math.min(clientX, window.innerWidth - rect.width - pad);
  const y = Math.min(clientY, window.innerHeight - rect.height - pad);
  pageCtxMenu.style.left = `${Math.max(pad, x)}px`;
  pageCtxMenu.style.top = `${Math.max(pad, y)}px`;
}

function onPageContextMenu(ev: MouseEvent): void {
  const target = ev.target;
  if (!(target instanceof Node)) return;
  if (explainApi?.contains(target)) {
    if (target instanceof Element && target.closest("#explain-composer")) return;
    ctxSource = "explain";
  } else if (messagesEl.contains(target)) {
    ctxSource = "main";
  } else {
    ctxSource = "file";
  }
  ev.preventDefault();
  ctxMedia = conversationMediaFromTarget(ev.target);
  const root =
    ctxSource === "explain" && explainApi?.searchRoot()
      ? explainApi.searchRoot()!
      : ctxSource === "main"
        ? messagesEl
        : storeView;
  const selected = selectionTextIn(root).trim();
  const showExplain = ctxSource === "main" || ctxSource === "explain";
  pageCtxSave.hidden = !ctxMedia;
  pageCtxExplain.hidden = !showExplain;
  pageCtxExplain.disabled = !selected;
  showPageCtxMenu(ev.clientX, ev.clientY);
}

messagesEl.addEventListener("contextmenu", onPageContextMenu);
document.getElementById("explain-conversation")?.addEventListener("contextmenu", onPageContextMenu);
messagesEl.addEventListener(
  "scroll",
  () => {
    const top = messagesEl.scrollTop;
    if (applyingTailScroll) {
      tailAnchor = top;
      return;
    }
    // At the bottom again: follow. Any upward move away from it: the user is reading.
    if (distanceFromTail() <= 4) followTail = true;
    else if (top < tailAnchor - 1) followTail = false;
    tailAnchor = top;
  },
  { passive: true },
);
storeView.addEventListener("contextmenu", onPageContextMenu);
pageCtxCopy.addEventListener("click", (ev) => {
  ev.preventDefault();
  hidePageCtxMenu();
  void copyPageContent();
});
pageCtxSave.addEventListener("click", (ev) => {
  ev.preventDefault();
  const media = ctxMedia;
  hidePageCtxMenu();
  if (!media) return;
  void saveConversationMedia(media).catch(showStatusError);
});
pageCtxExplain.addEventListener("click", (ev) => {
  ev.preventDefault();
  const source = ctxSource;
  const root =
    source === "explain" && explainApi?.searchRoot()
      ? explainApi.searchRoot()!
      : messagesEl;
  const text = selectionTextIn(root);
  const ids = source === "main" ? selectedMessageIds(messagesEl) : null;
  hidePageCtxMenu();
  if (!text.trim() || !explainApi) return;
  explainApi.ask(text, source === "main" ? ids : null);
});

type ExplainDrag = { text: string; ids: string[] | null };
let explainDrag: ExplainDrag | null = null;

function dragTypesHave(ev: DragEvent, mime: string): boolean {
  const types = ev.dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === mime) return true;
  }
  return false;
}

function rememberExplainDrag(root: HTMLElement, fromMain: boolean, ev: DragEvent): void {
  if (ev.target instanceof Element && ev.target.closest("textarea, input, button")) return;
  const text = selectionTextIn(root).trim();
  if (!text || !ev.dataTransfer) return;
  const payload: ExplainDrag = { text, ids: fromMain ? selectedMessageIds(messagesEl) : null };
  explainDrag = payload;
  ev.dataTransfer.setData(EXPLAIN_DRAG_MIME, JSON.stringify(payload));
  ev.dataTransfer.setData("text/plain", text);
  ev.dataTransfer.effectAllowed = "copy";
}

function readExplainDrag(ev: DragEvent): ExplainDrag | null {
  const raw = ev.dataTransfer?.getData(EXPLAIN_DRAG_MIME);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ExplainDrag>;
      if (typeof parsed.text === "string" && parsed.text.trim()) {
        return { text: parsed.text, ids: Array.isArray(parsed.ids) ? parsed.ids.filter((id) => typeof id === "string") : null };
      }
    } catch {
      /* The in-memory copy from dragstart still applies. */
    }
  }
  return explainDrag;
}

function bindExplainDragSource(root: HTMLElement, fromMain: boolean): void {
  root.addEventListener("dragstart", (ev) => rememberExplainDrag(root, fromMain, ev));
}

bindExplainDragSource(messagesEl, true);
const explainConversation = document.getElementById("explain-conversation");
if (explainConversation) bindExplainDragSource(explainConversation, false);

const explainPane = document.getElementById("explain-pane");
explainPane?.addEventListener("dragover", (ev) => {
  if (!dragTypesHave(ev, EXPLAIN_DRAG_MIME)) return;
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
  explainPane.classList.add("is-explain-drop");
});
explainPane?.addEventListener("dragleave", (ev) => {
  const next = ev.relatedTarget;
  if (next instanceof Node && explainPane.contains(next)) return;
  explainPane.classList.remove("is-explain-drop");
});
explainPane?.addEventListener("drop", (ev) => {
  if (!dragTypesHave(ev, EXPLAIN_DRAG_MIME)) return;
  ev.preventDefault();
  explainPane.classList.remove("is-explain-drop");
  const payload = readExplainDrag(ev);
  explainDrag = null;
  if (!payload?.text.trim() || !explainApi) return;
  explainApi.ask(payload.text, payload.ids);
});
document.addEventListener("dragend", () => {
  explainDrag = null;
  explainPane?.classList.remove("is-explain-drop");
});
document.addEventListener("click", (ev) => {
  if (pageCtxMenu.hidden) return;
  const t = ev.target;
  if (t instanceof Node && pageCtxMenu.contains(t)) return;
  hidePageCtxMenu();
});
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape" || pageCtxMenu.hidden) return;
  ev.preventDefault();
  hidePageCtxMenu();
});
window.addEventListener("blur", hidePageCtxMenu);
window.addEventListener("resize", hidePageCtxMenu);
window.addEventListener("scroll", hidePageCtxMenu, true);

btnNew.disabled = true;
btnSend.disabled = true;

const PHASE_LABEL: Record<string, string> = {
  assembling: "整理上下文…",
  llm: "思考中……",
  tool: "执行工具…",
  awaiting_permission: "等待确认权限…",
  awaiting_user: "等你回答…",
  generating_image: "正在生成图片…",
  generating_video: "正在生成视频…",
  generating_speech: "正在合成语音…",
  transcribing: "正在转写音频…",
};

/** Electron wraps thrown errors as `Error invoking remote method '…': AgentError: …`. */
function errText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error|AgentError):\s*/, "");
}

function setStatus(text: string, busy = false, source: "page" | "run" = "page"): void {
  const folded = source === "run" && composerThinking && Boolean(text);
  statusEl.textContent = text || "";
  statusEl.hidden = !busy || !text || folded;
  statusIsRun = source === "run" && Boolean(text);
  if (folded) thinkingHint.show(thinkingLabel(text));
  syncHomeBar();
  syncFloatPad();
}


function runTranscriptHost(run: RunPaint): HTMLElement {
  const fromEl = run.streamingEl?.closest(".messages");
  if (fromEl instanceof HTMLElement) return fromEl;
  const onScreen = currentSessionId === run.sessionId && sameWorkspace(viewWorkspace, run.workspace);
  if (onScreen) return messagesEl;
  return ensureSessionView(runKeyOf(run.workspace, run.sessionId)).holder;
}

function runStatusTurn(run: RunPaint, host: HTMLElement): HTMLElement | null {
  const fromEl = run.streamingEl?.closest(".turn");
  if (fromEl instanceof HTMLElement) return fromEl;
  const turns = host.querySelectorAll(":scope > .turn");
  const last = turns[turns.length - 1];
  return last instanceof HTMLElement ? last : null;
}

function removeRunStatusMessage(msg: HTMLElement): void {
  const time = msg.nextElementSibling;
  if (time instanceof HTMLElement && time.classList.contains("msg-time")) time.remove();
  msg.remove();
}

/** Paint or clear the short status to the right of the robot. Never leaves a blank bubble. */
function generatingKindOf(msg: Element | null | undefined): "image" | "video" | "speech" | null {
  if (!(msg instanceof HTMLElement)) return null;
  if (msg.classList.contains("is-generating-image")) return "image";
  if (msg.classList.contains("is-generating-video")) return "video";
  if (msg.classList.contains("is-generating-speech")) return "speech";
  return null;
}

function runStatusBody(run: RunPaint, host: HTMLElement, turn = runStatusTurn(run, host)): HTMLElement | null {
  if (run.streamingEl?.isConnected && !generatingKindOf(run.streamingEl.closest(".msg"))) {
    return run.streamingEl;
  }
  const existing = turn?.querySelector(`:scope > .msg.assistant.${MSG_RUN_STATUS_CLASS} > .msg-body`);
  return existing instanceof HTMLElement ? existing : null;
}

function beginLlmReasoning(run: RunPaint, host = runTranscriptHost(run)): void {
  const body = runStatusBody(run, host);
  if (body) hideMessageRunReasoning(body);
  run.reasoningBuffer = "";
  run.currentRequestHasVisible = false;
}

function syncAssistantRunStatus(run: RunPaint, host = runTranscriptHost(run), ending = false): void {
  const hostMsg = run.streamingEl?.closest(".msg");
  const generating = generatingKindOf(hostMsg);
  const phase = assistantRunPhase({
    running: run.gate.isRunning && !ending,
    hasTools: run.toolStepNodes.size > 0,
    hasStreamText: Boolean(run.streamBuffer.trim()),
    stopping: run.stopRequested,
    asking: Boolean(run.pendingAsk),
    placeholder: Boolean(generating),
    generating,
  });
  const turn = runStatusTurn(run, host);
  const keep = run.streamingEl?.closest(".msg");
  const showReasoning = shouldShowRunReasoning({
    hasReasoningText: Boolean(run.reasoningBuffer.trim()),
    hasVisibleReply: run.currentRequestHasVisible,
  });
  if (ending && showReasoning) {
    const body = runStatusBody(run, host, turn);
    if (body) settleMessageRunReasoning(body, run.reasoningBuffer);
    return;
  }
  if (isAssistantWaitPhase(phase)) {
    let body = run.streamingEl;
    if (phase === "thinking" || phase === "tool") {
      if (!body || generatingKindOf(body.closest(".msg"))) {
        const existing = turn?.querySelector(`:scope > .msg.assistant.${MSG_RUN_STATUS_CLASS} > .msg-body`);
        body = existing instanceof HTMLElement ? existing : null;
      }
    }
    if (!body) return;
    paintMessageRunStatus(body, phase);
    if (showReasoning) paintMessageRunReasoning(body, run.reasoningBuffer);
    else hideMessageRunReasoning(body);
    return;
  }
  const nodes = turn
    ? turn.querySelectorAll(`:scope > .msg.assistant.${MSG_RUN_STATUS_CLASS}`)
    : host.querySelectorAll(`.msg.assistant.${MSG_RUN_STATUS_CLASS}`);
  for (const node of Array.from(nodes)) {
    if (!(node instanceof HTMLElement)) continue;
    const keepThis = keep instanceof HTMLElement && (node === keep || node.contains(keep));
    const empty = clearMessageRunStatus(node);
    if (empty && !keepThis) removeRunStatusMessage(node);
  }
}

/** Remember the running session's phase. Paint it only while that page is open. */
function showRunStatus(text: string, run: RunPaint | null = drawing): void {
  if (!run) return;
  run.liveStatus = text;
  syncAssistantRunStatus(run);
  if (!run.gate.isRunning || currentSessionId !== run.sessionId || !sameWorkspace(viewWorkspace, run.workspace)) {
    return;
  }
  setStatus(text, true, "run");
}

/** No open session: the title row is the home page the user asked to remove.
    A library page still needs the bar, since its title lives there. */
function syncHomeBar(): void {
  const home = !currentSessionId && storeTabs.hidden && !libraryOpen();
  mainTitle.hidden = home;
  mainBar.hidden = home;
}

function isWorkspaceRegistryFailure(err: unknown): boolean {
  const message = errText(err);
  return (
    message.includes("Unknown workspace") ||
    message.includes("Invalid workspace") ||
    message.includes("No workspace selected") ||
    message.includes("工作区未登记") ||
    message.includes("工作区路径无效") ||
    message.includes("工作区文件夹已不存在") ||
    message.includes("还没有工作区")
  );
}

function showStatusError(err: unknown): void {
  if (isWorkspaceRegistryFailure(err)) {
    showWorkspaceHint(err);
    return;
  }
  setStatus(errText(err), true);
}

function showChatError(err: unknown): void {
  if (isWorkspaceRegistryFailure(err)) {
    showWorkspaceHint(err);
    return;
  }
  const msg = errText(err);
  setStatus(msg, true);
  appendMessage(messagesEl, "error", msg);
}

let toastTimer = 0;
let workspaceResync: Promise<void> | null = null;
let workspaceResyncing = false;

/** Rigid preflight hints: toast only — never the transcript, status strip, or messages.jsonl. */
function showToast(text: string, ms = 1000): void {
  const msg = text.trim();
  if (!msg) return;
  toastEl.textContent = msg;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    if (toastEl.textContent === msg) {
      toastEl.hidden = true;
      toastEl.textContent = "";
    }
  }, ms);
}

function shakeComposer(): void {
  composerEl.classList.remove("is-shaking");
  // Restart the keyframes when the same hint fires again.
  void composerEl.offsetWidth;
  composerEl.classList.add("is-shaking");
  const clear = () => composerEl.classList.remove("is-shaking");
  composerEl.addEventListener("animationend", clear, { once: true });
}

function showPreflightHint(err: unknown): void {
  showToast(errText(err), 1000);
  shakeComposer();
}

/** Sidebar/config out of sync: toast + pull workspaces from disk (no sticky status / chat row). */
function showWorkspaceHint(err: unknown): void {
  const msg = errText(err);
  setStatus("", false);
  console.warn("[workspace]", msg);
  showToast(msg, 2000);
  if (workspaceResyncing) return;
  void resyncWorkspacesFromStore();
}

async function resyncWorkspacesFromStore(): Promise<void> {
  if (!window.agent?.restoreWorkspace) return;
  if (workspaceResync) return workspaceResync;
  workspaceResyncing = true;
  workspaceResync = (async () => {
    try {
      const restored = await window.agent.restoreWorkspace();
      workspacePaths = restored?.paths ?? [];
      workspaceLabels = restored?.labels ?? {};
      rememberWorkspaceFold(workspacePaths, restored?.collapsed ?? []);
      const nextActive = restored?.active ?? null;
      const activeOk =
        Boolean(activeWorkspace) &&
        workspacePaths.some((path) => sameWorkspace(path, activeWorkspace));
      if (!activeOk) {
        activeWorkspace = nextActive;
        hasWorkspace = Boolean(activeWorkspace);
      }
      const viewOk =
        Boolean(viewWorkspace) &&
        workspacePaths.some((path) => sameWorkspace(path, viewWorkspace));
      if (!viewOk) {
        currentSessionId = null;
        currentSessionTitle = "";
        viewWorkspace = activeWorkspace;
        messagesEl.innerHTML = "";
        setFilterState(messagesEl, false);
        hideStoreDock();
        syncEmptyState();
      }
      await refreshSessions();
      updateChrome();
    } catch (err) {
      setStatus(errText(err), true);
    } finally {
      workspaceResyncing = false;
      workspaceResync = null;
    }
  })();
  return workspaceResync;
}

function clearOpenTools(run: RunPaint | null = drawing): void {
  if (!run) return;
  run.openTools.clear();
  run.toolStepNodes.clear();
  run.nestedTails.clear();
  run.openToolDetail = null;
}

function toolRowKey(callId: string, parentId?: string): string {
  return parentId ? `${parentId}\n${callId}` : callId;
}

function stepWrap(body: HTMLElement): HTMLElement | null {
  const wrap = body.closest(".msg.tool-step");
  return wrap instanceof HTMLElement ? wrap : null;
}

function rowByToolCall(host: HTMLElement, callId: string, parentId?: string): HTMLElement | null {
  const nodes = host.querySelectorAll<HTMLElement>("[data-tool-call-id]");
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    if (node.dataset.toolCallId !== callId) continue;
    if ((node.dataset.parentToolCallId ?? "") !== (parentId ?? "")) continue;
    return node;
  }
  return null;
}

/** Where the next nested row goes. Maps are cleared when the parent turn ends; the DOM row stays. */
function anchorForParent(host: HTMLElement, parentId: string, run: RunPaint | null = drawing): HTMLElement | undefined {
  const fromTail = run?.nestedTails.get(parentId);
  if (fromTail?.isConnected) return fromTail;
  const fromMap = run?.toolStepNodes.get(parentId);
  if (fromMap?.isConnected) return fromMap;
  let last: HTMLElement | undefined;
  const nested = host.querySelectorAll<HTMLElement>("[data-parent-tool-call-id]");
  for (let i = 0; i < nested.length; i++) {
    const node = nested[i]!;
    if (node.dataset.parentToolCallId === parentId) last = node;
  }
  if (last) return last;
  return rowByToolCall(host, parentId) ?? undefined;
}

function toolCallTitle(name: string, argsJson: string): string {
  let hint = "";
  try {
    const args = JSON.parse(argsJson) as {
      path?: unknown;
      query?: unknown;
      queries?: unknown;
      command?: unknown;
      question?: unknown;
      description?: unknown;
    };
    const termText = [
      typeof args.query === "string" ? args.query : "",
      Array.isArray(args.queries) ? args.queries.map((term) => String(term)).filter(Boolean).join(", ") : "",
    ]
      .filter(Boolean)
      .join(", ");
    const scope = typeof args.path === "string" ? args.path.trim() : "";
    const search = [scope, termText].filter(Boolean).join(" ");
    const raw = String(search || args.question || args.command || args.description || "")
      .trim()
      .replace(/\s+/g, " ");
    if (raw) hint = raw.length > 36 ? `${raw.slice(0, 36)}…` : raw;
  } catch {
    hint = "";
  }
  return hint ? `调用 ${name} · ${hint}` : `调用 ${name}`;
}

function historyToolTitle(name: string, argsJson?: string): string {
  const live = toolCallTitle(name, argsJson ?? "{}");
  return live.startsWith("调用 ") ? `工具结果 · ${live.slice("调用 ".length)}` : `工具结果 · ${name}`;
}

function sameWorkspace(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const norm = (p: string) =>
    p.replace(/\//g, "\\").replace(/[\\/]+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

function workspaceLabel(path: string): string {
  const key = Object.keys(workspaceLabels).find((item) => item.toLowerCase() === path.toLowerCase());
  const custom = key ? workspaceLabels[key].trim() : "";
  return custom || folderName(path);
}

function updateChrome(): void {
  const sessionTitle = currentSessionId ? currentSessionTitle || "会话" : "";
  const titleLabel = mainTitle.querySelector(".view-tab-label");
  if (titleLabel) titleLabel.textContent = sessionTitle;
  else mainTitle.textContent = sessionTitle;
  syncHomeBar();
  const run = pageRun();
  const running = Boolean(run?.gate.isRunning);
  const asking = Boolean(run?.pendingAsk);
  const wakeHere = Boolean(run?.wakeAcceptsInput) && !asking;
  const wakeDraft =
    wakeHere &&
    (inputEl.value.trim().length > 0 ||
      pendingImages.length > 0 ||
      pendingVideos.length > 0 ||
      pendingAudios.length > 0);
  const canCompose = hasWorkspace && !asking && !creatingSession && (!running || wakeHere);
  const hasDraft =
    inputEl.value.trim().length > 0 ||
    pendingImages.length > 0 ||
    pendingVideos.length > 0 ||
    pendingAudios.length > 0;
  // Stop belongs to this session. Another session's turn does not lock this box.
  const stopHere = running && !asking && !wakeDraft;
  const stopping = stopHere && Boolean(run?.stopRequested);
  btnSend.disabled = stopping ? true : stopHere || asking ? false : !canCompose || !hasDraft;
  paintSendButton(btnSend, asking ? "answer" : stopping ? "stopping" : stopHere ? "stop" : "send", {
    sendNoun: COMPOSER_SEND_NOUN[activeComposerKind],
  });
  btnNew.disabled = !hasWorkspace || creatingSession;
  // A running turn uses readOnly so the box can be focused and opened; stopping still disables.
  composerThinking = running && !asking && !wakeHere && !stopping;
  inputEl.disabled = creatingSession || (running && !asking && !wakeHere && !composerThinking);
  inputEl.readOnly = composerThinking;
  composerEl.classList.remove("is-locked");
  composerEl.classList.remove("has-draft");
  composerLockNote.hidden = true;
  composerEl.classList.toggle("is-thinking", composerThinking);
  if (run) syncAssistantRunStatus(run);
  if (running && run?.liveStatus && !stopping) {
    setStatus(run.liveStatus, true, "run");
  }
  btnImage.disabled = !canCompose;
  btnVideo.disabled = !canCompose;
  btnAudio.disabled = !canCompose;
  btnMic.disabled = !canCompose || !hasAsrModel;
  btnMic.classList.toggle("is-listening", micListening);
  btnMic.setAttribute("aria-pressed", micListening ? "true" : "false");
  syncImageRemoveLock();
  syncLiveDock();
  syncTaskChrome();
  explainApi?.sync(currentSessionId, viewWorkspace ?? activeWorkspace);
  composerCollapse?.refresh();
  syncThinkingHint(run);
}

function syncThinkingHint(run: ReturnType<typeof pageRun> = pageRun()): void {
  if (composerThinking) {
    thinkingHint.show(
      thinkingComposerLabel(composerEl.classList.contains("is-collapsed"), run?.liveStatus),
    );
    if (statusIsRun && !statusEl.hidden) {
      statusEl.hidden = true;
      syncFloatPad();
    }
    return;
  }
  thinkingHint.hide();
  inputEl.placeholder = Boolean(run?.pendingAsk)
    ? "回答上面的问题… Enter 发送，Shift+Enter 换行"
    : COMPOSER_PLACEHOLDER[activeComposerKind];
}


function selectedBatchIndex(view: TaskPanelView): number {
  if (selectedTaskBatch != null && view.batches[selectedTaskBatch]) return selectedTaskBatch;
  return view.focusBatchIndex;
}

function paintTaskPanel(): void {
  renderTaskPanel(taskPanelEl, taskPanel, selectedBatchIndex(taskPanel));
}

function syncTaskChrome(): void {
  const chat = !composerDock.hidden && !libraryOpen();
  const hasTasks = taskPanel.rows.length > 0 || taskPanel.unreadable.length > 0;
  const showTasks = composerTasksButtonVisible(activeComposerKind, { chat, hasTasks });
  btnTasks.hidden = !showTasks;
  const open = showTasks && taskPanelOpen;
  taskPanelEl.hidden = !open;
  btnTasks.setAttribute("aria-expanded", open ? "true" : "false");
  const allComplete =
    taskPanel.rows.length > 0 && taskPanel.rows.every((row) => row.group === "completed");
  btnTasks.classList.toggle("is-attention", taskPanel.attention > 0);
  btnTasks.classList.toggle("is-complete", allComplete);
  taskCountEl.textContent = hasTasks ? taskPanel.progressLabel : "";
}

async function refreshTasks(): Promise<void> {
  const token = ++taskLoad;
  const sessionId = currentSessionId;
  if (!sessionId) {
    taskPanel = { ...EMPTY_TASK_PANEL };
    selectedTaskBatch = null;
    taskPanelOpen = false;
    syncTaskChrome();
    return;
  }
  const other = viewWorkspace && !sameWorkspace(viewWorkspace, activeWorkspace) ? viewWorkspace : null;
  try {
    const next = other
      ? await window.agent.loadWorkspaceTasks(other, sessionId)
      : await window.agent.loadTasks(sessionId);
    if (token !== taskLoad || sessionId !== currentSessionId) return;
    taskPanel = next;
    if (!next.rows.length && !next.unreadable.length) taskPanelOpen = false;
    if (taskPanelAfterLoad(taskPanelOpen) === "paint") paintTaskPanel();
    syncTaskChrome();
  } catch (err) {
    if (token !== taskLoad) return;
    showStatusError(err);
  }
}

function composerKey(workspace: string | null, sessionId: string | null): string {
  if (!sessionId) return "new";
  const dir = (workspace ?? "").replace(/[\\/]+$/, "").toLowerCase();
  return `session\0${dir}\0${sessionId}`;
}

function currentComposerKey(): string {
  if (!currentSessionId) return "new";
  return composerKey(viewWorkspace ?? activeWorkspace, currentSessionId);
}

function rememberComposer(): void {
  const key = currentComposerKey();
  const text = inputEl.value;
  if (!text && pendingImages.length === 0 && pendingVideos.length === 0 && pendingAudios.length === 0) {
    composerDrafts.delete(key);
    return;
  }
  composerDrafts.set(key, { text, images: pendingImages, videos: pendingVideos, audios: pendingAudios });
}

function restoreComposer(): void {
  const saved = composerDrafts.get(currentComposerKey());
  inputEl.value = saved?.text ?? "";
  pendingImages = saved?.images ?? [];
  pendingVideos = saved?.videos ?? [];
  pendingAudios = saved?.audios ?? [];
  renderPendingImages();
}

function forgetComposer(workspace: string | null, sessionId: string | null): void {
  const key = composerKey(workspace, sessionId);
  composerKindByView.delete(key);
  const draft = composerDrafts.get(key);
  if (!draft) return;
  if (pendingImages === draft.images) pendingImages = [];
  if (pendingVideos === draft.videos) pendingVideos = [];
  if (pendingAudios === draft.audios) pendingAudios = [];
  for (const image of draft.images) URL.revokeObjectURL(image.previewUrl);
  for (const video of draft.videos) URL.revokeObjectURL(video.previewUrl);
  for (const audio of draft.audios ?? []) URL.revokeObjectURL(audio.previewUrl);
  composerDrafts.delete(key);
}

function syncImageRemoveLock(): void {
  const locked = inputEl.disabled || inputEl.readOnly;
  composerImages.querySelectorAll("button").forEach((node) => {
    if (node instanceof HTMLButtonElement) node.disabled = locked;
  });
}

function sessionViewKey(workspace: string | null, sessionId: string | null): string | null {
  if (!sessionId) return null;
  return composerKey(workspace, sessionId);
}

function ensureSessionView(key: string): StashedSessionView {
  const existing = sessionViews.get(key);
  if (existing) {
    sessionViews.delete(key);
    sessionViews.set(key, existing);
    return existing;
  }
  const created: StashedSessionView = {
    holder: document.createElement("div"),
    scrollTop: 0,
    followTail: true,
    questionsOnly: false,
  };
  sessionViews.set(key, created);
  return created;
}

function evictSessionViews(keep: string | null): void {
  for (const key of sessionViews.keys()) {
    if (sessionViews.size <= SESSION_VIEW_LIMIT) return;
    const live = runs.get(key);
    if (key === keep || sessionStillHeld(live) || live?.prompt || sessionLoads.has(key)) continue;
    sessionViews.delete(key);
  }
}

function dropSessionView(workspace: string | null, sessionId: string | null): void {
  const key = sessionViewKey(workspace, sessionId);
  if (!key) return;
  sessionViews.delete(key);
  sessionLoads.delete(key);
}

function dropWorkspaceViews(workspace: string): void {
  const dir = workspace.replace(/[\\/]+$/, "").toLowerCase();
  const prefix = `session\0${dir}\0`;
  for (const key of [...sessionViews.keys()]) {
    if (!key.startsWith(prefix)) continue;
    sessionViews.delete(key);
    sessionLoads.delete(key);
  }
}

/** Move the open transcript into its buffer. An empty pane must not wipe a buffer already saved. */
function stashVisibleView(): void {
  const key = sessionViewKey(viewWorkspace ?? activeWorkspace, currentSessionId);
  if (!key) return;
  const entry = ensureSessionView(key);
  entry.questionsOnly = questionsOnly(messagesEl);
  if (!messagesEl.firstChild) return;
  entry.scrollTop = messagesEl.scrollTop;
  entry.followTail = followTail;
  entry.holder.replaceChildren();
  while (messagesEl.firstChild) entry.holder.appendChild(messagesEl.firstChild);
  evictSessionViews(key);
}

function mountStashedView(key: string): boolean {
  const entry = sessionViews.get(key);
  if (!entry || entry.holder.childNodes.length === 0) return false;
  ensureSessionView(key);
  messagesEl.replaceChildren();
  while (entry.holder.firstChild) messagesEl.appendChild(entry.holder.firstChild);
  followTail = entry.followTail;
  setFilterState(messagesEl, entry.questionsOnly);
  const previous = messagesEl.style.scrollBehavior;
  messagesEl.style.scrollBehavior = "auto";
  applyingTailScroll = true;
  messagesEl.scrollTop = followTail ? messagesEl.scrollHeight : entry.scrollTop;
  applyingTailScroll = false;
  messagesEl.style.scrollBehavior = previous;
  tailAnchor = messagesEl.scrollTop;
  return true;
}

function mountIfCached(workspace: string, sessionId: string): boolean {
  const key = sessionViewKey(workspace, sessionId);
  return Boolean(key && mountStashedView(key));
}

function markSessionListActive(workspace: string, sessionId: string): void {
  const items = treesEl.querySelectorAll<HTMLElement>(".session-item");
  for (let i = 0; i < items.length; i++) {
    const li = items[i]!;
    const on = li.dataset.sessionId === sessionId && sameWorkspace(li.dataset.workspace ?? null, workspace);
    li.classList.toggle("active", on);
  }
}

function syncEmptyState(): void {
  if (messagesEl.querySelector(".msg, .tool-step")) return;
  if (!hasWorkspace) renderEmptyState(messagesEl, "no-workspace");
  else if (!currentSessionId) renderEmptyState(messagesEl, "no-session");
  else renderEmptyState(messagesEl, "idle");
}

function clearPermissionDock(): void {
  const run = pageRun();
  if (run) dismissLivePrompt(run);
  else {
    permissionDock.innerHTML = "";
    permissionDock.hidden = true;
    syncTaskbarAttention();
  }
  updateChrome();
}

let taskbarPromptKey = "";

/** Tell the shell to blink when a card is waiting and this page is not showing it. */
function syncTaskbarAttention(): void {
  let open = false;
  let inView = false;
  for (const run of runs.values()) {
    if (!run.prompt) continue;
    open = true;
    if (promptOnScreen(run)) inView = true;
  }
  const key = `${open}:${inView}`;
  if (key === taskbarPromptKey) return;
  taskbarPromptKey = key;
  void window.agent.setTaskbarPrompt?.(open, inView);
}

function syncLiveDock(): void {
  const run = pageRun();
  const show = Boolean(run?.gate.isRunning && run.prompt && permissionDock.childElementCount > 0);
  permissionDock.hidden = !show;
  syncTaskbarAttention();
}

// Allow / deny removes the card without going through clearPermissionDock.
new MutationObserver(() => syncTaskbarAttention()).observe(permissionDock, { childList: true });

function askQuestion(argsJson: string | undefined): string {
  if (!argsJson) return "";
  try {
    const question = String(
      (JSON.parse(argsJson) as { question?: unknown }).question ?? "",
    ).trim();
    return question.length > 80 ? `${question.slice(0, 80)}…` : question;
  } catch {
    return "";
  }
}

async function answerPending(raw: string): Promise<void> {
  const text = raw.trim();
  const run = pageRun();
  if (!text || !run?.pendingAsk) return;
  const requestId = run.pendingAsk.requestId;
  inputEl.value = "";
  rememberComposer();
  clearPermissionDock();
  try {
    await window.agent.answerAsk(requestId, text);
  } catch (err) {
    showStatusError(err);
  }
}

function closeSessionMenus(): void {
  document.querySelectorAll<HTMLElement>(".session-menu-pop").forEach((el) => {
    el.hidden = true;
  });
  treesEl.querySelectorAll(".session-item.menu-open, .workspace-path-row.menu-open").forEach((el) => {
    el.classList.remove("menu-open");
  });
  treesEl.querySelectorAll('.session-menu-trigger[aria-expanded="true"]').forEach((el) => {
    el.setAttribute("aria-expanded", "false");
  });
}

const MENU_PLUS =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const MENU_FOLDER =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.8 4.2h4.1l1.2 1.4H14.2v6.8a.8.8 0 0 1-.8.8H2.6a.8.8 0 0 1-.8-.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
const MENU_PENCIL =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.4 2.8l3.8 3.8L5.6 14.2H1.8v-3.8z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M8.2 4l3.8 3.8" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
const MENU_TRASH =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.6h10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><path d="M6.2 4.5V3h3.6v1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M4.3 4.6l.6 8.2h6.2l.6-8.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';

// Workspace marker: a redrawn stack of items. Colored via currentColor so the
// active row paints it teal and the rest stay gray.
const WORKSPACE_ICON =
  '<svg class="workspace-icon" viewBox="0 0 1024 1024" aria-hidden="true">' +
  '<path d="M588.285495 14.94673C548.461674-5.118743 483.248887-5.118743 443.425066 14.94673L29.984186 221.692763c-39.875009 19.911911-39.875009 52.467117 0 72.379028l405.66039 202.855788c39.823821 19.911911 105.036608 19.911911 144.86043 0l413.440879-206.746033c39.875009-19.911911 39.875009-52.467117 0-72.379027zM1019.795538 731.417201a38.339386 38.339386 0 0 0-51.494556-17.14779L523.379833 936.729986a25.286591 25.286591 0 0 1-22.829594 0l-444.92115-222.460575A38.390573 38.390573 0 1 0 21.33351 783.167693l468.262618 233.977747a39.926196 39.926196 0 0 0 44.737815 0L1002.596561 783.167693a38.390573 38.390573 0 0 0 17.198977-51.750492z" fill="currentColor"/>' +
  '<path d="M1019.795538 475.480046a38.339386 38.339386 0 0 0-51.494556-17.147789L523.379833 680.792831a25.286591 25.286591 0 0 1-22.829594 0L55.629089 458.332257A38.390573 38.390573 0 1 0 21.33351 527.230539l468.262618 233.977746a39.926196 39.926196 0 0 0 44.737815 0L1002.596561 527.230539a38.390573 38.390573 0 0 0 17.198977-51.750493z" fill="currentColor"/>' +
  '</svg>';

// Session marker: a chat-bubble glyph from the design preview. Outline by
// default; the active session fills it solid and tints it teal.
const SESSION_ICON =
  '<svg class="session-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/></svg>';

function folderName(path: string): string {
  const parts = path.replace(/[/\\]+$/, "").split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function isDisplayName(name: string): boolean {
  return name.length > 0 && name.length <= 80 && !/[\r\n]/.test(name);
}

function menuRow(icon: string, label: string, onClick: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "session-menu-item workspace-menu-item";
  btn.setAttribute("role", "menuitem");
  btn.innerHTML = `${icon}<span></span>`;
  const span = btn.querySelector("span");
  if (span) span.textContent = label;
  btn.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    onClick();
  };
  return btn;
}

async function openWorkspaceMenu(
  path: string,
  trigger: HTMLButtonElement,
  pop: HTMLElement,
  row: HTMLElement,
  removeItem: HTMLButtonElement,
): Promise<void> {
  closeSessionMenus();
  if (!trigger.isConnected) return;
  removeItem.classList.add("is-disabled");
  removeItem.title = "正在确认有没有会话…";
  removeItem.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    closeSessionMenus();
    setStatus("正在确认有没有会话…", true);
  };
  document.body.appendChild(pop);
  pop.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
  row.classList.add("menu-open");
  placeSessionMenu(trigger, pop);
  let sessionCount = 0;
  try {
    sessionCount = (await window.agent.listWorkspaceSessions(path)).length;
  } catch {
    sessionCount = -1;
  }
  if (pop.hidden || !trigger.isConnected) return;
  const canRemove = sessionCount === 0;
  removeItem.classList.toggle("is-disabled", !canRemove);
  removeItem.title = canRemove ? "" : sessionCount > 0 ? "目录下还有会话，不能从列表移除" : "无法确认会话数量";
  removeItem.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    closeSessionMenus();
    if (!canRemove) {
      setStatus(removeItem.getAttribute("data-tip") ?? "", true);
      return;
    }
    void removeWorkspaceFromList(path);
  };
}

function startWorkspaceRename(path: string, pathBtn: HTMLButtonElement): void {
  const row = pathBtn.parentElement;
  if (!row || row.querySelector(".workspace-rename-input")) return;
  const current = workspaceLabel(path);
  const input = document.createElement("input");
  input.type = "text";
  input.className = "workspace-rename-input";
  input.value = current;
  input.setAttribute("aria-label", "显示名称");
  pathBtn.replaceWith(input);
  input.focus();
  input.select();
  let finished = false;
  const restore = () => {
    if (input.isConnected) input.replaceWith(pathBtn);
  };
  const finish = async (save: boolean) => {
    if (finished) return;
    finished = true;
    const next = input.value.trim();
    if (!save || !next || next === current) {
      restore();
      return;
    }
    if (!isDisplayName(next)) {
      finished = false;
      setStatus("显示名不能为空，也不能换行，最多 80 个字", true);
      input.focus();
      return;
    }
    try {
      const result = await window.agent.renameWorkspace(path, next);
      workspaceLabels = result.labels;
      await refreshSessions();
      updateChrome();
    } catch (err) {
      restore();
      showStatusError(err);
    }
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      void finish(true);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      void finish(false);
    }
  });
  input.addEventListener("blur", () => {
    void finish(true);
  });
}

async function removeWorkspaceFromList(path: string): Promise<void> {
  if (workspaceHasRun(path)) {
    setStatus("请先停止这个工作区里正在执行的会话", true);
    return;
  }
  try {
    const removedActive = path === activeWorkspace;
    const result = await window.agent.removeWorkspace(path);
    workspaceExpanded.delete(path);
    workspacePaths = result.paths;
    workspaceLabels = result.labels;
    activeWorkspace = result.active;
    hasWorkspace = Boolean(activeWorkspace);
    if (removedActive) {
      rememberComposer();
      dropWorkspaceViews(path);
      currentSessionId = null;
      viewWorkspace = result.active;
      currentSessionTitle = "";
      resetStreamTarget(null);
      clearOpenTools();
      clearPermissionDock();
      hideStoreDock();
      messagesEl.innerHTML = "";
      setFilterState(messagesEl, false);
      setMainView("chat");
      restoreComposer();
    }
    await refreshSessions();
    syncEmptyState();
    updateChrome();
    const where = result.active ? `当前工作区改为 ${workspaceLabel(result.active)}` : "列表里已经没有工作区";
    setStatus(`已从列表移除，文件夹还在原处。${where}`, true);
  } catch (err) {
    showStatusError(err);
  }
}

function mountWorkspaceTree(path: string, open: boolean): HTMLUListElement {
  const block = document.createElement("div");
  block.className = "workspace-tree";
  const row = document.createElement("div");
  row.className = "workspace-path-row";
  row.dataset.workspace = path;
  if (!open) row.classList.add("is-collapsed");
  if (path === activeWorkspace) row.classList.add("is-active");

  const pathBtn = document.createElement("button");
  pathBtn.type = "button";
  pathBtn.className = "workspace-path";
  const label = workspaceLabel(path);
  pathBtn.innerHTML = WORKSPACE_ICON;
  const labelText = document.createElement("span");
  labelText.className = "workspace-label";
  labelText.textContent = label;
  pathBtn.append(labelText);
  pathBtn.setAttribute("aria-expanded", open ? "true" : "false");
  pathBtn.setAttribute("aria-label", open ? `折叠 ${label}` : `展开 ${label}`);
  pathBtn.onclick = (ev) => {
    ev.preventDefault();
    // Clicking an unselected workspace selects it; the session on screen stays put.
    // An expanded one also folds once it is selected. A collapsed one just selects and expands.
    // Clicking the selected one folds/unfolds it.
    if (!sameWorkspace(path, activeWorkspace)) {
      const foldAfterSelect = open;
      void selectWorkspace(path)
        .then(() => {
          // selectWorkspace can refuse (e.g. while a new session is being created); then nothing folds.
          if (foldAfterSelect && sameWorkspace(path, activeWorkspace)) toggleWorkspaceList(path, true);
        })
        .catch(showStatusError);
      return;
    }
    toggleWorkspaceList(path, open);
  };

  const chevron = document.createElement("button");
  chevron.type = "button";
  chevron.className = "workspace-chevron-btn";
  chevron.setAttribute("aria-label", open ? "折叠会话" : "展开会话");
  chevron.innerHTML =
    '<svg class="workspace-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10 L8 6 L12 10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>';
  chevron.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    toggleWorkspaceList(path, open);
  };

  const more = document.createElement("button");
  more.type = "button";
  more.className = "workspace-more session-menu-trigger";
  more.setAttribute("aria-label", "工作区操作");
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  more.textContent = "⋯";

  const pop = document.createElement("div");
  pop.className = "session-menu-pop workspace-menu-pop";
  pop.setAttribute("role", "menu");
  pop.hidden = true;

  const newSessionItem = menuRow(MENU_PLUS, "新建会话", () => {
    closeSessionMenus();
    void openNewChatIn(path).catch(showStatusError);
  });
  const openFolder = menuRow(MENU_FOLDER, "打开文件夹", () => {
    closeSessionMenus();
    void window.agent.openWorkspaceFolder(path).catch(showStatusError);
  });
  const renameItem = menuRow(MENU_PENCIL, "重命名", () => {
    closeSessionMenus();
    startWorkspaceRename(path, pathBtn);
  });
  const removeItem = menuRow(MENU_TRASH, "从列表中移除", () => {
    /* replaced when the menu opens, after the session count is known */
  });
  pop.append(newSessionItem, openFolder, renameItem, removeItem);

  more.onclick = (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (!pop.hidden) {
      closeSessionMenus();
      return;
    }
    void openWorkspaceMenu(path, more, pop, row, removeItem);
  };

  const ul = document.createElement("ul");
  ul.className = "session-list";
  ul.hidden = !open;
  const runningHere = workspaceHasRun(path);
  if (runningHere && !open) row.append(sessionSpinner());
  row.append(pathBtn, more, chevron);
  block.append(row, ul);
  treesEl.appendChild(block);
  return ul;
}

/**
 * Select `path` in the sidebar: its row lights up, it expands, and 新建 creates sessions there.
 * The session on screen and the lit session row do not move.
 */
async function selectWorkspace(path: string): Promise<void> {
  if (creatingSession) {
    setStatus("正在新建会话，请稍后再切换工作区", true);
    return;
  }
  workspaceExpanded.set(path, true);
  void window.agent.setWorkspaceExpanded(path, true).catch(showStatusError);
  if (sameWorkspace(path, activeWorkspace)) {
    await refreshSessions();
    return;
  }
  const previous = activeWorkspace;
  // A blank chat belongs to the selected workspace, so it moves with the selection.
  // Its draft is saved under the old workspace first and restored under the new one.
  const onBlank = !currentSessionId && previous != null;
  if (onBlank) {
    viewWorkspace = viewWorkspace ?? previous;
    rememberComposer();
  }
  await window.agent.activateWorkspace(path);
  activeWorkspace = path;
  hasWorkspace = true;
  if (onBlank) {
    viewWorkspace = path;
    restoreComposer();
  }
  await refreshSessions();
  updateChrome();
}

/** 新建 in `path`: select it, then open a blank chat there. */
async function openNewChatIn(path: string): Promise<void> {
  await selectWorkspace(path);
  await showNewPage();
}

function toggleWorkspaceList(path: string, open: boolean): void {
  const next = !open;
  workspaceExpanded.set(path, next);
  void window.agent.setWorkspaceExpanded(path, next).catch(showStatusError);
  void refreshSessions();
}

function rememberWorkspaceFold(paths: string[], collapsed: string[]): void {
  const folded = new Set(collapsed.map((item) => item.replace(/[\\/]+$/, "").toLowerCase()));
  for (const path of paths) {
    workspaceExpanded.set(path, !folded.has(path.replace(/[\\/]+$/, "").toLowerCase()));
  }
}

function sessionSpinner(waiting = false): HTMLElement {
  const mark = document.createElement("span");
  mark.className = waiting ? "session-spinner is-waiting" : "session-spinner";
  mark.setAttribute("role", "img");
  mark.setAttribute("aria-label", waiting ? "等待确认" : "执行中");
  mark.innerHTML =
    '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.25" fill="none" stroke="currentColor" stroke-width="1.6" opacity="0.28"/><path d="M8 2.75a5.25 5.25 0 0 1 5.25 5.25" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  return mark;
}

function placeSessionMenu(trigger: HTMLElement, pop: HTMLElement): void {
  const anchor = trigger.getBoundingClientRect();
  const margin = 8;
  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  let left = anchor.right - width;
  let top = anchor.bottom + 4;
  if (left < margin) left = margin;
  if (left + width > window.innerWidth - margin) left = window.innerWidth - margin - width;
  if (top + height > window.innerHeight - margin) top = Math.max(margin, anchor.top - height - 4);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

async function refreshSessions(): Promise<void> {
  const epoch = ++sessionListEpoch;
  // Saved order is oldest-first. Show the latest addition at the top.
  // Names come back before the old list is removed, so a click does not blank the menu.
  const workspaces = [...workspacePaths].reverse();
  const listed = await Promise.all(
    workspaces.map(async (workspace) => {
      const open = workspaceExpanded.get(workspace) !== false;
      if (!open) return { workspace, open, sessions: [] as Array<{ session_id: string; title?: string }> };
      try {
        const sessions = await window.agent.listWorkspaceSessions(workspace);
        return { workspace, open, sessions };
      } catch (err) {
        return { workspace, open, sessions: [] as Array<{ session_id: string; title?: string }>, err };
      }
    }),
  );
  if (epoch !== sessionListEpoch) return;
  document.querySelectorAll(".session-menu-pop").forEach((el) => el.remove());
  treesEl.replaceChildren();
  let workspaceRegistryErr: unknown = null;
  for (const item of listed) {
    const workspace = item.workspace;
    const listEl = mountWorkspaceTree(workspace, item.open);
    if (!item.open) continue;
    if (item.err) {
      if (isWorkspaceRegistryFailure(item.err)) workspaceRegistryErr = item.err;
      else showStatusError(item.err);
      continue;
    }
    for (const s of item.sessions) {
      const li = document.createElement("li");
      li.className = "session-item";
      li.dataset.sessionId = s.session_id;
      li.dataset.workspace = workspace;
      const viewingThis =
        s.session_id === currentSessionId && sameWorkspace(workspace, viewWorkspace);
      if (viewingThis) li.classList.add("active");
      const live = sessionRun(workspace, s.session_id);
      const mark = sessionSidebarMark({
        waiting: Boolean(live?.prompt),
        executing: sessionStillHeld(live),
      });

      const label = document.createElement("button");
      label.type = "button";
      label.className = "session-label";
      label.innerHTML = SESSION_ICON;
      const sessionText = document.createElement("span");
      sessionText.className = "session-label-text";
      sessionText.textContent = s.title || s.session_id;
      label.append(sessionText);
      label.onclick = () => {
        void showSession(workspace, s.session_id, s.title || "会话");
      };

      const menu = document.createElement("div");
      menu.className = "session-menu";

      const btnMore = document.createElement("button");
      btnMore.type = "button";
      btnMore.className = "session-menu-trigger";
      btnMore.setAttribute("aria-label", "更多操作");
      btnMore.setAttribute("aria-haspopup", "menu");
      btnMore.setAttribute("aria-expanded", "false");
      btnMore.textContent = "⋯";

      const pop = document.createElement("div");
      pop.className = "session-menu-pop";
      pop.setAttribute("role", "menu");
      pop.hidden = true;

      const closeMenu = () => {
        closeSessionMenus();
      };

      const openMenu = () => {
        closeSessionMenus();
        document.body.appendChild(pop);
        pop.hidden = false;
        btnMore.setAttribute("aria-expanded", "true");
        li.classList.add("menu-open");
        placeSessionMenu(btnMore, pop);
      };

      btnMore.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (pop.hidden) openMenu();
        else closeMenu();
      };

      const startRename = () => {
        closeMenu();
        // Electron renderer: window.prompt is unavailable — use inline edit.
        if (li.querySelector(".session-rename-input")) return;
        const input = document.createElement("input");
        input.type = "text";
        input.className = "session-rename-input";
        input.value = s.title || "会话";
        input.setAttribute("aria-label", "会话名称");
        label.replaceWith(input);
        input.focus();
        input.select();
        let finished = false;
        const restoreLabel = () => {
          if (input.isConnected) input.replaceWith(label);
        };
        const finish = async (save: boolean) => {
          if (finished) return;
          finished = true;
          const next = input.value.trim();
          if (!save || !next || next === (s.title || "会话")) {
            restoreLabel();
            return;
          }
          try {
            const meta = await window.agent.renameWorkspaceSession(workspace, s.session_id, next, {
              source: "user",
            });
            if (currentSessionId === s.session_id) {
              currentSessionTitle = meta.title || next;
              updateChrome();
            }
            await refreshSessions();
          } catch (err) {
            restoreLabel();
            showStatusError(err);
          }
        };
        input.addEventListener("keydown", (ke) => {
          if (ke.key === "Enter") {
            ke.preventDefault();
            void finish(true);
          } else if (ke.key === "Escape") {
            ke.preventDefault();
            void finish(false);
          }
        });
        input.addEventListener("blur", () => {
          void finish(true);
        });
      };

      const btnRename = document.createElement("button");
      btnRename.type = "button";
      btnRename.className = "session-menu-item";
      btnRename.setAttribute("role", "menuitem");
      btnRename.textContent = "重命名";
      btnRename.onclick = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        startRename();
      };

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "session-menu-item danger";
      btnDel.setAttribute("role", "menuitem");
      btnDel.textContent = "删除";
      btnDel.onclick = async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        closeMenu();
        if (!window.confirm(`删除会话「${s.title || s.session_id}」？`)) return;
        const viewingDeleted =
          currentSessionId === s.session_id && sameWorkspace(workspace, viewWorkspace);
        try {
          await window.agent.deleteWorkspaceSession(workspace, s.session_id);
          forgetComposer(workspace, s.session_id);
          releasedRuns.add(runKeyOf(workspace, s.session_id));
          dropRun(workspace, s.session_id);
          dropSessionView(workspace, s.session_id);
          if (viewingDeleted) {
            // Empty first so the new-session page does not stash this transcript back into the cache.
            messagesEl.replaceChildren();
            await showNewPage();
          } else {
            await refreshSessions();
            updateChrome();
          }
        } catch (err) {
          showStatusError(err);
        }
      };

      pop.append(btnRename, btnDel);
      menu.append(btnMore, pop);
      if (mark === "waiting") li.append(sessionSpinner(true));
      else if (mark === "running") li.append(sessionSpinner());
      li.append(label, menu);
      listEl.appendChild(li);
    }
  }
  if (workspaceRegistryErr) showWorkspaceHint(workspaceRegistryErr);
}

async function showSession(workspace: string, sessionId: string, title: string): Promise<void> {
  const sameSession = sessionId === currentSessionId && sameWorkspace(workspace, viewWorkspace);
  leaveSkillsPage();
  if (sameSession) {
    setMainView(activeView);
    if (!statusIsRun) setStatus("", false);
    void refreshTasks();
    return;
  }
  rememberComposer();
  stashVisibleView();
  // The filter is per session: start from this session's own state (set in mountStashedView), not the last one's.
  setFilterState(messagesEl, false);
  try {
    // Opening a session selects the workspace it lives in (its row lights up). Not guarded by creatingSession:
    // session creation already passes its workspace explicitly, so the selection can move safely.
    if (!sameWorkspace(workspace, activeWorkspace)) {
      await window.agent.activateWorkspace(workspace);
      activeWorkspace = workspace;
      hasWorkspace = true;
    }
    viewWorkspace = workspace;
    currentSessionId = sessionId;
    currentSessionTitle = title || "会话";
    clearStoreCache();
    setLogsAvailable(true);
    restoreComposer();
    try {
      await applyComposerKindForCurrentView();
    } catch {
      /* keep previous kind if config write fails */
    }
    setMainView("chat");
    markSessionListActive(workspace, sessionId);
    updateChrome();
    const key = sessionViewKey(workspace, sessionId);
    const loading = key ? sessionLoads.get(key) : undefined;
    const fromBuffer = mountIfCached(workspace, sessionId);
    if (!fromBuffer && !loading) {
      const job = loadCurrent().finally(() => {
        if (key) sessionLoads.delete(key);
      });
      if (key) sessionLoads.set(key, job);
      await job;
    } else if (!fromBuffer && loading) {
      await loading;
    }
    const shown = pageRun();
    if (shown) paintPrompt(shown);
    else clearPermissionDock();
    await refreshSessions();
    updateChrome();
    void window.agent.watchSession(sessionId, workspace);
    if (!statusIsRun) setStatus("", false);
    void refreshTasks();
  } catch (err) {
    showStatusError(err);
  }
}

async function showNewPage(): Promise<void> {
  if (!hasWorkspace) {
    setStatus("请先选择工作区", true);
    return;
  }
  leaveSkillsPage();
  if (creatingSession) {
    setMainView(activeView);
    return;
  }
  if (!currentSessionId && sameWorkspace(viewWorkspace, activeWorkspace)) {
    setMainView("chat");
    if (!inputEl.disabled) inputEl.focus();
    return;
  }
  rememberComposer();
  stashVisibleView();
  setFilterState(messagesEl, false);
  currentSessionId = null;
  viewWorkspace = activeWorkspace;
  currentSessionTitle = "";
  resetStreamTarget(null);
  clearOpenTools();
  clearPermissionDock();
  hideStoreDock();
  messagesEl.innerHTML = "";
  followTail = true;
  setMainView("chat");
  restoreComposer();
  try {
    composerKindByView.set(currentComposerKey(), "text");
    await modelsApi.resetComposerKindToChat();
    activeComposerKind = "text";
    videoModeLocked = false;
    videoTurnOverride = {};
    closeVideoPop();
    imageTurnOverride = {};
    closeImagePop();
    paintComposerKindTabs();
  } catch {
    /* keep previous kind if config write fails */
  }
  await refreshSessions();
  syncEmptyState();
  setStatus("", false);
  updateChrome();
  void refreshTasks();
  if (!inputEl.disabled) inputEl.focus();
}

async function loadCurrent(): Promise<void> {
  const sessionId = currentSessionId;
  const workspace = viewWorkspace;
  const paint = (): HTMLElement => {
    if (sessionId && sessionId === currentSessionId && sameWorkspace(workspace, viewWorkspace)) return messagesEl;
    const key = sessionViewKey(workspace, sessionId);
    return key ? ensureSessionView(key).holder : messagesEl;
  };
  const live = sessionId && workspace ? sessionRun(workspace, sessionId) : null;
  if (live?.gate.isRunning || live?.prompt) {
    if (live.prompt && promptOnScreen(live)) paintPrompt(live);
    return;
  }
  paint().replaceChildren();
  clearPermissionDock();
  if (!sessionId) {
    hideStoreDock();
    syncEmptyState();
    updateChrome();
    return;
  }
  if (paint() === messagesEl) messagesEl.classList.add("is-restoring");
  try {
    const otherWorkspace =
      workspace && !sameWorkspace(workspace, activeWorkspace) ? workspace : null;
    const msgs = otherWorkspace
      ? await window.agent.loadWorkspaceMessages(otherWorkspace, sessionId)
      : await window.agent.loadMessages(sessionId);
    let childSteps: SubagentToolRow[] = [];
    try {
      childSteps = otherWorkspace
        ? await window.agent.loadWorkspaceSubagentSteps(otherWorkspace, sessionId)
        : await window.agent.loadSubagentSteps(sessionId);
    } catch {
      childSteps = [];
    }
    const childrenByParent = new Map<string, SubagentToolRow[]>();
    for (const step of childSteps) {
      const list = childrenByParent.get(step.parent_tool_call_id) ?? [];
      list.push(step);
      childrenByParent.set(step.parent_tool_call_id, list);
    }
    if (!msgs.length) {
      renderEmptyState(paint(), "idle");
      return;
    }
    let openQuestion: {
      body: HTMLElement;
      text: string;
      images: ReusedImage[];
      videos: ReusedVideo[];
      audios: ReusedAudio[];
    } | null = null;
    const liveHere = Boolean(live?.gate.isRunning);
    const closeUnanswered = () => {
      if (!openQuestion) return;
      ensureReask(
        openQuestion.body,
        openQuestion.text,
        openQuestion.images,
        false,
        openQuestion.videos,
        false,
        openQuestion.audios,
      );
      appendCancelledNotice(paint());
      openQuestion = null;
    };
    for (const m of msgs) {
      const into = paint();
      if (m.role === "tool" && m.name === "ask_user") {
        openQuestion = null;
        const question = askQuestion(m.tool_call_arguments);
        appendToolStep(into, {
          title: question ? `提问 · ${question}` : "提问",
          detail: m.content.slice(0, 4000),
          open: false,
          error: m.is_error === true,
          toolCallId: m.tool_call_id,
          messageId: m.id,
        });
      } else if (m.role === "tool") {
        const body = appendToolStep(into, {
          title: `工具结果${m.name ? ` · ${m.name}` : ""}`,
          detail: m.content.slice(0, 4000),
          open: false,
          error: m.is_error === true,
          toolCallId: m.tool_call_id,
          messageId: m.id,
        });
        if ((m.name === "subagent" || m.name === "agent") && m.tool_call_id) {
          let after = stepWrap(body) ?? undefined;
          for (const step of childrenByParent.get(m.tool_call_id) ?? []) {
            const child = appendToolStep(into, {
              title: historyToolTitle(step.name, step.arguments),
              detail: step.content.slice(0, 4000),
              open: false,
              error: step.is_error === true,
              nested: true,
              after,
              parentToolCallId: m.tool_call_id,
            });
            after = stepWrap(child) ?? after;
          }
        }
      } else if (m.role === "assistant") {
        if (isCancelledNotice(m.content)) {
          if (openQuestion) {
            ensureReask(
              openQuestion.body,
              openQuestion.text,
              openQuestion.images,
              false,
              openQuestion.videos,
              false,
              openQuestion.audios,
            );
            openQuestion = null;
          }
          const urls = await imageDataUrls(workspace, sessionId, m.images);
          const videoUrls = await videoDataUrls(workspace, sessionId, m.videos);
          const audioUrls = await audioDataUrls(workspace, sessionId, m.audios);
          const body = appendMessage(into, "assistant", m.content, {
            rich: true,
            messageId: m.id,
            at: m.created_at,
            ...(urls.length ? { images: urls } : {}),
            ...(videoUrls.length ? { videos: videoUrls } : {}),
            ...(audioUrls.length ? { audios: audioUrls } : {}),
          });
          if (m.map) appendMessageMap(body, m.map);
          body.closest(".msg")?.classList.add("is-cancelled");
        } else {
          openQuestion = null;
          const urls = await imageDataUrls(workspace, sessionId, m.images);
          const videoUrls = await videoDataUrls(workspace, sessionId, m.videos);
          const audioUrls = await audioDataUrls(workspace, sessionId, m.audios);
          const body = appendMessage(into, "assistant", m.content, {
            rich: true,
            messageId: m.id,
            at: m.created_at,
            ...(urls.length ? { images: urls } : {}),
            ...(videoUrls.length ? { videos: videoUrls } : {}),
            ...(audioUrls.length ? { audios: audioUrls } : {}),
          });
          if (m.map) appendMessageMap(body, m.map);
        }
      } else if (m.role === "user" && m.name === "task-notification") {
        if (openQuestion) closeUnanswered();
        openQuestion = null;
        appendTaskNotice(into, m.content);
      } else if (m.role === "user") {
        if (openQuestion) closeUnanswered();
        const urls = await imageDataUrls(workspace, sessionId, m.images);
        const videoUrls = await videoDataUrls(workspace, sessionId, m.videos);
        const audioUrls = await audioDataUrls(workspace, sessionId, m.audios);
        openQuestion = {
          body: appendMessage(paint(), "user", m.content, {
            ...(urls.length ? { images: urls } : {}),
            ...(videoUrls.length ? { videos: videoUrls } : {}),
            ...(audioUrls.length ? { audios: audioUrls } : {}),
            ...(m.id ? { messageId: m.id } : {}),
            ...(m.created_at ? { at: m.created_at } : {}),
          }),
          text: m.content,
          images: reusedImages(m.images),
          videos: reusedVideos(m.videos),
          audios: reusedAudios(m.audios),
        };
      } else {
        openQuestion = null;
        const urls = await imageDataUrls(workspace, sessionId, m.images);
        const videoUrls = await videoDataUrls(workspace, sessionId, m.videos);
        const audioUrls = await audioDataUrls(workspace, sessionId, m.audios);
        appendMessage(paint(), m.role, m.content, {
          ...(urls.length ? { images: urls } : {}),
          ...(videoUrls.length ? { videos: videoUrls } : {}),
          ...(audioUrls.length ? { audios: audioUrls } : {}),
        });
      }
    }
    if (openQuestion && !liveHere) closeUnanswered();
    if (paint() === messagesEl) {
      followTail = true;
      revealTail();
    }
  } catch (err) {
    showStatusError(err);
  } finally {
    messagesEl.classList.remove("is-restoring");
  }
}

async function applyWorkspace(path: string | null): Promise<void> {
  activeWorkspace = path;
  hasWorkspace = Boolean(path);
  currentSessionId = null;
  viewWorkspace = null;
  currentSessionTitle = "";
  runs.clear();
  releasedRuns.clear();
  drawing = null;
  resetStreamTarget(null);
  clearOpenTools();
  clearPermissionDock();
  hideStoreDock();
  messagesEl.innerHTML = "";
  setFilterState(messagesEl, false);
  await refreshSessions();
  setStatus("", false);
  syncEmptyState();
  updateChrome();
  void refreshTasks();
}

document.getElementById("btn-workspace")!.onclick = async () => {
  if (!window.agent?.addWorkspace) {
    setStatus("预加载失败：window.agent 不可用，请重启应用", true);
    return;
  }
  setStatus("选择要增加的工作区…", true);
  try {
    const added = await window.agent.addWorkspace();
    if (!added) {
      setStatus("未增加工作区");
      return;
    }
    workspacePaths = added.paths;
    if (sameWorkspace(added.added, activeWorkspace)) {
      // Already the active workspace: keep the current view, just make sure it is open.
      workspaceExpanded.set(added.added, true);
      void window.agent.setWorkspaceExpanded(added.added, true).catch(showStatusError);
      await refreshSessions();
    } else {
      // Newly added (or already listed but not selected): select it and open a blank chat there.
      await openNewChatIn(added.added);
    }
    setStatus(added.already ? "这个工作区已经在列表里" : "", false);
    syncEmptyState();
    updateChrome();
  } catch (err) {
    showStatusError(err);
  }
};

btnNew.onclick = () => {
  void showNewPage();
};

attachSkillLibrary(btnSkills, skillsPage, { onOpen: openSkillsPage, onClose: closeSkillsPage });
const mcpApi = attachMcpLibrary(btnMcp, mcpPage, { onOpen: openMcpPage, onClose: closeMcpPage });
const modelsApi = attachModelsLibrary(btnConfig, modelsPage, composerModel, composerModelEmpty, {
  onOpen: openModelsPage,
  onClose: closeModelsPage,
});
attachSkillMenu(inputEl, skillMenu);

type ComposerKind = "text" | "image" | "tts" | "video";
const COMPOSER_SEND_NOUN: Record<ComposerKind, string> = {
  text: "发送",
  image: "生成图片",
  tts: "合成语音",
  video: "生成视频",
};
const COMPOSER_PLACEHOLDER: Record<ComposerKind, string> = {
  text: "向CSQ-Agent发送消息...",
  image: "描述要生成的图片…",
  tts: "输入要朗读的文本…",
  video: "描述要生成的视频…",
};

let activeComposerKind: ComposerKind = "text";
/** When true, attachment changes do not overwrite the user's mode choice. */
let videoModeLocked = false;
let videoTurnOverride: Partial<Pick<VideoModelOptions, "mode" | "resolution" | "duration" | "ratio">> = {};
let videoPopOpen = false;
let imageTurnOverride: Partial<
  Pick<ImageModelOptions, "size" | "ratio" | "format" | "background" | "watermark" | "promptMode">
> = {};
let imagePopOpen = false;

function inferComposerVideoMode(images: number, videos: number, audios: number): VideoGenMode {
  if (videos > 0 || audios > 0 || images >= 3) return "reference";
  if (images === 2) return "first_last";
  if (images === 1) return "first_frame";
  return "text";
}

function rememberedComposerKind(key = currentComposerKey()): ComposerKind {
  return parseComposerKind(composerKindByView.get(key) ?? "text");
}

function paintComposerKindTabs(): void {
  for (const btn of Array.from(composerKindEl.querySelectorAll<HTMLButtonElement>(".composer-kind-tab"))) {
    const kind = parseComposerKind(btn.dataset.kind);
    const on = kind === activeComposerKind;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  }
  composerEl.dataset.kind = activeComposerKind;
  paintComposerToolbarVisibility(activeComposerKind, {
    image: btnImage,
    video: btnVideo,
    audio: btnAudio,
    mic: btnMic,
  });
  composerMediaCaps(); // refresh caps usage via side effect callers
  syncComposerVideoChip();
  syncComposerImageChip();
}

/** Model library「使用」changed global kind — bind it to this session page. */
async function refreshComposerKindFromConfig(): Promise<void> {
  try {
    activeComposerKind = await modelsApi.composerKind();
  } catch {
    activeComposerKind = "text";
  }
  composerKindByView.set(currentComposerKey(), activeComposerKind);
  paintComposerKindTabs();
  updateChrome();
}

async function setActiveComposerKind(kind: ComposerKind, opts?: { remember?: boolean }): Promise<void> {
  const next = await modelsApi.setComposerKind(kind);
  activeComposerKind = next;
  if (opts?.remember !== false) composerKindByView.set(currentComposerKey(), next);
  if (next !== "video") {
    videoModeLocked = false;
    videoTurnOverride = {};
    closeVideoPop();
  }
  if (next !== "image") {
    imageTurnOverride = {};
    closeImagePop();
  }
  paintComposerKindTabs();
  updateChrome();
}

/** Apply this session page's kind (default Chat). Does not invent a new preference. */
async function applyComposerKindForCurrentView(): Promise<void> {
  const kind = rememberedComposerKind();
  if (kind === activeComposerKind) {
    try {
      const cfgKind = await modelsApi.composerKind();
      if (cfgKind !== kind) await modelsApi.setComposerKind(kind);
    } catch {
      /* keep UI kind */
    }
    paintComposerKindTabs();
    updateChrome();
    return;
  }
  await setActiveComposerKind(kind, { remember: false });
}

composerKindEl.addEventListener("click", (event) => {
  const btn = (event.target as HTMLElement | null)?.closest?.(".composer-kind-tab") as HTMLButtonElement | null;
  if (!btn || btn.disabled) return;
  const kind = parseComposerKind(btn.dataset.kind);
  const folded =
    composerEl.classList.contains("is-collapsed") ||
    composerEl.classList.contains("is-compact") ||
    composerEl.classList.contains("is-thinking");
  if (folded) {
    // 1A: collapsed rail shows only the active kind; click expands the card first.
    inputEl.focus();
    if (kind === activeComposerKind) return;
  }
  void setActiveComposerKind(kind).catch(showStatusError);
});

window.addEventListener("agent-models-changed", () => {
  void refreshComposerKindFromConfig();
});

function closeVideoPop(): void {
  videoPopOpen = false;
  composerVideoPop.hidden = true;
  composerVideoSummary.setAttribute("aria-expanded", "false");
}

function videoModeLabel(mode: VideoGenMode): string {
  return VIDEO_GEN_MODE_OPTIONS.find((row) => row.value === mode)?.label ?? mode;
}

async function activeVideoModelOptions(): Promise<VideoModelOptions | null> {
  const cfg = await modelsApi.loadConfig();
  if (composerKindOf(cfg) !== "video") return null;
  const entry = (cfg?.models ?? []).find((row: { id: string }) => row.id === cfg?.currentModelId);
  if (!entry || (entry.kind ?? "text") !== "video") return null;
  return entry.video ?? defaultVideoModelOptions(entry.model);
}

function effectiveVideoTurn(base: VideoModelOptions): {
  mode: VideoGenMode;
  resolution: VideoModelOptions["resolution"];
  duration: number;
  ratio: VideoModelOptions["ratio"];
} {
  const inferred = inferComposerVideoMode(pendingImages.length, pendingVideos.length, pendingAudios.length);
  const mode = (videoModeLocked && videoTurnOverride.mode ? videoTurnOverride.mode : inferred) as VideoGenMode;
  return {
    mode: base.modes.includes(mode) ? mode : base.mode,
    resolution: videoTurnOverride.resolution && base.resolutions.includes(videoTurnOverride.resolution)
      ? videoTurnOverride.resolution
      : base.resolution,
    duration:
      videoTurnOverride.duration != null && base.durations.includes(videoTurnOverride.duration)
        ? videoTurnOverride.duration
        : base.duration,
    ratio:
      videoTurnOverride.ratio && base.ratios.includes(videoTurnOverride.ratio)
        ? videoTurnOverride.ratio
        : base.ratio,
  };
}

async function syncComposerVideoChip(): Promise<void> {
  const show = activeComposerKind === "video";
  composerVideoChip.hidden = !show;
  if (!show) {
    closeVideoPop();
    return;
  }
  const base = await activeVideoModelOptions();
  if (!base) {
    composerVideoSummary.textContent = "未配置生视频模型";
    composerVideoSummary.title = "未配置生视频模型";
    return;
  }
  const eff = effectiveVideoTurn(base);
  if (!videoModeLocked) videoTurnOverride = { ...videoTurnOverride, mode: eff.mode };
  const parts = [videoModeLabel(eff.mode), eff.resolution, `${eff.duration}s`, eff.ratio];
  const nImg = pendingImages.length;
  const nVid = pendingVideos.length;
  const nAud = pendingAudios.length;
  if (nImg || nVid || nAud) parts.push(`图${nImg} 视${nVid} 音${nAud}`);
  const summary = parts.join(" · ");
  composerVideoSummary.textContent = summary;
  composerVideoSummary.title = summary;
}

function addComposerSelect(
  pop: HTMLElement,
  labelText: string,
  value: string,
  options: string[],
  onChange: (v: string) => void,
  labelFor?: (v: string) => string,
): void {
  const label = document.createElement("label");
  label.textContent = labelText;
  const select = document.createElement("select");
  for (const opt of options) {
    const option = document.createElement("option");
    option.value = opt;
    option.textContent = labelFor ? labelFor(opt) : opt;
    select.append(option);
  }
  select.value = value;
  select.addEventListener("change", () => onChange(select.value));
  label.append(select);
  pop.append(label);
}

function paintVideoPop(base: VideoModelOptions): void {
  const eff = effectiveVideoTurn(base);
  composerVideoPop.replaceChildren();
  const addSelect = (
    labelText: string,
    value: string,
    options: string[],
    onChange: (v: string) => void,
  ) =>
    addComposerSelect(
      composerVideoPop,
      labelText,
      value,
      options,
      onChange,
      labelText === "素材模式" ? (v) => videoModeLabel(v as VideoGenMode) : undefined,
    );
  addSelect(
    "素材模式",
    eff.mode,
    base.modes,
    (v) => {
      videoModeLocked = true;
      videoTurnOverride = { ...videoTurnOverride, mode: v as VideoGenMode };
      void syncComposerVideoChip();
      paintVideoPop(base);
    },
  );
  addSelect("分辨率", eff.resolution, base.resolutions, (v) => {
    videoTurnOverride = { ...videoTurnOverride, resolution: v as VideoModelOptions["resolution"] };
    void syncComposerVideoChip();
  });
  addSelect(
    "时长",
    String(eff.duration),
    base.durations.map(String),
    (v) => {
      videoTurnOverride = { ...videoTurnOverride, duration: Number(v) };
      void syncComposerVideoChip();
    },
  );
  const frameMode =
    eff.mode === "first_frame" || eff.mode === "last_frame" || eff.mode === "first_last";
  const ratioChoices = frameMode
    ? (["adaptive"] as VideoModelOptions["ratio"][])
    : base.ratios.filter((r) => !(eff.mode === "text" && r === "adaptive"));
  addSelect(
    "画幅",
    frameMode ? "adaptive" : ratioChoices.includes(eff.ratio) ? eff.ratio : ratioChoices[0]!,
    ratioChoices,
    (v) => {
      videoTurnOverride = { ...videoTurnOverride, ratio: v as VideoModelOptions["ratio"] };
      void syncComposerVideoChip();
    },
  );
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "btn btn-ghost";
  reset.textContent = "按附件重新推断模式";
  reset.addEventListener("click", () => {
    videoModeLocked = false;
    videoTurnOverride = {};
    void syncComposerVideoChip().then(() => paintVideoPop(base));
  });
  composerVideoPop.append(reset);
}

composerVideoSummary.addEventListener("click", () => {
  if (composerVideoChip.hidden) return;
  void (async () => {
    if (videoPopOpen) {
      closeVideoPop();
      return;
    }
    const base = await activeVideoModelOptions();
    if (!base) return;
    paintVideoPop(base);
    videoPopOpen = true;
    composerVideoPop.hidden = false;
    composerVideoSummary.setAttribute("aria-expanded", "true");
  })();
});

document.addEventListener("click", (event) => {
  const t = event.target as Node | null;
  if (videoPopOpen && !(t && composerVideoChip.contains(t))) closeVideoPop();
  if (imagePopOpen && !(t && composerImageChip.contains(t))) closeImagePop();
});

function closeImagePop(): void {
  imagePopOpen = false;
  composerImagePop.hidden = true;
  composerImageSummary.setAttribute("aria-expanded", "false");
}

function imageRatioLabel(value: string): string {
  return value === "auto" ? "自动" : value;
}

function imageBackgroundLabel(value: string): string {
  return value === "auto" ? "自动" : value;
}

async function activeImageModelOptions(): Promise<ImageModelOptions | null> {
  const cfg = await modelsApi.loadConfig();
  if (composerKindOf(cfg) !== "image") return null;
  const entry = (cfg?.models ?? []).find((row: { id: string }) => row.id === cfg?.currentModelId);
  if (!entry || (entry.kind ?? "text") !== "image") return null;
  const preset =
    parseImagePresetId(entry.imagePreset) ??
    inferImagePresetFromModel(entry.model) ??
    DEFAULT_IMAGE_PRESET;
  return entry.image ?? defaultImageModelOptions(preset);
}

function effectiveImageTurn(base: ImageModelOptions): ImageModelOptions {
  const eff = mergeImageOptions(base, imageTurnOverride);
  return { ...eff, background: imageBackgroundForTurn(eff, pendingImages.length) };
}

async function syncComposerImageChip(): Promise<void> {
  const show = activeComposerKind === "image";
  composerImageChip.hidden = !show;
  if (!show) {
    closeImagePop();
    return;
  }
  const base = await activeImageModelOptions();
  if (!base) {
    composerImageSummary.textContent = "未配置生图模型";
    composerImageSummary.title = "未配置生图模型";
    return;
  }
  const summary = imageOptionsSummary(effectiveImageTurn(base));
  composerImageSummary.textContent = summary;
  composerImageSummary.title = summary;
}

function paintImagePop(base: ImageModelOptions): void {
  const eff = effectiveImageTurn(base);
  composerImagePop.replaceChildren();
  addComposerSelect(composerImagePop, "尺寸", eff.size, base.sizes, (v) => {
    imageTurnOverride = { ...imageTurnOverride, size: v as ImageModelOptions["size"] };
    void syncComposerImageChip();
  });
  addComposerSelect(
    composerImagePop,
    "画幅",
    eff.ratio,
    base.ratios,
    (v) => {
      imageTurnOverride = { ...imageTurnOverride, ratio: v as ImageModelOptions["ratio"] };
      void syncComposerImageChip();
    },
    imageRatioLabel,
  );
  const transparent = eff.background === "transparent";
  const formatChoices = transparent ? ["png"] : base.formats;
  addComposerSelect(
    composerImagePop,
    "输出格式",
    transparent ? "png" : eff.format,
    formatChoices,
    (v) => {
      imageTurnOverride = { ...imageTurnOverride, format: v as ImageModelOptions["format"] };
      void syncComposerImageChip();
    },
  );
  addComposerSelect(
    composerImagePop,
    "背景",
    eff.background,
    base.backgrounds.filter(
      (value) => value !== "transparent" || pendingImages.length === 1,
    ),
    (v) => {
      imageTurnOverride = { ...imageTurnOverride, background: v as ImageModelOptions["background"] };
      if (v === "transparent") imageTurnOverride = { ...imageTurnOverride, format: "png" };
      void syncComposerImageChip();
      paintImagePop(base);
    },
    imageBackgroundLabel,
  );
  addComposerSelect(composerImagePop, "水印", eff.watermark ? "开" : "关", ["开", "关"], (v) => {
    imageTurnOverride = { ...imageTurnOverride, watermark: v === "开" };
    void syncComposerImageChip();
  });
  if (base.promptModes.length > 1) {
    addComposerSelect(composerImagePop, "提示词优化", eff.promptMode, base.promptModes, (v) => {
      imageTurnOverride = {
        ...imageTurnOverride,
        promptMode: v as ImageModelOptions["promptMode"],
      };
      void syncComposerImageChip();
    });
  }
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "btn btn-ghost";
  reset.textContent = "恢复模型默认";
  reset.addEventListener("click", () => {
    imageTurnOverride = {};
    void syncComposerImageChip().then(() => paintImagePop(base));
  });
  composerImagePop.append(reset);
}

composerImageSummary.addEventListener("click", () => {
  if (composerImageChip.hidden) return;
  void (async () => {
    if (imagePopOpen) {
      closeImagePop();
      return;
    }
    const base = await activeImageModelOptions();
    if (!base) return;
    paintImagePop(base);
    imagePopOpen = true;
    composerImagePop.hidden = false;
    composerImageSummary.setAttribute("aria-expanded", "true");
  })();
});

function libraryFormOpen(): boolean {
  return mcpApi.isFormOpen() || modelsApi.isFormOpen() || memoryPage.isFormOpen();
}

function cancelLibraryForm(): void {
  if (mcpApi.isFormOpen()) mcpApi.cancelForm();
  else if (modelsApi.isFormOpen()) modelsApi.cancelForm();
  else if (memoryPage.isFormOpen()) memoryPage.cancelForm();
}

btnMemory.addEventListener("click", () => {
  if (memoryPageOpen) closeMemoryPage();
  else openMemoryPage();
});

async function imageDataUrls(
  workspace: string | null,
  sessionId: string,
  images: Array<{ path: string }> | undefined,
): Promise<MediaSrc[]> {
  if (!images?.length) return [];
  const foreign = Boolean(workspace && !sameWorkspace(workspace, activeWorkspace));
  const urls: MediaSrc[] = [];
  for (const image of images) {
    try {
      const src = foreign
        ? await window.agent.readWorkspaceImage(workspace!, sessionId, image.path)
        : await window.agent.readSessionImage(sessionId, image.path);
      urls.push({ src, path: image.path, sessionId, workspace });
    } catch {
      /* skip a missing file rather than failing the whole transcript */
    }
  }
  return urls;
}

async function videoDataUrls(
  workspace: string | null,
  sessionId: string,
  videos: Array<{ path: string }> | undefined,
): Promise<MediaSrc[]> {
  if (!videos?.length) return [];
  const foreign = Boolean(workspace && !sameWorkspace(workspace, activeWorkspace));
  const urls: MediaSrc[] = [];
  for (const video of videos) {
    try {
      const src = foreign
        ? await window.agent.readWorkspaceVideo(workspace!, sessionId, video.path)
        : await window.agent.readSessionVideo(sessionId, video.path);
      urls.push({ src, path: video.path, sessionId, workspace });
    } catch {
      /* skip a missing file rather than failing the whole transcript */
    }
  }
  return urls;
}

async function audioDataUrls(
  workspace: string | null,
  sessionId: string,
  audios: Array<{ path: string }> | undefined,
): Promise<string[]> {
  if (!audios?.length) return [];
  const foreign = Boolean(workspace && !sameWorkspace(workspace, activeWorkspace));
  const urls: string[] = [];
  for (const audio of audios) {
    try {
      urls.push(
        foreign
          ? await window.agent.readWorkspaceAudio(workspace!, sessionId, audio.path)
          : await window.agent.readSessionAudio(sessionId, audio.path),
      );
    } catch {
      /* skip a missing file rather than failing the whole transcript */
    }
  }
  return urls;
}

function renderPendingImages(): void {
  composerImages.innerHTML = "";
  composerImages.hidden =
    pendingImages.length === 0 && pendingVideos.length === 0 && pendingAudios.length === 0;
  composerCollapse?.refresh();
  void syncComposerVideoChip();
  void syncComposerImageChip();
  pendingImages.forEach((image, index) => {
    const thumb = document.createElement("div");
    thumb.className = "composer-thumb";
    const img = document.createElement("img");
    img.src = image.previewUrl;
    img.alt = "";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "移除图片");
    remove.onclick = () => {
      if (inputEl.disabled || inputEl.readOnly) return;
      URL.revokeObjectURL(image.previewUrl);
      pendingImages.splice(index, 1);
      renderPendingImages();
      rememberComposer();
      updateChrome();
    };
    thumb.append(img, remove);
    composerImages.append(thumb);
  });
  pendingVideos.forEach((video, index) => {
    const thumb = document.createElement("div");
    thumb.className = "composer-thumb";
    const node = document.createElement("video");
    node.src = video.previewUrl;
    node.muted = true;
    node.preload = "metadata";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "移除视频");
    remove.onclick = () => {
      if (inputEl.disabled || inputEl.readOnly) return;
      URL.revokeObjectURL(video.previewUrl);
      pendingVideos.splice(index, 1);
      renderPendingImages();
      rememberComposer();
      updateChrome();
    };
    thumb.append(node, remove);
    composerImages.append(thumb);
  });
  pendingAudios.forEach((audio, index) => {
    const thumb = document.createElement("div");
    thumb.className = "composer-thumb composer-thumb-audio";
    const node = document.createElement("audio");
    node.src = audio.previewUrl;
    node.controls = true;
    node.preload = "metadata";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "移除音频");
    remove.onclick = () => {
      if (inputEl.disabled || inputEl.readOnly) return;
      URL.revokeObjectURL(audio.previewUrl);
      pendingAudios.splice(index, 1);
      renderPendingImages();
      rememberComposer();
      updateChrome();
    };
    thumb.append(node, remove);
    composerImages.append(thumb);
  });
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      resolve(url.slice(url.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("无法读取图片"));
    reader.readAsDataURL(blob);
  });
}

async function fileToPendingImage(file: File): Promise<PendingImage> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法处理图片");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const keepPng = file.type === "image/png";
  let blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => (result ? resolve(result) : reject(new Error("无法压缩图片"))),
      keepPng ? "image/png" : "image/jpeg",
      0.86,
    );
  });
  if (blob.size > 900_000) {
    blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error("无法压缩图片"))),
        "image/jpeg",
        0.8,
      );
    });
  }
  const mime = blob.type === "image/png" ? "image/png" : "image/jpeg";
  return { previewUrl: URL.createObjectURL(blob), mime, base64: await blobToBase64(blob) };
}

async function addImageFiles(files: File[]): Promise<void> {
  const accepted = files.filter((file) => /^image\/(png|jpeg|webp|gif)$/.test(file.type));
  if (!accepted.length) {
    setStatus("只能上传 png、jpeg、webp 或 gif", true);
    return;
  }
  const maxImages = composerMediaCaps().images;
  const room = maxImages - pendingImages.length;
  if (room <= 0) {
    setStatus(`一次最多 ${maxImages} 张图片`, true);
    return;
  }
  const batch = accepted.slice(0, room);
  if (accepted.length > room) setStatus(`一次最多 ${maxImages} 张图片`, true);
  for (const file of batch) {
    try {
      pendingImages.push(await fileToPendingImage(file));
    } catch (err) {
      showStatusError(err);
    }
  }
  renderPendingImages();
  rememberComposer();
  updateChrome();
}

async function addVideoFiles(files: File[]): Promise<void> {
  const accepted = files.filter((file) => /^(video\/(mp4|webm|quicktime))$/.test(file.type));
  if (!accepted.length) {
    setStatus("只能上传 mp4、webm 或 mov", true);
    return;
  }
  const maxVideos = composerMediaCaps().videos;
  const room = maxVideos - pendingVideos.length;
  if (room <= 0) {
    setStatus(`一次最多 ${maxVideos} 个视频`, true);
    return;
  }
  const batch = accepted.slice(0, room);
  if (accepted.length > room) setStatus(`一次最多 ${maxVideos} 个视频`, true);
  for (const file of batch) {
    if (file.size > MAX_VIDEO_BYTES) {
      setStatus("视频不能超过 20 MiB", true);
      continue;
    }
    try {
      pendingVideos.push({
        previewUrl: URL.createObjectURL(file),
        mime: file.type as PendingVideo["mime"],
        base64: await blobToBase64(file),
      });
    } catch (err) {
      showStatusError(err);
    }
  }
  renderPendingImages();
  rememberComposer();
  updateChrome();
}

function audioMimeOf(file: File): PendingAudio["mime"] | null {
  // Openspeech ASR accepts mp3/wav/ogg (/pcm). webm/m4a are rejected upstream.
  const type = (file.type || "").toLowerCase();
  if (type === "audio/mpeg" || type === "audio/mp3") return "audio/mpeg";
  if (type === "audio/wav" || type === "audio/wave" || type === "audio/x-wav") return "audio/wav";
  if (type === "audio/ogg" || type === "audio/opus") return "audio/ogg";
  const name = file.name.toLowerCase();
  if (name.endsWith(".mp3")) return "audio/mpeg";
  if (name.endsWith(".wav")) return "audio/wav";
  if (name.endsWith(".ogg") || name.endsWith(".opus")) return "audio/ogg";
  return null;
}

async function addAudioFiles(files: File[]): Promise<void> {
  const accepted = files.filter((file) => audioMimeOf(file));
  if (!accepted.length) {
    setStatus(
      currentComposerModelKind() === "video"
        ? "参考音频请上传 mp3、wav 或 ogg"
        : "语音识别请上传 mp3、wav 或 ogg",
      true,
    );
    return;
  }
  const maxAudios = composerMediaCaps().audios;
  const room = maxAudios - pendingAudios.length;
  if (room <= 0) {
    setStatus(`一次最多 ${maxAudios} 段音频`, true);
    return;
  }
  const batch = accepted.slice(0, room);
  if (accepted.length > room) setStatus(`一次最多 ${maxAudios} 段音频`, true);
  for (const file of batch) {
    if (file.size > MAX_AUDIO_BYTES) {
      setStatus("音频不能超过 25 MiB", true);
      continue;
    }
    const mime = audioMimeOf(file);
    if (!mime) continue;
    try {
      pendingAudios.push({
        previewUrl: URL.createObjectURL(file),
        mime,
        base64: await blobToBase64(file),
      });
    } catch (err) {
      showStatusError(err);
    }
  }
  renderPendingImages();
  rememberComposer();
  updateChrome();
}

function floatTo16BitPcm(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]!));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

async function stopMicDictation(): Promise<void> {
  micListening = false;
  try {
    micProcessor?.disconnect();
  } catch {
    /* ignore */
  }
  micProcessor = null;
  try {
    await micAudioCtx?.close();
  } catch {
    /* ignore */
  }
  micAudioCtx = null;
  for (const track of micStream?.getTracks() ?? []) track.stop();
  micStream = null;
  for (const off of unsubAsr) off();
  unsubAsr = [];
  try {
    await window.agent.asrMicStop();
  } catch {
    /* ignore */
  }
  if (shouldClearDictationStatus(statusEl.textContent ?? "")) {
    setStatus("", false);
  }
  updateChrome();
}

async function startMicDictation(): Promise<void> {
  if (micListening) {
    await stopMicDictation();
    return;
  }
  if (!hasAsrModel) {
    setStatus("请先在「模型」页添加语音识别模型", true);
    return;
  }
  try {
    await window.agent.asrMicStart();
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    const ctx = new AudioContext({ sampleRate: 16000 });
    micAudioCtx = ctx;
    const source = ctx.createMediaStreamSource(micStream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    micProcessor = processor;
    beginMicDictation(micDictation);
    unsubAsr = [
      window.agent.onAsrPartial((text) => {
        inputEl.value = applyMicAsrTranscript(micDictation, text);
        rememberComposer();
        updateChrome();
      }),
      window.agent.onAsrFinal((text) => {
        inputEl.value = applyMicAsrTranscript(micDictation, text);
        rememberComposer();
        updateChrome();
      }),
      window.agent.onAsrError((message) => {
        showStatusError(new Error(message));
        void stopMicDictation();
      }),
      window.agent.onAsrClosed(() => {
        void stopMicDictation();
      }),
    ];
    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const pcm = floatTo16BitPcm(input);
      void window.agent.asrMicChunk(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    };
    source.connect(processor);
    processor.connect(ctx.destination);
    micListening = true;
    setStatus(MIC_DICTATION_STATUS, true);
    updateChrome();
  } catch (err) {
    await stopMicDictation();
    showStatusError(err);
  }
}

async function refreshAsrAvailability(): Promise<void> {
  try {
    const cfg = (await window.agent.getConfig()) as {
      models?: Array<{ kind?: string }>;
    } | null;
    hasAsrModel = Boolean(
      cfg?.models?.some((entry) => entry.kind === "asr" || entry.kind === "audio"),
    );
  } catch {
    hasAsrModel = false;
  }
  updateChrome();
}

async function ensureSession(): Promise<string | null> {
  if (currentSessionId) return currentSessionId;
  if (!hasWorkspace) {
    setStatus("请先选择工作区", true);
    return null;
  }
  creatingSession = true;
  updateChrome();
  try {
    // A blank chat belongs to the selected workspace; create the session there explicitly.
    const meta = await window.agent.createSession("会话", activeWorkspace ?? undefined);
    const kindFromBlank = rememberedComposerKind("new");
    composerKindByView.delete("new");
    currentSessionId = meta.session_id;
    viewWorkspace = activeWorkspace;
    currentSessionTitle = meta.title || "会话";
    composerKindByView.set(currentComposerKey(), kindFromBlank);
    clearStoreCache();
    setLogsAvailable(true);
    resetStreamTarget(null);
    clearOpenTools();
    await refreshSessions();
    return currentSessionId;
  } catch (err) {
    showStatusError(err);
    return null;
  } finally {
    creatingSession = false;
    updateChrome();
  }
}

async function acceptSkillTokens(text: string): Promise<boolean> {
  try {
    const tokens = await window.agent.skillTokens(text);
    if (!tokens.length) return true;
    const installed = await window.agent.listSkills();
    const byName = new Map(installed.map((skill) => [skill.name, skill]));
    for (const name of tokens) {
      const skill = byName.get(name);
      if (!skill) {
        showPreflightHint(new Error(`未知技能 /${name}。如果这是路径，放进反引号里：\`/${name}\``));
        return false;
      }
      if (!skill.enabled) {
        showPreflightHint(new Error(`技能 /${name} 已停用`));
        return false;
      }
    }
  } catch (err) {
    showPreflightHint(err);
    return false;
  }
  return true;
}

function isSkillSendFailure(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("未知技能 /") || message.includes("无法读取技能 /") || message.includes("已停用");
}

/** Send never reached the model: restore the draft; toast only (no transcript / status / jsonl). */
function isPreflightSendFailure(err: unknown): boolean {
  if (isSkillSendFailure(err)) return true;
  const message = errText(err);
  return (
    message.includes("还没有配置模型") ||
    message.includes("还没有填写 API Key") ||
    message.includes("还没有填写 Base URL") ||
    message.includes("还没有填写 Model") ||
    message.includes("生图请先输入提示词") ||
    message.includes("生视频请先输入提示词") ||
    message.includes("语音合成请先输入文本") ||
    message.includes("语音识别请先添加一段音频") ||
    message.includes("语音识别请恰好附一段音频")
  );
}

function currentComposerModelKind(): string {
  return activeComposerKind;
}

/** Composer attachment caps: 生视频 uses MiniMax reference limits so 参考素材 can attach multi media. */
function composerMediaCaps(): { images: number; videos: number; audios: number } {
  if (activeComposerKind === "video") {
    return {
      images: MAX_PENDING_IMAGES_VIDEO_REF,
      videos: MAX_PENDING_VIDEOS_VIDEO_REF,
      audios: MAX_PENDING_AUDIOS_VIDEO_REF,
    };
  }
  return {
    images: MAX_PENDING_IMAGES,
    videos: MAX_PENDING_VIDEOS,
    audios: MAX_PENDING_AUDIOS,
  };
}

function appendCancelledNotice(container: HTMLElement): void {
  const body = appendMessage(container, "assistant", CANCELLED_TURN_NOTICE, { rich: false });
  body.closest(".msg")?.classList.add("is-cancelled");
}

type ReusedImage = { id: string; mime: string; path: string };
type ReusedVideo = { id: string; mime: string; path: string };
type ReusedAudio = { id: string; mime: string; path: string };

function reusedImages(raw: Array<{ id?: string; mime?: string; path: string }> | undefined): ReusedImage[] {
  if (!raw?.length) return [];
  const out: ReusedImage[] = [];
  for (const image of raw) {
    if (!image.id || !image.mime || !image.path) continue;
    out.push({ id: image.id, mime: image.mime, path: image.path });
  }
  return out;
}

function reusedVideos(raw: Array<{ id?: string; mime?: string; path: string }> | undefined): ReusedVideo[] {
  if (!raw?.length) return [];
  const out: ReusedVideo[] = [];
  for (const video of raw) {
    if (!video.id || !video.mime || !video.path) continue;
    out.push({ id: video.id, mime: video.mime, path: video.path });
  }
  return out;
}

function reusedAudios(raw: Array<{ id?: string; mime?: string; path: string }> | undefined): ReusedAudio[] {
  if (!raw?.length) return [];
  const out: ReusedAudio[] = [];
  for (const audio of raw) {
    if (!audio.id || !audio.mime || !audio.path) continue;
    out.push({ id: audio.id, mime: audio.mime, path: audio.path });
  }
  return out;
}

function ensureReask(
  body: HTMLElement,
  text: string,
  images: ReusedImage[] = [],
  picturesMissing = false,
  videos: ReusedVideo[] = [],
  videosMissing = false,
  audios: ReusedAudio[] = [],
  audiosMissing = false,
): void {
  if (
    !text.trim() &&
    images.length === 0 &&
    !picturesMissing &&
    videos.length === 0 &&
    !videosMissing &&
    audios.length === 0 &&
    !audiosMissing
  ) {
    return;
  }
  const host = body.parentElement ?? body.closest(".msg");
  if (host?.querySelector(".reask")) return;
  appendReaskButton(body, () => {
    const host = body.parentElement ?? body.closest(".msg");
    void reask(
      text,
      images,
      picturesMissing,
      videos,
      videosMissing,
      audios,
      audiosMissing,
      readMessageComposerKind(host),
    );
  });
}

function appendUserQuestion(
  text: string,
  images: MediaSrc[],
  messageId?: string,
  videos: MediaSrc[] = [],
  audios: string[] = [],
): HTMLElement {
  const body = appendMessage(messagesEl, "user", text, {
    ...(images.length ? { images } : {}),
    ...(videos.length ? { videos } : {}),
    ...(audios.length ? { audios } : {}),
    ...(messageId ? { messageId } : {}),
    at: new Date().toISOString(),
  });
  const host = body.parentElement ?? body.closest(".msg");
  if (host instanceof HTMLElement) stampMessageComposerKind(host, activeComposerKind);
  expandTurnForQuestion(messagesEl, body);
  return body;
}

async function reask(
  text: string,
  images: ReusedImage[],
  picturesMissing = false,
  videos: ReusedVideo[] = [],
  videosMissing = false,
  audios: ReusedAudio[] = [],
  audiosMissing = false,
  composerKind: ReturnType<typeof readMessageComposerKind> = null,
): Promise<void> {
  const trimmed = text.trim();
  if (
    !trimmed &&
    images.length === 0 &&
    videos.length === 0 &&
    audios.length === 0 &&
    !picturesMissing &&
    !videosMissing &&
    !audiosMissing
  ) {
    return;
  }
  if (creatingSession) return;
  const run = pageRun();
  if (run?.pendingAsk) {
    setStatus("请先回答当前问题再重新问", true);
    return;
  }
  const warnings: string[] = [];
  const workspace = viewWorkspace ?? activeWorkspace;
  const sessionId = currentSessionId;
  let imageUrls: string[] = [];
  let videoUrls: string[] = [];
  let audioUrls: string[] = [];
  if (sessionId && (images.length || videos.length || audios.length)) {
    imageUrls = (await imageDataUrls(workspace, sessionId, images)).map((row) => mediaSrcOf(row));
    videoUrls = (await videoDataUrls(workspace, sessionId, videos)).map((row) => mediaSrcOf(row));
    audioUrls = await audioDataUrls(workspace, sessionId, audios);
  } else if (images.length || videos.length || audios.length) {
    warnings.push("当前没有会话，附件没法读出来");
  }
  if (composerKind && composerKind !== activeComposerKind) {
    try {
      await setActiveComposerKind(composerKind);
    } catch (err) {
      showStatusError(err);
    }
  }
  const plan = planReaskComposerFill(
    {
      text: trimmed,
      imageUrls,
      videoUrls,
      audioUrls,
      expectedImages: images.length,
      expectedVideos: videos.length,
      expectedAudios: audios.length,
      picturesMissing,
      videosMissing,
      audiosMissing,
      composerKind,
    },
    composerMediaCaps(),
  );
  warnings.push(...plan.warnings);
  for (const image of pendingImages) URL.revokeObjectURL(image.previewUrl);
  for (const video of pendingVideos) URL.revokeObjectURL(video.previewUrl);
  for (const audio of pendingAudios) URL.revokeObjectURL(audio.previewUrl);
  inputEl.value = plan.text;
  pendingImages = plan.images;
  pendingVideos = plan.videos;
  pendingAudios = plan.audios;
  renderPendingImages();
  rememberComposer();
  updateChrome();
  if (warnings.length) setStatus(warnings.join("；"), true);
  else setStatus("", false);
  if (!inputEl.disabled) inputEl.focus();
  composerCollapse?.refresh();
}

async function bindReaskAfterCancel(run: RunPaint, body: HTMLElement): Promise<void> {
  const text = body.textContent ?? "";
  const showedPictures = Boolean(body.parentElement?.querySelector(".msg-images img"));
  const showedVideos = Boolean(body.parentElement?.querySelector(".msg-videos video"));
  const showedAudios = Boolean(body.parentElement?.querySelector(".msg-audios audio"));
  let images: ReusedImage[] = [];
  let videos: ReusedVideo[] = [];
  let audios: ReusedAudio[] = [];
  try {
    const msgs = sameWorkspace(run.workspace, activeWorkspace)
      ? await window.agent.loadMessages(run.sessionId)
      : await window.agent.loadWorkspaceMessages(run.workspace, run.sessionId);
    const users = msgs.filter((message) => message.role === "user" && message.name !== "task-notification");
    const last = users[users.length - 1];
    if (last && last.content === text) {
      images = reusedImages(last.images);
      videos = reusedVideos(last.videos);
      audios = reusedAudios(last.audios);
    }
  } catch {
    images = [];
    videos = [];
    audios = [];
  }
  ensureReask(
    body,
    text,
    images,
    showedPictures && images.length === 0,
    videos,
    showedVideos && videos.length === 0,
    audios,
    showedAudios && audios.length === 0,
  );
}

async function sendMessage(): Promise<void> {
  const page = pageRun();
  if (page?.pendingAsk) {
    await answerPending(inputEl.value);
    return;
  }
  if (creatingSession) return;
  if (page?.gate.isRunning && !page.wakeAcceptsInput) return;
  const text = inputEl.value.trim();
  const images = pendingImages.slice();
  const videos = pendingVideos.slice();
  const audios = pendingAudios.slice();
  if (!text && images.length === 0 && videos.length === 0 && audios.length === 0) return;
  const modelKind = currentComposerModelKind();
  if (modelKind === "tts" && !text) {
    showPreflightHint(new Error("语音合成请先输入文本（当前选的是语音合成，不是识别）"));
    return;
  }
  if (modelKind === "asr" && audios.length === 0) {
    showPreflightHint(new Error("语音识别请先添加一段音频"));
    return;
  }
  if (text && !(await acceptSkillTokens(text))) return;
  if (micListening) await stopMicDictation();
  const draftKey = currentComposerKey();
  const workspace = viewWorkspace ?? activeWorkspace;
  if (!workspace) return;
  const sessionId = await ensureSession();
  if (!sessionId) return;
  composerDrafts.delete(draftKey);
  composerDrafts.delete(currentComposerKey());
  pendingImages = [];
  pendingVideos = [];
  pendingAudios = [];
  composerImages.innerHTML = "";
  composerImages.hidden = true;
  inputEl.value = "";
  if (messagesEl.querySelector(".empty-state")) messagesEl.innerHTML = "";
  followTail = true;
  releasedRuns.delete(runKeyOf(workspace, sessionId));
  const run = ensureRun(workspace, sessionId);
  const alreadyHeld = run.slotHeld;
  const joiningWake = run.gate.isRunning && run.wakeAcceptsInput;
  drawing = run;
  try {
    appendUserQuestion(
      text,
      images.map((image) => image.previewUrl),
      undefined,
      videos.map((video) => video.previewUrl),
      audios.map((audio) => audio.previewUrl),
    );
    if (!joiningWake) {
      resetStreamTarget(appendMessage(messagesEl, "assistant", ""), run);
      run.reasoningBuffer = "";
      run.currentRequestHasVisible = false;
      if (run.streamingEl) paintMessageRunStatus(run.streamingEl, "thinking");
      clearOpenTools(run);
      run.generatedImages = undefined;
      run.generatedVideos = undefined;
      run.generatedAudios = undefined;
      run.generatedMessageId = undefined;
      run.generatedFill = undefined;
      run.liveStatus = "运行中…";
      run.gate = beginRun(sessionId);
      run.wakeAcceptsInput = false;
      run.stopRequested = false;
    }
  } finally {
    drawing = null;
  }
  updateChrome();
  void refreshSessions();
  try {
    const turnOptions =
      activeComposerKind === "video"
        ? await (async () => {
            const base = await activeVideoModelOptions();
            if (!base) return undefined;
            const eff = effectiveVideoTurn(base);
            return { video: { mode: eff.mode, resolution: eff.resolution, duration: eff.duration, ratio: eff.ratio } };
          })()
        : activeComposerKind === "image"
          ? await (async () => {
              const base = await activeImageModelOptions();
              if (!base) return undefined;
              const eff = effectiveImageTurn(base);
              return {
                image: {
                  size: eff.size,
                  ratio: eff.ratio,
                  format: eff.format,
                  background: eff.background,
                  watermark: eff.watermark,
                  promptMode: eff.promptMode,
                },
              };
            })()
          : undefined;
    await window.agent.submit(
      sessionId,
      text,
      images.length
        ? images.map((image) => ({ mime: image.mime, base64: image.base64 }))
        : undefined,
      videos.length
        ? videos.map((video) => ({ mime: video.mime, base64: video.base64 }))
        : undefined,
      workspace,
      audios.length
        ? audios.map((audio) => ({ mime: audio.mime, base64: audio.base64 }))
        : undefined,
      turnOptions,
    );
  } catch (err) {
    if (!joiningWake) {
      run.gate = idleGate();
      if (!alreadyHeld) dropRun(workspace, sessionId);
    }
    const workspaceGone = isWorkspaceRegistryFailure(err);
    if (isPreflightSendFailure(err) || workspaceGone) {
      inputEl.value = text;
      pendingImages = images;
      pendingVideos = videos;
      pendingAudios = audios;
      renderPendingImages();
      rememberComposer();
      removeLastTranscriptNodes(messagesEl, 2);
      if (!messagesEl.querySelector(".msg")) renderEmptyState(messagesEl, "idle");
      if (isPreflightSendFailure(err)) showPreflightHint(err);
      else showWorkspaceHint(err);
    } else {
      showChatError(err);
    }
    updateChrome();
    // showWorkspaceHint already restoreWorkspace + refreshSessions.
    if (!workspaceGone) void refreshSessions();
  }
}

function requestStop(): void {
  const run = pageRun();
  if (!run?.gate.isRunning || run.stopRequested) return;
  run.stopRequested = true;
  run.liveStatus = "";
  run.prompt = null;
  run.pendingAsk = null;
  permissionDock.innerHTML = "";
  permissionDock.hidden = true;
  setStatus("", false);
  updateChrome();
  void (async () => {
    try {
      await window.agent.cancel(run.sessionId, run.workspace);
    } catch (err) {
      run.stopRequested = false;
      updateChrome();
      showStatusError(err);
    }
  })();
}

function closeTaskPanelFromUser(): void {
  taskPanelOpen = false;
  syncTaskChrome();
  // Keep the composer open after the list closes; do not treat the close
  // press as "clicked outside".
  inputEl.focus();
  composerCollapse?.refresh();
}

function suppressFollowingClick(): void {
  const suppress = (clickEv: Event): void => {
    clickEv.preventDefault();
    clickEv.stopPropagation();
    clickEv.stopImmediatePropagation();
    cleanup();
  };
  let done = false;
  const cleanup = (): void => {
    if (done) return;
    done = true;
    document.removeEventListener("click", suppress, true);
    document.removeEventListener("pointerup", arm, true);
    document.removeEventListener("pointercancel", arm, true);
    window.clearTimeout(safety);
  };
  const arm = (): void => {
    window.setTimeout(cleanup, 0);
  };
  document.addEventListener("click", suppress, true);
  document.addEventListener("pointerup", arm, true);
  document.addEventListener("pointercancel", arm, true);
  const safety = window.setTimeout(cleanup, 80);
}

function toggleTaskPanel(): void {
  if (btnTasks.hidden) return;
  taskPanelOpen = !taskPanelOpen;
  if (taskPanelOpen) {
    // Reload from disk so a completion that arrived while the panel was closed is visible.
    const action = taskPanelOnToggleOpen();
    if (action.paint) paintTaskPanel();
    if (action.reload) void refreshTasks();
  }
  syncTaskChrome();
}

// Toggle on pointerdown so a folded composer can grow in the same press
// without moving the button out from under the click (which would leave
// the task list closed). A following click from this pointer is ignored;
// a keyboard click still goes through onclick.
btnTasks.addEventListener("pointerdown", (ev) => {
  if (btnTasks.hidden || ev.button !== 0) return;
  toggleTaskPanel();
  const suppress = (clickEv: Event): void => {
    clickEv.stopImmediatePropagation();
    btnTasks.removeEventListener("click", suppress, true);
  };
  btnTasks.addEventListener("click", suppress, true);
  const clear = (): void => {
    window.setTimeout(() => btnTasks.removeEventListener("click", suppress, true), 0);
    document.removeEventListener("pointerup", clear, true);
    document.removeEventListener("pointercancel", clear, true);
  };
  document.addEventListener("pointerup", clear, true);
  document.addEventListener("pointercancel", clear, true);
});
btnTasks.onclick = () => {
  toggleTaskPanel();
};

taskPanelEl.addEventListener("pointerdown", (ev) => {
  if (!taskPanelCloseAppliesAt("pointerdown", { button: ev.button })) return;
  if (!isTaskPanelCloseTarget(ev.target)) return;
  ev.preventDefault();
  closeTaskPanelFromUser();
  suppressFollowingClick();
});
taskPanelEl.addEventListener("click", (ev) => {
  const target = ev.target;
  if (!(target instanceof Element)) return;
  const tab = target.closest(".task-batch");
  if (tab instanceof HTMLElement && tab.dataset.batchIndex != null) {
    selectedTaskBatch = Number(tab.dataset.batchIndex);
    paintTaskPanel();
    ev.preventDefault();
    return;
  }
  if (!taskPanelCloseAppliesAt("click") || !isTaskPanelCloseTarget(target)) return;
  ev.preventDefault();
  closeTaskPanelFromUser();
});

btnSend.onclick = () => {
  const run = pageRun();
  if (run?.pendingAsk) {
    void answerPending(inputEl.value);
    return;
  }
  if (run?.gate.isRunning) {
    if (
      run.wakeAcceptsInput &&
      (inputEl.value.trim() ||
        pendingImages.length > 0 ||
        pendingVideos.length > 0 ||
        pendingAudios.length > 0)
    ) {
      void sendMessage();
      return;
    }
    requestStop();
    return;
  }
  void sendMessage();
};

inputEl.addEventListener("keydown", (ev) => {
  if (onSkillMenuKey(ev)) return;
  if (ev.key === "Enter" && !ev.shiftKey) {
    ev.preventDefault();
    if (inputEl.readOnly || inputEl.disabled) return;
    void sendMessage();
  }
});
inputEl.addEventListener("input", () => {
  rememberComposer();
  updateChrome();
});

btnImage.onclick = () => imageInput.click();
imageInput.onchange = () => {
  const files = Array.from(imageInput.files ?? []);
  imageInput.value = "";
  void addImageFiles(files);
};
btnVideo.onclick = () => videoInput.click();
videoInput.onchange = () => {
  const files = Array.from(videoInput.files ?? []);
  videoInput.value = "";
  if (btnVideo.disabled) return;
  void addVideoFiles(files);
};
btnAudio.onclick = () => audioInput.click();
audioInput.onchange = () => {
  const files = Array.from(audioInput.files ?? []);
  audioInput.value = "";
  if (btnAudio.disabled) return;
  void addAudioFiles(files);
};
btnMic.onclick = () => {
  void startMicDictation();
};
window.addEventListener("agent-models-changed", () => {
  void refreshAsrAvailability();
});
inputEl.addEventListener("paste", (ev) => {
  const files = Array.from(ev.clipboardData?.files ?? []).filter((file) =>
    file.type.startsWith("image/"),
  );
  if (!files.length || btnImage.disabled) return;
  ev.preventDefault();
  void addImageFiles(files);
});

const localLinkExists = new Map<string, boolean>();

function linkKey(raw: string): string {
  return `${activeWorkspace ?? ""}\0${raw}`;
}

function unwrapLocalLink(node: Element): void {
  const parent = node.parentElement;
  if (parent?.classList.contains("md-inline-link")) parent.classList.remove("md-inline-link");
  node.replaceWith(document.createTextNode(node.textContent ?? ""));
}

function dropMissingLocalLinks(root: ParentNode): void {
  root.querySelectorAll('a.md-link[data-local="1"]').forEach((node) => {
    const raw = node.getAttribute("data-open") ?? "";
    if (localLinkExists.get(linkKey(raw)) !== false) return;
    unwrapLocalLink(node);
  });
}

let linkCheckTimer = 0;
let linkCheckGen = 0;

function scheduleLocalLinkCheck(): void {
  if (linkCheckTimer) clearTimeout(linkCheckTimer);
  linkCheckTimer = window.setTimeout(() => {
    linkCheckTimer = 0;
    void confirmLocalLinks(messagesEl);
  }, 150);
}

async function confirmLocalLinks(root: HTMLElement): Promise<void> {
  const workspace = activeWorkspace;
  const unknown: string[] = [];
  const seen = new Set<string>();
  root.querySelectorAll('a.md-link[data-local="1"]').forEach((node) => {
    const raw = node.getAttribute("data-open") ?? "";
    if (!raw || seen.has(raw) || localLinkExists.has(`${workspace ?? ""}\0${raw}`)) return;
    seen.add(raw);
    unknown.push(raw);
  });
  dropMissingLocalLinks(root);
  if (!unknown.length || !window.agent?.localTargetsExist) return;
  const gen = ++linkCheckGen;
  try {
    for (let i = 0; i < unknown.length; i += 500) {
      const slice = unknown.slice(i, i + 500);
      const found = await window.agent.localTargetsExist(slice);
      if (gen !== linkCheckGen && activeWorkspace !== workspace) return;
      for (const raw of slice) {
        localLinkExists.set(`${workspace ?? ""}\0${raw}`, found[raw] === true);
      }
    }
  } catch {
    return;
  }
  dropMissingLocalLinks(root);
}

new MutationObserver(() => scheduleLocalLinkCheck()).observe(messagesEl, {
  childList: true,
  subtree: true,
});

/** Turns the filter on the main conversation on or off, and keeps its button in step. */
function setQuestionsOnly(on: boolean): void {
  setBoardQuestionsOnly(messagesEl, on, (pageRun()?.streamingEl?.closest(".turn") ?? null) as HTMLElement | null, () => paintQuestionsButton());
}

questionsBtn.addEventListener("click", () => {
  setQuestionsOnly(!messagesEl.classList.contains("is-questions-only"));
});

bindQuestionBubbleToggle(messagesEl);

function openMarkdownLink(ev: Event): void {
  const t = ev.target;
  if (!(t instanceof Element)) return;
  const a = t.closest("a.md-link");
  if (!a) return;
  ev.preventDefault();
  const raw = a.getAttribute("data-open") || "";
  if (!raw || !window.agent?.openExternal) return;
  if (a.getAttribute("data-local") === "1" && localLinkExists.get(linkKey(raw)) === false) {
    unwrapLocalLink(a);
    return;
  }
  void window.agent.openExternal(raw).then((res) => {
    if (res.ok) return;
    if (
      a.isConnected &&
      a.getAttribute("data-local") === "1" &&
      (res.error || "").startsWith("Path not found")
    ) {
      localLinkExists.set(linkKey(raw), false);
      unwrapLocalLink(a);
      return;
    }
    setStatus(res.error || "无法打开链接", true);
  });
}

messagesEl.addEventListener("click", openMarkdownLink);
explainConversation?.addEventListener("click", openMarkdownLink);

window.addEventListener("keydown", (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f") {
    if (workbench.isOpen()) return;
    ev.preventDefault();
    findScope = explainApi?.focusInside() ? "explain" : "main";
    openFindBar();
    return;
  }
  if (ev.key !== "Escape") return;
  const action = escapeAction({
    handled: ev.defaultPrevented,
    composing: ev.isComposing,
    dialogOpen: Boolean(document.querySelector("dialog[open]")) || isImageViewerOpen(),
    workbenchOpen: workbench.isOpen(),
    findOpen: !findBar.hidden || Boolean(explainApi && !explainApi.findBar.hidden),
    taskPanelOpen: taskPanelOpen && !taskPanelEl.hidden,
    libraryFormOpen: libraryFormOpen(),
    libraryOpen: libraryOpen(),
    logsOpen: !libraryOpen() && isFileTab(activeView),
    viewingRun: Boolean(pageRun()?.gate.isRunning),
  });
  if (action === "none") return;
  ev.preventDefault();
  if (action === "close-workbench") {
    workbench.close();
  } else if (action === "close-find") {
    closeFindBar();
  } else if (action === "close-tasks") {
    taskPanelOpen = false;
    syncTaskChrome();
  } else if (action === "close-library-form") {
    // Same as clicking 取消 on the in-page form.
    cancelLibraryForm();
  } else if (action === "close-library") {
    // Same outcome as clicking the pale-green library button again.
    if (skillsPageOpen) closeSkillsPage();
    else if (mcpPageOpen) closeMcpPage();
    else if (memoryPageOpen) closeMemoryPage();
    else if (modelsPageOpen) closeModelsPage();
  } else if (action === "close-logs") {
    // Same outcome as clicking 日志 again while a file tab is showing.
    setMainView("chat");
  } else {
    requestStop();
  }
});

type FindHighlight = { add(range: Range): void; clear(): void };
const findHits = new Highlight() as unknown as FindHighlight;
const findCurrent = new Highlight() as unknown as FindHighlight;
(CSS.highlights as unknown as { set(name: string, highlight: FindHighlight): void }).set(
  "find-hit",
  findHits,
);
(CSS.highlights as unknown as { set(name: string, highlight: FindHighlight): void }).set(
  "find-current",
  findCurrent,
);

let findRanges: Range[] = [];
let findIndex = 0;
let findTimer = 0;
let findScope: "main" | "explain" = "main";

function findUi(): { bar: HTMLElement; input: HTMLInputElement; count: HTMLElement } {
  if (findScope === "explain" && explainApi) {
    return { bar: explainApi.findBar, input: explainApi.findInput, count: explainApi.findCount };
  }
  return { bar: findBar, input: findInput, count: findCount };
}

function findRoot(): HTMLElement {
  if (findScope === "explain" && explainApi?.searchRoot()) return explainApi.searchRoot()!;
  if (mcpPageOpen) return mcpPage;
  if (skillsPageOpen) return skillsPage;
  if (memoryPageOpen) return memoryPageEl;
  if (modelsPageOpen) return modelsPage;
  return activeView === "chat" ? messagesEl : storeView;
}

function clearFindPaint(): void {
  findHits.clear();
  findCurrent.clear();
  findRanges = [];
  findCount.textContent = "";
  if (explainApi) explainApi.findCount.textContent = "";
}

function collectFindRanges(root: HTMLElement, query: string): Range[] {
  const needle = query.toLowerCase();
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue ?? "";
    const folded = text.toLowerCase();
    if (folded.length === text.length && needle && !isQuestionFilterHidden(node)) {
      let from = 0;
      while (from < folded.length) {
        const at = folded.indexOf(needle, from);
        if (at < 0) break;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        ranges.push(range);
        from = at + needle.length;
      }
    }
    node = walker.nextNode();
  }
  return ranges;
}

function revealFindRange(range: Range): void {
  const details: HTMLDetailsElement[] = [];
  let node: Node | null = range.startContainer;
  while (node) {
    if (node instanceof HTMLDetailsElement && !node.open) details.push(node);
    node = node.parentNode;
  }
  for (const el of details.reverse()) el.open = true;
}

function scrollFindRange(container: HTMLElement, range: Range): void {
  revealFindRange(range);
  const rect = range.getBoundingClientRect();
  const box = container.getBoundingClientRect();
  if (rect.top >= box.top + 8 && rect.bottom <= box.bottom - 8) return;
  container.scrollTop += rect.top - box.top - box.height / 3;
}

function paintFind(scroll: boolean): void {
  findHits.clear();
  findCurrent.clear();
  const ui = findUi();
  const query = ui.input.value;
  if (!query) {
    findRanges = [];
    ui.count.textContent = "";
    return;
  }
  if (findIndex >= findRanges.length) findIndex = 0;
  findRanges.forEach((range, i) => {
    if (i === findIndex) findCurrent.add(range);
    else findHits.add(range);
  });
  if (!findRanges.length) {
    ui.count.textContent = "无匹配";
    return;
  }
  ui.count.textContent = `${findIndex + 1}/${findRanges.length}`;
  if (scroll) scrollFindRange(findRoot(), findRanges[findIndex]!);
}

function runFind(resetIndex: boolean, scroll = true): void {
  const ui = findUi();
  const query = ui.input.value;
  ui.input.placeholder =
    findScope === "explain" || activeView === "chat" && !libraryOpen() ? "搜索对话内容" : "搜索当前页";
  if (!query) {
    clearFindPaint();
    return;
  }
  findRanges = collectFindRanges(findRoot(), query);
  if (resetIndex || findIndex >= findRanges.length) findIndex = 0;
  paintFind(scroll);
}

function stepFind(delta: number): void {
  if (!findRanges.length) {
    runFind(true);
    return;
  }
  findIndex = (findIndex + delta + findRanges.length) % findRanges.length;
  paintFind(true);
}

function openFindBar(): void {
  findBar.hidden = findScope === "explain";
  if (explainApi) explainApi.findBar.hidden = findScope !== "explain";
  const ui = findUi();
  ui.bar.hidden = false;
  ui.input.placeholder =
    findScope === "explain" || (activeView === "chat" && !libraryOpen()) ? "搜索对话内容" : "搜索当前页";
  ui.input.focus();
  ui.input.select();
  if (ui.input.value) runFind(false);
}

function closeFindBar(): void {
  findBar.hidden = true;
  if (explainApi) explainApi.findBar.hidden = true;
  clearFindPaint();
  findIndex = 0;
}

findInput.addEventListener("input", () => runFind(true));
findInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    stepFind(ev.shiftKey ? -1 : 1);
  }
});
document.getElementById("find-next")!.addEventListener("click", () => stepFind(1));
document.getElementById("find-prev")!.addEventListener("click", () => stepFind(-1));
document.getElementById("find-close")!.addEventListener("click", () => closeFindBar());

const findObserver = new MutationObserver(() => {
  const ui = findUi();
  if (ui.bar.hidden || !ui.input.value) return;
  if (findTimer) cancelAnimationFrame(findTimer);
  findTimer = requestAnimationFrame(() => {
    findTimer = 0;
    runFind(false, false);
  });
});
findObserver.observe(messagesEl, { childList: true, subtree: true, characterData: true });
findObserver.observe(storeView, { childList: true, subtree: true, characterData: true });
findObserver.observe(document.getElementById("explain-conversation")!, {
  childList: true,
  subtree: true,
  characterData: true,
});

function promptOnScreen(run: RunPaint): boolean {
  return run.sessionId === currentSessionId && sameWorkspace(run.workspace, viewWorkspace);
}

/** Drop an answered or stale prompt and refresh the sidebar mark. */
function dismissLivePrompt(run: RunPaint): void {
  if (!run.prompt && !run.pendingAsk) return;
  run.prompt = null;
  run.pendingAsk = null;
  if (promptOnScreen(run)) {
    permissionDock.innerHTML = "";
    permissionDock.hidden = true;
  }
  syncTaskbarAttention();
  void refreshSessions();
}

/** The card is gone once the user answers. A later visit must not draw that same request again. */
function clearAnsweredPermission(run: RunPaint): void {
  if (run.prompt?.kind !== "permission") return;
  dismissLivePrompt(run);
}

function paintPrompt(run: RunPaint): void {
  if (!promptOnScreen(run)) {
    syncTaskbarAttention();
    return;
  }
  permissionDock.innerHTML = "";
  const prompt = run.prompt;
  if (!prompt) {
    permissionDock.hidden = true;
    syncTaskbarAttention();
    return;
  }
  if (prompt.kind === "permission") {
    appendPermissionCard(permissionDock, {
      requestId: prompt.requestId,
      tool: prompt.tool,
      summary: prompt.summary,
      command: prompt.command,
      once: prompt.once,
      onAllow: () => {
        clearAnsweredPermission(run);
        if (run.gate.isRunning) showRunStatus(PHASE_LABEL.tool, run);
        void window.agent.respondPermission(prompt.requestId, "allow");
      },
      onAllowOnce: () => {
        clearAnsweredPermission(run);
        if (run.gate.isRunning) showRunStatus(PHASE_LABEL.tool, run);
        void window.agent.respondPermission(prompt.requestId, "allow_once");
      },
      onDeny: () => {
        clearAnsweredPermission(run);
        void window.agent.respondPermission(prompt.requestId, "deny");
      },
      onStop: () => {
        requestStop();
      },
    });
  } else {
    appendAskCard(permissionDock, {
      requestId: prompt.requestId,
      question: prompt.question,
      options: prompt.options,
      onAnswer: (text) => {
        void answerPending(text);
      },
      onCancel: () => {
        requestStop();
      },
    });
  }
  permissionDock.hidden = false;
  syncLiveDock();
  if (prompt.kind === "ask") inputEl.focus();
}

function recordLivePrompt(
  e: {
    type: string;
    request_id: string;
    tool?: string;
    summary?: string;
    command?: string;
    grant?: "once";
    question?: string;
    options?: string[];
  },
  run: RunPaint,
): void {
  if (run.streamingEl && run.streamBuffer) paintStreamRich(true, run);
  resetStreamTarget(null, run);
  if (e.type === "permission_request") {
    run.pendingAsk = null;
    run.prompt = {
      kind: "permission",
      requestId: e.request_id,
      tool: e.tool ?? "",
      summary: e.summary ?? "",
      command: e.command,
      once: e.grant === "once",
    };
    showRunStatus("等待确认权限…", run);
  } else {
    run.pendingAsk = { requestId: e.request_id };
    run.prompt = {
      kind: "ask",
      requestId: e.request_id,
      question: e.question ?? "",
      options: e.options ?? [],
    };
    showRunStatus("等你回答…", run);
  }
  paintPrompt(run);
  updateChrome();
  void refreshSessions();
}

function runStatusText(reason: string): string {
  if (reason === "max_steps") return "已达步数上限，可继续或改指令";
  if (reason === "turn_token_limit") return "已停止（轮 token 上限）";
  if (reason === "context_limit_exceeded") return "上下文超出上限";
  if (reason === "read_thrash") return "已停止（重复读取）";
  if (reason === "cancelled") return "已停止";
  if (reason === "error") return "出错";
  return "完成";
}

function showGeneratingImagePlaceholder(run: RunPaint, host: HTMLElement): void {
  const place = (mutate: () => void) => {
    if (host === messagesEl) keepTail(mutate);
    else mutate();
  };
  if (!run.streamingEl) {
    place(() => resetStreamTarget(appendMessage(host, "assistant", "正在生成图片"), run));
  } else {
    const statusMsg = run.streamingEl.closest(".msg");
    if (statusMsg instanceof HTMLElement) clearMessageRunStatus(statusMsg);
    run.streamingEl.textContent = "正在生成图片";
    delete run.streamingEl.dataset.rawMd;
  }
  const msg = run.streamingEl?.closest(".msg");
  msg?.classList.add("is-generating-image");
  msg?.classList.remove("is-generating-video", "is-generating-speech");
  if (run.streamingEl) {
    paintMessageRunStatus(run.streamingEl, "generating_image");
    ensureMessageTime(run.streamingEl);
  }
}

function showGeneratingVideoPlaceholder(run: RunPaint, host: HTMLElement): void {
  const place = (mutate: () => void) => {
    if (host === messagesEl) keepTail(mutate);
    else mutate();
  };
  if (!run.streamingEl) {
    place(() => resetStreamTarget(appendMessage(host, "assistant", "正在生成视频"), run));
  } else {
    const statusMsg = run.streamingEl.closest(".msg");
    if (statusMsg instanceof HTMLElement) clearMessageRunStatus(statusMsg);
    run.streamingEl.textContent = "正在生成视频";
    delete run.streamingEl.dataset.rawMd;
  }
  const msg = run.streamingEl?.closest(".msg");
  msg?.classList.add("is-generating-video");
  msg?.classList.remove("is-generating-image", "is-generating-speech");
  if (run.streamingEl) {
    paintMessageRunStatus(run.streamingEl, "generating_video");
    ensureMessageTime(run.streamingEl);
  }
}

function showGeneratingSpeechPlaceholder(run: RunPaint, host: HTMLElement): void {
  const place = (mutate: () => void) => {
    if (host === messagesEl) keepTail(mutate);
    else mutate();
  };
  if (!run.streamingEl) {
    place(() => resetStreamTarget(appendMessage(host, "assistant", "正在合成语音"), run));
  } else {
    const statusMsg = run.streamingEl.closest(".msg");
    if (statusMsg instanceof HTMLElement) clearMessageRunStatus(statusMsg);
    run.streamingEl.textContent = "正在合成语音";
    delete run.streamingEl.dataset.rawMd;
  }
  const msg = run.streamingEl?.closest(".msg");
  msg?.classList.add("is-generating-speech");
  msg?.classList.remove("is-generating-image", "is-generating-video");
  if (run.streamingEl) {
    paintMessageRunStatus(run.streamingEl, "generating_speech");
    ensureMessageTime(run.streamingEl);
  }
}

function discardImagePlaceholder(run: RunPaint): void {
  const body = run.streamingEl;
  if (!body) return;
  const msg = body.closest(".msg");
  if (!(msg instanceof HTMLElement)) return;
  if (msg.querySelector(".msg-images img, .msg-videos video, .msg-audios audio")) {
    msg.classList.remove("is-generating-image", "is-generating-video", "is-generating-speech");
    return;
  }
  const pending =
    msg.classList.contains("is-generating-image") ||
    msg.classList.contains("is-generating-video") ||
    msg.classList.contains("is-generating-speech");
  if (pending || !run.streamBuffer.trim()) {
    const text = (body.textContent ?? "").trim();
    if (pending || !text) {
      removeTranscriptMessage(body);
      resetStreamTarget(null, run);
    }
  }
}

function fillGeneratedImages(run: RunPaint, host: HTMLElement): Promise<void> {
  if (run.generatedFill) return run.generatedFill;
  const images = run.generatedImages;
  const messageId = run.generatedMessageId;
  if (!images?.length) return Promise.resolve();
  const existing = run.streamingEl;
  run.generatedFill = (async () => {
    const urls = await imageDataUrls(run.workspace, run.sessionId, images);
    const place = (mutate: () => void) => {
      if (host === messagesEl) keepTail(mutate);
      else mutate();
    };
    place(() => {
      let body = existing && existing.isConnected ? existing : run.streamingEl;
      if (!body) {
        const pending = host.querySelector(".msg.assistant.is-generating-image .msg-body");
        body = pending instanceof HTMLElement ? pending : appendMessage(host, "assistant", "");
      }
      applyMessageMedia(body, {
        images: urls,
        content: "",
        rich: false,
        messageId,
        at: new Date().toISOString(),
      });
      const filled = body.closest(".msg");
      if (filled instanceof HTMLElement) clearMessageRunStatus(filled);
      filled?.classList.remove("is-generating-image", "is-generating-video", "is-generating-speech");
    });
  })();
  return run.generatedFill;
}

function fillGeneratedVideos(run: RunPaint, host: HTMLElement): Promise<void> {
  if (run.generatedFill) return run.generatedFill;
  const videos = run.generatedVideos;
  const messageId = run.generatedMessageId;
  if (!videos?.length) return Promise.resolve();
  const existing = run.streamingEl;
  run.generatedFill = (async () => {
    const urls = await videoDataUrls(run.workspace, run.sessionId, videos);
    const place = (mutate: () => void) => {
      if (host === messagesEl) keepTail(mutate);
      else mutate();
    };
    place(() => {
      let body = existing && existing.isConnected ? existing : run.streamingEl;
      if (!body) {
        const pending = host.querySelector(".msg.assistant.is-generating-video .msg-body");
        body = pending instanceof HTMLElement ? pending : appendMessage(host, "assistant", "");
      }
      applyMessageMedia(body, {
        videos: urls,
        content: "",
        rich: false,
        messageId,
        at: new Date().toISOString(),
      });
      const filled = body.closest(".msg");
      if (filled instanceof HTMLElement) clearMessageRunStatus(filled);
      filled?.classList.remove("is-generating-image", "is-generating-video", "is-generating-speech");
    });
  })();
  return run.generatedFill;
}

function fillGeneratedAudios(run: RunPaint, host: HTMLElement): Promise<void> {
  if (run.generatedFill) return run.generatedFill;
  const audios = run.generatedAudios;
  const messageId = run.generatedMessageId;
  if (!audios?.length) return Promise.resolve();
  const existing = run.streamingEl;
  run.generatedFill = (async () => {
    const urls = await audioDataUrls(run.workspace, run.sessionId, audios);
    const place = (mutate: () => void) => {
      if (host === messagesEl) keepTail(mutate);
      else mutate();
    };
    place(() => {
      let body = existing && existing.isConnected ? existing : run.streamingEl;
      if (!body) {
        const pending = host.querySelector(".msg.assistant.is-generating-speech .msg-body");
        body = pending instanceof HTMLElement ? pending : appendMessage(host, "assistant", "");
      }
      applyMessageMedia(body, {
        audios: urls,
        content: "",
        rich: false,
        messageId,
        at: new Date().toISOString(),
      });
      const filled = body.closest(".msg");
      if (filled instanceof HTMLElement) clearMessageRunStatus(filled);
      filled?.classList.remove("is-generating-image", "is-generating-video", "is-generating-speech");
    });
  })();
  return run.generatedFill;
}

async function fillGeneratedOnDone(run: RunPaint, host: HTMLElement): Promise<void> {
  if (run.generatedAudios?.length) {
    await fillGeneratedAudios(run, host);
    return;
  }
  if (run.generatedVideos?.length) {
    await fillGeneratedVideos(run, host);
    return;
  }
  if (run.generatedImages?.length) {
    await fillGeneratedImages(run, host);
    return;
  }
  const msg = run.streamingEl?.closest(".msg");
  const pendingImage = Boolean(msg?.classList.contains("is-generating-image"));
  const pendingVideo = Boolean(msg?.classList.contains("is-generating-video"));
  const pendingSpeech = Boolean(msg?.classList.contains("is-generating-speech"));
  if (!pendingImage && !pendingVideo && !pendingSpeech) return;
  try {
    const msgs = sameWorkspace(run.workspace, activeWorkspace)
      ? await window.agent.loadMessages(run.sessionId)
      : await window.agent.loadWorkspaceMessages(run.workspace, run.sessionId);
    if (pendingSpeech) {
      const last = [...msgs].reverse().find((message) => message.role === "assistant" && message.audios?.length);
      if (!last?.audios?.length) return;
      run.generatedAudios = last.audios;
      run.generatedMessageId = last.id;
      await fillGeneratedAudios(run, host);
      return;
    }
    if (pendingVideo) {
      const last = [...msgs].reverse().find((message) => message.role === "assistant" && message.videos?.length);
      if (!last?.videos?.length) return;
      run.generatedVideos = last.videos;
      run.generatedMessageId = last.id;
      await fillGeneratedVideos(run, host);
      return;
    }
    const last = [...msgs].reverse().find((message) => message.role === "assistant" && message.images?.length);
    if (!last?.images?.length) return;
    run.generatedImages = last.images;
    run.generatedMessageId = last.id;
    await fillGeneratedImages(run, host);
  } catch {
    /* keep the placeholder only until the session is reopened */
  }
}

function applyTranscript(host: HTMLElement, e: {
  type: string;
  delta?: string;
  message?: string;
  content?: string;
  is_error?: boolean;
  tool_call?: { id: string; function: { name: string; arguments: string } };
  tool_call_id?: string;
  parent_tool_call_id?: string;
  session_id?: string;
}): boolean {
  const run = drawing;
  if (!run) return false;
  const place = (mutate: () => void) => {
    if (host === messagesEl) keepTail(mutate);
    else mutate();
  };
  if (e.type === "task_notification") {
    if (run.streamingEl && run.streamBuffer) paintStreamRich(true);
    resetStreamTarget(null);
    place(() => appendTaskNotice(host, e.content ?? ""));
    return true;
  }
  if (e.type === "held_user") {
    if (run.streamingEl && run.streamBuffer) paintStreamRich(true);
    resetStreamTarget(null);
    return true;
  }
  if (e.type === "reasoning") {
    run.reasoningBuffer += e.delta ?? "";
    place(() => {
      if (!runStatusBody(run, host) && shouldShowRunReasoning({
        hasReasoningText: Boolean(run.reasoningBuffer.trim()),
        hasVisibleReply: run.currentRequestHasVisible,
      })) {
        resetStreamTarget(appendMessage(host, "assistant", ""), run);
        if (run.streamingEl) paintMessageRunStatus(run.streamingEl, "thinking");
      }
      syncAssistantRunStatus(run, host);
    });
    return true;
  }
  if (e.type === "text") {
    if (!run.streamingEl) place(() => resetStreamTarget(appendMessage(host, "assistant", "")));
    run.streamBuffer += e.delta ?? "";
    if (run.streamBuffer.trim()) {
      run.currentRequestHasVisible = true;
      syncAssistantRunStatus(run, host);
    }
    paintStreamRich(false);
    if (run.streamingEl && run.streamBuffer.trim()) ensureMessageTime(run.streamingEl);
    return true;
  }
  if (e.type === "tool_call" && e.tool_call) {
    const call = e.tool_call;
    const parentId = e.parent_tool_call_id;
    if (!parentId) run.currentRequestHasVisible = true;
    if (!parentId && run.streamingEl && run.streamBuffer) paintStreamRich(true);
    if (!parentId) resetStreamTarget(null);
    place(() => {
      const after = parentId ? anchorForParent(host, parentId) : undefined;
      const body = appendToolStep(host, {
        title: toolCallTitle(call.function.name, call.function.arguments),
        detail: "等待结果…",
        open: true,
        nested: Boolean(parentId),
        after,
        toolCallId: call.id,
        parentToolCallId: parentId,
      });
      const key = toolRowKey(call.id, parentId);
      run.openTools.set(key, body);
      const wrap = stepWrap(body);
      if (wrap) {
        run.toolStepNodes.set(key, wrap);
        if (parentId) run.nestedTails.set(parentId, wrap);
        else run.toolStepNodes.set(call.id, wrap);
      }
      if (!parentId) run.openToolDetail = body;
    });
    syncAssistantRunStatus(run, host);
    return true;
  }
  if (e.type === "tool_result") {
    const detail = (e.content ?? "").slice(0, 4000);
    const key = e.tool_call_id ? toolRowKey(e.tool_call_id, e.parent_tool_call_id) : "";
    const node = key ? run.openTools.get(key) : undefined;
    const fill = (body: HTMLElement) => {
      setToolDetailContent(body, detail);
      const details = body.parentElement instanceof HTMLDetailsElement ? body.parentElement : null;
      const step = stepWrap(body);
      step?.classList.remove("is-pending");
      step?.classList.toggle("is-error", e.is_error === true);
      if (details) details.open = false;
      refreshToolGroup(body.closest(".tool-group"));
      if (key) run.openTools.delete(key);
      if (run.openToolDetail === body) run.openToolDetail = null;
    };
    if (node) {
      place(() => fill(node));
    } else {
      const existing = e.tool_call_id ? rowByToolCall(host, e.tool_call_id, e.parent_tool_call_id) : null;
      const existingBody = existing?.querySelector(".tool-detail");
      if (existingBody instanceof HTMLElement) {
        place(() => fill(existingBody));
      } else {
        place(() => {
          const after = e.parent_tool_call_id ? anchorForParent(host, e.parent_tool_call_id) : undefined;
          const body = appendToolStep(host, {
            title: "工具结果",
            detail,
            open: false,
            error: e.is_error === true,
            nested: Boolean(e.parent_tool_call_id),
            after,
            toolCallId: e.tool_call_id,
            parentToolCallId: e.parent_tool_call_id,
          });
          const wrap = stepWrap(body);
          if (wrap && e.parent_tool_call_id) run.nestedTails.set(e.parent_tool_call_id, wrap);
        });
      }
    }
    return true;
  }
  if (e.type === "error") {
    run.prompt = null;
    run.pendingAsk = null;
    if (promptOnScreen(run)) {
      permissionDock.innerHTML = "";
      permissionDock.hidden = true;
      syncTaskbarAttention();
    }
    discardImagePlaceholder(run);
    const errMsg = e.message ?? "";
    if (isPreflightSendFailure(new Error(errMsg))) {
      if (host === messagesEl) showPreflightHint(new Error(errMsg));
    } else {
      place(() => appendMessage(host, "error", errMsg));
    }
    syncAssistantRunStatus(run, host, true);
    return true;
  }
  return false;
}

function finishRun(run: RunPaint, reason: string, onScreen: boolean): void {
  const hostEl = run.streamingEl?.closest(".messages");
  const host = hostEl instanceof HTMLElement ? hostEl : onScreen ? messagesEl : ensureSessionView(runKeyOf(run.workspace, run.sessionId)).holder;
  // Flush the last throttled paint for every end reason. resetStreamTarget() below cancels the
  // pending requestAnimationFrame, so without this the tail deltas that arrived in the same frame
  // as `done` never reach the DOM and the reply looks cut off (the stored message is complete).
  if (run.streamingEl && run.streamBuffer) paintStreamRich(true, run);
  if (reason === "cancelled" && run.streamingEl && !run.streamBuffer.trim()) {
    run.streamingEl.textContent = CANCELLED_TURN_NOTICE;
    run.streamingEl.closest(".msg")?.classList.add("is-cancelled");
    run.streamingEl.closest(".msg")?.classList.remove("is-generating-image", "is-generating-video");
    ensureMessageTime(run.streamingEl);
    const questions = host.querySelectorAll(":scope > .turn > .msg.user .msg-body, :scope > .msg.user .msg-body");
    const asked = questions?.[questions.length - 1];
    if (asked instanceof HTMLElement) void bindReaskAfterCancel(run, asked);
  } else if (reason === "error") {
    discardImagePlaceholder(run);
  } else if (reason === "completed") {
    void fillGeneratedOnDone(run, host);
  }
  if (reason === "cancelled" && run.streamingEl) {
    const cancelledMsg = run.streamingEl.closest(".msg");
    if (cancelledMsg instanceof HTMLElement) hideMessageRunReasoning(cancelledMsg);
    cancelledMsg?.classList.remove(MSG_RUN_STATUS_CLASS);
    run.streamingEl.querySelectorAll(".msg-run-status").forEach((node) => node.remove());
  }
  if (reason === "cancelled" || reason === "error") {
    run.reasoningBuffer = "";
  }
  syncAssistantRunStatus(run, host, true);
  resetStreamTarget(null, run);
  run.prompt = null;
  run.pendingAsk = null;
  if (onScreen) {
    permissionDock.innerHTML = "";
    permissionDock.hidden = true;
  }
  clearOpenTools(run);
  run.liveStatus = "";
  run.gate = idleGate();
  run.wakeAcceptsInput = false;
  run.stopRequested = false;
  run.slotHeld = true;
  if (onScreen) {
    const endText = runStatusText(reason);
    setStatus("", false);
    // Terminal run notices are brief toasts — not the teal strip above the composer.
    if (reason !== "completed") showToast(endText, 1000);
  } else if (statusIsRun && currentSessionId === run.sessionId && sameWorkspace(viewWorkspace, run.workspace)) {
    setStatus("", false);
  }
  if (onScreen && currentSessionId) {
    const bundle = sessionArtifacts;
    if (bundle && bundle.sessionId === currentSessionId && sameViewWorkspace(bundle.workspace)) {
      bundle.meta = null;
      bundle.messages = null;
      bundle.traces = null;
      bundle.context = null;
      resetStoreLabels();
    }
    if (isFileTab(activeView) && !libraryOpen()) void refreshStorePart(currentSessionId, activeView);
  }
  syncTaskbarAttention();
  updateChrome();
  void refreshSessions();
}

window.agent.onMemoryEvent((e) => {
  if (e.type !== "memory_saved") return;
  if (memoryPageOpen) void memoryPage.refresh();
  const key = sessionViewKey(e.workspace, e.session_id);
  const onScreen = e.session_id === currentSessionId && sameWorkspace(e.workspace, viewWorkspace);
  const container = onScreen ? messagesEl : key ? sessionViews.get(key)?.holder : undefined;
  if (!container) return;
  const turnRunning = Boolean(key && runs.get(key)?.gate.isRunning);
  appendMemorySaved(container, e, { turnRunning, openMemory: () => openMemoryPage("memories") });
});

function findAssistantBodyByMessageId(host: HTMLElement, id: string): HTMLElement | null {
  const msg = host.querySelector(`.msg.assistant[data-message-id="${CSS.escape(id)}"]`);
  const body = msg?.querySelector(":scope > .msg-body");
  return body instanceof HTMLElement ? body : null;
}

window.agent.onEvent((e) => {
  if (e.type === "session_title") {
    if (currentSessionId === e.session_id && (!e.workspace || sameWorkspace(viewWorkspace, e.workspace))) {
      currentSessionTitle = e.title;
      updateChrome();
    }
    void refreshSessions();
    return;
  }
  const sessionId = typeof e.session_id === "string" ? e.session_id : "";
  const workspace = typeof e.workspace === "string" ? e.workspace : "";
  if (!sessionId || !workspace) return;
  if (e.type === "session_idle") {
    releaseHeldRun(workspace, sessionId);
    return;
  }
  const key = runKeyOf(workspace, sessionId);
  if (releasedRuns.has(key)) return;
  const run = ensureRun(workspace, sessionId);
  run.slotHeld = true;
  const onScreen = sessionId === currentSessionId && sameWorkspace(workspace, viewWorkspace);
  drawing = run;
  try {
    if (
      (e.type === "tool_result" || e.type === "task_notification" || e.type === "tasks_changed" || e.type === "done") &&
      onScreen
    ) {
      void refreshTasks();
    }
    if (e.type === "inbox_wake") {
      run.wakeAcceptsInput = onScreen;
      run.gate = beginRun(sessionId);
      if (run.streamingEl && run.streamBuffer) paintStreamRich(true, run);
      resetStreamTarget(null, run);
      if (run.wakeAcceptsInput) showRunStatus("正在把后台结果交给模型", run);
      updateChrome();
      void refreshSessions();
      return;
    }
    if (e.type === "context_warning") {
      if (onScreen) {
        const text =
          e.code === "compact_thrash"
            ? "上下文反复回填，已改用确定性裁剪"
            : typeof e.message === "string"
              ? e.message
              : "";
        if (text) showToast(text, 4000);
      }
      return;
    }
    const decision = decideEvent(run.gate, onScreen ? currentSessionId : null, e);
    run.gate = decision.next;
    if (!decision.paint && !decision.keep && !decision.stashFor) return;
    if (e.type === "status") {
      if (e.phase === "llm") beginLlmReasoning(run);
      if (e.phase !== "awaiting_permission" && e.phase !== "awaiting_user") dismissLivePrompt(run);
      if (e.phase === "generating_image") {
        const host = onScreen ? messagesEl : ensureSessionView(runKeyOf(workspace, sessionId)).holder;
        showGeneratingImagePlaceholder(run, host);
      }
      if (e.phase === "generating_video") {
        const host = onScreen ? messagesEl : ensureSessionView(runKeyOf(workspace, sessionId)).holder;
        showGeneratingVideoPlaceholder(run, host);
      }
      if (e.phase === "generating_speech") {
        const host = onScreen ? messagesEl : ensureSessionView(runKeyOf(workspace, sessionId)).holder;
        showGeneratingSpeechPlaceholder(run, host);
      }
      showRunStatus(PHASE_LABEL[e.phase] ?? e.phase, run);
      return;
    }
    if (e.type === "map_view" && e.map && typeof e.message_id === "string") {
      const host = onScreen ? messagesEl : ensureSessionView(runKeyOf(workspace, sessionId)).holder;
      const body = findAssistantBodyByMessageId(host, e.message_id) ?? run.streamingEl;
      if (body instanceof HTMLElement) {
        const msg = body.closest(".msg");
        if (msg instanceof HTMLElement) msg.dataset.messageId = e.message_id;
        appendMessageMap(body, e.map);
      }
      return;
    }
    if (e.type === "generated_images" && Array.isArray(e.images)) {
      run.generatedImages = e.images;
      if (typeof e.message_id === "string") run.generatedMessageId = e.message_id;
      const host = onScreen ? messagesEl : ensureSessionView(runKeyOf(workspace, sessionId)).holder;
      void fillGeneratedImages(run, host);
      return;
    }
    if (e.type === "generated_videos" && Array.isArray(e.videos)) {
      run.generatedVideos = e.videos;
      if (typeof e.message_id === "string") run.generatedMessageId = e.message_id;
      const host = onScreen ? messagesEl : ensureSessionView(runKeyOf(workspace, sessionId)).holder;
      void fillGeneratedVideos(run, host);
      return;
    }
    if (e.type === "generated_audios" && Array.isArray(e.audios)) {
      run.generatedAudios = e.audios;
      if (typeof e.message_id === "string") run.generatedMessageId = e.message_id;
      const host = onScreen ? messagesEl : ensureSessionView(runKeyOf(workspace, sessionId)).holder;
      void fillGeneratedAudios(run, host);
      return;
    }
    if (e.type === "ask_user" || e.type === "permission_request") {
      recordLivePrompt(e, run);
      return;
    }
    if (e.type === "done") {
      finishRun(run, e.reason, onScreen);
      return;
    }
    const host = onScreen ? messagesEl : ensureSessionView(runKeyOf(workspace, sessionId)).holder;
    applyTranscript(host, e);
  } finally {
    drawing = null;
  }
});

function refreshVisibleAssistantMarkdown(): void {
  if (pageRun()?.gate.isRunning) return;
  rerenderAllAssistantMarkdown(messagesEl);
}

const floatStack = document.querySelector(".float-stack");
function syncFloatPad(): void {
  const stackH =
    floatStack instanceof HTMLElement
      ? Math.ceil(floatStack.getBoundingClientRect().height) + 12
      : 120;
  const statusH = statusEl.hidden ? 0 : Math.ceil(statusEl.getBoundingClientRect().height) + 8;
  const stick = followTail;
  messagesEl.style.paddingBottom = `${stackH + statusH}px`;
  storeView.style.paddingBottom = `${stackH}px`;
  statusEl.style.bottom = `${stackH}px`;
  if (stick) revealTail();
}
if (floatStack instanceof HTMLElement) {
  new ResizeObserver(syncFloatPad).observe(floatStack);
  syncFloatPad();
}

async function boot(): Promise<void> {
  syncEmptyState();
  updateChrome();
  // Soft reload / HMR: re-paint any bubbles that survived with data-raw-md.
  refreshVisibleAssistantMarkdown();
  if (!window.agent?.restoreWorkspace) return;
  try {
    const restored = await window.agent.restoreWorkspace();
    workspacePaths = restored?.paths ?? [];
    workspaceLabels = restored?.labels ?? {};
    rememberWorkspaceFold(workspacePaths, restored?.collapsed ?? []);
    void modelsApi.reload();
    void refreshAsrAvailability();
    if (restored?.active) await applyWorkspace(restored.active);
    else {
      await refreshSessions();
      syncEmptyState();
      updateChrome();
    }
    if (window.agent.getHomeInfo) {
      const home = await window.agent.getHomeInfo();
      document.title = home.label ? `Long-Task Agent · ${home.label}` : "Long-Task Agent";
      if (home.needsLabel) await showHomeLabelPrompt(home);
    }
  } catch (err) {
    showStatusError(err);
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") refreshVisibleAssistantMarkdown();
});

document.addEventListener("click", (ev) => {
  const t = ev.target;
  // Clicking into the tree arms ↑ / ↓; leaving it disarms them.
  treeKeysActive = t instanceof Element && t.closest("#workspace-trees") !== null;
  // Leaving the folder rows drops the keyboard cursor, so Enter no longer folds one.
  if (!(t instanceof Element) || !t.closest(".workspace-path-row")) sessionNavPath = null;
  if (t instanceof Element && t.closest(".session-menu, .session-menu-pop")) return;
  closeSessionMenus();
});

treesEl.addEventListener("scroll", () => closeSessionMenus(), { passive: true });
window.addEventListener("resize", () => closeSessionMenus());

explainApi = mountExplainPane();
browserExplain = mountBrowserExplain({
  explain: explainApi,
  slot: document.getElementById("browser-explain-slot") as HTMLElement,
  expand: document.getElementById("explain-toggle") as HTMLButtonElement,
  expandSlot: document.getElementById("browser-explain-expand-slot") as HTMLElement,
  api: () => window.agent,
});

const explainComposer = document.getElementById("explain-composer");
const sidebarEl = document.getElementById("sidebar");
const mainEl = document.getElementById("main");

/** One tall composer at a time. The sidebar counts as the main conversation. */
function setActiveComposer(which: "main" | "explain"): void {
  const explainOpen = Boolean(explainPane && !explainPane.hidden);
  const active = which === "explain" && explainOpen ? "explain" : "main";
  composerEl.classList.toggle("is-compact", explainOpen && active !== "main");
  explainComposer?.classList.toggle("is-compact", active !== "explain");
  mainEl?.classList.toggle("is-scrollbar-off", explainOpen && active !== "main");
  explainPane?.classList.toggle("is-scrollbar-off", explainOpen && active !== "explain");
}

setActiveComposer("main");
// Attached last: the draft, the thinking flag and the message list it reads are all declared above.
composerCollapse = attachComposerCollapse({
  composer: composerEl,
  input: inputEl,
  conversation: conversationEl,
  hasDraft: () =>
    inputEl.value.trim().length > 0 ||
    pendingImages.length > 0 ||
    pendingVideos.length > 0 ||
    pendingAudios.length > 0,
  held: () => Boolean(pageRun()?.pendingAsk) || inputEl.disabled || composerEl.classList.contains("is-locked"),
  taskPanelOpen: () => taskPanelOpen && !taskPanelEl.hidden,
  permissionCardOpen: () =>
    Boolean(
      pageRun()?.prompt?.kind === "permission" &&
        !permissionDock.hidden &&
        permissionDock.childElementCount > 0,
    ),
  onRefresh: () => syncThinkingHint(),
});
document.addEventListener(
  "click",
  (ev) => {
    const target = ev.target;
    if (!(target instanceof Node)) return;
    if (explainPane && !explainPane.hidden && explainPane.contains(target)) {
      setActiveComposer("explain");
      return;
    }
    if ((sidebarEl && sidebarEl.contains(target)) || (mainEl && mainEl.contains(target))) {
      setActiveComposer("main");
    }
  },
  true,
);
document.addEventListener("focusin", (ev) => {
  const target = ev.target;
  if (!(target instanceof Node)) return;
  if (explainPane && !explainPane.hidden && explainPane.contains(target)) setActiveComposer("explain");
  else if ((sidebarEl && sidebarEl.contains(target)) || (mainEl && mainEl.contains(target))) {
    setActiveComposer("main");
  }
});
if (explainPane) {
  new MutationObserver(() => {
    if (explainPane.hidden) setActiveComposer("main");
  }).observe(explainPane, { attributes: true, attributeFilter: ["hidden"] });
}
explainApi.findInput.addEventListener("input", () => {
  findScope = "explain";
  runFind(true);
});
explainApi.findInput.addEventListener("keydown", (ev) => {
  if (ev.key !== "Enter") return;
  ev.preventDefault();
  findScope = "explain";
  stepFind(ev.shiftKey ? -1 : 1);
});
explainApi.findNext.addEventListener("click", () => {
  findScope = "explain";
  stepFind(1);
});
explainApi.findPrev.addEventListener("click", () => {
  findScope = "explain";
  stepFind(-1);
});
explainApi.findClose.addEventListener("click", () => closeFindBar());
window.addEventListener("resize", () => {
  if (explainApi && !explainApi.pane.hidden) explainApi.sync(currentSessionId, viewWorkspace ?? activeWorkspace);
});

mountQuestionNav(document.getElementById("question-nav")!, messagesEl);
installImageViewer({
  onSave: (media) => {
    const payload =
      media instanceof HTMLVideoElement
        ? { kind: "video" as const, video: media }
        : { kind: "image" as const, img: media };
    void saveConversationMedia(payload).catch(showStatusError);
  },
  onCopy: (img) => {
    void copyConversationImage(img).catch(showStatusError);
  },
});

void boot();
