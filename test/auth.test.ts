import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authFromEnv, COOKIE_NAME, MAX_FAILURES, SESSION_MS, WINDOW_MS } from "../server/auth.ts";
import { startServer, type RunningServer } from "../server/server.ts";

let dir: string;
let app: RunningServer;
let base: string;
let clock = 1_700_000_000_000;

const dbPath = () => join(dir, "tree.db");
const publicDir = () => join(dir, "public");
const start = async (
  auth: { username: string; password: string; viewerUsername?: string; viewerPassword?: string } = {
    username: "family",
    password: "secret-123",
    viewerUsername: "guest",
    viewerPassword: "view-only-456",
  },
) => {
  app = await startServer({
    port: 0,
    dbPath: dbPath(),
    publicDir: publicDir(),
    auth,
    now: () => clock,
  });
  base = `http://localhost:${app.port}`;
};

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "rootfree-auth-test-"));
  await mkdir(join(publicDir(), "assets"), { recursive: true });
  await writeFile(join(publicDir(), "index.html"), "<!doctype html><title>RootFree</title>");
  await writeFile(join(publicDir(), "assets", "app.js"), "console.log(1)");
  await start();
});

after(async () => {
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

const login = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

function cookiePair(res: Response): string {
  const raw = res.headers.get("set-cookie");
  assert.ok(raw, "expected Set-Cookie header");
  return raw.split(";")[0];
}

test("authFromEnv enforces AUTH_PASSWORD in production and supports optional viewer credentials", () => {
  assert.throws(() => authFromEnv({ NODE_ENV: "production" }), /AUTH_PASSWORD/);
  assert.equal(authFromEnv({ NODE_ENV: "development" }), undefined);
  assert.deepEqual(authFromEnv({ AUTH_PASSWORD: "pw" }), { username: "admin", password: "pw" });
  assert.deepEqual(authFromEnv({ AUTH_USERNAME: "mahmud", AUTH_PASSWORD: "pw" }), {
    username: "mahmud",
    password: "pw",
  });
  assert.deepEqual(authFromEnv({ AUTH_USERNAME: "mahmud", AUTH_PASSWORD: "pw", AUTH_VIEWER_PASSWORD: "vpw" }), {
    username: "mahmud",
    password: "pw",
    viewerUsername: "mahmud",
    viewerPassword: "vpw",
  });
  assert.deepEqual(
    authFromEnv({ AUTH_USERNAME: "mahmud", AUTH_PASSWORD: "pw", AUTH_VIEWER_USERNAME: "misafir", AUTH_VIEWER_PASSWORD: "vpw" }),
    { username: "mahmud", password: "pw", viewerUsername: "misafir", viewerPassword: "vpw" },
  );
});

test("unauthenticated requests can reach health, status, and static shell, but not tree data", async () => {
  const health = await fetch(base + "/api/health");
  assert.equal(health.status, 200);

  const status = await fetch(base + "/api/auth/status");
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { required: true, authenticated: false, role: null });

  const page = await fetch(base + "/");
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");

  const treeRes = await fetch(base + "/api/tree");
  assert.equal(treeRes.status, 401);

  const changesRes = await fetch(base + "/api/changes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ people: { upsert: [{ id: "p1", first: "ALİ" }] } }),
  });
  assert.equal(changesRes.status, 401);
});

test("valid login sets HttpOnly cookie, unlocks API, and logout clears it", async () => {
  const res = await login(
    { username: "family", password: "secret-123" },
    { "X-Forwarded-Proto": "https", "X-Forwarded-For": "10.0.0.1" },
  );
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  assert.match(setCookie, new RegExp(`^${COOKIE_NAME}=`));
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  assert.match(setCookie, /Secure/);

  const cookie = cookiePair(res);

  assert.deepEqual(await res.json(), { ok: true, role: "editor" });
  const status = await fetch(base + "/api/auth/status", { headers: { Cookie: cookie } });
  assert.deepEqual(await status.json(), { required: true, authenticated: true, role: "editor" });

  const save = await fetch(base + "/api/changes", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ people: { upsert: [{ id: "p1", first: "ALİ" }] } }),
  });
  assert.equal(save.status, 200);

  const tree = await fetch(base + "/api/tree", { headers: { Cookie: cookie } });
  assert.equal(tree.status, 200);
  assert.equal(tree.headers.get("cache-control"), "private, no-cache");
  const data = (await tree.json()) as { people: Record<string, { first: string }> };
  assert.equal(data.people.p1.first, "ALİ");

  const out = await fetch(base + "/api/auth/logout", { method: "POST", headers: { Cookie: cookie } });
  assert.equal(out.status, 200);
  assert.match(out.headers.get("set-cookie") ?? "", /Max-Age=0/);
});

test("tampered and expired cookies are rejected", async () => {
  const res = await login({ username: "family", password: "secret-123" }, { "X-Forwarded-For": "10.0.0.2" });
  const cookie = cookiePair(res);

  const tampered = cookie.slice(0, -1) + (cookie.endsWith("a") ? "b" : "a");
  assert.equal((await fetch(base + "/api/tree", { headers: { Cookie: tampered } })).status, 401);
  assert.equal((await fetch(base + "/api/tree", { headers: { Cookie: `${COOKIE_NAME}=not-a-valid-token` } })).status, 401);

  clock += SESSION_MS + 1000;
  assert.equal((await fetch(base + "/api/tree", { headers: { Cookie: cookie } })).status, 401);
});

test("rate limits repeated failures per client IP and resets after window", async () => {
  const ip = "10.0.0.3";
  for (let i = 0; i < MAX_FAILURES; i++) {
    // Spoofing earlier X-Forwarded-For values must not bypass the proxy-appended IP.
    const res = await login(
      { username: "family", password: "wrong" },
      { "X-Forwarded-For": `192.0.2.${i}, ${ip}` },
    );
    assert.equal(res.status, 401);
  }

  // Even the right password is blocked while rate-limited.
  const blocked = await login({ username: "family", password: "secret-123" }, { "X-Forwarded-For": ip });
  assert.equal(blocked.status, 429);

  // Another IP is unaffected.
  const other = await login({ username: "family", password: "secret-123" }, { "X-Forwarded-For": "10.0.0.4" });
  assert.equal(other.status, 200);

  // After the window passes, the IP can sign in again.
  clock += WINDOW_MS + 1000;
  const recovered = await login({ username: "family", password: "secret-123" }, { "X-Forwarded-For": ip });
  assert.equal(recovered.status, 200);
});

test("oversized or malformed login bodies are rejected", async () => {
  const tooBig = await login({ username: "a", password: "x".repeat(5000) }, { "X-Forwarded-For": "10.0.0.5" });
  assert.equal(tooBig.status, 413);

  const badJson = await login("not json", { "X-Forwarded-For": "10.0.0.5" });
  assert.equal(badJson.status, 400);

  const notObj = await login([], { "X-Forwarded-For": "10.0.0.5" });
  assert.equal(notObj.status, 400);
});

test("changing the password invalidates previously issued cookies", async () => {
  const res = await login({ username: "family", password: "secret-123" }, { "X-Forwarded-For": "10.0.0.6" });
  assert.equal(res.status, 200);
  const oldCookie = cookiePair(res);

  await app.close();
  await start({ username: "family", password: "new-secret-456" });

  const rejected = await fetch(base + "/api/tree", { headers: { Cookie: oldCookie } });
  assert.equal(rejected.status, 401);

  const fresh = await login({ username: "family", password: "new-secret-456" }, { "X-Forwarded-For": "10.0.0.6" });
  assert.equal(fresh.status, 200);
  const ok = await fetch(base + "/api/tree", { headers: { Cookie: cookiePair(fresh) } });
  assert.equal(ok.status, 200);
});

test("read-only viewer password can view tree but gets 403 on changes and cannot forge editor role", async () => {
  await app.close();
  await start({
    username: "family",
    password: "secret-123",
    viewerUsername: "guest",
    viewerPassword: "view-only-456",
  });

  const res = await login({ username: "guest", password: "view-only-456" }, { "X-Forwarded-For": "10.0.0.7" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, role: "viewer" });
  const cookie = cookiePair(res);

  const status = await fetch(base + "/api/auth/status", { headers: { Cookie: cookie } });
  assert.deepEqual(await status.json(), { required: true, authenticated: true, role: "viewer" });

  const tree = await fetch(base + "/api/tree", { headers: { Cookie: cookie } });
  assert.equal(tree.status, 200);

  const write = await fetch(base + "/api/changes", {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ people: { upsert: [{ id: "v1", first: "NOPE" }] } }),
  });
  assert.equal(write.status, 403);

  // Swapping the role prefix inside the cookie fails HMAC verification.
  const forged = cookie.replace("=viewer.", "=editor.");
  assert.equal((await fetch(base + "/api/tree", { headers: { Cookie: forged } })).status, 401);
});
