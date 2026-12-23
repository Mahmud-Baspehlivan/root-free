// SQLite storage for the family tree.
//
// People and relationships are stored as rows, not as one document, so two
// people editing different parts of the tree at the same time never overwrite
// each other. Relationships keep their insertion order (the id column): the
// app numbers someone's marriages by the order their partners were added.

import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";

/** Text fields of a person, as the browser app uses them. */
export const TEXT_FIELDS = ["first", "last", "birth", "death", "gender", "place", "occupation", "notes", "photo"] as const;
/** Position on the tree canvas. */
export const NUMBER_FIELDS = ["x", "y"] as const;
export const RELATIONSHIP_TYPES = ["parent", "child", "partner", "sibling"] as const;

type TextField = (typeof TEXT_FIELDS)[number];
type NumberField = (typeof NUMBER_FIELDS)[number];
export type RelationshipType = (typeof RELATIONSHIP_TYPES)[number];

export type Person = { id: string } & Record<Exclude<TextField, "photo">, string> & {
    photo: string | null;
  } & Record<NumberField, number>;
export type PersonChange = { id: string } & Partial<Omit<Person, "id">>;
export interface Relationship {
  a: string;
  b: string;
  type: RelationshipType;
}
export interface Tree {
  people: Record<string, Person>;
  relationships: Relationship[];
}
export interface Changes {
  /** New people with every field, existing ones with only the changed fields. */
  upsertPeople: PersonChange[];
  /** Their relationships are removed too. */
  deletePeople: string[];
  addRelationships: Relationship[];
  deleteRelationships: Relationship[];
}

/** Ids end up in HTML attributes, so only plain characters are allowed. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

export class ValidationError extends Error {}
export class NotFoundError extends Error {}

export type RevisionKind = "initial" | "change" | "clear" | "restore";

export interface UpdatedPersonSummary {
  name: string;
  fields: string[];
}

export interface RevisionDetails {
  addedPeople?: string[];
  addedCount?: number;
  updatedPeople?: UpdatedPersonSummary[];
  updatedCount?: number;
  deletedPeople?: string[];
  deletedCount?: number;
  movedCount?: number;
  addedRels?: number;
  deletedRels?: number;
  restoredFrom?: number;
}

export interface RevisionEntry {
  id: number;
  createdAt: string;
  kind: RevisionKind;
  details: RevisionDetails;
  peopleCount: number;
  relationshipCount: number;
}

export interface HistoryPage {
  revisions: RevisionEntry[];
  hasMore: boolean;
  total: number;
  currentId: number | null;
}

export interface TreeDatabase {
  getTree(): Tree;
  /** Apply one batch of changes atomically: all of it or none of it. */
  applyChanges(body: unknown): void;
  listRevisions(options?: { limit?: number; before?: number }): HistoryPage;
  restoreRevision(id: number): { revision: RevisionEntry; tree: Tree };
  close(): void;
}

const MAX_DETAIL_NAMES = 8;
const ALL_COLUMNS = ["id", ...TEXT_FIELDS, ...NUMBER_FIELDS] as const;

function displayName(first: string | undefined, last: string | undefined, fallbackId: string): string {
  const name = `${first ?? ""} ${last ?? ""}`.trim();
  return name || fallbackId;
}

function hashPhoto(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

interface SnapshotData {
  people: Array<Omit<Person, "photo"> & { photoHash: string | null }>;
  relationships: Relationship[];
}

export function openDatabase(path: string): TreeDatabase {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS people (
      id         TEXT PRIMARY KEY,
      first      TEXT NOT NULL DEFAULT '',
      last       TEXT NOT NULL DEFAULT '',
      birth      TEXT NOT NULL DEFAULT '',
      death      TEXT NOT NULL DEFAULT '',
      gender     TEXT NOT NULL DEFAULT 'unknown',
      place      TEXT NOT NULL DEFAULT '',
      occupation TEXT NOT NULL DEFAULT '',
      notes      TEXT NOT NULL DEFAULT '',
      photo      TEXT,
      x          REAL NOT NULL DEFAULT 0,
      y          REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS relationships (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      a          TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      b          TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      type       TEXT NOT NULL CHECK (type IN ('parent', 'child', 'partner', 'sibling')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (a, b, type)
    );
    CREATE TABLE IF NOT EXISTS photo_blobs (
      hash       TEXT PRIMARY KEY,
      data       TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS revisions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      kind       TEXT NOT NULL,
      details    TEXT NOT NULL,
      people_cnt INTEGER NOT NULL,
      rel_cnt    INTEGER NOT NULL,
      snapshot   BLOB NOT NULL
    );
  `);

  const selectPeople = db.prepare(
    `SELECT ${ALL_COLUMNS.join(", ")} FROM people ORDER BY rowid`,
  );
  const selectPersonById = db.prepare(
    `SELECT ${ALL_COLUMNS.join(", ")} FROM people WHERE id = ?`,
  );
  const selectRelationships = db.prepare("SELECT a, b, type FROM relationships ORDER BY id");
  const insertFullPerson = db.prepare(
    `INSERT INTO people (${ALL_COLUMNS.join(", ")}) VALUES (${ALL_COLUMNS.map(() => "?").join(", ")})`,
  );
  const deletePerson = db.prepare("DELETE FROM people WHERE id = ?");
  // A relationship whose people do not exist (one was deleted by someone else
  // in the meantime) is skipped rather than failing the whole save.
  const addRelationship = db.prepare(`
    INSERT OR IGNORE INTO relationships (a, b, type)
    SELECT ?1, ?2, ?3
    WHERE EXISTS (SELECT 1 FROM people WHERE id = ?1)
      AND EXISTS (SELECT 1 FROM people WHERE id = ?2)`);
  const deleteRelationship = db.prepare("DELETE FROM relationships WHERE a = ? AND b = ? AND type = ?");

  const insertPhotoBlob = db.prepare("INSERT OR IGNORE INTO photo_blobs (hash, data) VALUES (?, ?)");
  const selectPhotoBlob = db.prepare("SELECT data FROM photo_blobs WHERE hash = ?");
  const countRevisions = db.prepare("SELECT COUNT(*) AS cnt FROM revisions");
  const countPeople = db.prepare("SELECT COUNT(*) AS cnt FROM people");
  const latestRevisionId = db.prepare("SELECT MAX(id) AS id FROM revisions");
  const insertRevision = db.prepare(
    "INSERT INTO revisions (kind, details, people_cnt, rel_cnt, snapshot) VALUES (?, ?, ?, ?, ?)",
  );
  const selectRevisionMetaById = db.prepare(
    "SELECT id, created_at, kind, details, people_cnt, rel_cnt FROM revisions WHERE id = ?",
  );
  const selectRevisionFullById = db.prepare(
    "SELECT id, created_at, kind, details, people_cnt, rel_cnt, snapshot FROM revisions WHERE id = ?",
  );
  const selectRevisionsTop = db.prepare(
    "SELECT id, created_at, kind, details, people_cnt, rel_cnt FROM revisions ORDER BY id DESC LIMIT ?",
  );
  const selectRevisionsBefore = db.prepare(
    "SELECT id, created_at, kind, details, people_cnt, rel_cnt FROM revisions WHERE id < ? ORDER BY id DESC LIMIT ?",
  );

  function toRevisionEntry(row: Record<string, unknown>): RevisionEntry {
    let details: RevisionDetails = {};
    try {
      details = JSON.parse(String(row.details || "{}")) as RevisionDetails;
    } catch {
      details = {};
    }
    return {
      id: Number(row.id),
      createdAt: String(row.created_at),
      kind: String(row.kind) as RevisionKind,
      details,
      peopleCount: Number(row.people_cnt),
      relationshipCount: Number(row.rel_cnt),
    };
  }

  function getTree(): Tree {
    const people: Record<string, Person> = {};
    for (const row of selectPeople.all()) {
      const person = { ...row } as unknown as Person;
      people[person.id] = person;
    }
    const relationships = selectRelationships.all().map((r) => ({ ...r }) as unknown as Relationship);
    return { people, relationships };
  }

  function packSnapshot(tree: Tree): Uint8Array {
    const people = Object.values(tree.people).map((p) => {
      let photoHash: string | null = null;
      if (p.photo) {
        photoHash = hashPhoto(p.photo);
        insertPhotoBlob.run(photoHash, p.photo);
      }
      const { photo: _photo, ...rest } = p;
      return { ...rest, photoHash };
    });
    const payload: SnapshotData = { people, relationships: tree.relationships };
    return gzipSync(Buffer.from(JSON.stringify(payload), "utf8"));
  }

  function unpackSnapshot(blob: Uint8Array): Tree {
    const raw = JSON.parse(gunzipSync(blob).toString("utf8")) as SnapshotData;
    const people: Record<string, Person> = {};
    for (const item of raw.people) {
      const { photoHash, ...rest } = item;
      let photo: string | null = null;
      if (photoHash) {
        const found = selectPhotoBlob.get(photoHash) as { data?: string } | undefined;
        photo = found?.data ?? null;
      }
      people[rest.id] = { ...rest, photo } as Person;
    }
    return { people, relationships: raw.relationships };
  }

  function recordRevision(kind: RevisionKind, details: RevisionDetails, tree: Tree, existingBlob?: Uint8Array): RevisionEntry {
    const blob = existingBlob ?? packSnapshot(tree);
    const peopleCnt = Object.keys(tree.people).length;
    const relCnt = tree.relationships.length;
    const info = insertRevision.run(kind, JSON.stringify(details), peopleCnt, relCnt, blob);
    const row = selectRevisionMetaById.get(Number(info.lastInsertRowid)) as Record<string, unknown>;
    return toRevisionEntry(row);
  }

  // Capture an initial baseline for pre-existing trees so even the very first edit can be undone.
  if (Number((countRevisions.get() as { cnt: number }).cnt) === 0 && Number((countPeople.get() as { cnt: number }).cnt) > 0) {
    db.exec("BEGIN");
    try {
      recordRevision("initial", {}, getTree());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  function applyChanges(body: unknown): void {
    const batch = validateChanges(body);
    db.exec("BEGIN");
    try {
      const addedPeople: string[] = [];
      let addedCount = 0;
      const updatedPeople: UpdatedPersonSummary[] = [];
      let updatedCount = 0;
      const deletedPeople: string[] = [];
      let deletedCount = 0;
      let movedCount = 0;
      let addedRels = 0;
      let deletedRels = 0;

      for (const person of batch.upsertPeople) {
        const existing = selectPersonById.get(person.id) as unknown as Person | undefined;
        if (!existing) {
          addedCount++;
          if (addedPeople.length < MAX_DETAIL_NAMES) {
            addedPeople.push(displayName(person.first, person.last, person.id));
          }
          upsertPerson(person, false);
        } else {
          const changedFields = diffPersonFields(existing, person);
          if (changedFields.length) {
            const nonPos = changedFields.filter((f) => f !== "x" && f !== "y");
            if (nonPos.length === 0) {
              movedCount++;
            } else {
              updatedCount++;
              if (updatedPeople.length < MAX_DETAIL_NAMES) {
                const nextFirst = "first" in person ? person.first : existing.first;
                const nextLast = "last" in person ? person.last : existing.last;
                updatedPeople.push({ name: displayName(nextFirst, nextLast, person.id), fields: nonPos });
              }
            }
            upsertPerson(person, true);
          }
        }
      }
      for (const r of batch.deleteRelationships) {
        if (Number(deleteRelationship.run(r.a, r.b, r.type).changes) > 0) deletedRels++;
      }
      for (const r of batch.addRelationships) {
        if (Number(addRelationship.run(r.a, r.b, r.type).changes) > 0) addedRels++;
      }
      for (const id of batch.deletePeople) {
        const existing = selectPersonById.get(id) as unknown as Person | undefined;
        if (existing) {
          deletedCount++;
          if (deletedPeople.length < MAX_DETAIL_NAMES) {
            deletedPeople.push(displayName(existing.first, existing.last, id));
          }
          deletePerson.run(id);
        }
      }

      const hasChange =
        addedCount > 0 ||
        updatedCount > 0 ||
        deletedCount > 0 ||
        movedCount > 0 ||
        addedRels > 0 ||
        deletedRels > 0;

      if (hasChange) {
        const after = getTree();
        const details: RevisionDetails = {};
        if (addedCount > 0) {
          details.addedPeople = addedPeople;
          details.addedCount = addedCount;
        }
        if (updatedCount > 0) {
          details.updatedPeople = updatedPeople;
          details.updatedCount = updatedCount;
        }
        if (deletedCount > 0) {
          details.deletedPeople = deletedPeople;
          details.deletedCount = deletedCount;
        }
        if (movedCount > 0) details.movedCount = movedCount;
        if (addedRels > 0) details.addedRels = addedRels;
        if (deletedRels > 0) details.deletedRels = deletedRels;
        const kind: RevisionKind =
          deletedCount >= 2 && Object.keys(after.people).length === 0 && addedCount === 0 ? "clear" : "change";
        recordRevision(kind, details, after);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  function diffPersonFields(existing: Person, change: PersonChange): string[] {
    const changed: string[] = [];
    for (const f of TEXT_FIELDS) {
      if (!(f in change)) continue;
      if (f === "photo") {
        if ((existing.photo || null) !== (change.photo || null)) changed.push("photo");
      } else {
        const prev = existing[f] ?? "";
        const next = change[f] ?? "";
        if (prev !== next) {
          if (f === "death") {
            if (!prev && next === "?") changed.push("deceased");
            else if (prev && !next) changed.push("living");
            else changed.push("death");
          } else {
            changed.push(f);
          }
        }
      }
    }
    for (const f of NUMBER_FIELDS) {
      if (!(f in change)) continue;
      if (Number(existing[f]) !== Number(change[f])) changed.push(f);
    }
    return changed;
  }

  // Column names come only from TEXT_FIELDS / NUMBER_FIELDS (see validateChanges).
  function upsertPerson({ id, ...fields }: PersonChange, exists: boolean): void {
    const names = Object.keys(fields) as Array<keyof typeof fields>;
    const values = names.map((n) => fields[n] ?? null);
    if (exists) {
      if (!names.length) return;
      const set = names.map((n) => `${n} = ?`).join(", ");
      db.prepare(`UPDATE people SET ${set}, updated_at = datetime('now') WHERE id = ?`).run(...values, id);
    } else {
      const cols = ["id", ...names];
      db.prepare(`INSERT INTO people (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(
        id,
        ...values,
      );
    }
  }

  function listRevisions(options: { limit?: number; before?: number } = {}): HistoryPage {
    const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 50)));
    const rows = (options.before
      ? selectRevisionsBefore.all(options.before, limit + 1)
      : selectRevisionsTop.all(limit + 1)) as Array<Record<string, unknown>>;
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const total = Number((countRevisions.get() as { cnt: number }).cnt);
    const latestRow = latestRevisionId.get() as { id: number | null };
    return {
      revisions: page.map(toRevisionEntry),
      hasMore,
      total,
      currentId: latestRow.id === null ? null : Number(latestRow.id),
    };
  }

  function restoreRevision(id: number): { revision: RevisionEntry; tree: Tree } {
    const target = selectRevisionFullById.get(id) as Record<string, unknown> | undefined;
    if (!target) throw new NotFoundError("Revision not found");
    const snapshotBlob = target.snapshot as Uint8Array;
    const tree = unpackSnapshot(snapshotBlob);
    db.exec("BEGIN");
    try {
      db.exec("DELETE FROM relationships");
      db.exec("DELETE FROM people");
      for (const p of Object.values(tree.people)) {
        insertFullPerson.run(
          p.id,
          p.first,
          p.last,
          p.birth,
          p.death,
          p.gender,
          p.place,
          p.occupation,
          p.notes,
          p.photo,
          p.x,
          p.y,
        );
      }
      for (const r of tree.relationships) {
        addRelationship.run(r.a, r.b, r.type);
      }
      const revision = recordRevision("restore", { restoredFrom: id }, tree, snapshotBlob);
      db.exec("COMMIT");
      return { revision, tree };
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  return { getTree, applyChanges, listRevisions, restoreRevision, close: () => db.close() };
}

/**
 * The request body of POST /api/changes:
 *   { people: { upsert: [...], delete: [...] },
 *     relationships: { add: [...], delete: [...] } }
 */
export function validateChanges(body: unknown): Changes {
  const fail = (msg: string): never => {
    throw new ValidationError(msg);
  };
  const isObject = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object" && !Array.isArray(v);
  const list = (v: unknown, name: string): unknown[] => {
    if (v === undefined) return [];
    return Array.isArray(v) ? v : fail(`${name} must be a list`);
  };
  const checkId = (id: unknown, name: string): string =>
    typeof id === "string" && ID_PATTERN.test(id) ? id : fail(`${name} must be an id (letters, digits, - or _)`);
  const checkRelationship = (r: unknown, name: string): Relationship => {
    if (!isObject(r)) return fail(`${name} must be an object`);
    if (!RELATIONSHIP_TYPES.includes(r.type as RelationshipType)) fail(`${name}.type is not a relationship type`);
    return { a: checkId(r.a, `${name}.a`), b: checkId(r.b, `${name}.b`), type: r.type as RelationshipType };
  };

  if (!isObject(body)) return fail("changes must be an object");
  const people = body.people ?? {};
  const relationships = body.relationships ?? {};
  if (!isObject(people) || !isObject(relationships)) return fail("people and relationships must be objects");

  const upsertPeople = list(people.upsert, "people.upsert").map((p, i): PersonChange => {
    const name = `people.upsert[${i}]`;
    if (!isObject(p)) return fail(`${name} must be an object`);
    const person: Record<string, unknown> = { id: checkId(p.id, `${name}.id`) };
    for (const f of TEXT_FIELDS) {
      if (!(f in p)) continue;
      const v = p[f] ?? (f === "photo" ? null : "");
      if (v !== null && typeof v !== "string") fail(`${name}.${f} must be text`);
      person[f] = v;
    }
    for (const f of NUMBER_FIELDS) {
      if (!(f in p)) continue;
      const v = p[f];
      if (typeof v !== "number" || !Number.isFinite(v)) fail(`${name}.${f} must be a number`);
      person[f] = v;
    }
    return person as PersonChange;
  });
  const deletePeople = list(people.delete, "people.delete").map((id, i) => checkId(id, `people.delete[${i}]`));
  const addRelationships = list(relationships.add, "relationships.add").map((r, i) =>
    checkRelationship(r, `relationships.add[${i}]`),
  );
  const deleteRelationships = list(relationships.delete, "relationships.delete").map((r, i) =>
    checkRelationship(r, `relationships.delete[${i}]`),
  );
  return { upsertPeople, deletePeople, addRelationships, deleteRelationships };
}
