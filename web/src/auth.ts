// Single-account login screen and session checks.

import { t } from "./i18n.ts";
import { el, ui } from "./state.ts";
import { hasUnsavedChanges } from "./sync.ts";

export type AuthRole = "editor" | "viewer" | null;

export interface AuthStatus {
  required: boolean;
  authenticated: boolean;
  role: AuthRole;
}

let authRequired = false;

export function applyRole(role: AuthRole): void {
  ui.readOnly = role === "viewer";
  document.body.classList.toggle("read-only", ui.readOnly);
}

export async function checkAuth(): Promise<AuthStatus> {
  const res = await fetch("/api/auth/status", { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as Partial<AuthStatus>;
  authRequired = Boolean(data.required);
  const role: AuthRole = data.role === "editor" || data.role === "viewer" ? data.role : null;
  applyRole(role);
  return { required: authRequired, authenticated: Boolean(data.authenticated), role };
}

export function showLogin(message = ""): void {
  // Close any open modal so it is not left behind when signing back in.
  document.querySelectorAll<HTMLElement>(".modal-overlay").forEach((m) => (m.style.display = "none"));
  document.body.classList.remove("auth-checking");
  document.body.classList.add("auth-locked");
  setError(message);
  const pass = el<HTMLInputElement>("auth-pass");
  pass.value = "";
  const user = el<HTMLInputElement>("auth-user");
  (user.value ? pass : user).focus();
}

export function hideLogin(): void {
  document.body.classList.remove("auth-checking", "auth-locked");
  el("btn-logout").style.display = authRequired ? "" : "none";
  setError("");
}

export function initAuthForm(onAuthenticated: () => void): void {
  const form = el<HTMLFormElement>("auth-form");
  const userInput = el<HTMLInputElement>("auth-user");
  const passInput = el<HTMLInputElement>("auth-pass");
  const submitBtn = el<HTMLButtonElement>("auth-submit");

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const username = userInput.value.trim();
    const password = passInput.value;
    if (!username || !password) {
      setError(t("loginInvalid"));
      return;
    }
    submitBtn.disabled = true;
    setError("");
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { role?: AuthRole };
        applyRole(body.role === "viewer" ? "viewer" : "editor");
        passInput.value = "";
        hideLogin();
        onAuthenticated();
        return;
      }
      if (res.status === 429) setError(t("loginLimited"));
      else if (res.status === 401) setError(t("loginInvalid"));
      else setError(t("loginError"));
      passInput.value = "";
      passInput.focus();
    } catch (err) {
      console.error(err);
      setError(t("loginError"));
    } finally {
      submitBtn.disabled = false;
    }
  });
}

export async function logout(): Promise<void> {
  if (hasUnsavedChanges() && !confirm(t("logoutUnsaved"))) return;
  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch (err) {
    console.error(err);
  }
  // Reload to guarantee no family data remains in memory or DOM.
  location.reload();
}

function setError(message: string): void {
  const box = el("auth-error");
  box.textContent = message;
  box.style.display = message ? "block" : "none";
}
