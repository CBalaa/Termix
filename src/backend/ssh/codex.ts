import { WebSocketServer, WebSocket } from "ws";
import { Client, type ClientChannel, type ConnectConfig } from "ssh2";
import { parse as parseUrl } from "url";
import type { Socket } from "net";
import { and, eq } from "drizzle-orm";
import { AuthManager } from "../utils/auth-manager.js";
import { UserCrypto } from "../utils/user-crypto.js";
import { getDb } from "../database/db/index.js";
import { hosts, sshCredentials } from "../database/db/schema.js";
import { SimpleDBOps } from "../utils/simple-db-ops.js";
import { createSocks5Connection } from "../utils/socks5-helper.js";
import { systemLogger } from "../utils/logger.js";
import { SSHAuthManager } from "./auth-manager.js";
import { SSHHostKeyVerifier } from "./host-key-verifier.js";
import type { ProxyNode } from "../../types/index.js";

const PORT = 30010;
const INIT_REQUEST_ID = 1;
const INIT_TIMEOUT_MS = 30_000;
const SSH_CONNECT_TIMEOUT_MS = 120_000;
const CODEX_EXEC_ENV = {
  TERM: "xterm-256color",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8",
  COLORTERM: "truecolor",
};

const codexLogger = systemLogger;
const authManager = AuthManager.getInstance();
const userCrypto = UserCrypto.getInstance();

interface CodexHostConfig {
  id: number;
  instanceId?: string;
  name?: string;
  ip: string;
  port: number;
  username: string;
  password?: string;
  key?: string;
  keyPassword?: string;
  keyType?: string;
  authType?: string;
  credentialId?: number;
  userId?: string;
  forceKeyboardInteractive?: boolean;
  jumpHosts?: Array<{ hostId: number }> | string;
  useSocks5?: boolean;
  socks5Host?: string;
  socks5Port?: number;
  socks5Username?: string;
  socks5Password?: string;
  socks5ProxyChain?: ProxyNode[] | string;
  codexCommand?: string;
}

interface ResolvedCredentials {
  username: string;
  password?: string;
  key?: string | Buffer;
  keyPassword?: string;
  keyType?: string;
  authType?: string;
}

interface JumpHostConfig {
  id: number;
  ip: string;
  port: number;
  username: string;
  password?: string;
  key?: string;
  keyPassword?: string;
  keyType?: string;
  authType?: string;
  credentialId?: number;
  [key: string]: unknown;
}

interface CodexWebSocketMessage {
  type: string;
  data?: unknown;
  message?: unknown;
}

interface JsonRpcMessage {
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function parseJsonArray<T>(value: T[] | string | undefined): T[] {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function resolveJumpHost(
  hostId: number,
  userId: string,
): Promise<JumpHostConfig | null> {
  const hostResults = await SimpleDBOps.select(
    getDb()
      .select()
      .from(hosts)
      .where(and(eq(hosts.id, hostId), eq(hosts.userId, userId))),
    "ssh_data",
    userId,
  );

  if (hostResults.length === 0) {
    return null;
  }

  const host = hostResults[0] as unknown as JumpHostConfig;

  if (host.credentialId) {
    const credentials = await SimpleDBOps.select(
      getDb()
        .select()
        .from(sshCredentials)
        .where(
          and(
            eq(sshCredentials.id, host.credentialId),
            eq(sshCredentials.userId, userId),
          ),
        ),
      "ssh_credentials",
      userId,
    );

    if (credentials.length > 0) {
      const credential = credentials[0];
      return {
        ...host,
        password: credential.password as string | undefined,
        key: credential.privateKey as string | undefined,
        keyPassword: credential.keyPassword as string | undefined,
        keyType: credential.keyType as string | undefined,
        authType: credential.authType as string | undefined,
      };
    }
  }

  return host;
}

async function createJumpHostChain(
  jumpHosts: Array<{ hostId: number }>,
  userId: string,
  socks5Config?: {
    useSocks5?: boolean;
    socks5Host?: string;
    socks5Port?: number;
    socks5Username?: string;
    socks5Password?: string;
    socks5ProxyChain?: ProxyNode[];
  },
): Promise<{ lastClient: Client | null; clients: Client[] }> {
  if (!jumpHosts.length) {
    return { lastClient: null, clients: [] };
  }

  let currentClient: Client | null = null;
  const clients: Client[] = [];

  try {
    const jumpHostConfigs = await Promise.all(
      jumpHosts.map((jumpHost) => resolveJumpHost(jumpHost.hostId, userId)),
    );

    for (let i = 0; i < jumpHostConfigs.length; i++) {
      const jumpHostConfig = jumpHostConfigs[i];
      if (!jumpHostConfig) {
        throw new Error(`Jump host ${jumpHosts[i].hostId} not found`);
      }

      const jumpClient = new Client();
      clients.push(jumpClient);

      const config: ConnectConfig = {
        host: jumpHostConfig.ip?.replace(/^\[|\]$/g, "") || jumpHostConfig.ip,
        port: jumpHostConfig.port || 22,
        username: jumpHostConfig.username,
        tryKeyboard: true,
        readyTimeout: 60_000,
        keepaliveInterval: 30_000,
        keepaliveCountMax: 120,
        hostVerifier: await SSHHostKeyVerifier.createHostVerifier(
          jumpHostConfig.id,
          jumpHostConfig.ip,
          jumpHostConfig.port || 22,
          null,
          userId,
          true,
        ),
      };

      if (jumpHostConfig.authType === "password" && jumpHostConfig.password) {
        config.password = jumpHostConfig.password;
      } else if (jumpHostConfig.authType === "key" && jumpHostConfig.key) {
        config.privateKey = Buffer.from(
          jumpHostConfig.key.trim().replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
          "utf8",
        );
        if (jumpHostConfig.keyPassword) {
          config.passphrase = jumpHostConfig.keyPassword;
        }
      }

      if (currentClient) {
        config.sock = await new Promise((resolve, reject) => {
          currentClient!.forwardOut(
            "127.0.0.1",
            0,
            jumpHostConfig.ip,
            jumpHostConfig.port || 22,
            (err, stream) => {
              if (err) return reject(err);
              resolve(stream);
            },
          );
        });
      } else if (socks5Config?.useSocks5) {
        config.sock = await createSocks5Connection(
          jumpHostConfig.ip,
          jumpHostConfig.port || 22,
          {
            useSocks5: socks5Config.useSocks5,
            socks5Host: socks5Config.socks5Host,
            socks5Port: socks5Config.socks5Port,
            socks5Username: socks5Config.socks5Username,
            socks5Password: socks5Config.socks5Password,
            socks5ProxyChain: socks5Config.socks5ProxyChain,
          },
        );
      }

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error(`Jump host ${jumpHostConfig.id} connection timeout`));
        }, 60_000);

        jumpClient.once("ready", () => {
          clearTimeout(timeout);
          resolve();
        });
        jumpClient.once("error", (err) => {
          clearTimeout(timeout);
          reject(err);
        });
        jumpClient.connect(config);
      });

      currentClient = jumpClient;
    }

    return { lastClient: currentClient, clients };
  } catch (error) {
    clients.forEach((client) => client.end());
    throw error;
  }
}

async function resolveHostCredentials(
  hostConfig: CodexHostConfig,
  userId: string,
): Promise<ResolvedCredentials> {
  let resolvedCredentials: ResolvedCredentials = {
    username: hostConfig.username,
    password: hostConfig.password,
    key: hostConfig.key,
    keyPassword: hostConfig.keyPassword,
    keyType: hostConfig.keyType,
    authType: hostConfig.authType || "none",
  };

  if (!hostConfig.credentialId || !hostConfig.id) {
    return resolvedCredentials;
  }

  const hostRow = await getDb()
    .select({ userId: hosts.userId })
    .from(hosts)
    .where(eq(hosts.id, hostConfig.id))
    .limit(1);
  const ownerId = hostRow[0]?.userId ?? null;

  if (ownerId && userId !== ownerId) {
    const { SharedCredentialManager } = await import(
      "../utils/shared-credential-manager.js"
    );
    const sharedCredManager = SharedCredentialManager.getInstance();
    const sharedCred = await sharedCredManager.getSharedCredentialForUser(
      hostConfig.id,
      userId,
    );

    if (sharedCred) {
      resolvedCredentials = {
        username: sharedCred.username || hostConfig.username,
        password: sharedCred.password,
        key: sharedCred.key,
        keyPassword: sharedCred.keyPassword,
        keyType: sharedCred.keyType,
        authType: sharedCred.authType,
      };
    }

    return resolvedCredentials;
  }

  if (!ownerId) {
    return resolvedCredentials;
  }

  const credentials = await SimpleDBOps.select(
    getDb()
      .select()
      .from(sshCredentials)
      .where(
        and(
          eq(sshCredentials.id, hostConfig.credentialId),
          eq(sshCredentials.userId, ownerId),
        ),
      ),
    "ssh_credentials",
    ownerId,
  );

  if (credentials.length > 0) {
    const credential = credentials[0];
    resolvedCredentials = {
      username: (credential.username as string | undefined) || hostConfig.username,
      password: credential.password as string | undefined,
      key: credential.privateKey as string | undefined,
      keyPassword: credential.keyPassword as string | undefined,
      keyType: credential.keyType as string | undefined,
      authType: credential.authType as string | undefined,
    };
  }

  return resolvedCredentials;
}

async function buildConnectConfig(
  hostConfig: CodexHostConfig,
  resolvedCredentials: ResolvedCredentials,
  userId: string,
  ws: WebSocket,
): Promise<ConnectConfig> {
  const config: ConnectConfig = {
    host: hostConfig.ip?.replace(/^\[|\]$/g, "") || hostConfig.ip,
    port: hostConfig.port || 22,
    username: resolvedCredentials.username || hostConfig.username,
    tryKeyboard: true,
    keepaliveInterval: 30_000,
    keepaliveCountMax: 3,
    readyTimeout: SSH_CONNECT_TIMEOUT_MS,
    timeout: SSH_CONNECT_TIMEOUT_MS,
    hostVerifier: await SSHHostKeyVerifier.createHostVerifier(
      hostConfig.id,
      hostConfig.ip,
      hostConfig.port || 22,
      ws,
      userId,
      false,
    ),
    algorithms: {
      kex: [
        "curve25519-sha256",
        "curve25519-sha256@libssh.org",
        "ecdh-sha2-nistp521",
        "ecdh-sha2-nistp384",
        "ecdh-sha2-nistp256",
        "diffie-hellman-group-exchange-sha256",
        "diffie-hellman-group18-sha512",
        "diffie-hellman-group17-sha512",
        "diffie-hellman-group16-sha512",
        "diffie-hellman-group15-sha512",
        "diffie-hellman-group14-sha256",
        "diffie-hellman-group14-sha1",
        "diffie-hellman-group-exchange-sha1",
        "diffie-hellman-group1-sha1",
      ],
      serverHostKey: [
        "ssh-ed25519",
        "ecdsa-sha2-nistp521",
        "ecdsa-sha2-nistp384",
        "ecdsa-sha2-nistp256",
        "rsa-sha2-512",
        "rsa-sha2-256",
        "ssh-rsa",
        "ssh-dss",
      ],
      cipher: [
        "chacha20-poly1305@openssh.com",
        "aes256-gcm@openssh.com",
        "aes128-gcm@openssh.com",
        "aes256-ctr",
        "aes192-ctr",
        "aes128-ctr",
        "aes256-cbc",
        "aes192-cbc",
        "aes128-cbc",
        "3des-cbc",
      ],
      hmac: [
        "hmac-sha2-512-etm@openssh.com",
        "hmac-sha2-256-etm@openssh.com",
        "hmac-sha2-512",
        "hmac-sha2-256",
        "hmac-sha1",
        "hmac-md5",
      ],
      compress: ["none", "zlib@openssh.com", "zlib"],
    },
  };

  if (resolvedCredentials.authType === "none") {
    return config;
  }

  if (resolvedCredentials.authType === "password") {
    if (!resolvedCredentials.password) {
      throw new Error("Password authentication requested but no password provided");
    }

    if (!hostConfig.forceKeyboardInteractive) {
      config.password = resolvedCredentials.password;
    }
    return config;
  }

  if (resolvedCredentials.authType === "key") {
    if (!resolvedCredentials.key) {
      throw new Error("SSH key authentication requested but no key provided");
    }

    const key =
      typeof resolvedCredentials.key === "string"
        ? resolvedCredentials.key
        : resolvedCredentials.key.toString("utf8");
    config.privateKey = Buffer.from(
      key.trim().replace(/\r\n/g, "\n").replace(/\r/g, "\n"),
      "utf8",
    );
    if (resolvedCredentials.keyPassword) {
      config.passphrase = resolvedCredentials.keyPassword;
    }
    return config;
  }

  if (resolvedCredentials.authType === "opkssh") {
    throw new Error("OPKSSH hosts are not supported by Codex MVP yet");
  }

  return config;
}

function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function appServerCommand(codexCommand?: string): string {
  const configuredCommand = codexCommand?.trim() || "";
  const script = [
    "USER_HOME=\"${HOME:-/home/$(id -un)}\"",
    "export PATH=\"$USER_HOME/.local/bin:$USER_HOME/.cargo/bin:$USER_HOME/.bun/bin:$USER_HOME/.volta/bin:$USER_HOME/.asdf/shims:$PATH\"",
    `CONFIGURED_CODEX_BIN=${shellSingleQuote(configuredCommand)}`,
    "CODEX_BIN=\"$CONFIGURED_CODEX_BIN\"",
    "if [ -n \"$CODEX_BIN\" ] && [ ! -x \"$CODEX_BIN\" ]; then if command -v \"$CODEX_BIN\" >/dev/null 2>&1; then CODEX_BIN=\"$(command -v \"$CODEX_BIN\")\"; fi; fi",
    "if [ -z \"$CODEX_BIN\" ] && command -v codex >/dev/null 2>&1; then CODEX_BIN=\"$(command -v codex)\"; fi",
    "if [ -z \"$CODEX_BIN\" ]; then for candidate in \"$USER_HOME/.local/bin/codex\" \"$USER_HOME/.cargo/bin/codex\" \"$USER_HOME/.bun/bin/codex\" \"$USER_HOME/.volta/bin/codex\" \"$USER_HOME/.asdf/shims/codex\" \"$USER_HOME\"/downloads/node-*/bin/codex \"$USER_HOME\"/.nvm/current/bin/codex \"$USER_HOME\"/.fnm/node-versions/*/installation/bin/codex; do [ -x \"$candidate\" ] && CODEX_BIN=\"$candidate\" && break; done; fi",
    "[ -n \"$CODEX_BIN\" ] || { echo \"__TERMIX_CODEX_NOT_FOUND__ CONFIGURED=$CONFIGURED_CODEX_BIN HOME=$USER_HOME PATH=$PATH\" >&2; exit 127; }",
    "export PATH=\"$(dirname \"$CODEX_BIN\"):$PATH\"",
    "exec \"$CODEX_BIN\" app-server --listen stdio://",
  ].join("; ");

  const quotedScript = shellSingleQuote(script);
  const launcher = `if command -v bash >/dev/null 2>&1; then exec bash -lc ${quotedScript}; else exec sh -lc ${quotedScript}; fi`;

  return `sh -lc ${shellSingleQuote(launcher)}`;
}

const wss = new WebSocketServer({
  host: "0.0.0.0",
  port: PORT,
  verifyClient: async (info) => {
    try {
      const url = parseUrl(info.req.url || "", true);
      const token = url.query.token as string;
      if (!token) return false;

      const payload = await authManager.verifyJWTToken(token);
      return !!payload && !payload.pendingTOTP;
    } catch (error) {
      codexLogger.error("Codex WebSocket authentication error", error, {
        operation: "codex_ws_auth_error",
      });
      return false;
    }
  },
});

wss.on("connection", async (ws: WebSocket, req) => {
  let userId: string | undefined;
  let sshConn: Client | null = null;
  let appStream: ClientChannel | null = null;
  let jumpClients: Client[] = [];
  let proxySocket: Socket | null = null;
  let stdoutBuffer = "";
  let stderrBuffer = "";
  let isBridgeReady = false;
  let isConnecting = false;
  let initializeResolve:
    | ((message: JsonRpcMessage | null, error?: Error) => void)
    | null = null;
  let initializeTimer: NodeJS.Timeout | null = null;
  let connectTimeout: NodeJS.Timeout | null = null;
  let keyboardInteractiveFinish: ((responses: string[]) => void) | null = null;
  let totpPromptSent = false;
  let totpTimeout: NodeJS.Timeout | null = null;
  let isKeyboardInteractive = false;
  let keyboardInteractiveResponded = false;
  let warpgateAuthPromptSent = false;
  let warpgateAuthTimeout: NodeJS.Timeout | null = null;
  let lastHostConfig: CodexHostConfig | null = null;

  try {
    const url = parseUrl(req.url || "", true);
    const token = url.query.token as string;
    const payload = token ? await authManager.verifyJWTToken(token) : null;
    if (!payload || payload.pendingTOTP) {
      ws.close(1008, "Authentication required");
      return;
    }
    userId = payload.userId;
  } catch (error) {
    codexLogger.error("Codex WebSocket JWT verification failed", error, {
      operation: "codex_ws_connection_auth_error",
    });
    ws.close(1008, "Authentication required");
    return;
  }

  const dataKey = userCrypto.getUserDataKey(userId);
  if (!dataKey) {
    sendJson(ws, {
      type: "error",
      message: "Data locked - re-authenticate with password",
      code: "DATA_LOCKED",
    });
    ws.close(1008, "Data access required");
    return;
  }

  const cleanupAuthState = () => {
    if (totpTimeout) clearTimeout(totpTimeout);
    if (warpgateAuthTimeout) clearTimeout(warpgateAuthTimeout);
    totpTimeout = null;
    warpgateAuthTimeout = null;
    keyboardInteractiveFinish = null;
    totpPromptSent = false;
    warpgateAuthPromptSent = false;
    isKeyboardInteractive = false;
    keyboardInteractiveResponded = false;
  };

  const cleanup = (notify = false, message = "Codex bridge disconnected") => {
    if (connectTimeout) clearTimeout(connectTimeout);
    if (initializeTimer) clearTimeout(initializeTimer);
    initializeTimer = null;
    initializeResolve = null;
    connectTimeout = null;
    cleanupAuthState();
    isBridgeReady = false;
    isConnecting = false;

    if (appStream) {
      try {
        appStream.end();
      } catch {
        // ignore
      }
      appStream = null;
    }

    if (sshConn) {
      try {
        sshConn.end();
      } catch {
        // ignore
      }
      sshConn = null;
    }

    for (const client of jumpClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    jumpClients = [];

    if (proxySocket && "destroy" in proxySocket) {
      try {
        (proxySocket as { destroy: () => void }).destroy();
      } catch {
        // ignore
      }
    }
    proxySocket = null;

    if (notify) {
      sendJson(ws, { type: "disconnected", message });
    }
  };

  const sendToAppServer = (message: unknown): boolean => {
    if (!appStream || !isBridgeReady) {
      return false;
    }
    appStream.write(`${JSON.stringify(message)}\n`);
    return true;
  };

  const sendRawToAppServer = (message: unknown): boolean => {
    if (!appStream) {
      return false;
    }
    appStream.write(`${JSON.stringify(message)}\n`);
    return true;
  };

  const handleRpcLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let rpcMessage: JsonRpcMessage;
    try {
      rpcMessage = JSON.parse(trimmed) as JsonRpcMessage;
    } catch (error) {
      codexLogger.warn("Failed to parse Codex app-server JSON line", {
        operation: "codex_json_parse",
        line: trimmed.slice(0, 500),
        error: error instanceof Error ? error.message : "Unknown error",
      });
      sendJson(ws, {
        type: "stderr",
        data: `Non-JSON app-server output: ${trimmed}`,
      });
      return;
    }

    if (
      rpcMessage.id === INIT_REQUEST_ID &&
      !rpcMessage.method &&
      initializeResolve
    ) {
      const resolver = initializeResolve;
      initializeResolve = null;
      if (initializeTimer) {
        clearTimeout(initializeTimer);
        initializeTimer = null;
      }
      resolver(rpcMessage);
      return;
    }

    sendJson(ws, {
      type: "rpc",
      message: rpcMessage as unknown as Record<string, unknown>,
    });
  };

  const handleStdoutChunk = (chunk: Buffer) => {
    stdoutBuffer += chunk.toString("utf8");
    const lines = stdoutBuffer.split(/\r?\n/);
    stdoutBuffer = lines.pop() || "";
    for (const line of lines) {
      handleRpcLine(line);
    }
  };

  const handleStderrChunk = (chunk: Buffer) => {
    stderrBuffer += chunk.toString("utf8");
    const lines = stderrBuffer.split(/\r?\n/);
    stderrBuffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const message =
        line.includes("__TERMIX_CODEX_NOT_FOUND__")
          ? line.replace(
              "__TERMIX_CODEX_NOT_FOUND__",
              "codex command not found on this host. Install and login to Codex for the SSH user first.",
            )
          : line;
      sendJson(ws, { type: "stderr", data: message });
    }
  };

  const initializeAppServer = async (): Promise<void> => {
    const initializeMessage = {
      id: INIT_REQUEST_ID,
      method: "initialize",
      params: {
        clientInfo: {
          name: "termix",
          version: "mvp",
        },
        capabilities: {
          experimentalApi: true,
        },
      },
    };

    const initResponse = await new Promise<JsonRpcMessage | null>(
      (resolve, reject) => {
        initializeResolve = (message, error) => {
          if (error) reject(error);
          else resolve(message);
        };
        initializeTimer = setTimeout(() => {
          const resolver = initializeResolve;
          initializeResolve = null;
          resolver?.(null, new Error("Codex app-server initialize timeout"));
        }, INIT_TIMEOUT_MS);

        sendRawToAppServer(initializeMessage);
      },
    );

    if (!initResponse || initResponse.error) {
      throw new Error(
        `Codex app-server initialize failed: ${JSON.stringify(initResponse?.error || {})}`,
      );
    }

    sendRawToAppServer({
      method: "initialized",
      params: {},
    });
  };

  const startAppServer = async (): Promise<void> => {
    if (!sshConn) {
      throw new Error("SSH connection is not ready");
    }

    await new Promise<void>((resolve, reject) => {
      sshConn!.exec(
        appServerCommand(lastHostConfig?.codexCommand),
        { env: CODEX_EXEC_ENV },
        (err, stream) => {
        if (err) return reject(err);
        appStream = stream;

        stream.on("data", handleStdoutChunk);
        stream.stderr.on("data", handleStderrChunk);

        stream.on("close", (code: number | null, signal: string | null) => {
          const stderrTail = stderrBuffer.trim();
          const closeMessage =
            code === 127
              ? "codex command not found on this host. Install and login to Codex for the SSH user first."
              : `Codex app-server exited${code !== null ? ` with code ${code}` : ""}${signal ? ` (${signal})` : ""}`;

          if (!isBridgeReady) {
            sendJson(ws, {
              type: "error",
              message: stderrTail || closeMessage,
            });
          } else {
            sendJson(ws, {
              type: "disconnected",
              message: closeMessage,
            });
          }
          cleanup(false);
        });

        resolve();
        },
      );
    });

    await initializeAppServer();
    isBridgeReady = true;
    sendJson(ws, { type: "ready" });
  };

  const connectToHost = async (hostConfig: CodexHostConfig): Promise<void> => {
    if (!userId) {
      sendJson(ws, { type: "error", message: "Authentication required" });
      return;
    }
    if (isConnecting || isBridgeReady) {
      sendJson(ws, {
        type: "error",
        message: "Codex bridge is already connected",
      });
      return;
    }

    lastHostConfig = {
      ...hostConfig,
      jumpHosts: parseJsonArray(hostConfig.jumpHosts),
      socks5ProxyChain: parseJsonArray(hostConfig.socks5ProxyChain),
    };

    if (!lastHostConfig.id || !lastHostConfig.ip || !lastHostConfig.username) {
      sendJson(ws, {
        type: "error",
        message: "Host id, ip, and username are required",
      });
      return;
    }

    isConnecting = true;
    sshConn = new Client();

    connectTimeout = setTimeout(() => {
      if (isConnecting && !isBridgeReady) {
        sendJson(ws, {
          type: "error",
          message: "SSH connection timeout",
        });
        cleanup(false);
      }
    }, SSH_CONNECT_TIMEOUT_MS);

    try {
      const resolvedCredentials = await resolveHostCredentials(
        lastHostConfig,
        userId,
      );
      const sshAuthManager = new SSHAuthManager({
        userId,
        ws,
        hostId: lastHostConfig.id,
        isKeyboardInteractive,
        keyboardInteractiveResponded,
        keyboardInteractiveFinish,
        totpPromptSent,
        warpgateAuthPromptSent,
        totpTimeout,
        warpgateAuthTimeout,
        totpAttempts: 0,
      });

      sshConn.on(
        "keyboard-interactive",
        (
          name: string,
          instructions: string,
          instructionsLang: string,
          prompts: Array<{ prompt: string; echo: boolean }>,
          finish: (responses: string[]) => void,
        ) => {
          if (connectTimeout) {
            clearTimeout(connectTimeout);
            connectTimeout = null;
          }

          sshAuthManager.handleKeyboardInteractive(
            name,
            instructions,
            instructionsLang,
            prompts,
            finish,
            {
              username: resolvedCredentials.username,
              password: resolvedCredentials.password,
              key: resolvedCredentials.key
                ? Buffer.from(
                    typeof resolvedCredentials.key === "string"
                      ? resolvedCredentials.key
                      : resolvedCredentials.key,
                  )
                : undefined,
              keyPassword: resolvedCredentials.keyPassword,
              authType: resolvedCredentials.authType,
            },
          );

          isKeyboardInteractive = sshAuthManager.context.isKeyboardInteractive;
          keyboardInteractiveResponded =
            sshAuthManager.context.keyboardInteractiveResponded;
          keyboardInteractiveFinish =
            sshAuthManager.context.keyboardInteractiveFinish;
          totpPromptSent = sshAuthManager.context.totpPromptSent;
          warpgateAuthPromptSent =
            sshAuthManager.context.warpgateAuthPromptSent;
          totpTimeout = sshAuthManager.context.totpTimeout;
          warpgateAuthTimeout = sshAuthManager.context.warpgateAuthTimeout;
        },
      );

      sshConn.on("ready", async () => {
        if (connectTimeout) {
          clearTimeout(connectTimeout);
          connectTimeout = null;
        }
        try {
          codexLogger.info("Codex SSH connection established", {
            operation: "codex_ssh_connected",
            userId,
            hostId: lastHostConfig?.id,
          });
          await startAppServer();
          isConnecting = false;
        } catch (error) {
          codexLogger.error("Failed to start Codex app-server", error, {
            operation: "codex_app_server_start",
            userId,
            hostId: lastHostConfig?.id,
          });
          sendJson(ws, {
            type: "error",
            message:
              error instanceof Error
                ? error.message
                : "Failed to start Codex app-server",
          });
          cleanup(false);
        }
      });

      sshConn.on("error", (error) => {
        const isAuthError =
          /authentication|auth|permission denied/i.test(error.message) &&
          !isBridgeReady;

        codexLogger.error("Codex SSH connection error", error, {
          operation: "codex_ssh_error",
          userId,
          hostId: lastHostConfig?.id,
        });

        if (isAuthError) {
          sendJson(ws, {
            type: "auth_required",
            reason: "auth_failed",
            message: error.message,
          });
        } else {
          sendJson(ws, {
            type: "error",
            message: error.message || "SSH connection failed",
          });
        }
        cleanup(false);
      });

      sshConn.on("close", () => {
        if (!isBridgeReady && isConnecting) {
          cleanup(false);
          return;
        }
        if (isBridgeReady) {
          cleanup(true, "SSH connection closed");
        }
      });

      const connectConfig = await buildConnectConfig(
        lastHostConfig,
        resolvedCredentials,
        userId,
        ws,
      );

      const jumpHosts = parseJsonArray<{ hostId: number }>(
        lastHostConfig.jumpHosts,
      );

      if (jumpHosts.length > 0) {
        const chain = await createJumpHostChain(jumpHosts, userId, {
          useSocks5: lastHostConfig.useSocks5,
          socks5Host: lastHostConfig.socks5Host,
          socks5Port: lastHostConfig.socks5Port,
          socks5Username: lastHostConfig.socks5Username,
          socks5Password: lastHostConfig.socks5Password,
          socks5ProxyChain: parseJsonArray<ProxyNode>(
            lastHostConfig.socks5ProxyChain,
          ),
        });
        jumpClients = chain.clients;
        if (chain.lastClient) {
          connectConfig.sock = await new Promise((resolve, reject) => {
            chain.lastClient!.forwardOut(
              "127.0.0.1",
              0,
              lastHostConfig!.ip,
              lastHostConfig!.port || 22,
              (err, stream) => {
                if (err) return reject(err);
                resolve(stream);
              },
            );
          });
        }
      } else if (lastHostConfig.useSocks5) {
        proxySocket = await createSocks5Connection(
          lastHostConfig.ip,
          lastHostConfig.port || 22,
          {
            useSocks5: lastHostConfig.useSocks5,
            socks5Host: lastHostConfig.socks5Host,
            socks5Port: lastHostConfig.socks5Port,
            socks5Username: lastHostConfig.socks5Username,
            socks5Password: lastHostConfig.socks5Password,
            socks5ProxyChain: parseJsonArray<ProxyNode>(
              lastHostConfig.socks5ProxyChain,
            ),
          },
        );
        connectConfig.sock = proxySocket;
      }

      sshConn.connect(connectConfig);
    } catch (error) {
      codexLogger.error("Failed to initialize Codex SSH connection", error, {
        operation: "codex_connect_init",
        userId,
        hostId: lastHostConfig.id,
      });
      sendJson(ws, {
        type: "error",
        message:
          error instanceof Error
            ? error.message
            : "Failed to initialize SSH connection",
      });
      cleanup(false);
    }
  };

  const wsPingInterval = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.ping();
    }
  }, 30_000);

  ws.on("message", async (rawData) => {
    let parsed: CodexWebSocketMessage;
    try {
      parsed = JSON.parse(rawData.toString()) as CodexWebSocketMessage;
    } catch {
      sendJson(ws, { type: "error", message: "Invalid WebSocket message" });
      return;
    }

    switch (parsed.type) {
      case "connect":
        await connectToHost((parsed.data as { hostConfig?: CodexHostConfig })
          ?.hostConfig as CodexHostConfig);
        break;

      case "rpc": {
        const message = parsed.message ?? (parsed.data as { message?: unknown })
          ?.message;
        if (!sendToAppServer(message)) {
          sendJson(ws, {
            type: "error",
            message: "Codex bridge is not ready",
          });
        }
        break;
      }

      case "totp_response":
      case "password_response": {
        const data = parsed.data as { code?: string } | undefined;
        if (keyboardInteractiveFinish && data?.code) {
          if (totpTimeout) {
            clearTimeout(totpTimeout);
            totpTimeout = null;
          }
          keyboardInteractiveFinish([data.code]);
          keyboardInteractiveFinish = null;
        } else {
          sendJson(ws, {
            type: "error",
            message: "Authentication state lost. Please reconnect.",
          });
        }
        break;
      }

      case "warpgate_auth_continue":
        if (keyboardInteractiveFinish) {
          if (warpgateAuthTimeout) {
            clearTimeout(warpgateAuthTimeout);
            warpgateAuthTimeout = null;
          }
          keyboardInteractiveFinish([""]);
          keyboardInteractiveFinish = null;
          warpgateAuthPromptSent = false;
        }
        break;

      case "host_key_verification_response":
        // The host key verifier attaches its own temporary message listener and
        // consumes this response directly from the WebSocket stream.
        break;

      case "reconnect_with_credentials": {
        const data = parsed.data as {
          hostConfig?: CodexHostConfig;
          password?: string;
          sshKey?: string;
          keyPassword?: string;
        };
        const nextHostConfig = data.hostConfig || lastHostConfig;
        if (!nextHostConfig) {
          sendJson(ws, {
            type: "error",
            message: "No host configuration available for reconnect",
          });
          return;
        }

        cleanup(false);
        if (data.password) {
          nextHostConfig.password = data.password;
          nextHostConfig.authType = "password";
        } else if (data.sshKey) {
          nextHostConfig.key = data.sshKey;
          nextHostConfig.keyPassword = data.keyPassword;
          nextHostConfig.authType = "key";
        }
        await connectToHost(nextHostConfig);
        break;
      }

      case "disconnect":
        cleanup(true);
        break;

      case "ping":
        sendJson(ws, { type: "pong" });
        break;

      default:
        sendJson(ws, {
          type: "error",
          message: `Unknown Codex bridge message type: ${parsed.type}`,
        });
    }
  });

  ws.on("close", () => {
    clearInterval(wsPingInterval);
    cleanup(false);
    codexLogger.info("Codex WebSocket disconnected", {
      operation: "codex_ws_disconnect",
      userId,
    });
  });
});

codexLogger.info(`Codex bridge WebSocket server listening on port ${PORT}`, {
  operation: "codex_ws_listen",
  port: PORT,
});
