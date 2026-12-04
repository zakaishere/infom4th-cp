// BFF cookie-session API client. No auth tokens are stored in localStorage.
export type Me = { id: string; email: string; handle: string; display_name: string; avatar_url?: string | null; roles: string[]; is_idp?: boolean };

const listeners = new Set<() => void>();
// Local password login returns an access token. Keep it in memory (never localStorage)
// and use it as a fallback for the session check immediately after sign-in, so a
// slow/blocked session cookie cannot leave the UI stuck on the login screen.
let accessToken: string | null = null;

export function onSessionChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifySessionChange() {
  listeners.forEach((listener) => listener());
}

/** Records the in-memory access token from a local sign-in, then refreshes the session state. */
export function acceptSession(body?: unknown) {
  const token = body && typeof body === "object" && "accessToken" in body ? (body as { accessToken?: unknown }).accessToken : null;
  if (typeof token === "string" && token) accessToken = token;
  notifySessionChange();
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function readCookie(name: string): string | null {
  const prefix = name + "=";
  for (const part of document.cookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) return decodeURIComponent(trimmed.slice(prefix.length));
  }
  return null;
}

type Options = { body?: unknown; idempotencyKey?: string; anonymous?: boolean; signal?: AbortSignal; timeoutMs?: number };

export async function api<T = any>(method: string, path: string, options: Options = {}): Promise<T> {
  const send = async (token: string | null) => {
    const headers: Record<string, string> = {};
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;
    if (!["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())) {
      const xsrf = readCookie("XSRF-TOKEN");
      if (xsrf) headers["X-XSRF-TOKEN"] = xsrf;
    }
    if (token) headers["Authorization"] = "Bearer " + token;
    const timeoutController = new AbortController();
    const timeoutId = setTimeout(() => timeoutController.abort(), options.timeoutMs ?? 15000);
    const onExternalAbort = () => timeoutController.abort();
    options.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const sentMono = performance.now();
    try {
      const response = await fetch(path, {
        method,
        credentials: "include",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: timeoutController.signal,
      });
      const receivedMono = performance.now();
      const text = response.status === 204 ? "" : await response.text();
      const parsed = (text ? safeJson(text) : undefined) as T | undefined;
      if (response.ok && parsed && typeof parsed === "object" && "serverTime" in parsed) {
        observeServerTime((parsed as { serverTime?: unknown }).serverTime, sentMono, receivedMono);
      }
      return { response, data: parsed };
    } finally {
      clearTimeout(timeoutId);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }
  };

  // Anonymous endpoints (login/register/password reset) must never inherit a stale token.
  const tokenForAttempt = options.anonymous ? null : accessToken;
  let result = await send(tokenForAttempt);
  if (result.response.status === 401 && tokenForAttempt) {
    // BearerFilter gives Authorization precedence over the HttpOnly session cookie, so an
    // expired in-memory token can mask a valid cookie. Drop it and retry once with cookie only.
    accessToken = null;
    result = await send(null);
  }
  const { response, data } = result;
  if (!response.ok) {
    if (response.status === 401) {
      accessToken = null;
      if (!options.anonymous && path !== "/api/me") notifySessionChange();
    }
    const message = (data && typeof data === "object" && "error" in data && String(data.error)) || statusText(response.status);
    throw new ApiError(response.status, message);
  }
  return data as T;
}

let ssoAttemptActive = false;
let pendingSso: { resolve: (signedIn: boolean) => void; reject: (err: Error) => void } | null = null;
let ssoListenersMounted = false;

function ensureSsoListeners() {
  if (ssoListenersMounted || typeof window === "undefined") return;
  ssoListenersMounted = true;

  const handlePayload = (payload: { ok?: boolean; error?: string }) => {
    ssoAttemptActive = false;
    const pending = pendingSso;
    pendingSso = null;
    if (!payload.ok) {
      const err = new Error(payload.error || "InfoM4th sign-in failed.");
      if (pending) pending.reject(err);
      return;
    }
    notifySessionChange();
    if (pending) pending.resolve(true);
  };

  window.addEventListener("message", (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    if (event.data && typeof event.data === "object" && "ok" in event.data) {
      handlePayload(event.data as { ok?: boolean; error?: string });
    }
  });

  try {
    const channel = new BroadcastChannel("cp-auth");
    channel.onmessage = (event) => {
      if (event.data && typeof event.data === "object" && "ok" in event.data) {
        handlePayload(event.data as { ok?: boolean; error?: string });
      }
    };
  } catch {
    /* BroadcastChannel unavailable; postMessage + focus fallback below handles it */
  }

  window.addEventListener("focus", () => {
    if (!ssoAttemptActive) return;
    window.setTimeout(() => {
      if (!ssoAttemptActive) return;
      api<Me>("GET", "/api/me")
        .then(() => {
          ssoAttemptActive = false;
          notifySessionChange();
          const pending = pendingSso;
          pendingSso = null;
          if (pending) pending.resolve(true);
        })
        .catch(() => {
          // Keep ssoAttemptActive + BroadcastChannel alive in case the popup is still open in the background.
          const pending = pendingSso;
          pendingSso = null;
          if (pending) pending.resolve(false);
        });
    }, 350);
  });
}

/** Opens InfoM4th OIDC sign-in in a popup window, falling back to full-page redirect if blocked. */
export async function loginWithInfoM4th(): Promise<boolean> {
  ensureSsoListeners();
  const popupUrl = "/oauth2/authorization/infom4th?popup=1";
  const fullUrl = "/oauth2/authorization/infom4th";
  if (window.matchMedia("(max-width: 768px)").matches) {
    window.location.assign(fullUrl);
    return false;
  }
  const w = 500;
  const h = 660;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
  ssoAttemptActive = true;
  const popup = window.open(popupUrl, "infom4th-sso", `width=${w},height=${h},left=${left},top=${top},popup=yes`);

  if (!popup) {
    window.location.assign(fullUrl);
    return false;
  }

  try {
    popup.focus();
  } catch {
    /* ignore cross-origin focus restrictions */
  }

  return new Promise<boolean>((resolve, reject) => {
    if (pendingSso) pendingSso.resolve(false);
    pendingSso = { resolve, reject };
  });
}

/** Saves a protected file, using the same auth the API helper uses (in-memory token, then cookie). */
export async function download(path: string, filename: string) {
  let response = await fetch(path, {
    credentials: "include",
    headers: accessToken ? { Authorization: "Bearer " + accessToken } : {},
  });
  if (response.status === 401 && accessToken) {
    // Same fallback as api(): an expired in-memory token must not hide a valid session cookie.
    accessToken = null;
    response = await fetch(path, { credentials: "include" });
  }
  if (!response.ok) throw new ApiError(response.status, statusText(response.status));
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function statusText(status: number) {
  if (status === 401) return "Please sign in again";
  if (status === 403) return "You do not have permission for this action";
  if (status === 404) return "Not found";
  if (status === 429) return "Too many requests; try again shortly";
  if (status >= 500) return "The server is unavailable; try again shortly";
  return "Request failed (" + status + ")";
}

export async function logout() {
  try {
    await api<{ ok: boolean }>("POST", "/api/auth/logout", { body: {} });
  } catch {
    /* local state is cleared regardless */
  }
  accessToken = null;
  notifySessionChange();
}

// ---------- Server clock ----------
let clockBase = Date.now() - performance.now();
let clockSynced = false;
let syncInFlight: Promise<void> | null = null;
let zone = "UTC";

export function serverNow() {
  return clockBase + performance.now();
}

export function displayTimeZone() {
  return zone;
}

/** Piggyback clock correction on low-RTT API responses that include serverTime. */
function observeServerTime(raw: unknown, sentMono: number, receivedMono: number) {
  const rtt = receivedMono - sentMono;
  if (rtt < 0 || rtt > 500) return;
  const ms = typeof raw === "number" ? raw : typeof raw === "string" ? Date.parse(raw) : NaN;
  if (!Number.isFinite(ms)) return;
  const estimate = ms - (sentMono + receivedMono) / 2;
  // Apply immediately if never synced or if drift exceeds 500ms (e.g. after sleep/wake).
  if (!clockSynced || Math.abs(estimate - clockBase) > 500) {
    clockBase = estimate;
    clockSynced = true;
  }
}

export function syncServerClock(): Promise<void> {
  if (syncInFlight) return syncInFlight;
  syncInFlight = (async () => {
    let fastest = Infinity;
    let updated = false;
    for (let i = 0; i < 3; i++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      try {
        const sent = performance.now();
        const response = await fetch("/api/time", { cache: "no-store", signal: controller.signal });
        if (!response.ok) continue;
        const body = await response.json();
        const received = performance.now();
        const rtt = received - sent;
        if (rtt < fastest && rtt < 3000) {
          fastest = rtt;
          clockBase = body.serverTime - (sent + received) / 2;
          zone = body.timeZone;
          clockSynced = true;
          updated = true;
        }
      } catch {
        /* offline or timed out */
      } finally {
        clearTimeout(timeout);
      }
    }
    if (!updated && !clockSynced) {
      setTimeout(() => { if (!clockSynced) syncServerClock(); }, 3000);
    }
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

export const get = <T = any>(path: string, signal?: AbortSignal) => api<T>("GET", path, signal ? { signal } : {});
export const post = <T = any>(path: string, body: unknown = {}, idempotencyKey?: string) => api<T>("POST", path, { body, idempotencyKey });
export const put = <T = any>(path: string, body: unknown) => api<T>("PUT", path, { body });
export const patch = <T = any>(path: string, body: unknown) => api<T>("PATCH", path, { body });
export const del = <T = any>(path: string, body?: unknown) => api<T>("DELETE", path, body === undefined ? {} : { body });

export async function upload<T = any>(path: string, file: File): Promise<T> {
  const send = async (token: string | null) => {
    const headers: Record<string, string> = {};
    const xsrf = readCookie("XSRF-TOKEN");
    if (xsrf) headers["X-XSRF-TOKEN"] = xsrf;
    if (token) headers["Authorization"] = "Bearer " + token;
    const form = new FormData();
    form.append("file", file);
    const response = await fetch(path, { method: "POST", credentials: "include", headers, body: form });
    const text = response.status === 204 ? "" : await response.text();
    return { response, data: (text ? safeJson(text) : undefined) as T | undefined };
  };
  let result = await send(accessToken);
  if (result.response.status === 401 && accessToken) {
    accessToken = null;
    result = await send(null);
  }
  const { response, data } = result;
  if (!response.ok) {
    if (response.status === 401) accessToken = null;
    const message = (data && typeof data === "object" && "error" in data && String(data.error)) || statusText(response.status);
    throw new ApiError(response.status, message);
  }
  return data as T;
}
