import { useEffect, useState } from "react";

export type KeymapMode = "vscode" | "vim";
export type IndentMode = "spaces" | "tabs";
export type AutocompleteMode = "auto" | "manual";

export interface EditorSettings {
  keymap: KeymapMode;
  tabSize: 2 | 4;
  indentMode: IndentMode;
  autocomplete: AutocompleteMode;
  wordWrap: boolean;
  fontSize: number;
}

const STORAGE_KEY = "cp.editor.settings.v1";

const DEFAULTS: EditorSettings = {
  keymap: "vscode",
  tabSize: 4,
  indentMode: "spaces",
  autocomplete: "auto",
  wordWrap: false,
  fontSize: 14,
};

function sanitize(raw: unknown): EditorSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULTS };
  const r = raw as Record<string, unknown>;
  const fontSize = typeof r.fontSize === "number" && Number.isFinite(r.fontSize)
    ? Math.min(22, Math.max(11, Math.round(r.fontSize)))
    : DEFAULTS.fontSize;
  return {
    keymap: r.keymap === "vim" ? "vim" : "vscode",
    tabSize: r.tabSize === 2 ? 2 : 4,
    indentMode: r.indentMode === "tabs" ? "tabs" : "spaces",
    autocomplete: r.autocomplete === "manual" ? "manual" : "auto",
    wordWrap: Boolean(r.wordWrap),
    fontSize,
  };
}

let cached: EditorSettings | null = null;
const listeners = new Set<() => void>();

export function getEditorSettings(): EditorSettings {
  if (cached) return cached;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    cached = raw ? sanitize(JSON.parse(raw)) : { ...DEFAULTS };
  } catch {
    cached = { ...DEFAULTS };
  }
  return cached;
}

export function updateEditorSettings(patch: Partial<EditorSettings>): EditorSettings {
  const next = sanitize({ ...getEditorSettings(), ...patch });
  cached = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage errors */
  }
  listeners.forEach((fn) => fn());
  return next;
}

export function useEditorSettings(): [EditorSettings, (patch: Partial<EditorSettings>) => void] {
  const [settings, setSettings] = useState<EditorSettings>(() => getEditorSettings());
  useEffect(() => {
    const sync = () => setSettings(getEditorSettings());
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        cached = null;
        sync();
      }
    };
    listeners.add(sync);
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return [settings, updateEditorSettings];
}
