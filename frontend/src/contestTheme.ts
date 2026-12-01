/** Colour themes a contest can wear. Kept in one place so the builder, editor, cards and lobby agree. */
export type ContestThemeId = "aurora" | "emerald" | "violet" | "amber" | "rose" | "ocean" | "sunset" | "graphite";

export type ContestTheme = { id: ContestThemeId; name: string; accent: string; gradient: string };

export const CONTEST_THEMES: ContestTheme[] = [
  { id: "aurora", name: "Aurora", accent: "#35c7e8", gradient: "linear-gradient(120deg, #072b3b 0%, #0b5a6d 55%, #00a8c8 130%)" },
  { id: "emerald", name: "Emerald", accent: "#34d399", gradient: "linear-gradient(120deg, #052e26 0%, #0f5a45 55%, #22c08a 130%)" },
  { id: "violet", name: "Violet", accent: "#a78bfa", gradient: "linear-gradient(120deg, #1d1033 0%, #41246b 55%, #8b5cf6 130%)" },
  { id: "amber", name: "Amber", accent: "#fbbf24", gradient: "linear-gradient(120deg, #33210a 0%, #6b4710 55%, #f0a41c 130%)" },
  { id: "rose", name: "Rose", accent: "#fb7185", gradient: "linear-gradient(120deg, #340f1b 0%, #6b1f32 55%, #f0557a 130%)" },
  { id: "ocean", name: "Ocean", accent: "#60a5fa", gradient: "linear-gradient(120deg, #0a1c3a 0%, #14448a 55%, #3b82f6 130%)" },
  { id: "sunset", name: "Sunset", accent: "#fb923c", gradient: "linear-gradient(120deg, #3a1408 0%, #7c2d12 45%, #f97316 80%, #facc15 130%)" },
  { id: "graphite", name: "Graphite", accent: "#94a3b8", gradient: "linear-gradient(120deg, #111827 0%, #334155 55%, #94a3b8 130%)" },
];

const DEFAULT = CONTEST_THEMES[0];

export function contestTheme(id?: string | null): ContestTheme {
  return CONTEST_THEMES.find((t) => t.id === id) ?? DEFAULT;
}

import type { CSSProperties } from "react";

/** Inline style props for a contest surface: accent colour plus the theme's banner gradient. */
export function themeStyle(id?: string | null): CSSProperties {
  const theme = contestTheme(id);
  return {
    "--contest-accent": theme.accent,
    "--contest-gradient": theme.gradient,
  } as CSSProperties;
}
