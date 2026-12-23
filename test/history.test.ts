import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase, type HistoryPage, type RevisionEntry, type Tree } from "../server/db.ts";
import { startServer } from "../server/server.ts";

test("records changes, deduplicates photos, and restores any point non-destructively", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rootfree-hist-"));
  const dbPath = join(dir, "tree.db");
  const app = await startServer({ port: 0, dbPath, publicDir: dir });
  const base = `http://localhost:${app.port}`;

  const postChange = async (body: unknown) => {
    const res = await fetch(base + "/api/changes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200, await res.text());
  };
  const getHistory = async (qs = ""): Promise<HistoryPage> => {
    const res = await fetch(base + "/api/history" + qs);
    assert.equal(res.status, 200);
    return (await res.json()) as HistoryPage;
  };
  const getTree = async (): Promise<Tree> => (await fetch(base + "/api/tree")).json() as Promise<Tree>;

  try {
    const photoV1 = "data:image/webp;base64,AAAA1111";
    const photoV2 = "data:image/webp;base64,BBBB2222";

    // 1. Add two people with photo and a relationship
    await postChange({
      people: {
        upsert: [
          { id: "p1", first: "Ali", last: "Yılmaz", birth: "1950", gender: "male", photo: photoV1, x: 10, y: 20 },
          { id: "p2", first: "Ayşe", last: "Yılmaz", birth: "1955", gender: "female", x: 220, y: 20 },
        ],
      },
      relationships: { add: [{ a: "p1", b: "p2", type: "partner" }] },
    });

    // 2. Mark deceased & change photo
    await postChange({
      people: { upsert: [{ id: "p1", death: "?", photo: photoV2 }] },
    });

    // 3. Move card only (recorded as movedCount)
    await postChange({
      people: { upsert: [{ id: "p2", x: 400, y: 120 }] },
    });

    // 4. No-op save should not add a revision
    await postChange({
      people: { upsert: [{ id: "p2", x: 400, y: 120 }] },
    });

    // 5. Delete everyone (kind = clear)
    await postChange({
      people: { delete: ["p1", "p2"] },
    });

    const page = await getHistory();
    assert.equal(page.total, 4);
    assert.equal(page.revisions.length, 4);
    assert.equal(page.currentId, page.revisions[0].id);

    const [revClear, revMove, revEdit, revAdd] = page.revisions;
    assert.equal(revClear.kind, "clear");
    assert.equal(revClear.peopleCount, 0);
    assert.equal(revMove.details.movedCount, 1);
    assert.deepEqual(revEdit.details.updatedPeople?.[0], { name: "Ali Yılmaz", fields: ["deceased", "photo"] });
    assert.equal(revAdd.details.addedCount, 2);
    assert.equal(revAdd.details.addedRels, 1);

    // Restore back to revAdd (first state: photoV1, alive, both people + partner link)
    const resRestore = await fetch(`${base}/api/history/${revAdd.id}/restore`, { method: "POST" });
    assert.equal(resRestore.status, 200);
    const restored = (await resRestore.json()) as { ok: boolean; revision: RevisionEntry; tree: Tree };
    assert.equal(restored.ok, true);
    assert.equal(restored.revision.kind, "restore");
    assert.equal(restored.revision.details.restoredFrom, revAdd.id);
    assert.equal(restored.tree.people.p1.photo, photoV1);
    assert.equal(restored.tree.people.p1.death, "");
    assert.deepEqual(restored.tree.relationships, [{ a: "p1", b: "p2", type: "partner" }]);

    // Current tree matches restored state
    const liveTree = await getTree();
    assert.equal(liveTree.people.p1.photo, photoV1);
    assert.equal(liveTree.people.p2.x, 220);

    // Restore forward to revMove (p1 deceased + photoV2, p2 moved to 400,120)
    const resForward = await fetch(`${base}/api/history/${revMove.id}/restore`, { method: "POST" });
    assert.equal(resForward.status, 200);
    const forward = (await resForward.json()) as { tree: Tree };
    assert.equal(forward.tree.people.p1.photo, photoV2);
    assert.equal(forward.tree.people.p1.death, "?");
    assert.equal(forward.tree.people.p2.x, 400);

    // Pagination & error handling
    const p1 = await getHistory("?limit=2");
    assert.equal(p1.revisions.length, 2);
    assert.equal(p1.hasMore, true);
    const p2 = await getHistory(`?limit=2&before=${p1.revisions[1].id}`);
    assert.equal(p2.revisions.length, 2);
    assert.equal(p2.revisions[0].id < p1.revisions[1].id, true);

    assert.equal((await fetch(`${base}/api/history/abc/restore`, { method: "POST" })).status, 400);
    assert.equal((await fetch(`${base}/api/history/99999/restore`, { method: "POST" })).status, 404);
    assert.equal((await fetch(`${base}/api/history?limit=0`)).status, 400);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("captures initial baseline automatically when opening a pre-existing database", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rootfree-legacy-"));
  const dbPath = join(dir, "legacy.db");
  try {
    // Simulate an existing production database without revisions table
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE people (
        id TEXT PRIMARY KEY, first TEXT NOT NULL DEFAULT '', last TEXT NOT NULL DEFAULT '',
        birth TEXT NOT NULL DEFAULT '', death TEXT NOT NULL DEFAULT '', gender TEXT NOT NULL DEFAULT 'unknown',
        place TEXT NOT NULL DEFAULT '', occupation TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
        photo TEXT, x REAL NOT NULL DEFAULT 0, y REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE relationships (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        a TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        b TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (a, b, type)
      );
      INSERT INTO people (id, first, last) VALUES ('p1', 'Mahmud', 'Başpehlivan');
    `);
    raw.close();

    const db = openDatabase(dbPath);
    try {
      const initial = db.listRevisions();
      assert.equal(initial.total, 1);
      assert.equal(initial.revisions[0].kind, "initial");
      assert.equal(initial.revisions[0].peopleCount, 1);

      // Edit and then restore back to baseline #1
      db.applyChanges({ people: { upsert: [{ id: "p1", first: "Değişti" }] } });
      assert.equal(db.getTree().people.p1.first, "Değişti");

      db.restoreRevision(initial.revisions[0].id);
      assert.equal(db.getTree().people.p1.first, "Mahmud");
    } finally {
      db.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("history endpoints require editor role (401 anonymous, 403 viewer, 200 editor)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rootfree-hist-auth-"));
  const app = await startServer({
    port: 0,
    dbPath: join(dir, "tree.db"),
    publicDir: dir,
    auth: { username: "mahmud", password: "EditorPass1", viewerUsername: "Misafir", viewerPassword: "ViewerPass1" },
  });
  const base = `http://localhost:${app.port}`;

  const login = async (username: string, password: string) => {
    const res = await fetch(base + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    assert.equal(res.status, 200);
    return (res.headers.get("set-cookie") ?? "").split(";")[0];
  };

  try {
    // Anonymous -> 401
    assert.equal((await fetch(base + "/api/history")).status, 401);
    assert.equal((await fetch(base + "/api/history/1/restore", { method: "POST" })).status, 401);

    // Viewer -> 403
    const viewerCookie = await login("Misafir", "ViewerPass1");
    assert.equal((await fetch(base + "/api/history", { headers: { Cookie: viewerCookie } })).status, 403);
    assert.equal(
      (await fetch(base + "/api/history/1/restore", { method: "POST", headers: { Cookie: viewerCookie } })).status,
      403,
    );

    // Editor -> 200
    const editorCookie = await login("mahmud", "EditorPass1");
    const addRes = await fetch(base + "/api/changes", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: editorCookie },
      body: JSON.stringify({ people: { upsert: [{ id: "a", first: "Ali" }] } }),
    });
    assert.equal(addRes.status, 200);
    const histRes = await fetch(base + "/api/history", { headers: { Cookie: editorCookie } });
    assert.equal(histRes.status, 200);
    const page = (await histRes.json()) as HistoryPage;
    assert.equal(page.total, 1);
  } finally {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
