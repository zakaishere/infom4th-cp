import { ApiError, post } from "../api";

/**
 * Advanced client-side monitoring & anti-cheat telemetry queue.
 * Reports wait in localStorage and retry in order, so transient drops never lose
 * leave/return timestamps or distort duration away.
 */
export type FullscreenKind =
  | "LEFT_FULLSCREEN"
  | "LOST_FOCUS"
  | "TAB_HIDDEN"
  | "FULLSCREEN_REFUSED"
  | "LARGE_PASTE"
  | "SESSION_CONFLICT";

export type FullscreenReason =
  | "EXITED"
  | "PAGE_RELOAD"
  | "EXIT_BUTTON"
  | "OTHER_WINDOW"
  | "BROWSER_REFUSED"
  | "TAB_SWITCH"
  | "EXTERNAL_PASTE"
  | "MULTI_DEVICE";

type Report = {
  id: string;
  action: "left" | "returned";
  kind: FullscreenKind;
  reason: FullscreenReason;
  at: number;
  problemSlot?: number;
  metadata?: Record<string, unknown>;
};

const RETRY_MS = 5000;
const key = (run: string) => "cp.fullscreen.queue." + run;
const sending = new Set<string>();

function read(run: string): Report[] {
  try { return JSON.parse(localStorage.getItem(key(run)) ?? "[]") as Report[]; } catch { return []; }
}
function write(run: string, reports: Report[]) {
  try { localStorage.setItem(key(run), JSON.stringify(reports)); } catch { /* the next report still goes out */ }
}

/** Sends waiting reports in order: a return must arrive after the exit it belongs to. */
export async function sendFullscreenReports(run: string) {
  if (sending.has(run)) return;
  sending.add(run);
  try {
    for (let reports = read(run); reports.length; reports = read(run)) {
      const { at, ...report } = reports[0];
      try {
        await post("/api/runs/" + run + "/fullscreen-events", { ...report, agoMs: Math.max(0, Math.round(Date.now() - at)) });
      } catch (e) {
        // The server refused it, so retrying can't help. Anything else is the network: try again soon.
        if (!(e instanceof ApiError) || e.status === 0 || e.status === 429 || e.status >= 500) {
          setTimeout(() => void sendFullscreenReports(run), RETRY_MS);
          return;
        }
      }
      write(run, read(run).slice(1));
    }
  } finally {
    sending.delete(run);
  }
}

export function reportFullscreen(
  run: string,
  id: string,
  action: Report["action"],
  kind: FullscreenKind,
  reason: FullscreenReason = "EXITED",
  extra?: { problemSlot?: number; metadata?: Record<string, unknown> },
) {
  write(run, [...read(run), { id, action, kind, reason, at: Date.now(), ...(extra ?? {}) }]);
  void sendFullscreenReports(run);
}

/** Remembers a contestant was in full screen, so a page reload can't quietly reset it. */
const enteredKey = (run: string) => "cp.fullscreen.entered." + run;
export function markFullscreenEntered(run: string) {
  try { localStorage.setItem(enteredKey(run), "1"); } catch { /* ignore */ }
}
export function wasFullscreenEntered(run: string) {
  try { return localStorage.getItem(enteredKey(run)) === "1"; } catch { return false; }
}

/** Stable per-tab session ID used to detect concurrent multi-tab / multi-device access. */
const SESSION_KEY = "cp.presence.session";
export function clientSessionId(): string {
  try {
    let id = sessionStorage.getItem(SESSION_KEY);
    if (!id) {
      id = (crypto.randomUUID?.() ?? (Date.now().toString(36) + "-" + Math.random().toString(36).slice(2))).slice(0, 64);
      sessionStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return "tab-" + Math.random().toString(36).slice(2);
  }
}

export async function sendPresenceHeartbeat(run: string) {
  try {
    await post("/api/runs/" + run + "/presence", { sessionId: clientSessionId() });
  } catch {
    /* transient network errors are ignored; next heartbeat retries */
  }
}

/** Tracks text copied from inside the Arena editor so pasting your own code never false-positives. */
const recentInternalCopies: string[] = [];
export function markInternalCopy(text: string) {
  const normalized = text.trim();
  if (!normalized) return;
  recentInternalCopies.unshift(normalized);
  if (recentInternalCopies.length > 8) recentInternalCopies.pop();
}
export function wasCopiedInternally(text: string): boolean {
  const normalized = text.trim();
  if (!normalized) return true;
  return recentInternalCopies.includes(normalized);
}
