import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import dotenv from "dotenv";
import Busboy from "busboy";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { validateRemoteUrl } from "./security.js";
import { readPage } from "./browser.js";
import { TaskStore } from "./tasks.js";
import { loadTenantSecrets, resolveTenantId } from "./tenant-auth.js";

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const MCP_SHARED_SECRET = process.env.MCP_SHARED_SECRET;
const DATA_DIR = path.resolve(process.env.WEBAGENT_DATA_DIR || "./data");
const tenantSecrets = loadTenantSecrets(process.env.WEBAGENT_TENANT_KEYS, MCP_SHARED_SECRET);
const taskStores = new Map<string, TaskStore>();

function taskStoreFor(tenantId: string): TaskStore {
  let store = taskStores.get(tenantId);
  if (!store) {
    store = new TaskStore(path.join(DATA_DIR, "tenants", tenantId));
    taskStores.set(tenantId, store);
  }
  return store;
}

function uploadDirFor(tenantId: string): string {
  return path.join(DATA_DIR, "tenants", tenantId, "uploads");
}
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES) || 25 * 1024 * 1024;
const ALLOW_LEGACY_X_TOOLS = process.env.ENABLE_X_TOOLS === "true";


if (tenantSecrets.size === 0 && process.env.NODE_ENV === "production") {
  throw new Error("WEBAGENT_TENANT_KEYS or MCP_SHARED_SECRET is required in production");
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function getTwitterBearerToken(): string {
  const token = process.env.TWITTER_BEARER_TOKEN;
  if (!token) throw new Error("TWITTER_BEARER_TOKEN is not configured");
  return token;
}

function getTwitterClient() {
  const appKey = process.env.TWITTER_CONSUMER_KEY;
  const appSecret = process.env.TWITTER_CONSUMER_SECRET;
  const accessToken = process.env.TWITTER_ACCESS_TOKEN;
  const accessSecret = process.env.TWITTER_ACCESS_TOKEN_SECRET;
  if (!appKey || !appSecret || !accessToken || !accessSecret) throw new Error("X OAuth 1.0a credentials are not configured");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { TwitterApi } = require("twitter-api-v2");
  return new TwitterApi({ appKey, appSecret, accessToken, accessSecret });
}

function buildServer(tenantId: string) {
  const taskStore = taskStoreFor(tenantId);
  const UPLOAD_DIR = uploadDirFor(tenantId);
  const server = new McpServer({ name: "webagent-ai", version: "0.3.0" }, { capabilities: { tools: {} } });
  // Isolate the SDK's deeply recursive registerTool generic behind a narrow local signature.
  const registerTool = (server as unknown as {
    registerTool: (...args: unknown[]) => unknown;
  }).registerTool.bind(server);

  // Explicitly type tool input shapes to keep MCP SDK/Zod generic inference bounded.
  const validateAudioLinkSchema: z.ZodRawShape = { url: z.string().url() };
  const browserReadUrlSchema: z.ZodRawShape = {
    url: z.string().url(),
    maxCharacters: z.number().int().min(500).max(20000).default(8000),
  };
  const createAgentTaskSchema: z.ZodRawShape = {
    url: z.string().url(),
    maxCharacters: z.number().int().min(500).max(20000).default(8000),
  };
  const taskIdSchema: z.ZodRawShape = { taskId: z.string().uuid() };
  const listAgentTasksSchema: z.ZodRawShape = { limit: z.number().int().min(1).max(50).default(20) };
  const emptySchema: z.ZodRawShape = {};
  const postTweetSchema: z.ZodRawShape = { text: z.string().min(1).max(280) };
  const recentPostsSchema: z.ZodRawShape = { userId: z.string().min(1), count: z.number().int().min(1).max(20).default(5) };
  const readUploadedTextFileSchema: z.ZodRawShape = {
    fileId: z.string().regex(/^[0-9a-f-]{36}\.(txt|md|csv|json)$/i),
    maxCharacters: z.number().int().min(100).max(50000).default(12000),
  };

  registerTool("webagent_capabilities", {
    description: "Describe WebAgent AI capabilities and current implementation boundaries.",
    inputSchema: emptySchema,
  }, async () => ({
    content: [{ type: "text", text: JSON.stringify({
      product: "WebAgent AI",
      available: ["safe_url_validation", "browser_page_read", "file_upload", "tenant_scoped_uploaded_file_listing", "tenant_scoped_text_file_reading", "tenant_scoped_api_key_authentication", "tenant_scoped_task_queues", "task_progress_and_cancellation"],
      planned: ["PDF_and_office_document_extraction", "OCR", "audio_download_and_transcription", "identity_provider_sessions", "isolated_browser_workers", "ChatGPT_Apps_SDK_attachment_bridge", "approval_workflows"],
      limits: { maxUploadBytes: MAX_FILE_BYTES, browserMode: "in-process, unauthenticated, read-only page inspection", taskQueue: "durable local JSON store; single service instance only" },
    }, null, 2) }],
  }));

  registerTool("validate_audio_link", {
    description: "Validate an HTTP(S) audio URL and reject local/private network destinations. This does not download or transcribe audio.",
    inputSchema: validateAudioLinkSchema,
  }, async ({ url }: { url: string }) => {
    try {
      const result = await validateRemoteUrl(url);
      return { content: [{ type: "text", text: JSON.stringify({ safe: true, url, resolvedAddresses: result.addresses, note: "URL validation only; fetching requires the isolated ingestion worker." }) }] };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "URL rejected" }], isError: true };
    }
  });

  registerTool("browser_read_url", {
    description: "Open a public HTTP(S) page in a temporary browser context within the service process and return its title and readable text. Read-only; does not log in, click, submit, or bypass access controls.",
    inputSchema: browserReadUrlSchema,
  }, async ({ url, maxCharacters }: { url: string; maxCharacters: number }) => {
    try {
      const result = await readPage(url, maxCharacters);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Browser request failed" }], isError: true };
    }
  });

  registerTool("create_agent_task", {
    description: "Queue a durable read-only public webpage research task. Returns a task ID for progress tracking.",
    inputSchema: createAgentTaskSchema,
  }, async ({ url, maxCharacters }: { url: string; maxCharacters: number }) => {
    try {
      await validateRemoteUrl(url);
      const task = await taskStore.create({ url, maxCharacters });
      return { content: [{ type: "text", text: JSON.stringify(task) }] };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not create task" }], isError: true };
    }
  });

  registerTool("get_agent_task", {
    description: "Get the status, progress, and result of a WebAgent AI task.",
    inputSchema: taskIdSchema,
  }, async ({ taskId }: { taskId: string }) => {
    const task = await taskStore.get(taskId);
    return task
      ? { content: [{ type: "text", text: JSON.stringify(task) }] }
      : { content: [{ type: "text", text: "Task not found" }], isError: true };
  });

  registerTool("list_agent_tasks", {
    description: "List recent WebAgent AI tasks and their statuses.",
    inputSchema: listAgentTasksSchema,
  }, async ({ limit }: { limit: number }) => ({
    content: [{ type: "text", text: JSON.stringify(await taskStore.list(limit), null, 2) }],
  }));

  registerTool("cancel_agent_task", {
    description: "Cancel a queued task or request cancellation of a running task.",
    inputSchema: taskIdSchema,
  }, async ({ taskId }: { taskId: string }) => {
    const task = await taskStore.cancel(taskId);
    return task
      ? { content: [{ type: "text", text: JSON.stringify(task) }] }
      : { content: [{ type: "text", text: "Task not found" }], isError: true };
  });

  registerTool("list_uploaded_files", {
    description: "List files uploaded to this WebAgent AI instance.",
    inputSchema: emptySchema,
  }, async () => {
    await mkdir(UPLOAD_DIR, { recursive: true });
    const names = await readdir(UPLOAD_DIR);
    const files = await Promise.all(names.filter((name) => !name.endsWith(".meta.json")).map(async (name) => {
      const filePath = path.join(UPLOAD_DIR, name);
      const info = await stat(filePath);
      let metadata: Record<string, unknown> = {};
      try { metadata = JSON.parse(await readFile(filePath + ".meta.json", "utf8")); } catch {}
      return { id: name, size: info.size, uploadedAt: info.mtime.toISOString(), ...metadata };
    }));
    return { content: [{ type: "text", text: JSON.stringify(files, null, 2) }] };
  });

  registerTool("read_uploaded_text_file", {
    description: "Read an uploaded plain-text, Markdown, CSV, or JSON file by its generated file ID.",
    inputSchema: readUploadedTextFileSchema,
  }, async ({ fileId, maxCharacters }: { fileId: string; maxCharacters: number }) => {
    const filePath = path.join(UPLOAD_DIR, path.basename(fileId));
    const content = await readFile(filePath, "utf8");
    return { content: [{ type: "text", text: content.slice(0, maxCharacters) }] };
  });

  if (ALLOW_LEGACY_X_TOOLS) {
    registerTool("post_tweet", {
      description: "Optional legacy X connector: post a tweet using configured user credentials.",
      inputSchema: postTweetSchema,
    }, async ({ text }: { text: string }) => {
      try {
        const client = getTwitterClient();
        const { data } = await client.v2.tweet(text);
        return { content: [{ type: "text", text: `Posted X post ID: ${data.id}` }] };
      } catch (error) {
        return { content: [{ type: "text", text: error instanceof Error ? error.message : "X API error" }], isError: true };
      }
    });

    registerTool("get_recent_posts", {
      description: "Optional legacy X connector: retrieve recent public posts for an X user ID.",
      inputSchema: recentPostsSchema,
    }, async ({ userId, count }: { userId: string; count: number }) => {
      try {
        const token = getTwitterBearerToken();
        const response = await fetch(`https://api.twitter.com/2/users/${encodeURIComponent(userId)}/tweets?max_results=${count}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) return { content: [{ type: "text", text: `X API returned HTTP ${response.status}` }], isError: true };
        const data = await response.json() as { data?: Array<{ text: string }> };
        const posts = data.data?.map((post) => post.text).join("\\n\\n") || "No posts found";
        return { content: [{ type: "text", text: posts }] };
      } catch (error) {
        return { content: [{ type: "text", text: error instanceof Error ? error.message : "X API error" }], isError: true };
      }
    });
  }

  return server;
}

async function handleUpload(req: IncomingMessage, res: ServerResponse, tenantId: string) {
  const UPLOAD_DIR = uploadDirFor(tenantId);
  await mkdir(UPLOAD_DIR, { recursive: true });
  const busboy = Busboy({ headers: req.headers, limits: { files: 1, fileSize: MAX_FILE_BYTES, fields: 5 } });
  let fileSeen = false;
  let uploadError: string | undefined;
  let savedFile: { id: string; bytes: number; originalName: string } | undefined;
  let writePromise = Promise.resolve();

  busboy.on("file", (_field, stream, info) => {
    fileSeen = true;
    writePromise = (async () => {
      const originalName = path.basename(info.filename || "upload").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
      const ext = path.extname(originalName).toLowerCase();
      const allowed = new Set([".pdf", ".txt", ".md", ".csv", ".json", ".png", ".jpg", ".jpeg", ".webp", ".docx"]);
      if (!allowed.has(ext)) {
        uploadError = "Unsupported file extension";
        for await (const _chunk of stream) { /* drain */ }
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of stream) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        chunks.push(buffer);
      }
      if (stream.truncated || bytes > MAX_FILE_BYTES) {
        uploadError = "File exceeds upload size limit";
        return;
      }
      const data = Buffer.concat(chunks);
      const signatures: Record<string, (b: Buffer) => boolean> = {
        ".pdf": (b) => b.subarray(0, 5).toString() === "%PDF-",
        ".png": (b) => b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])),
        ".jpg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
        ".jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
        ".webp": (b) => b.subarray(0,4).toString() === "RIFF" && b.subarray(8,12).toString() === "WEBP",
        ".docx": (b) => b[0] === 0x50 && b[1] === 0x4b,
      };
      if (signatures[ext] && !signatures[ext](data)) {
        uploadError = "File signature does not match its extension";
        return;
      }
      if ([".txt", ".md", ".csv", ".json"].includes(ext)) {
        try { new TextDecoder("utf-8", { fatal: true }).decode(data); }
        catch { uploadError = "Text file is not valid UTF-8"; return; }
      }
      const id = randomUUID() + ext;
      await writeFile(path.join(UPLOAD_DIR, id), data, { flag: "wx" });
      await writeFile(path.join(UPLOAD_DIR, id + ".meta.json"), JSON.stringify({ originalName, extension: ext, bytes, contentType: info.mimeType }));
      savedFile = { id, bytes, originalName };
    })().catch(() => { uploadError = "Could not process uploaded file"; });
  });

  busboy.on("error", () => { uploadError = "Invalid multipart upload"; });
  busboy.on("finish", async () => {
    await writePromise;
    if (uploadError) return sendJson(res, 400, { error: uploadError });
    if (!fileSeen || !savedFile) return sendJson(res, 400, { error: "No file received" });
    return sendJson(res, 201, { success: true, file: savedFile, note: "Local storage only; production object storage and per-user isolation are not yet configured." });
  });
  req.pipe(busboy);
}


async function runTaskWorker(): Promise<void> {
  while (true) {
    let claimed = false;
    for (const [tenantId, taskStore] of taskStores) {
      const task = await taskStore.claimNext().catch((error) => {
        console.error(`Task queue claim failed for tenant ${tenantId}`, error);
        return undefined;
      });
      if (!task) continue;
      claimed = true;
      try {
        await taskStore.update(task.id, { progress: 20, message: "Inspecting public webpage" });
        const result = await readPage(task.input.url, task.input.maxCharacters);
        const latest = await taskStore.get(task.id);
        if (latest?.cancellationRequested) {
          await taskStore.update(task.id, { status: "cancelled", progress: 100, message: "Cancelled after the active browser request completed" });
        } else {
          await taskStore.update(task.id, { status: "completed", progress: 100, message: "Webpage research completed", result });
        }
      } catch (error) {
        await taskStore.update(task.id, {
          status: "failed",
          progress: 100,
          message: "Task failed",
          error: error instanceof Error ? error.message : "Unknown worker error",
        });
      }
      break;
    }
    if (!claimed) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

const httpServer = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url || "/", "http://localhost").pathname;
    if (req.method === "GET" && pathname === "/health") return sendJson(res, 200, { ok: true, service: "webagent-ai" });
    if (pathname !== "/mcp" && pathname !== "/v1/files") return sendJson(res, 404, { error: "Not found" });
    const tenantId = resolveTenantId(req.headers.authorization, tenantSecrets) ??
      (process.env.ALLOW_INSECURE_LOCAL === "true" && process.env.NODE_ENV !== "production" ? "local" : undefined);
    if (!tenantId) return sendJson(res, 401, { error: "Unauthorized" });
    if (req.method === "POST" && pathname === "/v1/files") return await handleUpload(req, res, tenantId);
    if (pathname !== "/mcp") return sendJson(res, 404, { error: "Not found" });
    const server = buildServer(tenantId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (error) {
    console.error("WebAgent request error", error);
    if (!res.headersSent) sendJson(res, 500, { error: "Internal server error" });
  }
});

const startupTenantIds = tenantSecrets.size ? [...tenantSecrets.keys()] : ["local"];
void Promise.all(startupTenantIds.map((tenantId) => taskStoreFor(tenantId).recover()))
  .then(() => runTaskWorker())
  .catch((error) => console.error("Task worker failed to start", error));
httpServer.listen(PORT, () => console.log(`webagent-ai listening on port ${PORT}`));
