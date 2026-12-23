// Kinship calculator dialog and tree path highlighting.

import { reveal } from "./collapse.ts";
import { lang, t } from "./i18n.ts";
import { findKinship, stepWord, type KinshipResult } from "./kinship-calc.ts";
import { findPeople } from "./search-match.ts";
import { closeModal, el, esc, fullName, lifespan, openModal, state, ui } from "./state.ts";
import { render, switchView } from "./tree-view.ts";

type Slot = "from" | "to";

let fromId: string | null = null;
let toId: string | null = null;
let lastResult: KinshipResult | null = null;
let activeHighlight: { fromId: string; toId: string; path: Set<string> } | null = null;

const slotInput = (s: Slot) => el<HTMLInputElement>(`kinship-${s}-input`);
const slotList = (s: Slot) => el(`kinship-${s}-list`);

export function highlightedKinshipIds(): Set<string> | null {
  return activeHighlight ? activeHighlight.path : null;
}

export function initKinship(): void {
  for (const slot of ["from", "to"] as const) {
    const input = slotInput(slot);
    input.addEventListener("input", () => {
      if (slot === "from") fromId = null;
      else toId = null;
      renderPickerList(slot);
      renderKinshipResult();
    });
    input.addEventListener("focus", () => renderPickerList(slot));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Escape") hidePickerList(slot);
      else if (e.key === "Enter") {
        const first = slotList(slot).querySelector<HTMLElement>(".kinship-pick-item");
        if (first?.dataset.id) {
          e.preventDefault();
          pickKinshipPerson(slot, first.dataset.id);
        }
      }
    });
  }
  document.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (!target.closest("#kinship-from-wrap")) hidePickerList("from");
    if (!target.closest("#kinship-to-wrap")) hidePickerList("to");
  });
}

export function openKinship(preselectFromId?: string): void {
  if (preselectFromId && state.people[preselectFromId]) {
    fromId = preselectFromId;
    slotInput("from").value = fullName(state.people[preselectFromId]);
    toId = null;
    slotInput("to").value = "";
  } else {
    if (fromId && !state.people[fromId]) fromId = null;
    if (toId && !state.people[toId]) toId = null;
    slotInput("from").value = fromId ? fullName(state.people[fromId]) : "";
    slotInput("to").value = toId ? fullName(state.people[toId]) : "";
  }
  hidePickerList("from");
  hidePickerList("to");
  renderKinshipResult();
  openModal("modal-kinship");
  (fromId ? slotInput("to") : slotInput("from")).focus();
}

export function pickKinshipPerson(slot: Slot, id: string): void {
  const p = state.people[id];
  if (!p) return;
  if (slot === "from") fromId = id;
  else toId = id;
  slotInput(slot).value = fullName(p);
  hidePickerList(slot);
  renderKinshipResult();
  if (slot === "from" && !toId) slotInput("to").focus();
}

export function swapKinship(): void {
  const prevFrom = fromId;
  fromId = toId;
  toId = prevFrom;
  slotInput("from").value = fromId && state.people[fromId] ? fullName(state.people[fromId]) : "";
  slotInput("to").value = toId && state.people[toId] ? fullName(state.people[toId]) : "";
  renderKinshipResult();
}

export function showKinshipOnTree(): void {
  if (!lastResult || !fromId || !toId) return;
  activeHighlight = {
    fromId,
    toId,
    path: new Set(lastResult.path),
  };
  closeModal("modal-kinship");
  if (ui.view !== "canvas") switchView("canvas");
  reveal(lastResult.path);
  render();
  updateKinshipBanner();
  const focusId = lastResult.path[Math.floor(lastResult.path.length / 2)] ?? toId;
  const card = document.getElementById("card-" + focusId);
  card?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
}

export function clearKinshipHighlight(): void {
  if (!activeHighlight) return;
  activeHighlight = null;
  el("kinship-banner").style.display = "none";
  render();
}

export function refreshKinshipUI(): void {
  if (el("modal-kinship").style.display === "flex") renderKinshipResult();
  if (activeHighlight) updateKinshipBanner();
}

function renderPickerList(slot: Slot): void {
  const query = slotInput(slot).value.trim();
  const list = slotList(slot);
  const ids = query
    ? findPeople(state, query, 12)
    : Object.keys(state.people)
        .sort((a, b) => fullName(state.people[a]).localeCompare(fullName(state.people[b])))
        .slice(0, 12);
  if (!ids.length) {
    list.innerHTML = `<div class="kinship-pick-empty">${esc(t("searchNone"))}</div>`;
  } else {
    list.innerHTML = ids
      .map((id) => {
        const p = state.people[id];
        const meta = [lifespan(p), p.place].filter(Boolean).join(" · ");
        return `<button type="button" class="kinship-pick-item" data-action="pickKinship" data-slot="${slot}" data-id="${esc(id)}"><span class="kinship-pick-name">${esc(fullName(p))}</span>${meta ? `<span class="kinship-pick-meta">${esc(meta)}</span>` : ""}</button>`;
      })
      .join("");
  }
  list.hidden = false;
}

function hidePickerList(slot: Slot): void {
  slotList(slot).hidden = true;
}

function renderKinshipResult(): void {
  const box = el("kinship-result");
  const showBtn = el<HTMLButtonElement>("kinship-show-btn");
  lastResult = null;
  showBtn.disabled = true;

  if (!fromId || !toId || !state.people[fromId] || !state.people[toId]) {
    box.innerHTML = `<div class="kinship-placeholder">${esc(t("kinshipPickBoth"))}</div>`;
    return;
  }
  const res = findKinship(state, fromId, toId, lang());
  if (!res) {
    box.innerHTML = `<div class="kinship-none">${esc(t("kinshipNone"))}</div>`;
    return;
  }
  lastResult = res;
  showBtn.disabled = false;

  const fromName = fullName(state.people[fromId]);
  const toName = fullName(state.people[toId]);
  const summary = t("kinshipSummary", { a: fromName, b: toName, rel: res.label });
  const trail = renderTrail(res);
  box.innerHTML = `<div class="kinship-label">${esc(res.label)}</div><div class="kinship-summary">${esc(summary)}</div>${trail ? `<div class="kinship-trail">${trail}</div>` : ""}`;
}

function renderTrail(res: KinshipResult): string {
  if (!res.steps.length) return "";
  const l = lang();
  const parts: string[] = [];
  const start = state.people[res.path[0]];
  if (start) parts.push(`<span class="kinship-node">${esc(fullName(start))}</span>`);
  for (const step of res.steps) {
    const next = state.people[step.to];
    if (!next) continue;
    const word = stepWord(step.kind, next.gender, l);
    parts.push(`<span class="kinship-arrow">→ <em>${esc(word)}</em> →</span><span class="kinship-node">${esc(fullName(next))}</span>`);
  }
  return parts.join("");
}

function updateKinshipBanner(): void {
  const banner = el("kinship-banner");
  if (!activeHighlight || !state.people[activeHighlight.fromId] || !state.people[activeHighlight.toId]) {
    activeHighlight = null;
    banner.style.display = "none";
    return;
  }
  const res = findKinship(state, activeHighlight.fromId, activeHighlight.toId, lang());
  if (!res) {
    activeHighlight = null;
    banner.style.display = "none";
    return;
  }
  activeHighlight.path = new Set(res.path);
  el("kinship-banner-text").textContent = t("kinshipSummary", {
    a: fullName(state.people[activeHighlight.fromId]),
    b: fullName(state.people[activeHighlight.toId]),
    rel: res.label,
  });
  banner.style.display = "flex";
}
