// Entry point: wires up the page and loads the tree from the server.

import "./style.css";
import { initCanvasPan, initCanvasZoom, resetZoom, zoomIn, zoomOut } from "./canvas-nav.ts";
import { confirmDeleteAll, deleteAllData, doGedcomImport, exportGedcom, exportJson, importJson, openGedcomImport } from "./data.ts";
import { genLayout, gridLayout } from "./layout.ts";
import {
  fitPhoto,
  handlePhotoUpload,
  initPersonForm,
  openAddPerson,
  openAddRel,
  removeParents,
  removePhoto,
  removeRelationship,
  resetPhotoFrame,
  saveRelationship,
  savePerson,
  selectRelType,
  stepPhotoZoom,
  toggleDeceased,
  triggerPhotoUpload,
  viewPerson,
} from "./people.ts";
import { checkAuth, hideLogin, initAuthForm, logout, showLogin } from "./auth.ts";
import { expandAll, toggleBranch } from "./collapse.ts";
import { loadMoreHistory, openHistory, refreshHistoryUI, restoreRevision } from "./history.ts";
import { applyStatic, lang, setLang, t } from "./i18n.ts";
import {
  clearKinshipHighlight,
  initKinship,
  openKinship,
  pickKinshipPerson,
  refreshKinshipUI,
  showKinshipOnTree,
  swapKinship,
} from "./kinship.ts";
import { initRelatives, openAddRelative, pickRelation, saveRelatives } from "./relatives.ts";
import { goToPerson, initSearch, openSearch } from "./search.ts";
import { closeModal, el, showToast, ui } from "./state.ts";
import { hasUnsavedChanges, loadState, setUnauthorizedHandler, watchForChanges } from "./sync.ts";
import { render, switchView } from "./tree-view.ts";
import { renderGenView, renderListView } from "./views.ts";
import type { RelType, View } from "./types.ts";

// Buttons and links say what they do with data-action (and data-* arguments);
// one listener dispatches every click.
const actions: Record<string, (target: HTMLElement, event: MouseEvent) => void> = {
  openAddPerson,
  savePerson,
  triggerPhotoUpload: (_, e) => triggerPhotoUpload(e),
  fitPhoto,
  resetPhotoFrame,
  zoomPhotoOut: () => stepPhotoZoom(-0.15),
  zoomPhotoIn: () => stepPhotoZoom(0.15),
  removePhoto: (_, e) => {
    e.stopPropagation();
    removePhoto();
  },
  toggleDeceased: (t, e) => {
    e.stopPropagation();
    toggleDeceased(t.dataset.id!);
  },
  viewPerson: (t) => viewPerson(t.dataset.id!),
  openAddRel: (t) => openAddRel(t.dataset.id!),
  openAddRelative: (t) => openAddRelative(t.dataset.id!),
  pickRelation: (t) => pickRelation(t),
  saveRelatives,
  selectRelType: (t) => selectRelType(t),
  saveRelationship,
  removeRelationship: (t) =>
    removeRelationship({ a: t.dataset.a!, b: t.dataset.b!, type: t.dataset.type as RelType }, t.dataset.id!),
  removeParents: (t) => removeParents(t.dataset.id!),
  closeModal: (t) => closeModal(t.dataset.modal!),
  switchView: (t) => switchView(t.dataset.view as View),
  genLayout,
  gridLayout,
  zoomIn,
  zoomOut,
  resetZoom,
  openGedcomImport,
  doGedcomImport: () => void doGedcomImport(),
  exportGedcom,
  openHistory: () => void openHistory(),
  loadMoreHistory: () => void loadMoreHistory(),
  restoreRevision: (t) => void restoreRevision(t.dataset.id!),
  exportJson,
  exportFirst: () => {
    exportJson();
    closeModal("modal-delete");
  },
  importJson,
  confirmDeleteAll,
  deleteAllData,
  logout: () => void logout(),
  toggleDark,
  toggleLang,
  toggleMenu: () => setMenu(!el("header-menu").classList.contains("open")),
  openSearch,
  openKinship: (t) => openKinship(t.dataset.id),
  pickKinship: (t) => pickKinshipPerson(t.dataset.slot as "from" | "to", t.dataset.id!),
  swapKinship,
  showKinshipOnTree,
  clearKinshipHighlight,
  goToPerson: (t) => goToPerson(t.dataset.id!),
  toggleBranch: (t) => keepInPlace(t.dataset.id!, () => toggleBranch(t.dataset.id!)),
  expandAll: () => {
    expandAll();
    render();
  },
};

// Opening or closing a branch lays the tree out again; the card that was
// clicked stays where it was on the screen, so the view does not jump.
function keepInPlace(id: string, change: () => void): void {
  const before = document.getElementById("card-" + id)?.getBoundingClientRect();
  change();
  render();
  const after = document.getElementById("card-" + id)?.getBoundingClientRect();
  if (!before || !after) return;
  const wrap = el("view-canvas");
  wrap.scrollLeft += after.left - before.left;
  wrap.scrollTop += after.top - before.top;
}

document.addEventListener("click", (e) => {
  const target = (e.target as Element).closest<HTMLElement>("[data-action]");
  // On small screens the header buttons live in a menu; any click closes it.
  if (target?.dataset.action !== "toggleMenu") setMenu(false);
  if (!target) return;
  const action = actions[target.dataset.action!];
  if (!action) return;
  if (target.tagName === "A") e.preventDefault();
  action(target, e);
});
el("photo-file-input").addEventListener("change", handlePhotoUpload);

// Warn before leaving while a save is still on its way to the server.
window.addEventListener("beforeunload", (e) => {
  if (hasUnsavedChanges()) e.preventDefault();
});

// ── Menu (small screens) and language ──

function setMenu(open: boolean): void {
  el("header-menu").classList.toggle("open", open);
  el("menu-toggle").setAttribute("aria-expanded", String(open));
}

function toggleLang(): void {
  setLang(lang() === "tr" ? "en" : "tr");
  render();
  refreshKinshipUI();
  refreshHistoryUI();
  if (ui.view === "gen") renderGenView();
  if (ui.view === "list") renderListView();
}

// ── Dark mode ──

function syncDarkButtons(isDark: boolean): void {
  document.querySelectorAll<HTMLElement>(".dark-toggle").forEach((btn) => (btn.textContent = isDark ? "○" : "◐"));
}

function toggleDark(): void {
  const isDark = document.body.classList.toggle("dark");
  localStorage.setItem("rootfree_dark", isDark ? "1" : "0");
  syncDarkButtons(isDark);
}

function initDark(): void {
  const saved = localStorage.getItem("rootfree_dark");
  // Follow the system setting until the user picks one.
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  if (saved === "1" || (saved === null && prefersDark)) {
    document.body.classList.add("dark");
    syncDarkButtons(true);
  }
}

function bootTree(): void {
  void loadState();
  // Others' changes come in while the page is free: no dialog open, no card
  // being dragged, no zoom gesture under way.
  watchForChanges(
    () =>
      ![...document.querySelectorAll<HTMLElement>(".modal-overlay")].some((m) => m.style.display === "flex") &&
      !document.querySelector(".person-card.dragging") &&
      !el("tree-canvas").style.willChange,
    () => {
      render();
      if (ui.view === "gen") renderGenView();
      if (ui.view === "list") renderListView();
      showToast(t("remoteUpdated"));
    },
  );
}

applyStatic();
initDark();
initPersonForm();
initRelatives();
initSearch();
initKinship();
initCanvasPan();
initCanvasZoom();
setUnauthorizedHandler(() => {
  render();
  showLogin(t("sessionExpired"));
});
initAuthForm(bootTree);
void checkAuth()
  .then((status) => {
    if (status.authenticated) {
      hideLogin();
      bootTree();
    } else {
      showLogin();
    }
  })
  .catch((e) => {
    console.error(e);
    showLogin(t("loginError"));
  });
