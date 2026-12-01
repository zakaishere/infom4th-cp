import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, get, onSessionChange, serverNow, syncServerClock, type Me } from "./api";

// ---------- Routing (hash based, no server rewrites needed) ----------
export function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash.slice(1) || "/");
  useEffect(() => {
    const update = () => setHash(window.location.hash.slice(1) || "/");
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const [path, query = ""] = hash.split("?");
  return { path, parts: path.split("/").filter(Boolean), query: new URLSearchParams(query) };
}
export const navigate = (to: string) => {
  window.location.hash = to;
};

// ---------- Authentication ----------
type Auth = {
  me: Me | null;
  loading: boolean;
  reload: () => Promise<void>;
  is: (role: string) => boolean;
  superAdmin: boolean;
  organizer: boolean;
  setter: boolean;
};
const AuthContext = createContext<Auth>(null as unknown as Auth);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    try {
      setMe(await get<Me>("/api/me"));
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    reload();
    return onSessionChange(() => {
      void reload();
    });
  }, [reload]);
  const value = useMemo<Auth>(() => {
    const roles = new Set(me?.roles ?? []);
    const superAdmin = roles.has("SUPER_ADMIN");
    const organizer = superAdmin || roles.has("ADMIN");
    return { me, loading, reload, is: (r) => roles.has(r), superAdmin, organizer, setter: organizer || roles.has("MODERATOR") };
  }, [me, loading, reload]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// ---------- Section visibility ----------
export type SectionKey = "problem_set" | "td" | "missions" | "duels";
export type Sections = Record<SectionKey, boolean>;
export const ALL_SECTIONS_ON: Sections = { problem_set: true, td: true, missions: true, duels: true };
type SectionsState = { sections: Sections; ready: boolean; reload: () => Promise<void> };
const SectionsContext = createContext<SectionsState>({ sections: ALL_SECTIONS_ON, ready: true, reload: async () => undefined });
export const useSections = () => useContext(SectionsContext);

/** Which parts of the arena participants may see; polling keeps open tabs in step with the control room. */
export function SectionsProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const data = useData<Sections>(me ? "/api/sections" : null, 30000);
  const sections = useMemo<Sections>(() => {
    const next = { ...ALL_SECTIONS_ON };
    for (const key of Object.keys(next) as SectionKey[]) if (typeof data.data?.[key] === "boolean") next[key] = data.data[key];
    return next;
  }, [data.data]);
  const ready = !me || data.data !== undefined || data.error !== null;
  const value = useMemo<SectionsState>(() => ({ sections, ready, reload: data.reload }), [sections, ready, data.reload]);
  return <SectionsContext.Provider value={value}>{children}</SectionsContext.Provider>;
}

// ---------- Toasts ----------
type Toast = { id: number; kind: "info" | "error" | "success"; text: string };
const ToastContext = createContext<(kind: Toast["kind"], text: string) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const counter = useRef(0);
  const push = useCallback((kind: Toast["kind"], text: string) => {
    const id = ++counter.current;
    setToasts((all) => [...all.slice(-3), { id, kind, text }]);
    setTimeout(() => setToasts((all) => all.filter((t) => t.id !== id)), kind === "error" ? 7000 : 4000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={"toast " + t.kind}>
            {t.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// ---------- Data loading ----------
export function useData<T>(path: string | null, intervalMs = 0) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const reqId = useRef(0);
  const inFlightRef = useRef(false);
  const controllerRef = useRef<AbortController | null>(null);
  const fetchNow = useCallback(async (fromPoll: boolean) => {
    if (!path) return;
    if (fromPoll && inFlightRef.current) return;
    if (!fromPoll) controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    inFlightRef.current = true;
    const id = ++reqId.current;
    try {
      const next = await get<T>(path, controller.signal);
      if (id !== reqId.current) return;
      setData(next);
      setError(null);
    } catch (e) {
      if (id !== reqId.current || (e instanceof DOMException && e.name === "AbortError")) return;
      setError(e instanceof ApiError ? e : new ApiError(0, "Network error; retrying"));
    } finally {
      if (id === reqId.current) {
        inFlightRef.current = false;
        setLoading(false);
      }
    }
  }, [path]);
  const reload = useCallback(() => fetchNow(false), [fetchNow]);
  useEffect(() => {
    setLoading(path !== null);
    setData(undefined);
    setError(null);
    inFlightRef.current = false;
    fetchNow(false);
    return () => {
      reqId.current++;
      inFlightRef.current = false;
      controllerRef.current?.abort();
    };
  }, [path, fetchNow]);
  useEffect(() => {
    if (!intervalMs || !path) return;
    // Pause polling while the tab is hidden to spare the API during large contests,
    // and refresh once (with slight jitter) when returning to the tab.
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") fetchNow(true);
    }, intervalMs);
    let focusTimer: number | undefined;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      focusTimer = window.setTimeout(() => fetchNow(true), Math.random() * 400);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      if (focusTimer !== undefined) clearTimeout(focusTimer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [path, intervalMs, fetchNow]);
  return { data, error, loading, reload, setData };
}

/** Runs an action, reports failures as toasts, and exposes a busy flag. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(action: () => Promise<T>, success?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const result = await action();
        if (success) toast("success", success);
        return result;
      } catch (e) {
        toast("error", e instanceof Error ? e.message : "Action failed");
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}

// ---------- Server clock ----------
/** Current server time, updated four times a second; contest timing never uses the laptop's clock. */
export function useServerClock() {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    let lastWall = Date.now(), lastMono = performance.now();
    const timer = setInterval(() => {
      const wall = Date.now(), mono = performance.now();
      // Detect OS sleep/hibernate where performance.now() paused without firing visibilitychange.
      if (Math.abs((wall - lastWall) - (mono - lastMono)) > 2000) syncServerClock();
      lastWall = wall; lastMono = mono;
      setNow(serverNow());
    }, 250);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Keeps the shared clock accurate, including after a laptop wakes from sleep. */
export function keepServerClockSynced() {
  setInterval(() => { if (document.visibilityState === "visible") syncServerClock(); }, 60000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncServerClock(); });
  window.addEventListener("online", () => { syncServerClock(); });
}

// ---------- Theme ----------
export function useTheme() {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      const saved = localStorage.getItem("cp.theme");
      if (saved === "light" || saved === "dark") return saved;
    } catch {
      /* ignore */
    }
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("cp.theme", theme);
    } catch {
      /* ignore */
    }
  }, [theme]);
  return { theme, toggle: () => setTheme((t) => (t === "dark" ? "light" : "dark")) };
}
