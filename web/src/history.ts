// Change history log and point-in-time restore.

import { expandAll } from "./collapse.ts";
import { lang, t, type Key } from "./i18n.ts";
import { clearKinshipHighlight } from "./kinship.ts";
import { closeModal, el, esc, openModal, showToast, ui } from "./state.ts";
import { applyServerTree, flushPendingSave, triggerUnauthorized } from "./sync.ts";
import { render } from "./tree-view.ts";
import { renderGenView, renderListView } from "./views.ts";

interface UpdatedPersonSummary {
  name: string;
  fields: string[];
}

interface RevisionDetails {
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

interface RevisionEntry {
  id: number;
  createdAt: string;
  kind: "initial" | "change" | "clear" | "restore";
  details: RevisionDetails;
  peopleCount: number;
  relationshipCount: number;
}

interface HistoryPage {
  revisions: RevisionEntry[];
  hasMore: boolean;
  total: number;
  currentId: number | null;
}

const PAGE_SIZE = 40;

let loaded: RevisionEntry[] = [];
let hasMore = false;
let totalCount = 0;
let currentId: number | null = null;
let busy = false;

export async function openHistory(): Promise<void> {
  if (ui.readOnly) return;
  loaded = [];
  hasMore = false;
  totalCount = 0;
  currentId = null;
  openModal("modal-history");
  el("history-list").innerHTML = `<div class="history-empty">${esc(t("historyLoading"))}</div>`;
  el("history-more-wrap").style.display = "none";
  el("history-count").textContent = "";
  await flushPendingSave();
  await fetchPage(false);
}

export async function loadMoreHistory(): Promise<void> {
  if (busy || !hasMore || !loaded.length) return;
  await fetchPage(true);
}

export function refreshHistoryUI(): void {
  if (el("modal-history").style.display === "flex") renderList();
}

async function fetchPage(append: boolean): Promise<void> {
  if (busy) return;
  busy = true;
  const moreBtn = el<HTMLButtonElement>("history-more-btn");
  moreBtn.disabled = true;
  try {
    const before = append && loaded.length ? loaded[loaded.length - 1].id : null;
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE) });
    if (before !== null) qs.set("before", String(before));
    const res = await fetch(`/api/history?${qs}`, { cache: "no-store" });
    if (res.status === 401) {
      closeModal("modal-history");
      triggerUnauthorized();
      return;
    }
    if (res.status === 403) {
      closeModal("modal-history");
      showToast(t("readOnlyDenied"), 4000);
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const page = (await res.json()) as HistoryPage;
    loaded = append ? [...loaded, ...page.revisions] : page.revisions;
    hasMore = page.hasMore;
    totalCount = page.total;
    currentId = page.currentId;
    renderList();
  } catch (e) {
    console.error(e);
    if (!append) {
      el("history-list").innerHTML = `<div class="history-empty">${esc(t("historyLoadFailed"))}</div>`;
    } else {
      showToast(t("historyLoadFailed"));
    }
  } finally {
    busy = false;
    moreBtn.disabled = false;
  }
}

export async function restoreRevision(idStr: string): Promise<void> {
  if (ui.readOnly || busy) return;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id < 1) return;
  const rev = loaded.find((r) => r.id === id);
  const when = rev ? formatDate(rev.createdAt) : "";
  const people = rev ? rev.peopleCount : 0;
  if (!confirm(t("historyConfirmRestore", { id, when, n: people }))) return;

  busy = true;
  const buttons = [...el("history-list").querySelectorAll<HTMLButtonElement>("[data-action='restoreRevision']")];
  buttons.forEach((b) => (b.disabled = true));
  try {
    await flushPendingSave();
    const res = await fetch(`/api/history/${id}/restore`, { method: "POST" });
    if (res.status === 401) {
      closeModal("modal-history");
      triggerUnauthorized();
      return;
    }
    if (res.status === 403) {
      closeModal("modal-history");
      showToast(t("readOnlyDenied"), 4000);
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { tree: unknown };
    applyServerTree(data.tree);
    clearKinshipHighlight();
    expandAll();
    render();
    if (ui.view === "gen") renderGenView();
    if (ui.view === "list") renderListView();
    closeModal("modal-history");
    showToast(t("historyRestored", { id }), 3500);
  } catch (e) {
    console.error(e);
    showToast(t("historyRestoreFailed"), 4000);
  } finally {
    busy = false;
    buttons.forEach((b) => (b.disabled = false));
  }
}

function renderList(): void {
  const list = el("history-list");
  el("history-count").textContent = totalCount ? t("historyTotal", { n: totalCount }) : "";
  if (!loaded.length) {
    list.innerHTML = `<div class="history-empty">${esc(t("historyEmpty"))}</div>`;
    el("history-more-wrap").style.display = "none";
    return;
  }
  list.innerHTML = loaded
    .map((rev) => {
      const isCurrent = rev.id === currentId;
      const summary = formatSummary(rev);
      const dateStr = formatDate(rev.createdAt);
      const relStr = formatRelative(rev.createdAt);
      const counts = t("historyCounts", { p: rev.peopleCount, r: rev.relationshipCount });
      const actionHtml = isCurrent
        ? `<span class="history-current">${esc(t("historyCurrent"))}</span>`
        : `<button class="btn history-restore-btn" type="button" data-action="restoreRevision" data-id="${rev.id}">${esc(t("historyRestoreBtn"))}</button>`;
      return `<div class="history-item${isCurrent ? " current" : ""}">
  <div class="history-item-main">
    <div class="history-item-head">
      <span class="history-id">#${rev.id}</span>
      <span class="history-summary">${esc(summary)}</span>
    </div>
    <div class="history-meta">${esc(dateStr)}${relStr ? ` · ${esc(relStr)}` : ""} · ${esc(counts)}</div>
  </div>
  <div class="history-item-action">${actionHtml}</div>
</div>`;
    })
    .join("");
  el("history-more-wrap").style.display = hasMore ? "flex" : "none";
}

function formatSummary(rev: RevisionEntry): string {
  const d = rev.details ?? {};
  if (rev.kind === "initial") return t("historyInitial");
  if (rev.kind === "restore") return t("historyRestoredFrom", { id: d.restoredFrom ?? "?" });
  if (rev.kind === "clear") return t("historyCleared", { n: d.deletedCount ?? 0 });

  const parts: string[] = [];

  const addedCount = d.addedCount ?? d.addedPeople?.length ?? 0;
  if (addedCount > 0) {
    const names = d.addedPeople ?? [];
    if (addedCount === 1 && names[0]) parts.push(t("historyAddedOne", { name: names[0] }));
    else parts.push(t("historyAddedMany", { n: addedCount, names: joinNames(names, addedCount) }));
  }

  const updatedCount = d.updatedCount ?? d.updatedPeople?.length ?? 0;
  if (updatedCount > 0) {
    const items = d.updatedPeople ?? [];
    if (updatedCount === 1 && items[0]) {
      const { name, fields } = items[0];
      if (fields.length === 1 && fields[0] === "deceased") parts.push(t("historyMarkedDeceased", { name }));
      else if (fields.length === 1 && fields[0] === "living") parts.push(t("historyMarkedLiving", { name }));
      else parts.push(t("historyUpdatedOne", { name, fields: fields.map(fieldLabel).join(", ") }));
    } else {
      const names = items.map((i) => i.name);
      parts.push(t("historyUpdatedMany", { n: updatedCount, names: joinNames(names, updatedCount) }));
    }
  }

  const deletedCount = d.deletedCount ?? d.deletedPeople?.length ?? 0;
  if (deletedCount > 0) {
    const names = d.deletedPeople ?? [];
    if (deletedCount === 1 && names[0]) parts.push(t("historyDeletedOne", { name: names[0] }));
    else parts.push(t("historyDeletedMany", { n: deletedCount, names: joinNames(names, deletedCount) }));
  }

  if (d.movedCount) {
    parts.push(d.movedCount === 1 ? t("historyMovedOne") : t("historyMovedMany", { n: d.movedCount }));
  }
  if (d.addedRels) {
    parts.push(d.addedRels === 1 ? t("historyRelAddedOne") : t("historyRelAddedMany", { n: d.addedRels }));
  }
  if (d.deletedRels) {
    parts.push(d.deletedRels === 1 ? t("historyRelRemovedOne") : t("historyRelRemovedMany", { n: d.deletedRels }));
  }

  return parts.length ? parts.join(" · ") : t("historyGenericChange");
}

function joinNames(names: string[], total: number): string {
  const shown = names.slice(0, 3);
  if (!shown.length) return "";
  return total > shown.length ? `${shown.join(", ")}…` : shown.join(", ");
}

const FIELD_KEYS: Record<string, Key> = {
  first: "hFieldFirst",
  last: "hFieldLast",
  birth: "hFieldBirth",
  death: "hFieldDeath",
  deceased: "hFieldDeceased",
  living: "hFieldLiving",
  gender: "hFieldGender",
  place: "hFieldPlace",
  occupation: "hFieldOccupation",
  notes: "hFieldNotes",
  photo: "hFieldPhoto",
};

function fieldLabel(field: string): string {
  const key = FIELD_KEYS[field];
  return key ? t(key) : field;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const locale = lang() === "tr" ? "tr-TR" : "en-US";
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function formatRelative(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return t("historyJustNow");
  if (mins < 60) return t("historyMinsAgo", { n: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t("historyHoursAgo", { n: hours });
  const days = Math.floor(hours / 24);
  if (days < 30) return t("historyDaysAgo", { n: days });
  return "";
}
