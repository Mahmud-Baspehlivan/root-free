// Single-account login. Credentials come from the environment (AUTH_USERNAME,
// AUTH_PASSWORD); there is no user table. A session is a signed cookie, so the
// server keeps no session state, and changing the password logs everyone out.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export const COOKIE_NAME = "rf_session";
export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_FAILURES = 5;
export const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_IPS = 500;

export type Role = "editor" | "viewer";

export interface AuthConfig {
  username: string;
  password: string;
  viewerUsername?: string;
  viewerPassword?: string;
}

export interface Auth {
  /** Returns the authenticated role when the session cookie is valid, else null. */
  authenticate(req: IncomingMessage): Role | null;
  /** True when the request carries a valid, unexpired session cookie. */
  isAuthenticated(req: IncomingMessage): boolean;
  /** Check credentials. Returns the Set-Cookie value and role, or a failure reason. */
  login(
    req: IncomingMessage,
    username: unknown,
    password: unknown,
  ): { cookie: string; role: Role } | { error: "invalid" | "limited" };
  /** Set-Cookie value that removes the session. */
  logoutCookie(req: IncomingMessage): string;
}

const digest = (s: string) => createHash("sha256").update(s).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export function createAuth(config: AuthConfig, now: () => number = Date.now): Auth {
  const { username, password, viewerPassword } = config;
  const viewerUsername = viewerPassword ? (config.viewerUsername || username) : undefined;
  // Derived from all configured credentials: changing either password invalidates old cookies.
  const key = digest(`rootfree-session\n${username}\n${password}\n${viewerUsername ?? ""}\n${viewerPassword ?? ""}`);
  const sign = (payload: string) => createHmac("sha256", key).update(payload).digest("base64url");
  const failures = new Map<string, number[]>();

  const isHttps = (req: IncomingMessage) => {
    const raw = req.headers["x-forwarded-proto"];
    const first = (Array.isArray(raw) ? raw[0] : raw)?.split(",")[0]?.trim().toLowerCase();
    return first === "https";
  };

  const cookieFlags = (req: IncomingMessage) =>
    `Path=/; HttpOnly; SameSite=Lax${isHttps(req) ? "; Secure" : ""}`;

  function recent(ip: string): number[] {
    const t = now();
    const list = (failures.get(ip) ?? []).filter((at) => t - at < WINDOW_MS);
    if (list.length) failures.set(ip, list);
    else failures.delete(ip);
    return list;
  }

  function pruneFailures(): void {
    if (failures.size <= MAX_TRACKED_IPS) return;
    const t = now();
    for (const [ip, list] of failures) {
      const kept = list.filter((at) => t - at < WINDOW_MS);
      if (kept.length) failures.set(ip, kept);
      else failures.delete(ip);
    }
  }

  function authenticate(req: IncomingMessage): Role | null {
    const raw = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (!raw) return null;
    const parts = raw.split(".");
    if (parts.length !== 3) return null;
    const [role, expires, mac] = parts;
    if (role !== "editor" && role !== "viewer") return null;
    if (!/^\d+$/.test(expires) || !mac || !same(mac, sign(`${role}.${expires}`))) return null;
    const exp = Number(expires);
    return Number.isFinite(exp) && exp > now() ? role : null;
  }

  return {
    authenticate,
    isAuthenticated: (req) => authenticate(req) !== null,
    login(req, user, pass) {
      const ip = clientIp(req);
      if (recent(ip).length >= MAX_FAILURES) return { error: "limited" };
      const u = typeof user === "string" ? user : "";
      const p = typeof pass === "string" ? pass : "";
      const validTypes = typeof user === "string" && typeof pass === "string";
      // Run every comparison so timing does not leak which account or field failed.
      const editorUserOk = same(u, username);
      const editorPassOk = same(p, password);
      const viewerUserOk = viewerUsername ? same(u, viewerUsername) : false;
      const viewerPassOk = viewerPassword ? same(p, viewerPassword) : false;
      const editorOk = validTypes && editorUserOk && editorPassOk;
      const viewerOk = validTypes && Boolean(viewerPassword) && viewerUserOk && viewerPassOk;
      const role: Role | null = editorOk ? "editor" : viewerOk ? "viewer" : null;
      if (!role) {
        failures.set(ip, [...recent(ip), now()]);
        pruneFailures();
        return { error: "invalid" };
      }
      failures.delete(ip);
      const expires = String(now() + SESSION_MS);
      const payload = `${role}.${expires}`;
      return {
        role,
        cookie: `${COOKIE_NAME}=${payload}.${sign(payload)}; ${cookieFlags(req)}; Max-Age=${SESSION_MS / 1000}`,
      };
    },
    logoutCookie: (req) => `${COOKIE_NAME}=; ${cookieFlags(req)}; Max-Age=0`,
  };
}

// Behind a reverse proxy (Coolify/Traefik) the proxy appends the real client
// address as the last X-Forwarded-For entry; earlier entries can be forged.
function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  const last = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded)?.split(",").pop()?.trim();
  return last || req.socket.remoteAddress || "unknown";
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function authFromEnv(env: NodeJS.ProcessEnv): AuthConfig | undefined {
  const password = env.AUTH_PASSWORD;
  if (!password) {
    if (env.NODE_ENV === "production") throw new Error("AUTH_PASSWORD must be set in production");
    console.warn("AUTH_PASSWORD is not set: the tree is open to anyone who reaches this server.");
    return undefined;
  }
  const username = env.AUTH_USERNAME || "admin";
  const viewerPassword = env.AUTH_VIEWER_PASSWORD || undefined;
  const viewerUsername = viewerPassword ? (env.AUTH_VIEWER_USERNAME || username) : undefined;
  return {
    username,
    password,
    ...(viewerPassword ? { viewerUsername, viewerPassword } : {}),
  };
}
