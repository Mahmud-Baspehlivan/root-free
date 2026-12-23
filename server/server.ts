// RootFree server: serves the built app and keeps the tree in SQLite.
//
//   GET  /api/tree        the whole tree: { people: { id: {...} }, relationships: [...] },
//                         with an ETag, so a page checking for changes gets 304 when there are none
//   POST /api/changes     apply a batch of changes (see db.ts)
//   GET  /api/auth/status whether login is required and whether this browser is signed in
//   POST /api/auth/login  verify credentials and set the session cookie
//   POST /api/auth/logout clear the session cookie
//   GET  /api/health      for the container health check
//
// Environment: PORT (default 3000), DB_PATH (default data/rootfree.db),
// PUBLIC_DIR (default dist, the output of `npm run build`),
// AUTH_USERNAME (default admin), AUTH_PASSWORD (required in production).

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { authFromEnv, createAuth, type Auth, type AuthConfig } from "./auth.ts";
import { NotFoundError, openDatabase, ValidationError, type TreeDatabase } from "./db.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// Photos travel inside person records as data URLs, so allow large bodies.
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const MAX_AUTH_BODY_BYTES = 4096;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface RunningServer {
  server: Server;
  port: number;
  close(): Promise<void>;
}

export async function startServer({
  port = 3000,
  host,
  dbPath = join(ROOT, "data", "rootfree.db"),
  publicDir = join(ROOT, "dist"),
  auth: authConfig,
  now = Date.now,
}: {
  port?: number;
  host?: string;
  dbPath?: string;
  publicDir?: string;
  auth?: AuthConfig;
  now?: () => number;
} = {}): Promise<RunningServer> {
  if (dbPath !== ":memory:") await mkdir(dirname(dbPath), { recursive: true });
  const db = openDatabase(dbPath);
  const auth = authConfig ? createAuth(authConfig, now) : undefined;
  const root = resolve(publicDir);

  const server = createServer(async (req, res) => {
    // A family's names and dates: keep every page and answer out of search engines.
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname.startsWith("/api/")) await handleApi(req, res, url, db, auth);
      else await serveStatic(req, res, url.pathname, root);
    } catch (e) {
      const status =
        e instanceof HttpError
          ? e.status
          : e instanceof ValidationError
            ? 400
            : e instanceof NotFoundError
              ? 404
              : 500;
      if (status === 500) console.error(e);
      const message = status === 500 ? "Internal error" : (e as Error).message;
      if (!res.headersSent) sendJson(res, status, { error: message });
      else res.destroy();
    }
  });

  await new Promise<void>((ok) => (host ? server.listen(port, host, ok) : server.listen(port, ok)));
  const address = server.address();
  return {
    server,
    port: typeof address === "object" && address ? address.port : port,
    close: () =>
      new Promise<void>((ok) => {
        server.close(() => {
          db.close();
          ok();
        });
        server.closeAllConnections();
      }),
  };
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  db: TreeDatabase,
  auth: Auth | undefined,
): Promise<void> {
  const path = url.pathname;
  if (path === "/api/health" && req.method === "GET") return sendJson(res, 200, { ok: true });
  if (path === "/api/auth/status" && req.method === "GET") {
    const role = auth ? auth.authenticate(req) : "editor";
    return sendJson(res, 200, {
      required: Boolean(auth),
      authenticated: role !== null,
      role,
    });
  }
  if (path === "/api/auth/login" && req.method === "POST") {
    const text = await readBody(req, MAX_AUTH_BODY_BYTES);
    if (!auth) return sendJson(res, 200, { ok: true, role: "editor" });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, "Body must be JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "Body must be a JSON object");
    }
    const { username, password } = body as Record<string, unknown>;
    const result = auth.login(req, username, password);
    if ("error" in result) {
      if (result.error === "limited") return sendJson(res, 429, { error: "Too many login attempts", code: "limited" });
      return sendJson(res, 401, { error: "Invalid username or password", code: "invalid" });
    }
    res.setHeader("Set-Cookie", result.cookie);
    return sendJson(res, 200, { ok: true, role: result.role });
  }
  if (path === "/api/auth/logout" && req.method === "POST") {
    if (auth) res.setHeader("Set-Cookie", auth.logoutCookie(req));
    return sendJson(res, 200, { ok: true });
  }
  const role = auth ? auth.authenticate(req) : "editor";
  if (!role) {
    throw new HttpError(401, "Authentication required");
  }
  if (path === "/api/tree" && req.method === "GET") return sendTree(req, res, db);
  if (path === "/api/changes" && req.method === "POST") {
    if (role !== "editor") throw new HttpError(403, "Read-only access");
    const text = await readBody(req);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(400, "Body must be JSON");
    }
    db.applyChanges(body);
    return sendJson(res, 200, { ok: true });
  }
  if (path === "/api/history" && req.method === "GET") {
    if (role !== "editor") throw new HttpError(403, "Read-only access");
    const limitParam = url.searchParams.get("limit");
    const beforeParam = url.searchParams.get("before");
    const limit = limitParam ? Number(limitParam) : undefined;
    const before = beforeParam ? Number(beforeParam) : undefined;
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new HttpError(400, "Invalid limit");
    }
    if (before !== undefined && (!Number.isInteger(before) || before < 1)) {
      throw new HttpError(400, "Invalid before");
    }
    return sendJson(res, 200, db.listRevisions({ limit, before }));
  }
  const restoreMatch = path.match(/^\/api\/history\/([^/]+)\/restore$/);
  if (restoreMatch && req.method === "POST") {
    if (role !== "editor") throw new HttpError(403, "Read-only access");
    if (!/^[1-9]\d*$/.test(restoreMatch[1])) throw new HttpError(400, "Invalid revision id");
    const result = db.restoreRevision(Number(restoreMatch[1]));
    return sendJson(res, 200, { ok: true, ...result });
  }
  throw new HttpError(404, "Not found");
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string, root: string): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, "Bad path");
  }
  if (rel.endsWith("/")) rel += "index.html";
  const file = resolve(root, "." + rel);
  if (!file.startsWith(root + sep)) throw new HttpError(404, "Not found");
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw new HttpError(404, "Not found");

  const headers = {
    "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
    "Last-Modified": info.mtime.toUTCString(),
    // Always revalidate, so a new deploy shows up on the next load.
    "Cache-Control": "no-cache",
  };
  const since = req.headers["if-modified-since"];
  if (since && Date.parse(since) >= Math.floor(info.mtime.getTime() / 1000) * 1000) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const body = await readFile(file);
  res.writeHead(200, { ...headers, "Content-Length": body.length });
  res.end(req.method === "HEAD" ? undefined : body);
}

function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      // Past the limit, keep reading but drop the data, then answer 413.
      if (size <= maxBytes) chunks.push(chunk);
    });
    req.on("end", () =>
      size > maxBytes
        ? fail(new HttpError(413, "Request too large"))
        : ok(Buffer.concat(chunks).toString("utf8")),
    );
    req.on("error", fail);
  });
}

// The tree with an ETag that changes whenever the tree does. Open pages ask
// every few seconds whether anything changed; when nothing did, the answer is
// an empty 304 instead of the whole tree.
function sendTree(req: IncomingMessage, res: ServerResponse, db: TreeDatabase): void {
  const body = JSON.stringify(db.getTree());
  const etag = '"' + createHash("sha256").update(body).digest("base64url").slice(0, 27) + '"';
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, {
    ...headers,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

// Run directly: node server/server.ts
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  // Passing 0.0.0.0 explicitly disables dual-stack IPv6 (::1), which breaks
  // Alpine busybox wget healthchecks resolving localhost to ::1.
  const host = process.env.HOST && process.env.HOST !== "0.0.0.0" ? process.env.HOST : undefined;
  const app = await startServer({
    port: Number(process.env.PORT) || 3000,
    host,
    dbPath: process.env.DB_PATH ? resolve(process.env.DB_PATH) : undefined,
    publicDir: process.env.PUBLIC_DIR ? resolve(process.env.PUBLIC_DIR) : undefined,
    auth: authFromEnv(process.env),
  });
  console.log(`RootFree listening on http://${host ?? "localhost"}:${app.port}`);
  const stop = async () => {
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
