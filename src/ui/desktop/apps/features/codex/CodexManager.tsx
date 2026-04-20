import React from "react";
import {
  AlertTriangle,
  Bot,
  FileDiff,
  FolderSearch,
  FolderOpen,
  History,
  Info,
  Loader2,
  MessageSquarePlus,
  PauseCircle,
  Pencil,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Settings2,
  TerminalSquare,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { ScrollArea } from "@/components/ui/scroll-area.tsx";
import { Separator } from "@/components/ui/separator.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { getBasePath } from "@/lib/base-path";
import { getCookie, isElectron } from "@/ui/main-axios.ts";
import { TOTPDialog } from "@/ui/desktop/navigation/dialogs/TOTPDialog.tsx";
import { WarpgateDialog } from "@/ui/desktop/navigation/dialogs/WarpgateDialog.tsx";
import { SSHAuthDialog } from "@/ui/desktop/navigation/dialogs/SSHAuthDialog.tsx";
import { HostKeyVerificationDialog } from "@/ui/desktop/navigation/dialogs/HostKeyVerificationDialog.tsx";
import type { SSHHost } from "@/types";
import {
  CodexWorkspaceExplorer,
  type CodexRuntimeAuth,
} from "@/ui/desktop/apps/features/codex/CodexWorkspaceExplorer.tsx";

type RpcId = string | number;

interface JsonRpcMessage {
  id?: RpcId;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: {
    message?: string;
    code?: number;
    [key: string]: unknown;
  };
}

interface CodexThread {
  id: string;
  name?: string;
  preview?: string;
  createdAt?: number;
  updatedAt?: number;
  status?: { type?: string; [key: string]: unknown } | string;
  turns?: CodexTurn[];
  cwd?: string;
  modelProvider?: string;
  cliVersion?: string;
  [key: string]: unknown;
}

interface CodexTurn {
  id: string;
  status?: string;
  items?: CodexItem[];
  diff?: string;
  plan?: Array<{ step: string; status: string }>;
  [key: string]: unknown;
}

interface CodexItem {
  id: string;
  type: string;
  [key: string]: unknown;
}

interface PendingServerRequest {
  id: RpcId;
  method: string;
  params: Record<string, unknown>;
}

interface CodexSessionMetadata {
  model?: string;
  modelProvider?: string;
  reasoningEffort?: string;
  cwd?: string;
}

interface HostKeyVerificationState {
  scenario: "new" | "changed";
  ip: string;
  port: number;
  hostname?: string;
  fingerprint: string;
  oldFingerprint?: string;
  keyType: string;
  oldKeyType?: string;
  algorithm: string;
}

interface CodexManagerProps {
  hostConfig?: SSHHost;
  title?: string;
  isVisible?: boolean;
  embedded?: boolean;
  onClose?: () => void;
}

type StoredCodexSettings = Record<string, { command?: string }>;
type StoredCodexWorkspaces = Record<
  string,
  {
    rootPath: string;
    threadId?: string;
  }
>;

const CODEX_SETTINGS_STORAGE_KEY = "termix_codex_settings_v1";
const CODEX_WORKSPACE_STORAGE_KEY = "termix_codex_workspace_v1";

function readStoredCodexSettings(): StoredCodexSettings {
  if (typeof window === "undefined") return {};

  try {
    const raw = window.localStorage.getItem(CODEX_SETTINGS_STORAGE_KEY);
    if (!raw) return {};

    const parsed = JSON.parse(raw) as StoredCodexSettings;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function getStoredCodexCommand(hostId?: number): string {
  if (!hostId) return "";
  return readStoredCodexSettings()[String(hostId)]?.command?.trim() || "";
}

function persistStoredCodexCommand(hostId: number, command: string): void {
  if (typeof window === "undefined") return;

  const settings = readStoredCodexSettings();
  const normalized = command.trim();

  if (normalized) {
    settings[String(hostId)] = { command: normalized };
  } else {
    delete settings[String(hostId)];
  }

  window.localStorage.setItem(
    CODEX_SETTINGS_STORAGE_KEY,
    JSON.stringify(settings),
  );
}

function readStoredCodexWorkspaces(): StoredCodexWorkspaces {
  if (typeof window === "undefined") return {};

  try {
    const raw = window.localStorage.getItem(CODEX_WORKSPACE_STORAGE_KEY);
    if (!raw) return {};

    const parsed = JSON.parse(raw) as StoredCodexWorkspaces;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function getStoredCodexWorkspace(hostId?: number): {
  rootPath: string;
  threadId?: string;
} | null {
  if (!hostId) return null;
  const workspace = readStoredCodexWorkspaces()[String(hostId)];
  if (!workspace?.rootPath) return null;
  return {
    rootPath: workspace.rootPath,
    threadId: workspace.threadId,
  };
}

function persistStoredCodexWorkspace(
  hostId: number,
  workspace: {
    rootPath: string;
    threadId?: string;
  } | null,
): void {
  if (typeof window === "undefined") return;

  const workspaces = readStoredCodexWorkspaces();
  if (workspace?.rootPath) {
    workspaces[String(hostId)] = {
      rootPath: workspace.rootPath,
      threadId: workspace.threadId,
    };
  } else {
    delete workspaces[String(hostId)];
  }

  window.localStorage.setItem(
    CODEX_WORKSPACE_STORAGE_KEY,
    JSON.stringify(workspaces),
  );
}

function formatTimestamp(value?: number): string {
  if (!value) return "";
  const date = new Date(value < 1_000_000_000_000 ? value * 1000 : value);
  return date.toLocaleString();
}

function itemStatusVariant(status?: string): "default" | "secondary" | "destructive" | "outline" {
  if (!status) return "outline";
  if (status === "completed" || status === "idle") return "secondary";
  if (status === "failed" || status === "declined") return "destructive";
  return "outline";
}

function getStatusLabel(status?: string): string {
  if (!status) return "unknown";
  return status;
}

function extractThreadStatus(
  status?: CodexThread["status"],
): string | undefined {
  if (!status) return undefined;
  if (typeof status === "string") return status;
  return typeof status.type === "string" ? status.type : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function buildWsUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss" : "ws";
  const electronApp = isElectron();
  const isDev =
    !electronApp &&
    process.env.NODE_ENV === "development" &&
    (window.location.port === "3000" ||
      window.location.port === "5173" ||
      window.location.port === "");

  if (isDev) {
    return `${protocol}://localhost:30010`;
  }

  if (electronApp) {
    const baseUrl =
      (window as Window & { configuredServerUrl?: string }).configuredServerUrl ||
      "http://127.0.0.1:30001";
    const wsProtocol = baseUrl.startsWith("https://") ? "wss://" : "ws://";
    const wsHost = baseUrl.replace(/^https?:\/\//, "");
    return `${wsProtocol}${wsHost}/codex/websocket/`;
  }

  return `${protocol}://${window.location.host}${getBasePath()}/codex/websocket/`;
}

function normalizeTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object") {
        const item = part as { type?: string; text?: string; path?: string; url?: string };
        if (item.type === "text") return item.text || "";
        if (item.type === "localImage") return `[image] ${item.path || ""}`;
        if (item.type === "image") return `[image] ${item.url || ""}`;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function summarizeLabel(value: string, maxLength = 72): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (!compact) return "";
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, maxLength - 1).trimEnd()}…`;
}

function buildStableRenderKey(
  counts: Map<string, number>,
  fallbackPrefix: string,
  rawId: unknown,
  index: number,
): string {
  const baseKey =
    optionalString(rawId) || `${fallbackPrefix}-${index + 1}`;
  const occurrence = counts.get(baseKey) || 0;
  counts.set(baseKey, occurrence + 1);
  return occurrence === 0 ? baseKey : `${baseKey}::${occurrence + 1}`;
}

function getTurnErrorMessage(turn: CodexTurn): string {
  const error = turn.error;
  if (!error) return "";
  if (typeof error === "string") return error;
  if (typeof error !== "object") return "";

  const errorRecord = error as Record<string, unknown>;
  const codexErrorInfo =
    (errorRecord.codexErrorInfo as Record<string, unknown> | undefined) ||
    (errorRecord.codex_error_info as Record<string, unknown> | undefined);
  const code =
    optionalString(codexErrorInfo?.code) ||
    optionalString(codexErrorInfo?.type);
  const message = optionalString(errorRecord.message);
  const details =
    optionalString(errorRecord.additionalDetails) ||
    optionalString(errorRecord.additional_details);

  return [code ? `[${code}]` : "", message, details]
    .filter(Boolean)
    .join(" ");
}

export function CodexManager({
  hostConfig,
  title,
  isVisible = true,
}: CodexManagerProps): React.ReactElement {
  const { t } = useTranslation();
  const wsRef = React.useRef<WebSocket | null>(null);
  const pendingRpcRef = React.useRef(
    new Map<
      RpcId,
      {
        resolve: (value: Record<string, unknown>) => void;
        reject: (reason?: unknown) => void;
      }
    >(),
  );
  const requestIdRef = React.useRef(100);
  const pingIntervalRef = React.useRef<ReturnType<typeof setInterval> | null>(
    null,
  );
  const scrollViewportRef = React.useRef<HTMLDivElement | null>(null);
  const currentThreadRef = React.useRef<CodexThread | null>(null);
  const activeTurnIdRef = React.useRef<string | null>(null);

  const [isConnecting, setIsConnecting] = React.useState(false);
  const [bridgeReady, setBridgeReady] = React.useState(false);
  const [connectionError, setConnectionError] = React.useState<string | null>(
    null,
  );
  const [stderrLines, setStderrLines] = React.useState<string[]>([]);
  const [threads, setThreads] = React.useState<CodexThread[]>([]);
  const [isLoadingThreads, setIsLoadingThreads] = React.useState(false);
  const [currentThread, setCurrentThread] = React.useState<CodexThread | null>(
    null,
  );
  const [currentThreadLoaded, setCurrentThreadLoaded] = React.useState(false);
  const [isLoadingThread, setIsLoadingThread] = React.useState(false);
  const [activeTurnId, setActiveTurnId] = React.useState<string | null>(null);
  const [prompt, setPrompt] = React.useState("");
  const [isSending, setIsSending] = React.useState(false);
  const [workspaceBinding, setWorkspaceBinding] = React.useState<{
    rootPath: string;
    threadId?: string;
  } | null>(null);
  const [currentCwd, setCurrentCwd] = React.useState(
    hostConfig?.defaultPath || "/",
  );
  const [leftSidebarView, setLeftSidebarView] = React.useState<
    "history" | "files"
  >("history");
  const [runtimeAuth, setRuntimeAuth] =
    React.useState<CodexRuntimeAuth | null>(null);
  const [sessionMetadata, setSessionMetadata] =
    React.useState<CodexSessionMetadata | null>(null);
  const [detailsDialogOpen, setDetailsDialogOpen] = React.useState(false);
  const [renameDialogOpen, setRenameDialogOpen] = React.useState(false);
  const [workspacePickerDialogOpen, setWorkspacePickerDialogOpen] =
    React.useState(false);
  const [draftThreadName, setDraftThreadName] = React.useState("");
  const [configDialogOpen, setConfigDialogOpen] = React.useState(false);
  const [codexCommand, setCodexCommand] = React.useState("");
  const [draftCodexCommand, setDraftCodexCommand] = React.useState("");
  const [pendingServerRequests, setPendingServerRequests] = React.useState<
    PendingServerRequest[]
  >([]);
  const [totpRequired, setTotpRequired] = React.useState(false);
  const [totpPrompt, setTotpPrompt] = React.useState("");
  const [warpgateAuthRequired, setWarpgateAuthRequired] = React.useState(false);
  const [warpgateAuthUrl, setWarpgateAuthUrl] = React.useState("");
  const [warpgateSecurityKey, setWarpgateSecurityKey] = React.useState("");
  const [showAuthDialog, setShowAuthDialog] = React.useState(false);
  const [authDialogReason, setAuthDialogReason] = React.useState<
    "no_keyboard" | "auth_failed" | "timeout"
  >("auth_failed");
  const [hostKeyVerification, setHostKeyVerification] =
    React.useState<HostKeyVerificationState | null>(null);

  React.useEffect(() => {
    const storedWorkspace = getStoredCodexWorkspace(hostConfig?.id);
    setWorkspaceBinding(storedWorkspace);
    setCurrentCwd(storedWorkspace?.rootPath || hostConfig?.defaultPath || "/");
    setCurrentThread(null);
    setCurrentThreadLoaded(false);
    setActiveTurnId(null);
    setPrompt("");
    setPendingServerRequests([]);
    setThreads([]);
    setStderrLines([]);
    setConnectionError(null);
    setLeftSidebarView("history");
    setRuntimeAuth(null);
    setSessionMetadata(null);
    setDetailsDialogOpen(false);
    setRenameDialogOpen(false);
    setWorkspacePickerDialogOpen(false);
    setDraftThreadName("");
  }, [hostConfig?.defaultPath, hostConfig?.id]);

  React.useEffect(() => {
    const storedCommand = getStoredCodexCommand(hostConfig?.id);
    setCodexCommand(storedCommand);
    setDraftCodexCommand(storedCommand);
  }, [hostConfig?.id]);

  const persistWorkspaceBinding = React.useCallback(
    (nextWorkspace: { rootPath: string; threadId?: string } | null) => {
      const hostId = hostConfig?.id;
      if (!hostId) return;
      persistStoredCodexWorkspace(hostId, nextWorkspace);
      setWorkspaceBinding(nextWorkspace);
      setCurrentCwd(nextWorkspace?.rootPath || hostConfig?.defaultPath || "/");
    },
    [hostConfig?.defaultPath, hostConfig?.id],
  );

  const syncSessionMetadata = React.useCallback(
    (
      nextThread?: CodexThread | null,
      response?: Record<string, unknown>,
    ) => {
      setSessionMetadata((previous) => {
        const nextValue: CodexSessionMetadata = {
          model:
            optionalString(response?.model) ||
            previous?.model,
          modelProvider:
            optionalString(response?.modelProvider) ||
            optionalString(response?.model_provider) ||
            optionalString(nextThread?.modelProvider) ||
            optionalString(nextThread?.model_provider) ||
            previous?.modelProvider,
          reasoningEffort:
            optionalString(response?.reasoningEffort) ||
            optionalString(response?.reasoning_effort) ||
            previous?.reasoningEffort,
          cwd:
            optionalString(response?.cwd) ||
            optionalString(nextThread?.cwd) ||
            previous?.cwd,
        };

        if (
          !nextValue.model &&
          !nextValue.modelProvider &&
          !nextValue.reasoningEffort &&
          !nextValue.cwd
        ) {
          return null;
        }

        return nextValue;
      });
    },
    [],
  );

  React.useEffect(() => {
    currentThreadRef.current = currentThread;
  }, [currentThread]);

  React.useEffect(() => {
    activeTurnIdRef.current = activeTurnId;
  }, [activeTurnId]);

  React.useEffect(() => {
    if (!isVisible) return;
    const viewport = scrollViewportRef.current;
    if (viewport) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [currentThread, pendingServerRequests, isVisible]);

  const rejectPendingRpc = React.useCallback((error: Error) => {
    for (const pending of pendingRpcRef.current.values()) {
      pending.reject(error);
    }
    pendingRpcRef.current.clear();
  }, []);

  const sendWs = React.useCallback((payload: Record<string, unknown>) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      throw new Error("Codex WebSocket is not connected");
    }
    wsRef.current.send(JSON.stringify(payload));
  }, []);

  const sendRpc = React.useCallback(
    <T extends Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>,
    ): Promise<T> => {
      const id = ++requestIdRef.current;
      return new Promise<T>((resolve, reject) => {
        pendingRpcRef.current.set(id, {
          resolve: (value) => resolve(value as T),
          reject,
        });

        try {
          sendWs({
            type: "rpc",
            message: {
              id,
              method,
              params,
            },
          });
        } catch (error) {
          pendingRpcRef.current.delete(id);
          reject(error);
        }
      });
    },
    [sendWs],
  );

  const updateCurrentThread = React.useCallback(
    (updater: (thread: CodexThread | null) => CodexThread | null) => {
      setCurrentThread((previous) => updater(previous));
    },
    [],
  );

  const upsertTurn = React.useCallback(
    (turnId: string, updates: Partial<CodexTurn>) => {
      updateCurrentThread((thread) => {
        if (!thread) return thread;
        const turns = [...(thread.turns || [])];
        const index = turns.findIndex((turn) => turn.id === turnId);
        const existingTurn = index >= 0 ? turns[index] : null;
        const nextItems =
          Array.isArray(updates.items) &&
          (updates.items.length > 0 || !(existingTurn?.items?.length ?? 0))
            ? updates.items
            : (existingTurn?.items ?? []);
        const nextTurn: CodexTurn = {
          ...(existingTurn ?? { id: turnId, items: [] }),
          ...updates,
          items: nextItems,
        };

        if (index >= 0) {
          turns[index] = nextTurn;
        } else {
          turns.push(nextTurn);
        }

        return {
          ...thread,
          turns,
        };
      });
    },
    [updateCurrentThread],
  );

  const upsertTurnItem = React.useCallback(
    (turnId: string, item: CodexItem) => {
      updateCurrentThread((thread) => {
        if (!thread) return thread;
        const turns = [...(thread.turns || [])];
        const turnIndex = turns.findIndex((turn) => turn.id === turnId);
        const turn =
          turnIndex >= 0
            ? { ...turns[turnIndex], items: [...(turns[turnIndex].items || [])] }
            : { id: turnId, status: "inProgress", items: [] as CodexItem[] };

        const itemIndex = turn.items.findIndex((existing) => existing.id === item.id);
        if (itemIndex >= 0) {
          turn.items[itemIndex] = {
            ...turn.items[itemIndex],
            ...item,
          };
        } else {
          turn.items.push(item);
        }

        if (turnIndex >= 0) {
          turns[turnIndex] = turn;
        } else {
          turns.push(turn);
        }

        return {
          ...thread,
          turns,
        };
      });
    },
    [updateCurrentThread],
  );

  const appendItemText = React.useCallback(
    (
      turnId: string,
      itemId: string,
      itemType: string,
      field: string,
      delta: string,
      defaults: Record<string, unknown> = {},
    ) => {
      updateCurrentThread((thread) => {
        if (!thread) return thread;
        const turns = [...(thread.turns || [])];
        const turnIndex = turns.findIndex((turn) => turn.id === turnId);
        const turn =
          turnIndex >= 0
            ? { ...turns[turnIndex], items: [...(turns[turnIndex].items || [])] }
            : { id: turnId, status: "inProgress", items: [] as CodexItem[] };

        const itemIndex = turn.items.findIndex((existing) => existing.id === itemId);
        const baseItem =
          itemIndex >= 0
            ? turn.items[itemIndex]
            : ({ id: itemId, type: itemType, ...defaults } as CodexItem);

        const currentValue =
          typeof baseItem[field] === "string" ? (baseItem[field] as string) : "";

        const nextItem: CodexItem = {
          ...baseItem,
          ...defaults,
          [field]: `${currentValue}${delta}`,
        };

        if (itemIndex >= 0) {
          turn.items[itemIndex] = nextItem;
        } else {
          turn.items.push(nextItem);
        }

        if (turnIndex >= 0) {
          turns[turnIndex] = turn;
        } else {
          turns.push(turn);
        }

        return {
          ...thread,
          turns,
        };
      });
    },
    [updateCurrentThread],
  );

  const loadThreads = React.useCallback(async () => {
    setIsLoadingThreads(true);
    try {
      const result = await sendRpc<{
        data?: CodexThread[];
      }>("thread/list", {
        cursor: null,
        limit: 50,
        sortKey: "updated_at",
      });
      setThreads(Array.isArray(result.data) ? result.data : []);
    } catch {
      toast.error(t("codex.failedToLoadThreads"));
    } finally {
      setIsLoadingThreads(false);
    }
  }, [sendRpc, t]);

  const loadThread = React.useCallback(
    async (threadId: string) => {
      setIsLoadingThread(true);
      try {
        const result = await sendRpc<{ thread?: CodexThread }>("thread/read", {
          threadId,
          includeTurns: true,
        });
        if (result.thread) {
          setCurrentThread({
            ...result.thread,
            turns: Array.isArray(result.thread.turns) ? result.thread.turns : [],
          });
          syncSessionMetadata(result.thread);
          setCurrentThreadLoaded(false);
          setActiveTurnId(null);
        }
      } catch {
        toast.error(t("codex.failedToLoadThread"));
      } finally {
        setIsLoadingThread(false);
      }
    },
    [sendRpc, syncSessionMetadata, t],
  );

  const startThread = React.useCallback(async (): Promise<CodexThread> => {
    if (!workspaceBinding?.rootPath) {
      throw new Error(t("codex.workspaceSelectionRequired"));
    }

    const params: Record<string, unknown> = {
      persistExtendedHistory: true,
    };
    if (currentCwd.trim()) {
      params.cwd = currentCwd.trim();
    }

    const result = await sendRpc<{
      thread: CodexThread;
      model?: string;
      modelProvider?: string;
      reasoningEffort?: string;
      cwd?: string;
    }>("thread/start", params);
    const nextThread: CodexThread = {
      ...result.thread,
      turns: Array.isArray(result.thread.turns) ? result.thread.turns : [],
    };
    setCurrentThread(nextThread);
    syncSessionMetadata(nextThread, result);
    setCurrentThreadLoaded(true);
    persistWorkspaceBinding({
      rootPath: workspaceBinding.rootPath,
      threadId: nextThread.id,
    });
    await loadThreads();
    return nextThread;
  }, [
    currentCwd,
    loadThreads,
    persistWorkspaceBinding,
    sendRpc,
    syncSessionMetadata,
    t,
    workspaceBinding,
  ]);

  const resumeThread = React.useCallback(
    async (threadId: string): Promise<CodexThread> => {
      if (!workspaceBinding?.rootPath) {
        throw new Error(t("codex.workspaceSelectionRequired"));
      }

      const params: Record<string, unknown> = {
        threadId,
        persistExtendedHistory: true,
      };
      if (currentCwd.trim()) {
        params.cwd = currentCwd.trim();
      }

      const result = await sendRpc<{
        thread: CodexThread;
        model?: string;
        modelProvider?: string;
        reasoningEffort?: string;
        cwd?: string;
      }>("thread/resume", params);
      const nextThread: CodexThread = {
        ...result.thread,
        turns: Array.isArray(result.thread.turns) ? result.thread.turns : [],
      };
      setCurrentThread(nextThread);
      syncSessionMetadata(nextThread, result);
      setCurrentThreadLoaded(true);
      persistWorkspaceBinding({
        rootPath: workspaceBinding.rootPath,
        threadId,
      });
      await loadThreads();
      return nextThread;
    },
    [
      currentCwd,
      loadThreads,
      persistWorkspaceBinding,
      sendRpc,
      syncSessionMetadata,
      t,
      workspaceBinding,
    ],
  );

  const ensureActiveThread = React.useCallback(async (): Promise<CodexThread> => {
    if (!workspaceBinding?.rootPath) {
      throw new Error(t("codex.workspaceSelectionRequired"));
    }

    if (workspaceBinding.threadId) {
      if (
        currentThread?.id === workspaceBinding.threadId &&
        currentThreadLoaded
      ) {
        return currentThread;
      }
      return resumeThread(workspaceBinding.threadId);
    }

    if (!currentThread) {
      return startThread();
    }
    if (!currentThreadLoaded) {
      return resumeThread(currentThread.id);
    }
    return currentThread;
  }, [
    currentThread,
    currentThreadLoaded,
    resumeThread,
    startThread,
    t,
    workspaceBinding,
  ]);

  const handleSendPrompt = React.useCallback(async () => {
    const promptText = prompt.trim();
    if (
      !promptText ||
      isSending ||
      !bridgeReady ||
      activeTurnId ||
      !workspaceBinding?.rootPath
    ) {
      return;
    }

    setIsSending(true);
    setConnectionError(null);
    setPrompt("");

    try {
      const thread = await ensureActiveThread();
      const params: Record<string, unknown> = {
        threadId: thread.id,
        input: [{ type: "text", text: promptText }],
      };
      if (currentCwd.trim()) {
        params.cwd = currentCwd.trim();
      }
      const result = await sendRpc<{ turn?: CodexTurn }>("turn/start", params);
      if (result.turn?.id) {
        setActiveTurnId(result.turn.id);
        upsertTurn(result.turn.id, {
          ...result.turn,
          items: Array.isArray(result.turn.items) ? result.turn.items : undefined,
        });
      }
    } catch (error) {
      setPrompt(promptText);
      toast.error(
        error instanceof Error ? error.message : t("codex.failedToSendPrompt"),
      );
    } finally {
      setIsSending(false);
    }
  }, [
    activeTurnId,
    bridgeReady,
    currentCwd,
    ensureActiveThread,
    isSending,
    prompt,
    sendRpc,
    t,
    upsertTurn,
    workspaceBinding?.rootPath,
  ]);

  const resetConversationState = React.useCallback(() => {
    setCurrentThread(null);
    setCurrentThreadLoaded(false);
    setActiveTurnId(null);
    setPrompt("");
    setPendingServerRequests([]);
    setThreads([]);
    setSessionMetadata(null);
    setDetailsDialogOpen(false);
    setRenameDialogOpen(false);
    setDraftThreadName("");
    setLeftSidebarView("history");
  }, []);

  const interruptTurn = React.useCallback(async () => {
    if (!currentThread?.id || !activeTurnId) return;
    try {
      await sendRpc("turn/interrupt", {
        threadId: currentThread.id,
        turnId: activeTurnId,
      });
    } catch {
      toast.error(t("codex.failedToInterruptTurn"));
    }
  }, [activeTurnId, currentThread?.id, sendRpc, t]);

  const clearCurrentThread = React.useCallback(() => {
    setCurrentThread(null);
    setCurrentThreadLoaded(false);
    setActiveTurnId(null);
    setPendingServerRequests([]);
  }, []);

  const respondToServerRequest = React.useCallback(
    (requestId: RpcId, result: Record<string, unknown>) => {
      try {
        sendWs({
          type: "rpc",
          message: {
            id: requestId,
            result,
          },
        });
      } catch {
        toast.error(t("codex.failedToRespondToRequest"));
      }
    },
    [sendWs, t],
  );

  const handleRpcNotification = React.useCallback(
    async (message: JsonRpcMessage) => {
      const params = message.params || {};
      const threadId =
        (params.threadId as string | undefined) || currentThreadRef.current?.id;
      const turnId =
        (params.turnId as string | undefined) || activeTurnIdRef.current || "";

      switch (message.method) {
        case "thread/started":
          if (params.thread) {
            const thread = params.thread as unknown as CodexThread;
            setCurrentThread((previous) => ({
              ...(previous?.id === thread.id ? previous : {}),
              ...thread,
              turns:
                Array.isArray(thread.turns) &&
                (thread.turns.length > 0 || !(previous?.turns?.length ?? 0))
                  ? thread.turns
                  : (previous?.turns ?? []),
            }));
            syncSessionMetadata(thread, params);
            setCurrentThreadLoaded(true);
          }
          await loadThreads();
          break;

        case "thread/status/changed":
          if (threadId && currentThreadRef.current?.id === threadId) {
            updateCurrentThread((thread) =>
              thread
                ? {
                    ...thread,
                    status: params.status as CodexThread["status"],
                  }
                : thread,
            );
          }
          setThreads((previous) =>
            previous.map((thread) =>
              thread.id === threadId
                ? { ...thread, status: params.status as CodexThread["status"] }
                : thread,
            ),
          );
          break;

        case "thread/name/updated":
          if (threadId) {
            const nextName =
              optionalString(params.threadName) ||
              optionalString(params.thread_name);

            if (currentThreadRef.current?.id === threadId) {
              updateCurrentThread((thread) =>
                thread
                  ? {
                      ...thread,
                      name: nextName || thread.name,
                    }
                  : thread,
              );
            }

            setThreads((previous) =>
              previous.map((thread) =>
                thread.id === threadId
                  ? { ...thread, name: nextName || thread.name }
                  : thread,
              ),
            );
          }
          break;

        case "turn/started":
          if ((params.turn as CodexTurn | undefined)?.id) {
            const turn = params.turn as CodexTurn;
            setActiveTurnId(turn.id);
            upsertTurn(turn.id, {
              ...turn,
              items: Array.isArray(turn.items) ? turn.items : undefined,
            });
          }
          break;

        case "turn/completed":
          if ((params.turn as CodexTurn | undefined)?.id) {
            const turn = params.turn as CodexTurn;
            upsertTurn(turn.id, {
              ...turn,
              items: Array.isArray(turn.items) ? turn.items : undefined,
            });
          }
          setActiveTurnId(null);
          setCurrentThreadLoaded(true);
          await loadThreads();
          break;

        case "turn/diff/updated":
          if (turnId) {
            upsertTurn(turnId, {
              diff: typeof params.diff === "string" ? params.diff : "",
            });
          }
          break;

        case "turn/plan/updated":
          if (turnId) {
            upsertTurn(turnId, {
              plan: Array.isArray(params.plan)
                ? (params.plan as CodexTurn["plan"])
                : [],
            });
          }
          break;

        case "item/started":
        case "item/updated":
        case "item/completed":
          if (turnId && params.item) {
            upsertTurnItem(turnId, params.item as unknown as CodexItem);
          }
          break;

        case "item/agentMessage/delta":
          if (turnId && typeof params.itemId === "string") {
            appendItemText(
              turnId,
              params.itemId,
              "agentMessage",
              "text",
              typeof params.delta === "string" ? params.delta : "",
            );
          }
          break;

        case "item/reasoning/summaryTextDelta":
          if (turnId && typeof params.itemId === "string") {
            appendItemText(
              turnId,
              params.itemId,
              "reasoning",
              "summaryText",
              typeof params.delta === "string" ? params.delta : "",
            );
          }
          break;

        case "item/reasoning/textDelta":
          if (turnId && typeof params.itemId === "string") {
            appendItemText(
              turnId,
              params.itemId,
              "reasoning",
              "contentText",
              typeof params.delta === "string" ? params.delta : "",
            );
          }
          break;

        case "item/commandExecution/outputDelta":
          if (turnId && typeof params.itemId === "string") {
            appendItemText(
              turnId,
              params.itemId,
              "commandExecution",
              "aggregatedOutput",
              typeof params.delta === "string" ? params.delta : "",
            );
          }
          break;

        case "item/fileChange/outputDelta":
          if (turnId && typeof params.itemId === "string") {
            appendItemText(
              turnId,
              params.itemId,
              "fileChange",
              "output",
              typeof params.delta === "string" ? params.delta : "",
            );
          }
          break;

        case "serverRequest/resolved":
          setPendingServerRequests((previous) =>
            previous.filter((request) => request.id !== params.requestId),
          );
          break;

        case "error":
          if (turnId && params.error) {
            upsertTurn(turnId, {
              status: "failed",
              error: params.error,
            });
            setActiveTurnId(null);
          }
          toast.error(
            (params.error as { message?: string } | undefined)?.message ||
              t("codex.codexError"),
          );
          break;

        default:
          break;
      }
    },
    [appendItemText, loadThreads, t, updateCurrentThread, upsertTurn, upsertTurnItem],
  );

  const handleRpcMessage = React.useCallback(
    async (message: JsonRpcMessage) => {
      if (
        message.id !== undefined &&
        (Object.prototype.hasOwnProperty.call(message, "result") ||
          Object.prototype.hasOwnProperty.call(message, "error")) &&
        !message.method
      ) {
        const pending = pendingRpcRef.current.get(message.id);
        if (!pending) return;
        pendingRpcRef.current.delete(message.id);
        if (message.error) {
          pending.reject(new Error(message.error.message || "Codex request failed"));
        } else {
          pending.resolve((message.result || {}) as Record<string, unknown>);
        }
        return;
      }

      if (message.method && message.id !== undefined) {
        setPendingServerRequests((previous) => [
          ...previous.filter((request) => request.id !== message.id),
          {
            id: message.id,
            method: message.method,
            params: message.params || {},
          },
        ]);
        return;
      }

      if (message.method) {
        await handleRpcNotification(message);
      }
    },
    [handleRpcNotification],
  );

  const connectBridge = React.useCallback((overrideCodexCommand?: string) => {
    if (!hostConfig?.id) return;

    const jwtToken = getCookie("jwt");
    if (!jwtToken) {
      setConnectionError(t("codex.authRequired"));
      return;
    }

    if (wsRef.current && wsRef.current.readyState !== WebSocket.CLOSED) {
      wsRef.current.close();
    }

    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }

    setIsConnecting(true);
    setBridgeReady(false);
    setConnectionError(null);
    setStderrLines([]);

    const wsUrl = `${buildWsUrl()}?token=${encodeURIComponent(jwtToken)}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      const configuredCommand =
        typeof overrideCodexCommand === "string"
          ? overrideCodexCommand.trim()
          : codexCommand.trim();
      const runtimeHostConfig =
        runtimeAuth?.authType === "password"
          ? {
              ...hostConfig,
              authType: "password",
              password: runtimeAuth.password,
              key: undefined,
              keyPassword: undefined,
            }
          : runtimeAuth?.authType === "key"
            ? {
                ...hostConfig,
                authType: "key",
                key: runtimeAuth.sshKey,
                keyPassword: runtimeAuth.keyPassword,
                password: undefined,
              }
            : hostConfig;
      ws.send(
        JSON.stringify({
          type: "connect",
          data: {
            hostConfig: configuredCommand
              ? {
                  ...runtimeHostConfig,
                  codexCommand: configuredCommand,
                }
              : runtimeHostConfig,
          },
        }),
      );

      pingIntervalRef.current = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 30_000);
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws) return;
      let message: Record<string, unknown>;
      try {
        message = JSON.parse(event.data) as Record<string, unknown>;
      } catch {
        return;
      }

      switch (message.type) {
        case "ready":
          setIsConnecting(false);
          setBridgeReady(true);
          setConnectionError(null);
          if (!workspaceBinding?.threadId) {
            void loadThreads();
          }
          break;

        case "rpc":
          void handleRpcMessage(message.message as JsonRpcMessage);
          break;

        case "stderr":
          setStderrLines((previous) => [
            ...previous.slice(-24),
            String(message.data || ""),
          ]);
          break;

        case "totp_required":
          setTotpRequired(true);
          setTotpPrompt(String(message.prompt || ""));
          setIsConnecting(false);
          break;

        case "totp_retry":
          toast.error(t("codex.invalidTotp"));
          break;

        case "warpgate_auth_required":
          setWarpgateAuthRequired(true);
          setWarpgateAuthUrl(String(message.url || ""));
          setWarpgateSecurityKey(String(message.securityKey || ""));
          setIsConnecting(false);
          break;

        case "host_key_verification_required":
        case "host_key_changed":
          setHostKeyVerification(
            message.data as HostKeyVerificationState,
          );
          setIsConnecting(false);
          break;

        case "auth_required":
          setAuthDialogReason(
            ((message.reason as string) || "auth_failed") as
              | "no_keyboard"
              | "auth_failed"
              | "timeout",
          );
          setShowAuthDialog(true);
          setIsConnecting(false);
          break;

        case "error":
          setConnectionError(String(message.message || t("codex.connectionFailed")));
          setIsConnecting(false);
          setBridgeReady(false);
          break;

        case "disconnected":
          setBridgeReady(false);
          setIsConnecting(false);
          setActiveTurnId(null);
          rejectPendingRpc(new Error(String(message.message || "Disconnected")));
          break;

        case "pong":
        default:
          break;
      }
    };

    ws.onerror = () => {
      if (wsRef.current !== ws) return;
      setConnectionError(t("codex.connectionFailed"));
      setIsConnecting(false);
      setBridgeReady(false);
    };

    ws.onclose = () => {
      if (pingIntervalRef.current) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      setBridgeReady(false);
      setIsConnecting(false);
    };
  }, [
    codexCommand,
    handleRpcMessage,
    hostConfig,
    loadThreads,
    rejectPendingRpc,
    runtimeAuth,
    t,
    workspaceBinding?.threadId,
  ]);

  const connectBridgeRef = React.useRef(connectBridge);

  React.useEffect(() => {
    connectBridgeRef.current = connectBridge;
  }, [connectBridge]);

  React.useEffect(() => {
    if (!workspaceBinding?.rootPath) {
      return () => {
        if (pingIntervalRef.current) {
          clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }
        rejectPendingRpc(new Error("Codex bridge closed"));
        if (wsRef.current) {
          try {
            wsRef.current.send(JSON.stringify({ type: "disconnect" }));
          } catch {
            // ignore
          }
          wsRef.current.close();
          wsRef.current = null;
        }
      };
    }

    const connectTimer = window.setTimeout(() => {
      connectBridgeRef.current();
    }, 100);

    return () => {
      window.clearTimeout(connectTimer);
      if (pingIntervalRef.current) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      rejectPendingRpc(new Error("Codex bridge closed"));
      if (wsRef.current) {
        try {
          wsRef.current.send(JSON.stringify({ type: "disconnect" }));
        } catch {
          // ignore
        }
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [hostConfig?.id, rejectPendingRpc, workspaceBinding?.rootPath]);

  React.useEffect(() => {
    if (!bridgeReady || !workspaceBinding?.threadId || !workspaceBinding.rootPath) {
      return;
    }
    if (
      currentThread?.id === workspaceBinding.threadId &&
      currentThreadLoaded
    ) {
      return;
    }

    void resumeThread(workspaceBinding.threadId).catch(() => {
      persistWorkspaceBinding({
        rootPath: workspaceBinding.rootPath,
      });
      setCurrentThread(null);
      setCurrentThreadLoaded(false);
    });
  }, [
    bridgeReady,
    currentThread?.id,
    currentThreadLoaded,
    persistWorkspaceBinding,
    resumeThread,
    workspaceBinding,
  ]);

  const handleApprovalDecision = React.useCallback(
    (request: PendingServerRequest, decision: string) => {
      if (request.method === "mcpServer/elicitation/request") {
        respondToServerRequest(request.id, {
          action: decision === "accept" ? "accept" : decision,
          content: null,
        });
        return;
      }

      respondToServerRequest(request.id, {
        decision,
      });
    },
    [respondToServerRequest],
  );

  const pendingApprovalButtons = React.useCallback(
    (request: PendingServerRequest) => {
      const decisions = Array.isArray(request.params.availableDecisions)
        ? (request.params.availableDecisions as string[])
        : request.method === "mcpServer/elicitation/request"
          ? ["decline", "cancel"]
          : ["accept", "acceptForSession", "decline", "cancel"];

      return decisions.map((decision) => {
        const variant: "default" | "outline" =
          decision === "decline" || decision === "cancel"
            ? "outline"
            : "default";
        return (
          <Button
            key={`${request.id}-${decision}`}
            size="sm"
            variant={variant}
            onClick={() => handleApprovalDecision(request, decision)}
          >
            {decision === "accept"
              ? t("codex.approve")
              : decision === "acceptForSession"
                ? t("codex.approveForSession")
                : decision === "decline"
                  ? t("codex.decline")
                  : decision === "cancel"
                    ? t("common.cancel")
                    : decision}
          </Button>
        );
      });
    },
    [handleApprovalDecision, t],
  );

  const renderThreadItem = React.useCallback(
    (item: CodexItem) => {
      const itemType = item.type;

      if (itemType === "userMessage" || itemType === "user_message") {
        return (
          <div className="rounded-md border border-edge bg-canvas p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium">
              <History className="h-4 w-4" />
              {t("codex.user")}
            </div>
            <pre className="whitespace-pre-wrap break-words text-sm">
              {normalizeTextContent(item.content)}
            </pre>
          </div>
        );
      }

      if (itemType === "agentMessage" || itemType === "agent_message") {
        return (
          <div className="rounded-md border border-edge bg-base p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium">
              <Bot className="h-4 w-4" />
              {t("codex.codex")}
            </div>
            <pre className="whitespace-pre-wrap break-words text-sm">
              {typeof item.text === "string" ? item.text : ""}
            </pre>
          </div>
        );
      }

      if (itemType === "reasoning") {
        const reasoningText =
          (typeof item.summaryText === "string" && item.summaryText) ||
          (typeof item.summary === "string" && item.summary) ||
          (typeof item.contentText === "string" && item.contentText) ||
          "";

        return (
          <div className="rounded-md border border-dashed border-edge bg-canvas p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium">
              <Sparkles className="h-4 w-4" />
              {t("codex.reasoning")}
            </div>
            <pre className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
              {reasoningText}
            </pre>
          </div>
        );
      }

      if (itemType === "commandExecution" || itemType === "command_execution") {
        return (
          <div className="rounded-md border border-edge bg-base p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium">
              <TerminalSquare className="h-4 w-4" />
              {t("codex.command")}
              <Badge variant={itemStatusVariant(item.status as string)}>
                {getStatusLabel(item.status as string)}
              </Badge>
            </div>
            {typeof item.command === "string" && (
              <pre className="rounded bg-canvas px-3 py-2 text-xs whitespace-pre-wrap break-words">
                {item.command}
              </pre>
            )}
            {typeof item.cwd === "string" && item.cwd && (
              <div className="mt-2 text-xs text-muted-foreground">
                {t("codex.cwd")}: {item.cwd}
              </div>
            )}
            {typeof item.aggregatedOutput === "string" && item.aggregatedOutput && (
              <pre className="mt-3 max-h-64 overflow-auto rounded bg-canvas px-3 py-2 text-xs whitespace-pre-wrap break-words">
                {item.aggregatedOutput}
              </pre>
            )}
          </div>
        );
      }

      if (itemType === "fileChange" || itemType === "file_change") {
        const changes = Array.isArray(item.changes)
          ? (item.changes as Array<Record<string, unknown>>)
          : [];

        return (
          <div className="rounded-md border border-edge bg-base p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium">
              <FileDiff className="h-4 w-4" />
              {t("codex.fileChanges")}
              <Badge variant={itemStatusVariant(item.status as string)}>
                {getStatusLabel(item.status as string)}
              </Badge>
            </div>
            <div className="space-y-2">
              {changes.map((change, index) => (
                <div key={`${item.id}-${index}`} className="rounded bg-canvas p-2">
                  <div className="text-xs font-medium">
                    {String(change.path || t("codex.unknownPath"))}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {String(change.kind || "")}
                  </div>
                  {typeof change.diff === "string" && change.diff && (
                    <pre className="mt-2 whitespace-pre-wrap break-words text-xs">
                      {change.diff}
                    </pre>
                  )}
                </div>
              ))}
            </div>
            {typeof item.output === "string" && item.output && (
              <pre className="mt-3 max-h-40 overflow-auto rounded bg-canvas px-3 py-2 text-xs whitespace-pre-wrap break-words">
                {item.output}
              </pre>
            )}
          </div>
        );
      }

      if (itemType === "mcpToolCall" || itemType === "mcp_tool_call") {
        return (
          <div className="rounded-md border border-edge bg-base p-3">
            <div className="mb-2 flex items-center gap-2 text-sm font-medium">
              <ShieldCheck className="h-4 w-4" />
              {t("codex.mcpTool")}
              <Badge variant={itemStatusVariant(item.status as string)}>
                {getStatusLabel(item.status as string)}
              </Badge>
            </div>
            <div className="text-xs text-muted-foreground">
              {String(item.server || "")} / {String(item.tool || "")}
            </div>
            {item.arguments && (
              <pre className="mt-2 whitespace-pre-wrap break-words rounded bg-canvas px-3 py-2 text-xs">
                {JSON.stringify(item.arguments, null, 2)}
              </pre>
            )}
          </div>
        );
      }

      return (
        <div className="rounded-md border border-edge bg-base p-3">
          <div className="mb-2 flex items-center gap-2 text-sm font-medium">
            <Sparkles className="h-4 w-4" />
            {item.type}
          </div>
          <pre className="whitespace-pre-wrap break-words text-xs">
            {JSON.stringify(item, null, 2)}
          </pre>
        </div>
      );
    },
    [t],
  );

  const hostDisplayTitle =
    title ||
    hostConfig?.name ||
    (hostConfig ? `${hostConfig.username}@${hostConfig.ip}:${hostConfig.port}` : t("nav.codex"));
  const displayThreadId = currentThread?.id || workspaceBinding?.threadId || null;
  const displayThreadPreview = React.useMemo(() => {
    const listedThread = threads.find((thread) => thread.id === displayThreadId);
    const activePreview =
      optionalString(currentThread?.name) ||
      optionalString(listedThread?.name) ||
      optionalString(currentThread?.preview) ||
      optionalString(listedThread?.preview);

    return activePreview || t("codex.pendingWorkspaceSession");
  }, [currentThread, displayThreadId, t, threads]);

  const getTurnDisplayName = React.useCallback(
    (turn: CodexTurn, index: number): string => {
      const userMessage = (turn.items || []).find(
        (item) =>
          item.type === "userMessage" || item.type === "user_message",
      );
      const preview = userMessage
        ? summarizeLabel(normalizeTextContent(userMessage.content))
        : "";

      return preview || t("codex.untitledTurn");
    },
    [t],
  );

  const renderedTurns = React.useMemo(() => {
    const turnKeyCounts = new Map<string, number>();

    return (currentThread?.turns || []).map((turn, index) => {
      const renderKey = buildStableRenderKey(
        turnKeyCounts,
        "turn",
        turn.id,
        index,
      );
      const itemKeyCounts = new Map<string, number>();

      return {
        turn,
        index,
        renderKey,
        domId: `codex-turn-${renderKey}`,
        items: (turn.items || []).map((item, itemIndex) => ({
          item,
          renderKey: buildStableRenderKey(
            itemKeyCounts,
            item.type || "item",
            item.id,
            itemIndex,
          ),
        })),
      };
    });
  }, [currentThread?.turns]);

  const renderCurrentThread = (() => {
    if (!currentThread) {
      return (
        <div className="flex h-full items-center justify-center">
          <div className="max-w-md text-center">
            <Bot className="mx-auto mb-4 h-10 w-10 text-muted-foreground" />
            <div className="text-lg font-semibold">{t("codex.noConversation")}</div>
            <div className="mt-2 text-sm text-muted-foreground">
              {t("codex.startConversationHint")}
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="space-y-4 p-4">
        {renderedTurns.map(({ turn, index, renderKey, domId, items }) => (
          <div
            key={renderKey}
            id={domId}
            className="space-y-3 rounded-lg border border-edge p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">
                {getTurnDisplayName(turn, index)}
              </Badge>
              {turn.status && (
                <Badge variant={itemStatusVariant(turn.status)}>
                  {getStatusLabel(turn.status)}
                </Badge>
              )}
            </div>
            {getTurnErrorMessage(turn) && (
              <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                <div className="mb-2 flex items-center gap-2 font-medium">
                  <AlertTriangle className="h-4 w-4" />
                  {t("codex.turnError")}
                </div>
                <pre className="whitespace-pre-wrap break-words text-xs">
                  {getTurnErrorMessage(turn)}
                </pre>
              </div>
            )}
            {Array.isArray(turn.plan) && turn.plan.length > 0 && (
              <div className="rounded-md border border-dashed border-edge bg-canvas p-3">
                <div className="mb-2 text-sm font-medium">{t("codex.plan")}</div>
                <div className="space-y-2">
                  {turn.plan.map((step, index) => (
                    <div
                      key={`${turn.id}-plan-${index}`}
                      className="flex items-center justify-between gap-3 text-sm"
                    >
                      <span className="flex-1">{step.step}</span>
                      <Badge variant={itemStatusVariant(step.status)}>
                        {step.status}
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {typeof turn.diff === "string" && turn.diff && (
              <div className="rounded-md border border-edge bg-canvas p-3">
                <div className="mb-2 text-sm font-medium">{t("codex.turnDiff")}</div>
                <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-words text-xs">
                  {turn.diff}
                </pre>
              </div>
            )}
            {items.map(({ item, renderKey: itemRenderKey }) => (
              <div key={itemRenderKey}>{renderThreadItem(item)}</div>
            ))}
          </div>
        ))}
      </div>
    );
  })();

  const handleWorkspaceSelected = React.useCallback(
    (rootPath: string) => {
      persistWorkspaceBinding({ rootPath });
      resetConversationState();
      setConnectionError(null);
      setStderrLines([]);
      setWorkspacePickerDialogOpen(false);
      toast.success(t("codex.workspaceSelected"));
    },
    [persistWorkspaceBinding, resetConversationState, t],
  );

  const handleCreateConversationInCurrentWorkspace = React.useCallback(() => {
    if (!workspaceBinding?.rootPath) return;

    persistWorkspaceBinding({ rootPath: workspaceBinding.rootPath });
    resetConversationState();
    toast.success(t("codex.newConversationReady"));
  }, [persistWorkspaceBinding, resetConversationState, t, workspaceBinding?.rootPath]);

  const canCreateFreshConversation =
    !!workspaceBinding?.rootPath &&
    !activeTurnId &&
    !isLoadingThread &&
    !isSending &&
    pendingServerRequests.length === 0;

  const renderConversationActions = (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        onClick={handleCreateConversationInCurrentWorkspace}
        disabled={!canCreateFreshConversation}
      >
        <MessageSquarePlus className="mr-2 h-4 w-4" />
        {t("codex.newConversation")}
      </Button>
      <Button
        size="sm"
        variant="outline"
        onClick={() => setWorkspacePickerDialogOpen(true)}
        disabled={!canCreateFreshConversation}
      >
        <FolderSearch className="mr-2 h-4 w-4" />
        {t("codex.newConversationOtherDirectory")}
      </Button>
    </div>
  );

  const handleRenameThread = React.useCallback(async () => {
    const nextName = draftThreadName.trim();
    if (!displayThreadId || !nextName) return;

    try {
      await sendRpc("thread/name/set", {
        threadId: displayThreadId,
        name: nextName,
      });

      setCurrentThread((previous) =>
        previous?.id === displayThreadId
          ? {
              ...previous,
              name: nextName,
            }
          : previous,
      );
      setThreads((previous) =>
        previous.map((thread) =>
          thread.id === displayThreadId
            ? { ...thread, name: nextName }
            : thread,
        ),
      );
      setRenameDialogOpen(false);
      toast.success(t("codex.renameSessionSuccess"));
    } catch {
      toast.error(t("codex.renameSessionFailed"));
    }
  }, [displayThreadId, draftThreadName, sendRpc, t]);

  const renderHistorySidebar = (() => {
    if (!workspaceBinding?.rootPath) {
      return (
        <div className="p-4 text-sm text-muted-foreground">
          {t("codex.selectWorkspaceDescription")}
        </div>
      );
    }

    return (
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-3 p-3">
          <div className="rounded-md border border-border p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">
                  {displayThreadPreview}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {displayThreadId
                    ? t("codex.sessionReady")
                    : t("codex.pendingWorkspaceSession")}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8"
                  onClick={() => {
                    setDraftThreadName(
                      displayThreadId ? displayThreadPreview : "",
                    );
                    setRenameDialogOpen(true);
                  }}
                  disabled={!displayThreadId || !bridgeReady}
                  aria-label={t("codex.renameSession")}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-8 w-8"
                  onClick={() => setDetailsDialogOpen(true)}
                  aria-label={t("codex.details")}
                >
                  <Info className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Badge variant="outline">
                {currentThreadLoaded ? t("codex.connected") : t("codex.sessionReady")}
              </Badge>
              {activeTurnId && (
                <Badge variant="outline">{t("codex.turnRunning")}</Badge>
              )}
            </div>
          </div>

          {renderedTurns.map(({ turn, index, renderKey, domId }) => (
            <button
              key={renderKey}
              type="button"
              onClick={() => {
                const element = document.getElementById(domId);
                element?.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                });
              }}
              className="w-full rounded-md border border-border p-3 text-left transition-colors hover:bg-muted/50"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="truncate text-sm font-medium">
                  {getTurnDisplayName(turn, index)}
                </div>
                <Badge variant={itemStatusVariant(turn.status)}>
                  {getStatusLabel(turn.status)}
                </Badge>
              </div>
            </button>
          ))}

          {!currentThreadLoaded && workspaceBinding.threadId && (
            <Button
              className="w-full"
              variant="outline"
              onClick={() => void resumeThread(workspaceBinding.threadId!)}
              disabled={!bridgeReady || isLoadingThread}
            >
              {isLoadingThread ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Play className="mr-2 h-4 w-4" />
              )}
              {t("codex.resume")}
            </Button>
          )}

          {!workspaceBinding.threadId && (
            <div className="rounded-md border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
              {t("codex.fixedSessionHint")}
            </div>
          )}
        </div>
      </ScrollArea>
    );
  })();

  const handleSaveCodexConfig = React.useCallback(() => {
    const hostId = hostConfig?.id;
    if (!hostId) return;

    const nextCommand = draftCodexCommand.trim();
    persistStoredCodexCommand(hostId, nextCommand);
    setCodexCommand(nextCommand);
    setDraftCodexCommand(nextCommand);
    setConfigDialogOpen(false);
    setConnectionError(null);
    setStderrLines([]);
    if (workspaceBinding?.rootPath) {
      connectBridge(nextCommand);
    }
    toast.success(t("codex.configSaved"));
  }, [
    connectBridge,
    draftCodexCommand,
    hostConfig?.id,
    t,
    workspaceBinding?.rootPath,
  ]);

  const handleResetCodexConfig = React.useCallback(() => {
    const hostId = hostConfig?.id;
    if (!hostId) return;

    persistStoredCodexCommand(hostId, "");
    setCodexCommand("");
    setDraftCodexCommand("");
    setConfigDialogOpen(false);
    setConnectionError(null);
    setStderrLines([]);
    if (workspaceBinding?.rootPath) {
      connectBridge("");
    }
    toast.success(t("codex.configReset"));
  }, [connectBridge, hostConfig?.id, t, workspaceBinding?.rootPath]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {!workspaceBinding?.rootPath ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="border-b border-border bg-background p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <Sparkles className="h-4 w-4" />
                  {t("nav.codex")}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {hostDisplayTitle}
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setDraftCodexCommand(codexCommand);
                  setConfigDialogOpen(true);
                }}
              >
                <Settings2 className="mr-2 h-4 w-4" />
                {t("common.settings")}
              </Button>
            </div>
          </div>

          <div className="min-h-0 flex-1">
            <CodexWorkspaceExplorer
              hostConfig={hostConfig!}
              rootPath={hostConfig?.defaultPath || "/"}
              mode="select"
              runtimeAuth={runtimeAuth}
              onRuntimeAuthChange={setRuntimeAuth}
              onSelectRoot={handleWorkspaceSelected}
            />
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <div className="flex h-64 w-full shrink-0 flex-col border-b border-border bg-muted/20 md:h-auto md:w-80 md:border-b-0 md:border-r">
            <div className="p-4">
              <div className="min-w-0">
                <div className="text-sm font-semibold">{hostDisplayTitle}</div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Button
                  variant={leftSidebarView === "history" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setLeftSidebarView("history")}
                >
                  <History className="mr-2 h-4 w-4" />
                  {t("codex.history")}
                </Button>
                <Button
                  variant={leftSidebarView === "files" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setLeftSidebarView("files")}
                >
                  <FolderOpen className="mr-2 h-4 w-4" />
                  {t("codex.files")}
                </Button>
              </div>
            </div>
            <Separator />
            <div className="min-h-0 flex-1">
              {leftSidebarView === "history" ? (
                renderHistorySidebar
              ) : (
                <CodexWorkspaceExplorer
                  hostConfig={hostConfig!}
                  rootPath={workspaceBinding.rootPath}
                  mode="browse"
                  runtimeAuth={runtimeAuth}
                  onRuntimeAuthChange={setRuntimeAuth}
                />
              )}
            </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            <div className="border-b border-border bg-background p-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Sparkles className="h-4 w-4" />
                    {t("nav.codex")}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {hostDisplayTitle}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={bridgeReady ? "secondary" : "outline"}>
                    {bridgeReady ? t("codex.connected") : t("codex.connecting")}
                  </Badge>
                  {activeTurnId && (
                    <Badge variant="outline">{t("codex.turnRunning")}</Badge>
                  )}
                  {workspaceBinding.threadId && !currentThreadLoaded && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void resumeThread(workspaceBinding.threadId)}
                    >
                      <Play className="mr-2 h-4 w-4" />
                      {t("codex.resume")}
                    </Button>
                  )}
                  {renderConversationActions}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setDraftCodexCommand(codexCommand);
                      setConfigDialogOpen(true);
                    }}
                  >
                    <Settings2 className="mr-2 h-4 w-4" />
                    {t("common.settings")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => connectBridge()}
                    disabled={isConnecting}
                  >
                    {isConnecting ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="mr-2 h-4 w-4" />
                    )}
                    {t("common.refresh")}
                  </Button>
                </div>
              </div>
            </div>

            {connectionError && (
              <div className="border-b border-border bg-destructive/5 px-4 py-3">
                <div className="flex items-center gap-2 text-sm text-destructive">
                  <AlertTriangle className="h-4 w-4" />
                  {connectionError}
                </div>
              </div>
            )}

            {pendingServerRequests.length > 0 && (
              <div className="border-b border-border bg-muted/30 px-4 py-3">
                <div className="mb-3 flex items-center gap-2 text-sm font-medium">
                  <ShieldCheck className="h-4 w-4" />
                  {t("codex.pendingApprovals")}
                </div>
                <div className="space-y-3">
                  {pendingServerRequests.map((request) => (
                    <div
                      key={String(request.id)}
                      className="rounded-md border border-border bg-background p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline">{request.method}</Badge>
                        {typeof request.params.reason === "string" &&
                          request.params.reason && (
                            <span className="text-xs text-muted-foreground">
                              {request.params.reason}
                            </span>
                          )}
                      </div>
                      {typeof request.params.command === "string" && (
                        <pre className="mt-3 whitespace-pre-wrap break-words rounded bg-muted px-3 py-2 text-xs">
                          {request.params.command}
                        </pre>
                      )}
                      {Array.isArray(request.params.changes) && (
                        <div className="mt-3 space-y-2">
                          {(request.params.changes as Array<Record<string, unknown>>).map(
                            (change, index) => (
                              <div
                                key={`${request.id}-${index}`}
                                className="rounded bg-muted p-2 text-xs"
                              >
                                <div className="font-medium">
                                  {String(change.path || t("codex.unknownPath"))}
                                </div>
                                <div className="text-muted-foreground">
                                  {String(change.kind || "")}
                                </div>
                              </div>
                            ),
                          )}
                        </div>
                      )}
                      {request.method === "mcpServer/elicitation/request" && (
                        <pre className="mt-3 whitespace-pre-wrap break-words rounded bg-muted px-3 py-2 text-xs">
                          {JSON.stringify(request.params, null, 2)}
                        </pre>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {pendingApprovalButtons(request)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <ScrollArea className="min-h-0 flex-1">
              <div
                ref={scrollViewportRef}
                className="min-h-full"
              >
                {isLoadingThread ? (
                  <div className="flex h-full items-center justify-center">
                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                  </div>
                ) : (
                  renderCurrentThread
                )}
              </div>
            </ScrollArea>

            {stderrLines.length > 0 && (
              <div className="border-t border-border bg-muted/30 px-4 py-2">
                <div className="mb-2 text-xs font-medium text-muted-foreground">
                  {t("codex.stderr")}
                </div>
                <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs text-muted-foreground">
                  {stderrLines.join("\n")}
                </pre>
              </div>
            )}

            <div className="border-t border-border bg-background p-4">
              <div className="flex gap-3">
                <Textarea
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder={t("codex.promptPlaceholder")}
                  className="min-h-24 flex-1 resize-none"
                  disabled={
                    !bridgeReady || !!activeTurnId || !workspaceBinding?.rootPath
                  }
                  onKeyDown={(event) => {
                    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                      event.preventDefault();
                      void handleSendPrompt();
                    }
                  }}
                />
                <div className="flex w-32 flex-col gap-2">
                  <Button
                    onClick={() => void handleSendPrompt()}
                    disabled={
                      !bridgeReady ||
                      !prompt.trim() ||
                      !!activeTurnId ||
                      !workspaceBinding?.rootPath
                    }
                    className="w-full"
                  >
                    {isSending ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="mr-2 h-4 w-4" />
                    )}
                    {t("codex.send")}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => void interruptTurn()}
                    disabled={!activeTurnId}
                    className="w-full"
                  >
                    <PauseCircle className="mr-2 h-4 w-4" />
                    {t("codex.interrupt")}
                  </Button>
                  <div className="rounded-md border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
                    {t("codex.shortcutHint")}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <TOTPDialog
        isOpen={totpRequired}
        prompt={totpPrompt || t("terminal.totpRequired")}
        onSubmit={(code) => {
          setTotpRequired(false);
          sendWs({ type: "totp_response", data: { code } });
        }}
        onCancel={() => {
          setTotpRequired(false);
          if (wsRef.current) wsRef.current.close();
        }}
      />

      <WarpgateDialog
        isOpen={warpgateAuthRequired}
        url={warpgateAuthUrl}
        securityKey={warpgateSecurityKey}
        onContinue={() => {
          setWarpgateAuthRequired(false);
          sendWs({ type: "warpgate_auth_continue" });
        }}
        onCancel={() => {
          setWarpgateAuthRequired(false);
          if (wsRef.current) wsRef.current.close();
        }}
        onOpenUrl={() => {
          window.open(warpgateAuthUrl, "_blank");
        }}
      />

      <SSHAuthDialog
        isOpen={showAuthDialog}
        reason={authDialogReason}
        onSubmit={(credentials) => {
          const nextRuntimeAuth: CodexRuntimeAuth = credentials.password
            ? {
                password: credentials.password,
                authType: "password",
              }
            : {
                sshKey: credentials.sshKey,
                keyPassword: credentials.keyPassword,
                authType: "key",
              };

          setRuntimeAuth(nextRuntimeAuth);
          setShowAuthDialog(false);
          setConnectionError(null);
          sendWs({
            type: "reconnect_with_credentials",
            data: {
              hostConfig,
              password: nextRuntimeAuth.authType === "password"
                ? nextRuntimeAuth.password
                : undefined,
              sshKey: nextRuntimeAuth.authType === "key"
                ? nextRuntimeAuth.sshKey
                : undefined,
              keyPassword: nextRuntimeAuth.authType === "key"
                ? nextRuntimeAuth.keyPassword
                : undefined,
            },
          });
        }}
        onCancel={() => {
          setShowAuthDialog(false);
          if (wsRef.current) wsRef.current.close();
        }}
        hostInfo={{
          ip: hostConfig?.ip || "",
          port: hostConfig?.port || 22,
          username: hostConfig?.username || "",
          name: hostConfig?.name,
        }}
      />

      {hostKeyVerification && (
        <HostKeyVerificationDialog
          isOpen={true}
          scenario={hostKeyVerification.scenario}
          ip={hostKeyVerification.ip}
          port={hostKeyVerification.port}
          hostname={hostKeyVerification.hostname}
          fingerprint={hostKeyVerification.fingerprint}
          oldFingerprint={hostKeyVerification.oldFingerprint}
          keyType={hostKeyVerification.keyType}
          oldKeyType={hostKeyVerification.oldKeyType}
          algorithm={hostKeyVerification.algorithm}
          onAccept={() => {
            sendWs({
              type: "host_key_verification_response",
              data: { action: "accept" },
            });
            setHostKeyVerification(null);
          }}
          onReject={() => {
            sendWs({
              type: "host_key_verification_response",
              data: { action: "reject" },
            });
            setHostKeyVerification(null);
          }}
        />
      )}

      <Dialog open={detailsDialogOpen} onOpenChange={setDetailsDialogOpen}>
        {detailsDialogOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("codex.detailsTitle")}</DialogTitle>
              <DialogDescription>
                {t("codex.detailsDescription")}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
              <div className="rounded-md border border-border p-3">
                <div className="text-xs font-medium text-muted-foreground">
                  {t("codex.sessionName")}
                </div>
                <div className="mt-1 break-all text-sm">
                  {displayThreadPreview}
                </div>
              </div>

              <div className="rounded-md border border-border p-3">
                <div className="text-xs font-medium text-muted-foreground">
                  {t("codex.sessionId")}
                </div>
                <div className="mt-1 break-all font-mono text-sm">
                  {displayThreadId || t("codex.notAvailable")}
                </div>
              </div>

              <div className="rounded-md border border-border p-3">
                <div className="text-xs font-medium text-muted-foreground">
                  {t("codex.workingDirectory")}
                </div>
                <div className="mt-1 break-all font-mono text-sm">
                  {sessionMetadata?.cwd ||
                    workspaceBinding?.rootPath ||
                    t("codex.notAvailable")}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-md border border-border p-3">
                  <div className="text-xs font-medium text-muted-foreground">
                    {t("codex.model")}
                  </div>
                  <div className="mt-1 break-all text-sm">
                    {sessionMetadata?.model || t("codex.notAvailable")}
                  </div>
                </div>

                <div className="rounded-md border border-border p-3">
                  <div className="text-xs font-medium text-muted-foreground">
                    {t("codex.modelProvider")}
                  </div>
                  <div className="mt-1 break-all text-sm">
                    {sessionMetadata?.modelProvider || t("codex.notAvailable")}
                  </div>
                </div>
              </div>

              <div className="rounded-md border border-border p-3">
                <div className="text-xs font-medium text-muted-foreground">
                  {t("codex.reasoningEffort")}
                </div>
                <div className="mt-1 break-all text-sm">
                  {sessionMetadata?.reasoningEffort || t("codex.notAvailable")}
                </div>
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={renameDialogOpen} onOpenChange={setRenameDialogOpen}>
        {renameDialogOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("codex.renameSession")}</DialogTitle>
              <DialogDescription>
                {t("codex.renameSessionDescription")}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-2">
              <div className="text-sm font-medium">{t("codex.sessionName")}</div>
              <Input
                value={draftThreadName}
                onChange={(event) => setDraftThreadName(event.target.value)}
                placeholder={t("codex.enterSessionName")}
                autoComplete="off"
                autoFocus
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleRenameThread();
                  }
                }}
              />
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setRenameDialogOpen(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                onClick={() => void handleRenameThread()}
                disabled={!draftThreadName.trim() || !bridgeReady}
              >
                {t("codex.renameSession")}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <Dialog
        open={workspacePickerDialogOpen}
        onOpenChange={setWorkspacePickerDialogOpen}
      >
        {workspacePickerDialogOpen && (
          <DialogContent className="h-[85vh] max-w-5xl gap-0 overflow-hidden p-0">
            <DialogHeader className="sr-only">
              <DialogTitle>
                {t("codex.newConversationOtherDirectoryTitle")}
              </DialogTitle>
              <DialogDescription>
                {t("codex.newConversationOtherDirectoryDescription")}
              </DialogDescription>
            </DialogHeader>

            <div className="min-h-0">
              <CodexWorkspaceExplorer
                hostConfig={hostConfig!}
                rootPath={
                  workspaceBinding?.rootPath ||
                  hostConfig?.defaultPath ||
                  "/"
                }
                mode="select"
                runtimeAuth={runtimeAuth}
                onRuntimeAuthChange={setRuntimeAuth}
                onSelectRoot={handleWorkspaceSelected}
              />
            </div>
          </DialogContent>
        )}
      </Dialog>

      <Dialog
        open={configDialogOpen}
        onOpenChange={(open) => {
          setConfigDialogOpen(open);
          if (open) {
            setDraftCodexCommand(codexCommand);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("codex.configTitle")}</DialogTitle>
            <DialogDescription>
              {t("codex.configDescription")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <div className="text-sm font-medium">{t("codex.commandLabel")}</div>
            <Input
              value={draftCodexCommand}
              onChange={(event) => setDraftCodexCommand(event.target.value)}
              placeholder={t("codex.commandPlaceholder")}
              autoComplete="off"
              spellCheck={false}
            />
            <div className="text-xs text-muted-foreground">
              {t("codex.commandHint")}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={handleResetCodexConfig}>
              {t("common.reset")}
            </Button>
            <Button variant="outline" onClick={() => setConfigDialogOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={handleSaveCodexConfig}>{t("common.save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
