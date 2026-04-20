import React from "react";
import {
  AlertTriangle,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  File,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  Move,
  Pencil,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { ScrollArea } from "@/components/ui/scroll-area.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { cn } from "@/lib/utils.ts";
import {
  connectSSH,
  copySSHItem,
  createSSHFile,
  createSSHFolder,
  downloadSSHFile,
  getSSHStatus,
  keepSSHAlive,
  listSSHFiles,
  moveSSHItem,
  readSSHFile,
  renameSSHItem,
  uploadSSHFile,
  verifySSHWarpgate,
  verifySSHTOTP,
  writeSSHFile,
  deleteSSHItem,
} from "@/ui/main-axios.ts";
import { TOTPDialog } from "@/ui/desktop/navigation/dialogs/TOTPDialog.tsx";
import { WarpgateDialog } from "@/ui/desktop/navigation/dialogs/WarpgateDialog.tsx";
import { SSHAuthDialog } from "@/ui/desktop/navigation/dialogs/SSHAuthDialog.tsx";
import type { FileItem, SSHHost } from "@/types";

export interface CodexRuntimeAuth {
  password?: string;
  sshKey?: string;
  keyPassword?: string;
  authType?: "password" | "key";
}

interface ExplorerNode extends FileItem {
  children?: ExplorerNode[];
  childrenLoaded?: boolean;
  isRoot?: boolean;
}

type ExplorerMode = "select" | "browse";
type OperationKind =
  | "createFile"
  | "createFolder"
  | "rename"
  | "copy"
  | "move";

interface OperationDialogState {
  kind: OperationKind;
  target: ExplorerNode | null;
  value: string;
  targetDirectory: string;
}

interface PreviewState {
  item: ExplorerNode | null;
  open: boolean;
  loading: boolean;
  content: string;
  draft: string;
  editable: boolean;
  binary: boolean;
}

interface CodexWorkspaceExplorerProps {
  hostConfig: SSHHost;
  rootPath: string | null;
  mode: ExplorerMode;
  runtimeAuth?: CodexRuntimeAuth | null;
  onRuntimeAuthChange?: (auth: CodexRuntimeAuth | null) => void;
  onSelectRoot?: (path: string) => void;
}

function normalizeUnixPath(value?: string | null): string {
  if (!value) return "/";
  const parts = value
    .split("/")
    .filter((part) => part && part !== ".")
    .reduce<string[]>((accumulator, part) => {
      if (part === "..") {
        accumulator.pop();
      } else {
        accumulator.push(part);
      }
      return accumulator;
    }, []);

  return parts.length === 0 ? "/" : `/${parts.join("/")}`;
}

function joinUnixPath(basePath: string, nextPart: string): string {
  if (!nextPart) return normalizeUnixPath(basePath);
  return normalizeUnixPath(
    `${normalizeUnixPath(basePath).replace(/\/$/, "")}/${nextPart}`,
  );
}

function getParentPath(path: string): string {
  const normalized = normalizeUnixPath(path);
  if (normalized === "/") return "/";

  const parts = normalized.split("/").filter(Boolean);
  parts.pop();
  return parts.length === 0 ? "/" : `/${parts.join("/")}`;
}

function getBaseName(path: string): string {
  const normalized = normalizeUnixPath(path);
  if (normalized === "/") return "/";
  const parts = normalized.split("/").filter(Boolean);
  return parts[parts.length - 1] || "/";
}

function isPathWithinRoot(rootPath: string, candidatePath: string): boolean {
  const normalizedRoot = normalizeUnixPath(rootPath);
  const normalizedCandidate = normalizeUnixPath(candidatePath);

  if (normalizedRoot === "/") {
    return normalizedCandidate.startsWith("/");
  }

  return (
    normalizedCandidate === normalizedRoot ||
    normalizedCandidate.startsWith(`${normalizedRoot}/`)
  );
}

function toWorkspaceRelativePath(rootPath: string, candidatePath: string): string {
  const normalizedRoot = normalizeUnixPath(rootPath);
  const normalizedCandidate = normalizeUnixPath(candidatePath);

  if (normalizedCandidate === normalizedRoot) {
    return ".";
  }

  if (normalizedRoot === "/") {
    return normalizedCandidate;
  }

  if (normalizedCandidate.startsWith(`${normalizedRoot}/`)) {
    return `.${normalizedCandidate.slice(normalizedRoot.length)}`;
  }

  return normalizedCandidate;
}

function sortNodes(items: FileItem[]): ExplorerNode[] {
  return [...items]
    .sort((left, right) => {
      if (left.type === right.type) {
        return left.name.localeCompare(right.name);
      }
      if (left.type === "directory") return -1;
      if (right.type === "directory") return 1;
      return left.name.localeCompare(right.name);
    })
    .map((item) => ({
      ...item,
      path: normalizeUnixPath(item.path),
      children: item.type === "directory" ? [] : undefined,
      childrenLoaded: item.type === "directory" ? false : undefined,
    }));
}

function updateNodeByPath(
  node: ExplorerNode | null,
  targetPath: string,
  updater: (item: ExplorerNode) => ExplorerNode,
): ExplorerNode | null {
  if (!node) return null;
  if (normalizeUnixPath(node.path) === normalizeUnixPath(targetPath)) {
    return updater(node);
  }
  if (!node.children || node.children.length === 0) {
    return node;
  }

  return {
    ...node,
    children: node.children.map((child) =>
      updateNodeByPath(child, targetPath, updater) || child,
    ),
  };
}

function findNodeByPath(
  node: ExplorerNode | null,
  targetPath: string | null,
): ExplorerNode | null {
  if (!node || !targetPath) return null;
  if (normalizeUnixPath(node.path) === normalizeUnixPath(targetPath)) {
    return node;
  }
  for (const child of node.children || []) {
    const match = findNodeByPath(child, targetPath);
    if (match) return match;
  }
  return null;
}

function isDisplayableText(value: string): boolean {
  const limit = Math.min(value.length, 1000);
  if (limit === 0) return true;

  let printableCharacters = 0;
  for (let index = 0; index < limit; index += 1) {
    const code = value.charCodeAt(index);
    if (
      (code >= 32 && code <= 126) ||
      code === 9 ||
      code === 10 ||
      code === 13
    ) {
      printableCharacters += 1;
    }
  }

  return printableCharacters / limit > 0.85;
}

async function fileToBase64(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error("File read failed"));
    reader.onload = () => {
      if (!(reader.result instanceof ArrayBuffer)) {
        reject(new Error("File read failed"));
        return;
      }

      const bytes = new Uint8Array(reader.result);
      let binary = "";
      for (let index = 0; index < bytes.byteLength; index += 1) {
        binary += String.fromCharCode(bytes[index]);
      }
      resolve(window.btoa(binary));
    };
    reader.readAsArrayBuffer(file);
  });
}

function decodeBase64ToBlob(base64: string, mimeType?: string): Blob {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mimeType || "application/octet-stream" });
}

function buildSessionId(hostConfig: SSHHost): string {
  return `codex-files-${hostConfig.id}-${hostConfig.instanceId || "default"}`;
}

function buildConnectPayload(
  hostConfig: SSHHost,
  runtimeAuth?: CodexRuntimeAuth | null,
): Record<string, unknown> {
  const authType = runtimeAuth?.authType || hostConfig.authType;

  return {
    hostId: hostConfig.id,
    ip: hostConfig.ip,
    port: hostConfig.port,
    username: hostConfig.username,
    password:
      authType === "password"
        ? runtimeAuth?.password || hostConfig.password
        : undefined,
    sshKey:
      authType === "key" ? runtimeAuth?.sshKey || hostConfig.key : undefined,
    keyPassword:
      authType === "key"
        ? runtimeAuth?.keyPassword || hostConfig.keyPassword
        : undefined,
    authType,
    credentialId: hostConfig.credentialId,
    userId: hostConfig.userId,
    forceKeyboardInteractive: hostConfig.forceKeyboardInteractive,
    jumpHosts: hostConfig.jumpHosts,
    useSocks5: hostConfig.useSocks5,
    socks5Host: hostConfig.socks5Host,
    socks5Port: hostConfig.socks5Port,
    socks5Username: hostConfig.socks5Username,
    socks5Password: hostConfig.socks5Password,
    socks5ProxyChain: hostConfig.socks5ProxyChain,
  };
}

export function CodexWorkspaceExplorer({
  hostConfig,
  rootPath,
  mode,
  runtimeAuth,
  onRuntimeAuthChange,
  onSelectRoot,
}: CodexWorkspaceExplorerProps): React.ReactElement {
  const { t } = useTranslation();
  const sessionId = React.useMemo(() => buildSessionId(hostConfig), [hostConfig]);
  const normalizedRootPath = React.useMemo(
    () => normalizeUnixPath(rootPath || hostConfig.defaultPath || "/"),
    [hostConfig.defaultPath, rootPath],
  );
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const isConnectingRef = React.useRef(false);

  const [sshSessionId, setSshSessionId] = React.useState<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(false);
  const [connectionError, setConnectionError] = React.useState<string | null>(
    null,
  );
  const [pickerPath, setPickerPath] = React.useState(normalizedRootPath);
  const [pickerItems, setPickerItems] = React.useState<FileItem[]>([]);
  const [treeRoot, setTreeRoot] = React.useState<ExplorerNode | null>(null);
  const [expandedPaths, setExpandedPaths] = React.useState<Set<string>>(
    new Set([normalizedRootPath]),
  );
  const [selectedPath, setSelectedPath] = React.useState<string | null>(
    mode === "browse" ? normalizedRootPath : null,
  );
  const [previewState, setPreviewState] = React.useState<PreviewState>({
    item: null,
    open: false,
    loading: false,
    content: "",
    draft: "",
    editable: false,
    binary: false,
  });
  const [operationDialog, setOperationDialog] =
    React.useState<OperationDialogState | null>(null);
  const [totpRequired, setTotpRequired] = React.useState(false);
  const [totpPrompt, setTotpPrompt] = React.useState("");
  const [totpSessionId, setTotpSessionId] = React.useState<string | null>(null);
  const [warpgateRequired, setWarpgateRequired] = React.useState(false);
  const [warpgateUrl, setWarpgateUrl] = React.useState("");
  const [warpgateSecurityKey, setWarpgateSecurityKey] = React.useState("");
  const [warpgateSessionId, setWarpgateSessionId] = React.useState<string | null>(
    null,
  );
  const [showAuthDialog, setShowAuthDialog] = React.useState(false);
  const [authDialogReason, setAuthDialogReason] = React.useState<
    "no_keyboard" | "auth_failed" | "timeout"
  >("auth_failed");

  React.useEffect(() => {
    setConnectionError(null);
    setPickerPath(normalizedRootPath);
    setSelectedPath(mode === "browse" ? normalizedRootPath : null);
    setTreeRoot(null);
    setExpandedPaths(new Set([normalizedRootPath]));
    setPreviewState({
      item: null,
      open: false,
      loading: false,
      content: "",
      draft: "",
      editable: false,
      binary: false,
    });
    setSshSessionId(null);
  }, [hostConfig.id, hostConfig.instanceId, mode, normalizedRootPath]);

  const selectedNode = React.useMemo(
    () => findNodeByPath(treeRoot, selectedPath),
    [selectedPath, treeRoot],
  );

  const ensureConnected = React.useCallback(
    async (authOverride?: CodexRuntimeAuth | null): Promise<string | null> => {
      if (isConnectingRef.current) {
        return sshSessionId || null;
      }

      try {
        const status = await getSSHStatus(sessionId);
        if (status?.connected) {
          setSshSessionId(sessionId);
          setConnectionError(null);
          return sessionId;
        }
      } catch {
        // expected - no session yet
      }

      isConnectingRef.current = true;
      setIsLoading(true);
      setConnectionError(null);

      try {
        const result = await connectSSH(
          sessionId,
          buildConnectPayload(hostConfig, authOverride ?? runtimeAuth),
        );

        if (result?.requires_warpgate) {
          setWarpgateRequired(true);
          setWarpgateSessionId(sessionId);
          setWarpgateUrl((result.url as string) || "");
          setWarpgateSecurityKey((result.securityKey as string) || "N/A");
          return null;
        }

        if (result?.requires_totp) {
          setTotpRequired(true);
          setTotpSessionId(sessionId);
          setTotpPrompt(
            (result.prompt as string) || t("fileManager.verificationCodePrompt"),
          );
          return null;
        }

        if (result?.status === "auth_required") {
          setAuthDialogReason(
            ((result.reason as string) || "auth_failed") as
              | "no_keyboard"
              | "auth_failed"
              | "timeout",
          );
          setShowAuthDialog(true);
          return null;
        }

        setSshSessionId(sessionId);
        return sessionId;
      } catch (error) {
        const formattedError = error as {
          message?: string;
          requires_totp?: boolean;
          requires_warpgate?: boolean;
          sessionId?: string;
          prompt?: string;
          url?: string;
          securityKey?: string;
          status?: string;
          reason?: string;
        };

        if (formattedError.requires_totp) {
          setTotpRequired(true);
          setTotpSessionId(formattedError.sessionId || sessionId);
          setTotpPrompt(
            formattedError.prompt || t("fileManager.verificationCodePrompt"),
          );
          return null;
        }

        if (formattedError.requires_warpgate) {
          setWarpgateRequired(true);
          setWarpgateSessionId(formattedError.sessionId || sessionId);
          setWarpgateUrl(formattedError.url || "");
          setWarpgateSecurityKey(formattedError.securityKey || "N/A");
          return null;
        }

        if (formattedError.status === "auth_required") {
          setAuthDialogReason(
            (formattedError.reason || "auth_failed") as
              | "no_keyboard"
              | "auth_failed"
              | "timeout",
          );
          setShowAuthDialog(true);
          return null;
        }

        setConnectionError(
          formattedError.message || t("fileManager.failedToConnect"),
        );
        return null;
      } finally {
        isConnectingRef.current = false;
        setIsLoading(false);
      }
    },
    [hostConfig, runtimeAuth, sessionId, sshSessionId, t],
  );

  const loadPickerDirectory = React.useCallback(
    async (path: string) => {
      if (!sshSessionId) return;

      setIsLoading(true);
      try {
        const response = await listSSHFiles(sshSessionId, path);
        const nextItems = Array.isArray(response?.files)
          ? (response.files as FileItem[])
          : [];
        setPickerItems(
          nextItems
            .filter((item) => item.type === "directory")
            .sort((left, right) => left.name.localeCompare(right.name)),
        );
        setConnectionError(null);
      } catch (error) {
        setConnectionError(
          error instanceof Error
            ? error.message
            : t("fileManager.failedToLoadFiles"),
        );
      } finally {
        setIsLoading(false);
      }
    },
    [sshSessionId, t],
  );

  const loadRootTree = React.useCallback(async () => {
    if (!sshSessionId) return;

    setIsLoading(true);
    try {
      const response = await listSSHFiles(sshSessionId, normalizedRootPath);
      const rootChildren = Array.isArray(response?.files)
        ? sortNodes(response.files as FileItem[])
        : [];

      setTreeRoot({
        name: getBaseName(normalizedRootPath),
        path: normalizedRootPath,
        type: "directory",
        children: rootChildren,
        childrenLoaded: true,
        isRoot: true,
      });
      setExpandedPaths(new Set([normalizedRootPath]));
      setSelectedPath((previous) =>
        previous && isPathWithinRoot(normalizedRootPath, previous)
          ? previous
          : normalizedRootPath,
      );
      setConnectionError(null);
    } catch (error) {
      setConnectionError(
        error instanceof Error
          ? error.message
          : t("fileManager.failedToLoadFiles"),
      );
    } finally {
      setIsLoading(false);
    }
  }, [normalizedRootPath, sshSessionId, t]);

  React.useEffect(() => {
    void ensureConnected();
  }, [ensureConnected]);

  React.useEffect(() => {
    if (!sshSessionId) return;

    const keepaliveId = window.setInterval(() => {
      void keepSSHAlive(sshSessionId).catch(() => {});
    }, 30_000);

    return () => {
      window.clearInterval(keepaliveId);
    };
  }, [sshSessionId]);

  React.useEffect(() => {
    if (mode !== "select" || !sshSessionId) return;
    void loadPickerDirectory(pickerPath);
  }, [loadPickerDirectory, mode, pickerPath, sshSessionId]);

  React.useEffect(() => {
    if (mode !== "browse" || !sshSessionId) return;
    void loadRootTree();
  }, [loadRootTree, mode, sshSessionId]);

  const loadFolderChildren = React.useCallback(
    async (folderPath: string) => {
      if (!sshSessionId) return;

      try {
        const response = await listSSHFiles(sshSessionId, folderPath);
        const children = Array.isArray(response?.files)
          ? sortNodes(response.files as FileItem[])
          : [];

        setTreeRoot((previous) =>
          updateNodeByPath(previous, folderPath, (item) => ({
            ...item,
            children,
            childrenLoaded: true,
          })),
        );
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t("fileManager.failedToLoadFiles"),
        );
      }
    },
    [sshSessionId, t],
  );

  const handleToggleFolder = React.useCallback(
    async (item: ExplorerNode) => {
      if (item.type !== "directory") return;

      const normalizedPath = normalizeUnixPath(item.path);
      setExpandedPaths((previous) => {
        const next = new Set(previous);
        if (next.has(normalizedPath)) {
          next.delete(normalizedPath);
        } else {
          next.add(normalizedPath);
        }
        return next;
      });

      if (!item.childrenLoaded) {
        await loadFolderChildren(normalizedPath);
      }
    },
    [loadFolderChildren],
  );

  const handleOpenFile = React.useCallback(
    async (item: ExplorerNode) => {
      if (!sshSessionId) return;
      setPreviewState({
        item,
        open: true,
        loading: true,
        content: "",
        draft: "",
        editable: false,
        binary: false,
      });

      try {
        const response = await readSSHFile(sshSessionId, item.path);
        let nextContent = response.content || "";
        let binary = false;

        if (response.encoding === "base64") {
          try {
            const decoded = window.atob(nextContent);
            if (isDisplayableText(decoded)) {
              nextContent = decoded;
            } else {
              nextContent = "";
              binary = true;
            }
          } catch {
            nextContent = "";
            binary = true;
          }
        }

        setPreviewState({
          item,
          open: true,
          loading: false,
          content: nextContent,
          draft: nextContent,
          editable: !binary,
          binary,
        });
      } catch (error) {
        setPreviewState((previous) => ({
          ...previous,
          loading: false,
          editable: false,
          binary: true,
        }));
        toast.error(
          error instanceof Error
            ? error.message
            : t("fileManager.failedToLoadFiles"),
        );
      }
    },
    [sshSessionId, t],
  );

  const activeDirectory = React.useMemo(() => {
    if (selectedNode?.type === "directory") {
      return normalizeUnixPath(selectedNode.path);
    }
    if (selectedNode?.path) {
      return getParentPath(selectedNode.path);
    }
    return normalizedRootPath;
  }, [normalizedRootPath, selectedNode]);

  const canModifySelectedItem =
    !!selectedNode &&
    !selectedNode.isRoot &&
    isPathWithinRoot(normalizedRootPath, selectedNode.path);

  const downloadFile = React.useCallback(
    async (item: ExplorerNode | null) => {
      if (!sshSessionId || !item || item.type !== "file") return;

      try {
        const response = await downloadSSHFile(
          sshSessionId,
          item.path,
          hostConfig.id,
          hostConfig.userId,
        );
        const blob = decodeBase64ToBlob(
          String(response.content || ""),
          response.mimeType as string | undefined,
        );
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = String(response.fileName || item.name);
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.URL.revokeObjectURL(url);
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t("fileManager.downloadFailed"),
        );
      }
    },
    [hostConfig.id, hostConfig.userId, sshSessionId, t],
  );

  const handleDownloadSelected = React.useCallback(async () => {
    await downloadFile(selectedNode);
  }, [downloadFile, selectedNode]);

  const submitOperation = React.useCallback(async () => {
    if (!sshSessionId || !operationDialog) return;

    const trimmedValue = operationDialog.value.trim();
    if (!trimmedValue) {
      toast.error(t("common.fieldRequired"));
      return;
    }

    try {
      if (operationDialog.kind === "createFile") {
        if (!isPathWithinRoot(normalizedRootPath, operationDialog.targetDirectory)) {
          throw new Error(t("codex.fileExplorerRootGuard"));
        }
        await createSSHFile(
          sshSessionId,
          operationDialog.targetDirectory,
          trimmedValue,
          "",
          hostConfig.id,
          hostConfig.userId,
        );
      } else if (operationDialog.kind === "createFolder") {
        if (!isPathWithinRoot(normalizedRootPath, operationDialog.targetDirectory)) {
          throw new Error(t("codex.fileExplorerRootGuard"));
        }
        await createSSHFolder(
          sshSessionId,
          operationDialog.targetDirectory,
          trimmedValue,
          hostConfig.id,
          hostConfig.userId,
        );
      } else if (operationDialog.kind === "rename" && operationDialog.target) {
        await renameSSHItem(
          sshSessionId,
          operationDialog.target.path,
          trimmedValue,
          hostConfig.id,
          hostConfig.userId,
        );
        setSelectedPath(
          joinUnixPath(getParentPath(operationDialog.target.path), trimmedValue),
        );
      } else if (operationDialog.kind === "copy" && operationDialog.target) {
        const targetDirectory = normalizeUnixPath(trimmedValue);
        if (!isPathWithinRoot(normalizedRootPath, targetDirectory)) {
          throw new Error(t("codex.fileExplorerRootGuard"));
        }
        await copySSHItem(
          sshSessionId,
          operationDialog.target.path,
          targetDirectory,
          hostConfig.id,
          hostConfig.userId,
        );
      } else if (operationDialog.kind === "move" && operationDialog.target) {
        const targetDirectory = normalizeUnixPath(trimmedValue);
        if (!isPathWithinRoot(normalizedRootPath, targetDirectory)) {
          throw new Error(t("codex.fileExplorerRootGuard"));
        }
        const nextPath = joinUnixPath(
          targetDirectory,
          getBaseName(operationDialog.target.path),
        );
        await moveSSHItem(
          sshSessionId,
          operationDialog.target.path,
          nextPath,
          hostConfig.id,
          hostConfig.userId,
        );
        setSelectedPath(nextPath);
      }

      setOperationDialog(null);
      await loadRootTree();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t("fileManager.operationFailed"),
      );
    }
  }, [
    hostConfig.id,
    hostConfig.userId,
    loadRootTree,
    normalizedRootPath,
    operationDialog,
    sshSessionId,
    t,
  ]);

  const handleDeleteSelected = React.useCallback(async () => {
    if (!sshSessionId || !selectedNode || !canModifySelectedItem) return;
    if (
      !window.confirm(
        t("fileManager.confirmDelete", {
          count: 1,
          name: selectedNode.name,
        }),
      )
    ) {
      return;
    }

    try {
      await deleteSSHItem(
        sshSessionId,
        selectedNode.path,
        selectedNode.type === "directory",
        hostConfig.id,
        hostConfig.userId,
      );
      setSelectedPath(normalizedRootPath);
      setPreviewState({
        item: null,
        open: false,
        loading: false,
        content: "",
        draft: "",
        editable: false,
        binary: false,
      });
      await loadRootTree();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : t("fileManager.deleteFailed"),
      );
    }
  }, [
    canModifySelectedItem,
    hostConfig.id,
    hostConfig.userId,
    loadRootTree,
    normalizedRootPath,
    selectedNode,
    sshSessionId,
    t,
  ]);

  const handleUploadFiles = React.useCallback(
    async (files: FileList | null) => {
      if (!sshSessionId || !files || files.length === 0) return;
      if (!isPathWithinRoot(normalizedRootPath, activeDirectory)) {
        toast.error(t("codex.fileExplorerRootGuard"));
        return;
      }

      try {
        for (const file of Array.from(files)) {
          const base64Content = await fileToBase64(file);
          await uploadSSHFile(
            sshSessionId,
            activeDirectory,
            file.name,
            base64Content,
            hostConfig.id,
            hostConfig.userId,
          );
        }
        await loadRootTree();
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : t("fileManager.uploadFailed"),
        );
      }
    },
    [
      activeDirectory,
      hostConfig.id,
      hostConfig.userId,
      loadRootTree,
      normalizedRootPath,
      sshSessionId,
      t,
    ],
  );

  const renderTree = React.useCallback(
    (node: ExplorerNode, level = 0): React.ReactNode => {
      const isExpanded = expandedPaths.has(normalizeUnixPath(node.path));
      const isSelected = normalizeUnixPath(selectedPath || "") === node.path;

      return (
        <div key={node.path}>
          <div
            className={cn(
              "group flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted/60",
              isSelected && "bg-muted text-foreground",
            )}
            style={{ paddingLeft: `${8 + level * 14}px` }}
          >
            {node.type === "directory" ? (
              <button
                type="button"
                onClick={() => void handleToggleFolder(node)}
                className="rounded p-0.5 hover:bg-background"
              >
                {isExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            ) : (
              <span className="w-4" />
            )}
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              onClick={() => {
                setSelectedPath(node.path);
                if (node.type === "file") {
                  void handleOpenFile(node);
                }
              }}
            >
              {node.type === "directory" ? (
                isExpanded ? (
                  <FolderOpen className="h-4 w-4 shrink-0" />
                ) : (
                  <Folder className="h-4 w-4 shrink-0" />
                )
              ) : (
                <File className="h-4 w-4 shrink-0" />
              )}
              <span className="truncate">
                {node.isRoot ? node.name : node.name}
              </span>
            </button>
          </div>
          {node.type === "directory" &&
            isExpanded &&
            (node.children || []).map((child) => renderTree(child, level + 1))}
        </div>
      );
    },
    [expandedPaths, handleOpenFile, handleToggleFolder, selectedPath],
  );

  return (
    <>
      <div className="flex h-full min-h-0 flex-col">
        <div className="border-b border-border px-3 py-3">
          {mode === "select" ? (
            <>
              <div className="text-sm font-semibold">
                {t("codex.selectWorkspaceTitle")}
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                {t("codex.selectWorkspaceDescription")}
              </div>
            </>
          ) : (
            <>
              <div className="text-sm font-semibold">{t("codex.files")}</div>
            </>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            {mode === "select" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setPickerPath(getParentPath(pickerPath))}
                disabled={pickerPath === "/" || isLoading}
              >
                <ArrowUp className="mr-2 h-4 w-4" />
                {t("fileManager.goUp")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                if (mode === "select") {
                  void loadPickerDirectory(pickerPath);
                } else {
                  void loadRootTree();
                }
              }}
              disabled={isLoading}
            >
              {isLoading ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="mr-2 h-4 w-4" />
              )}
              {t("common.refresh")}
            </Button>
            {mode === "browse" && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setOperationDialog({
                      kind: "createFile",
                      target: selectedNode || treeRoot,
                      value: "",
                      targetDirectory: activeDirectory,
                    })
                  }
                  disabled={!sshSessionId}
                >
                  <FilePlus className="mr-2 h-4 w-4" />
                  {t("fileManager.newFile")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setOperationDialog({
                      kind: "createFolder",
                      target: selectedNode || treeRoot,
                      value: "",
                      targetDirectory: activeDirectory,
                    })
                  }
                  disabled={!sshSessionId}
                >
                  <FolderPlus className="mr-2 h-4 w-4" />
                  {t("fileManager.newFolder")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!sshSessionId}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  {t("fileManager.upload")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    selectedNode &&
                    setOperationDialog({
                      kind: "rename",
                      target: selectedNode,
                      value: selectedNode.name,
                      targetDirectory: getParentPath(selectedNode.path),
                    })
                  }
                  disabled={!canModifySelectedItem}
                >
                  <Pencil className="mr-2 h-4 w-4" />
                  {t("fileManager.rename")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    selectedNode &&
                    setOperationDialog({
                      kind: "copy",
                      target: selectedNode,
                      value: getParentPath(selectedNode.path),
                      targetDirectory: getParentPath(selectedNode.path),
                    })
                  }
                  disabled={!canModifySelectedItem}
                >
                  <Copy className="mr-2 h-4 w-4" />
                  {t("fileManager.copy")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    selectedNode &&
                    setOperationDialog({
                      kind: "move",
                      target: selectedNode,
                      value: getParentPath(selectedNode.path),
                      targetDirectory: getParentPath(selectedNode.path),
                    })
                  }
                  disabled={!canModifySelectedItem}
                >
                  <Move className="mr-2 h-4 w-4" />
                  {t("fileManager.move")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDownloadSelected()}
                  disabled={selectedNode?.type !== "file"}
                >
                  <Download className="mr-2 h-4 w-4" />
                  {t("fileManager.download")}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDeleteSelected()}
                  disabled={!canModifySelectedItem}
                >
                  <Trash2 className="mr-2 h-4 w-4" />
                  {t("fileManager.delete")}
                </Button>
              </>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            multiple
            onChange={(event) => {
              void handleUploadFiles(event.target.files);
              event.target.value = "";
            }}
          />

          {connectionError && (
            <div className="mt-3 flex items-center gap-2 rounded border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">
              <AlertTriangle className="h-4 w-4" />
              <span>{connectionError}</span>
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1">
          {mode === "select" ? (
            <div className="flex h-full min-h-0 flex-col">
              <div className="border-b border-border px-3 py-2 text-xs text-muted-foreground">
                {pickerPath}
              </div>
              <ScrollArea className="min-h-0 flex-1">
                <div className="space-y-1 p-2">
                  {pickerItems.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      onClick={() => setPickerPath(normalizeUnixPath(item.path))}
                      className="flex w-full items-center gap-2 rounded px-2 py-2 text-left text-sm hover:bg-muted/60"
                    >
                      <Folder className="h-4 w-4" />
                      <span className="truncate">{item.name}</span>
                    </button>
                  ))}
                  {!isLoading && pickerItems.length === 0 && (
                    <div className="rounded border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
                      {t("codex.noFolders")}
                    </div>
                  )}
                </div>
              </ScrollArea>
              <div className="border-t border-border p-3">
                <Button
                  className="w-full"
                  onClick={() => onSelectRoot?.(normalizeUnixPath(pickerPath))}
                  disabled={!sshSessionId}
                >
                  {t("codex.selectCurrentFolder")}
                </Button>
              </div>
            </div>
          ) : (
            <ScrollArea className="h-full">
              <div className="space-y-1 p-2">
                {treeRoot ? (
                  renderTree(treeRoot)
                ) : (
                  <div className="rounded border border-dashed border-border px-3 py-4 text-center text-sm text-muted-foreground">
                    {isLoading
                      ? t("common.loading")
                      : t("codex.fileExplorerEmpty")}
                  </div>
                )}
              </div>
            </ScrollArea>
          )}
        </div>
      </div>

      <Dialog
        open={previewState.open}
        onOpenChange={(open) =>
          setPreviewState((previous) => ({ ...previous, open }))
        }
      >
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {previewState.item?.name || t("fileManager.preview")}
            </DialogTitle>
            <DialogDescription>
              {previewState.item?.path
                ? toWorkspaceRelativePath(normalizedRootPath, previewState.item.path)
                : "."}
            </DialogDescription>
          </DialogHeader>
          {previewState.loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : previewState.binary ? (
            <div className="rounded border border-dashed border-border px-4 py-10 text-center text-sm text-muted-foreground">
              {t("codex.binaryFilePreview")}
            </div>
          ) : (
            <Textarea
              value={previewState.draft}
              onChange={(event) =>
                setPreviewState((previous) => ({
                  ...previous,
                  draft: event.target.value,
                }))
              }
              className="min-h-[420px] resize-none font-mono text-sm"
              disabled={!previewState.editable}
            />
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() =>
                setPreviewState((previous) => ({ ...previous, open: false }))
              }
            >
              {t("common.close")}
            </Button>
            {previewState.item?.type === "file" && (
              <Button
                variant="outline"
                onClick={() => void downloadFile(previewState.item)}
              >
                {t("fileManager.download")}
              </Button>
            )}
            {previewState.editable && previewState.item?.type === "file" && (
              <Button
                onClick={async () => {
                  if (!sshSessionId || !previewState.item) return;
                  try {
                    await writeSSHFile(
                      sshSessionId,
                      previewState.item.path,
                      previewState.draft,
                      hostConfig.id,
                      hostConfig.userId,
                    );
                    setPreviewState((previous) => ({
                      ...previous,
                      content: previous.draft,
                    }));
                    toast.success(t("fileManager.fileSaved"));
                    await loadRootTree();
                  } catch (error) {
                    toast.error(
                      error instanceof Error
                        ? error.message
                        : t("fileManager.saveFailed"),
                    );
                  }
                }}
              >
                {t("common.save")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!operationDialog}
        onOpenChange={(open) => {
          if (!open) {
            setOperationDialog(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {operationDialog?.kind === "createFile"
                ? t("fileManager.newFile")
                : operationDialog?.kind === "createFolder"
                  ? t("fileManager.newFolder")
                  : operationDialog?.kind === "rename"
                    ? t("fileManager.rename")
                    : operationDialog?.kind === "copy"
                      ? t("fileManager.copy")
                      : t("fileManager.move")}
            </DialogTitle>
            <DialogDescription>
              {operationDialog?.kind === "copy" ||
              operationDialog?.kind === "move"
                ? t("codex.targetDirectoryHint")
                : operationDialog?.targetDirectory
                  ? toWorkspaceRelativePath(
                      normalizedRootPath,
                      operationDialog.targetDirectory,
                    )
                  : ""}
            </DialogDescription>
          </DialogHeader>
          <Input
            value={operationDialog?.value || ""}
            onChange={(event) =>
              setOperationDialog((previous) =>
                previous
                  ? {
                      ...previous,
                      value: event.target.value,
                    }
                  : previous,
              )
            }
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOperationDialog(null)}>
              {t("common.cancel")}
            </Button>
            <Button onClick={() => void submitOperation()}>
              {t("common.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TOTPDialog
        isOpen={totpRequired}
        prompt={totpPrompt || t("terminal.totpRequired")}
        onSubmit={async (code) => {
          if (!totpSessionId) return;
          try {
            setIsLoading(true);
            await verifySSHTOTP(totpSessionId, code);
            setTotpRequired(false);
            setTotpSessionId(null);
            setSshSessionId(totpSessionId);
          } catch (error) {
            toast.error(
              error instanceof Error
                ? error.message
                : t("fileManager.totpVerificationFailed"),
            );
          } finally {
            setIsLoading(false);
          }
        }}
        onCancel={() => {
          setTotpRequired(false);
          setTotpSessionId(null);
          setConnectionError(t("codex.authRequired"));
        }}
      />

      <WarpgateDialog
        isOpen={warpgateRequired}
        url={warpgateUrl}
        securityKey={warpgateSecurityKey}
        onContinue={async () => {
          if (!warpgateSessionId) return;
          try {
            setIsLoading(true);
            await verifySSHWarpgate(warpgateSessionId);
            setWarpgateRequired(false);
            setWarpgateSessionId(null);
            setSshSessionId(warpgateSessionId);
          } catch (error) {
            toast.error(
              error instanceof Error
                ? error.message
                : t("fileManager.warpgateVerificationFailed"),
            );
          } finally {
            setIsLoading(false);
          }
        }}
        onCancel={() => {
          setWarpgateRequired(false);
          setWarpgateSessionId(null);
          setConnectionError(t("codex.authRequired"));
        }}
        onOpenUrl={() => {
          if (warpgateUrl) {
            window.open(warpgateUrl, "_blank", "noopener,noreferrer");
          }
        }}
      />

      <SSHAuthDialog
        isOpen={showAuthDialog}
        reason={authDialogReason}
        onSubmit={async (credentials) => {
          const nextAuth: CodexRuntimeAuth = credentials.password
            ? {
                password: credentials.password,
                authType: "password",
              }
            : {
                sshKey: credentials.sshKey,
                keyPassword: credentials.keyPassword,
                authType: "key",
              };
          onRuntimeAuthChange?.(nextAuth);
          setShowAuthDialog(false);
          setConnectionError(null);
          setSshSessionId(null);
          void ensureConnected(nextAuth);
        }}
        onCancel={() => {
          setShowAuthDialog(false);
          setConnectionError(t("codex.authRequired"));
        }}
        hostInfo={{
          ip: hostConfig.ip,
          port: hostConfig.port,
          username: hostConfig.username,
          name: hostConfig.name,
        }}
      />
    </>
  );
}
