// Adding, editing, viewing and deleting people, and connecting them.

import {
  closeModal,
  DECEASED_UNKNOWN,
  deathYear,
  el,
  esc,
  fullName,
  gClass,
  isDeceased,
  newId,
  openModal,
  photoSrc,
  showToast,
  state,
  ui,
} from "./state.ts";
import { t, type Key } from "./i18n.ts";
import { openKinship } from "./kinship.ts";
import { computePhotoLayout, initialPhotoPan, MAX_CROP_ZOOM, minFitZoom } from "./photo-scale.ts";
import { loadPhotoDataUrl, loadPhotoFile, PhotoError, renderCroppedPhoto, type LoadedPhoto } from "./photo.ts";
import { openAddRelative } from "./relatives.ts";
import { saveState } from "./sync.ts";
import { render } from "./tree-view.ts";
import type { Gender, Person, RelType, Relationship } from "./types.ts";
import { renderGenView, renderListView } from "./views.ts";

const input = (id: string) => el<HTMLInputElement>(id);
const FORM_FIELDS = ["f-first", "f-last", "f-birth", "f-death", "f-place", "f-occ", "f-notes"];

let cropPhoto: LoadedPhoto | null = null;
let cropZoom = 1;
let cropPanX = 0;
let cropPanY = 0;
let cropDirty = false;

export function initPersonForm(): void {
  const deathInput = input("f-death");
  const deceasedBox = input("f-deceased");
  deathInput.addEventListener("input", () => {
    if (deathInput.value.trim()) deceasedBox.checked = true;
  });
  deceasedBox.addEventListener("change", () => {
    if (!deceasedBox.checked) deathInput.value = "";
  });

  const zoomInput = input("photo-zoom");
  zoomInput.addEventListener("input", () => {
    if (!cropPhoto) return;
    cropZoom = Number(zoomInput.value);
    cropDirty = true;
    updateCropPreview();
  });

  const stage = el("photo-crop-stage");
  let dragId: number | null = null;
  let startX = 0;
  let startY = 0;
  let startPanX = 0;
  let startPanY = 0;
  stage.addEventListener("pointerdown", (e) => {
    if (!cropPhoto) return;
    dragId = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    startPanX = cropPanX;
    startPanY = cropPanY;
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("dragging");
  });
  stage.addEventListener("pointermove", (e) => {
    if (dragId !== e.pointerId || !cropPhoto) return;
    cropPanX = startPanX + (e.clientX - startX);
    cropPanY = startPanY + (e.clientY - startY);
    cropDirty = true;
    updateCropPreview();
  });
  const endDrag = (e: PointerEvent) => {
    if (dragId !== e.pointerId) return;
    dragId = null;
    stage.classList.remove("dragging");
  };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);
}

// ── Person dialog ──

export function openAddPerson(): void {
  if (ui.readOnly) return;
  ui.editingId = null;
  ui.currentPhoto = null;
  el("modal-add-title").textContent = t("addPerson");
  FORM_FIELDS.forEach((i) => (input(i).value = ""));
  input("f-deceased").checked = false;
  el<HTMLSelectElement>("f-gender").value = "unknown";
  resetPhotoPreview();
  openModal("modal-add");
}

export function editPerson(id: string): void {
  if (ui.readOnly) return;
  ui.editingId = id;
  const p = state.people[id];
  el("modal-add-title").textContent = t("editPerson");
  input("f-first").value = p.first || "";
  input("f-last").value = p.last || "";
  input("f-birth").value = p.birth || "";
  input("f-death").value = deathYear(p);
  input("f-deceased").checked = isDeceased(p);
  el<HTMLSelectElement>("f-gender").value = p.gender || "unknown";
  input("f-place").value = p.place || "";
  input("f-occ").value = p.occupation || "";
  el<HTMLTextAreaElement>("f-notes").value = p.notes || "";
  ui.currentPhoto = photoSrc(p);
  resetPhotoPreview();
  openModal("modal-add");
  if (ui.currentPhoto) {
    const src = ui.currentPhoto;
    void loadPhotoDataUrl(src)
      .then((loaded) => {
        if (ui.editingId !== id) return;
        mountCropPhoto(loaded, false);
      })
      .catch((err) => console.error(err));
  }
}

export function savePerson(): void {
  if (ui.readOnly) return;
  const first = input("f-first").value.trim();
  const last = input("f-last").value.trim();
  if (!first && !last) {
    alert(t("enterAName"));
    return;
  }
  if (cropPhoto && cropDirty) {
    const { w, h } = stageSize();
    ui.currentPhoto = renderCroppedPhoto(cropPhoto, w, h, cropZoom, cropPanX, cropPanY);
  }
  const rawDeath = input("f-death").value.trim();
  const death = rawDeath || (input("f-deceased").checked ? DECEASED_UNKNOWN : "");
  const data = {
    first,
    last,
    birth: input("f-birth").value || "",
    death,
    gender: el<HTMLSelectElement>("f-gender").value as Gender,
    place: input("f-place").value.trim(),
    occupation: input("f-occ").value.trim(),
    notes: el<HTMLTextAreaElement>("f-notes").value.trim(),
    photo: ui.currentPhoto,
  };
  const editing = ui.editingId;
  if (editing) {
    Object.assign(state.people[editing], data);
  } else {
    const id = newId();
    const n = Object.keys(state.people).length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(n + 1)));
    state.people[id] = {
      ...data,
      id,
      x: 80 + (n % cols) * 210,
      y: 80 + Math.floor(n / cols) * 230,
    };
  }
  saveState();
  render();
  if (ui.view === "gen") renderGenView();
  if (ui.view === "list") renderListView();
  resetPhotoPreview();
  closeModal("modal-add");
  showToast(editing ? t("personUpdated") : t("personAdded"));
}

export function toggleDeceased(id: string): void {
  if (ui.readOnly) return;
  const p = state.people[id];
  if (!p) return;
  if (isDeceased(p)) {
    const dy = deathYear(p);
    if (dy && !confirm(t("confirmUnmarkDeceased", { name: fullName(p), y: dy }))) return;
    p.death = "";
    showToast(t("markedLiving"));
  } else {
    p.death = DECEASED_UNKNOWN;
    showToast(t("markedDeceased"));
  }
  saveState();
  render();
  if (ui.view === "gen") renderGenView();
  if (ui.view === "list") renderListView();
  if (el("modal-view").style.display === "flex") viewPerson(id);
}

export function deletePerson(id: string): void {
  if (ui.readOnly) return;
  delete state.people[id];
  state.relationships = state.relationships.filter((r) => r.a !== id && r.b !== id);
  saveState();
  render();
  showToast(t("personDeleted"));
}

// ── Photo & cropper ──

export function triggerPhotoUpload(e: Event): void {
  if ((e.target as Element).id === "photo-file-input") return;
  input("photo-file-input").click();
}

export function handlePhotoUpload(e: Event): void {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  void loadPhotoFile(file)
    .then((loaded) => mountCropPhoto(loaded, true))
    .catch((err) => {
      console.error(err);
      if (err instanceof PhotoError && err.code === "tooBig") showToast(t("photoTooBig"));
      else showToast(t("photoInvalid"));
      input("photo-file-input").value = "";
    });
}

export function fitPhoto(): void {
  if (!cropPhoto) return;
  const { w, h } = stageSize();
  cropZoom = minFitZoom(cropPhoto.width, cropPhoto.height, w, h);
  cropPanX = 0;
  cropPanY = 0;
  cropDirty = true;
  updateCropPreview();
}

export function resetPhotoFrame(): void {
  if (!cropPhoto) return;
  const { w, h } = stageSize();
  cropZoom = 1;
  const initial = initialPhotoPan(cropPhoto.width, cropPhoto.height, w, h);
  cropPanX = initial.panX;
  cropPanY = initial.panY;
  cropDirty = true;
  updateCropPreview();
}

export function stepPhotoZoom(delta: number): void {
  if (!cropPhoto) return;
  cropZoom += delta;
  cropDirty = true;
  updateCropPreview();
}

export function removePhoto(): void {
  ui.currentPhoto = null;
  resetPhotoPreview();
}

function stageSize(): { w: number; h: number } {
  const stage = el("photo-crop-stage");
  return { w: stage.clientWidth || 344, h: stage.clientHeight || 180 };
}

function mountCropPhoto(loaded: LoadedPhoto, isNew: boolean): void {
  cropPhoto?.revoke();
  cropPhoto = loaded;
  cropDirty = isNew;
  el("photo-zone").style.display = "none";
  el("photo-crop-wrap").style.display = "block";
  const prev = el<HTMLImageElement>("photo-preview");
  prev.src = loaded.url;
  const { w, h } = stageSize();
  cropZoom = 1;
  if (isNew) {
    const initial = initialPhotoPan(loaded.width, loaded.height, w, h);
    cropPanX = initial.panX;
    cropPanY = initial.panY;
  } else {
    cropPanX = 0;
    cropPanY = 0;
  }
  updateCropPreview();
}

function updateCropPreview(): void {
  if (!cropPhoto) return;
  const stage = el("photo-crop-stage");
  const prev = el<HTMLImageElement>("photo-preview");
  const zoomInput = input("photo-zoom");
  const { w, h } = stageSize();
  const layout = computePhotoLayout(cropPhoto.width, cropPhoto.height, w, h, cropZoom, cropPanX, cropPanY);
  cropZoom = layout.zoom;
  cropPanX = layout.panX;
  cropPanY = layout.panY;
  zoomInput.min = layout.minZoom.toFixed(3);
  zoomInput.max = String(MAX_CROP_ZOOM);
  zoomInput.value = layout.zoom.toFixed(3);
  el("photo-zoom-val").textContent = `${Math.round(layout.zoom * 100)}%`;
  prev.style.width = `${layout.drawW}px`;
  prev.style.height = `${layout.drawH}px`;
  prev.style.left = `${layout.dx}px`;
  prev.style.top = `${layout.dy}px`;
  stage.classList.toggle("has-backdrop", layout.needsBackdrop);
  stage.style.backgroundImage = layout.needsBackdrop ? `url("${cropPhoto.url}")` : "";
}

function resetPhotoPreview(): void {
  cropPhoto?.revoke();
  cropPhoto = null;
  cropDirty = false;
  cropZoom = 1;
  cropPanX = 0;
  cropPanY = 0;
  const prev = el<HTMLImageElement>("photo-preview");
  prev.src = "";
  const stage = el("photo-crop-stage");
  stage.classList.remove("has-backdrop");
  stage.style.backgroundImage = "";
  el("photo-crop-wrap").style.display = "none";
  el("photo-zone").style.display = "block";
  input("photo-file-input").value = "";
}

// ── Person details ──

const REVERSE: Record<RelType, RelType> = { parent: "child", child: "parent", partner: "partner", sibling: "sibling" };
/** The other person's role, shown in front of their name. */
const OTHER_ROLE: Record<RelType, Key> = { parent: "relChild", child: "relParents", partner: "relPartner", sibling: "relSibling" };
const GENDER_KEY: Record<string, Key> = { male: "genderMale", female: "genderFemale", other: "genderOther", unknown: "genderUnknown" };
/** How a relationship reads from `id`'s side: "child" means id is the child. */
const labelFor = (r: Relationship, id: string): RelType => (r.a === id ? r.type : REVERSE[r.type]);

export function viewPerson(id: string): void {
  const p = state.people[id];
  if (!p) return;
  const gc = gClass(p.gender);
  el("view-header").style.borderBottom =
    "2px solid " + (gc === "male" ? "var(--green)" : gc === "female" ? "#6b4fa0" : "var(--border-mid)");
  el("view-name").textContent = fullName(p);

  // All parents go on one line ("child of Thomas & Margaret") instead of one
  // line per parent.
  const raw = state.relationships.filter((r) => r.a === id || r.b === id);
  const parentRels = raw.filter((r) => labelFor(r, id) === "child");
  const otherRels = raw.filter((r) => labelFor(r, id) !== "child");
  const personLink = (pid: string, name: string) =>
    `<a class="rel-name" href="#" data-action="viewPerson" data-id="${esc(pid)}">${esc(name)}</a>`;

  const relItems: string[] = [];
  const parentLinks = parentRels
    .map((r) => (r.a === id ? r.b : r.a))
    .filter((pid) => state.people[pid])
    .map((pid) => personLink(pid, fullName(state.people[pid])));
  if (parentLinks.length) {
    relItems.push(
      `<div class="rel-item"><span class="rel-tag">${esc(t("relParents"))}</span>${parentLinks.join(" &amp; ")}<button class="rel-remove edit-only" data-action="removeParents" data-id="${esc(id)}">${esc(t("remove"))}</button></div>`,
    );
  }
  otherRels.forEach((rel) => {
    const oid = rel.a === id ? rel.b : rel.a;
    const other = state.people[oid];
    if (!other) return;
    relItems.push(
      `<div class="rel-item"><span class="rel-tag">${esc(t(OTHER_ROLE[labelFor(rel, id)]))}</span>${personLink(oid, fullName(other))}<button class="rel-remove edit-only" data-action="removeRelationship" data-a="${esc(rel.a)}" data-b="${esc(rel.b)}" data-type="${esc(rel.type)}" data-id="${esc(id)}">${esc(t("remove"))}</button></div>`,
    );
  });

  const photo = photoSrc(p);
  el("view-body").innerHTML = `
    ${photo ? `<img class="detail-photo" src="${esc(photo)}" alt="${esc(fullName(p))}">` : ""}
    <table class="detail-table">
${p.birth ? `<tr><td>${esc(t("born"))}</td><td>${esc(p.birth)}${p.place ? " · " + esc(p.place) : ""}</td></tr>` : ""}
${isDeceased(p) ? `<tr><td>${esc(t("died"))}</td><td>${esc(deathYear(p) || t("deceasedUnknown"))}</td></tr>` : ""}
<tr><td>${esc(t("gender"))}</td><td>${esc(t(GENDER_KEY[p.gender] ?? "genderUnknown"))}</td></tr>
${p.occupation ? `<tr><td>${esc(t("occupation"))}</td><td>${esc(p.occupation)}</td></tr>` : ""}
${p.notes ? `<tr><td>${esc(t("notes"))}</td><td style="line-height:1.6">${esc(p.notes)}</td></tr>` : ""}
    </table>
    ${relItems.length ? `<div class="rels-section"><div class="section-label" style="margin-top:16px">${esc(t("connections"))}</div>${relItems.join("")}</div>` : `<div style="margin-top:16px;font-size:12px;color:var(--text-light)">${esc(t("noConnections"))}</div>`}`;
  const deceasedBtn = el("view-deceased-btn");
  deceasedBtn.textContent = isDeceased(p) ? t("markLiving") : t("markDeceased");
  deceasedBtn.onclick = () => toggleDeceased(id);
  el("view-kinship-btn").onclick = () => {
    closeModal("modal-view");
    openKinship(id);
  };
  el("view-edit-btn").onclick = () => {
    closeModal("modal-view");
    editPerson(id);
  };
  el("view-relative-btn").onclick = () => {
    closeModal("modal-view");
    openAddRelative(id);
  };
  el("view-delete-btn").onclick = () => {
    if (confirm(t("confirmDelete", { name: fullName(p) }))) {
      deletePerson(id);
      closeModal("modal-view");
    }
  };
  openModal("modal-view");
}

export function removeRelationship(rel: Relationship, personId: string): void {
  if (ui.readOnly) return;
  if (!confirm(t("confirmRemoveRel"))) return;
  state.relationships = state.relationships.filter(
    (r) => !(r.a === rel.a && r.b === rel.b && r.type === rel.type),
  );
  saveState();
  render();
  viewPerson(personId);
  showToast(t("connectionRemoved"));
}

/** Remove every parent connection of one person. */
export function removeParents(childId: string): void {
  if (ui.readOnly) return;
  if (!confirm(t("confirmRemoveParents"))) return;
  state.relationships = state.relationships.filter(
    (r) => !((r.a === childId || r.b === childId) && labelFor(r, childId) === "child"),
  );
  saveState();
  render();
  viewPerson(childId);
  showToast(t("parentsRemoved"));
}

// ── Connection dialog ──

const DOT_COLORS: Record<string, string> = {
  male: "#2d6a4f",
  female: "#6b4fa0",
  other: "#7a7060",
  unknown: "#7a7060",
};

export function openAddRel(id: string): void {
  if (ui.readOnly) return;
  ui.relSourceId = id;
  ui.selectedPickId = null;
  const list = el("person-pick-list");
  list.innerHTML = "";
  const others = Object.values(state.people).filter((p: Person) => p.id !== id);
  if (!others.length) {
    list.innerHTML =
      `<div style="padding:12px;font-size:13px;color:var(--text-light)">${esc(t("addMoreFirst"))}</div>`;
  } else
    others.forEach((p) => {
      const div = document.createElement("div");
      div.className = "person-pick-item";
      div.dataset.id = p.id;
      div.innerHTML = `<div class="person-pick-dot" style="background:${DOT_COLORS[p.gender] || "#888"}"></div><span class="person-pick-name">${esc(fullName(p))}</span><span class="person-pick-life">${esc(p.birth || "")}</span>`;
      div.onclick = () => {
        list.querySelectorAll(".person-pick-item").forEach((i) => i.classList.remove("selected"));
        div.classList.add("selected");
        ui.selectedPickId = p.id;
      };
      list.appendChild(div);
    });
  document.querySelectorAll(".rel-option").forEach((o) => o.classList.remove("selected"));
  document.querySelector('[data-rel="parent"]')?.classList.add("selected");
  ui.selectedRelType = "parent";
  openModal("modal-rel");
}

export function selectRelType(option: HTMLElement): void {
  document.querySelectorAll(".rel-option").forEach((o) => o.classList.remove("selected"));
  option.classList.add("selected");
  ui.selectedRelType = option.dataset.rel as RelType;
}

export function saveRelationship(): void {
  if (ui.readOnly) return;
  const a = ui.relSourceId,
    b = ui.selectedPickId;
  if (!a || !b) {
    alert(t("selectPerson"));
    return;
  }
  if (state.relationships.some((r) => (r.a === a && r.b === b) || (r.a === b && r.b === a))) {
    showToast(t("alreadyConnected"));
    return;
  }
  state.relationships.push({ a, b, type: ui.selectedRelType });
  saveState();
  render();
  closeModal("modal-rel");
  showToast(t("connected"));
}
