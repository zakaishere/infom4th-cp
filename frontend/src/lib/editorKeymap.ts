import { EditorSelection } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  cursorMatchingBracket,
  deleteLine,
  indentLess,
  indentMore,
  moveLineDown,
  moveLineUp,
  redo,
  selectLine,
  simplifySelection,
  toggleBlockComment,
  toggleComment,
  undo,
} from "@codemirror/commands";
import { foldCode, unfoldCode } from "@codemirror/language";
import {
  acceptCompletion,
  clearSnippet,
  closeCompletion,
  completionStatus,
  hasNextSnippetField,
  hasPrevSnippetField,
  nextSnippetField,
  prevSnippetField,
  startCompletion,
} from "@codemirror/autocomplete";
import {
  gotoLine,
  openSearchPanel,
  selectNextOccurrence,
  selectSelectionMatches,
} from "@codemirror/search";
import type { EditorSettings } from "./editorSettings";
import { markInternalCopy } from "./fullscreenLog";

/**
 * VS Code-compatible Tab handler:
 * 1. If completion popup is open, accept the selected completion.
 * 2. If inside a snippet with another tab-stop, jump to it.
 * 3. If a multi-line selection (or full-line selection) is active, indent all selected lines.
 * 4. Otherwise insert a tab or spaces up to the next tab stop at every cursor.
 */
export function smartTab(getSettings: () => EditorSettings): Command {
  return (view) => {
    if (completionStatus(view.state) === "active" && acceptCompletion(view)) return true;
    if (hasNextSnippetField(view.state) && nextSnippetField(view)) return true;

    const { state } = view;
    const { tabSize, indentMode } = getSettings();

    const hasMultiLineOrFullLine = state.selection.ranges.some((r) => {
      if (r.empty) return false;
      const startLine = state.doc.lineAt(r.from);
      const endLine = state.doc.lineAt(r.to);
      return startLine.number !== endLine.number || (r.from === startLine.from && r.to === endLine.to);
    });
    if (hasMultiLineOrFullLine) return indentMore(view);

    view.dispatch(
      state.changeByRange((range) => {
        if (indentMode === "tabs") {
          return {
            changes: { from: range.from, to: range.to, insert: "\t" },
            range: EditorSelection.cursor(range.from + 1),
          };
        }
        const line = state.doc.lineAt(range.from);
        const col = range.from - line.from;
        const spaces = tabSize - (col % tabSize);
        const insert = " ".repeat(spaces);
        return {
          changes: { from: range.from, to: range.to, insert },
          range: EditorSelection.cursor(range.from + spaces),
        };
      }),
      { scrollIntoView: true, userEvent: "input" },
    );
    return true;
  };
}

/** Shift-Tab: previous snippet field, otherwise outdent selected/current lines. */
export const smartShiftTab: Command = (view) => {
  if (hasPrevSnippetField(view.state) && prevSnippetField(view)) return true;
  return indentLess(view);
};

/**
 * VS Code-compatible Backspace in leading spaces:
 * When the cursor is in leading spaces (nothing but spaces to the left on the line),
 * delete back to the previous tab stop instead of one space at a time.
 */
export function smartBackspace(getSettings: () => EditorSettings): Command {
  return (view) => {
    const { tabSize, indentMode } = getSettings();
    if (indentMode !== "spaces") return false;
    const { state } = view;
    if (!state.selection.ranges.every((r) => r.empty)) return false;

    const allInLeadingSpaces = state.selection.ranges.every((r) => {
      const line = state.doc.lineAt(r.head);
      const before = line.text.slice(0, r.head - line.from);
      return before.length > 0 && /^ +$/.test(before);
    });
    if (!allInLeadingSpaces) return false;

    view.dispatch(
      state.changeByRange((range) => {
        const line = state.doc.lineAt(range.head);
        const col = range.head - line.from;
        const del = ((col - 1) % tabSize) + 1;
        return {
          changes: { from: range.head - del, to: range.head },
          range: EditorSelection.cursor(range.head - del),
        };
      }),
      { scrollIntoView: true, userEvent: "delete.backward" },
    );
    return true;
  };
}

/** Insert a blank line above the current line (VS Code: Ctrl+Shift+Enter). */
const insertLineAbove: Command = (view) => {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const indent = line.text.match(/^\s*/)?.[0] ?? "";
  view.dispatch({
    changes: { from: line.from, insert: indent + "\n" },
    selection: EditorSelection.cursor(line.from + indent.length),
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
};

/** Copy or cut the entire current line when nothing is selected (VS Code: Ctrl+C / Ctrl+X). */
function copyOrCutLineIfEmpty(cut: boolean): Command {
  return (view) => {
    const { state } = view;
    if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
    const line = state.doc.lineAt(state.selection.main.head);
    const text = line.text + "\n";
    markInternalCopy(text);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => { /* ignore clipboard permission error */ });
    }
    if (cut) {
      const from = line.from;
      const to = line.to < state.doc.length ? line.to + 1 : line.to;
      const deleteFrom = line.to === state.doc.length && line.from > 0 ? line.from - 1 : from;
      view.dispatch({
        changes: { from: deleteFrom, to },
        scrollIntoView: true,
        userEvent: "delete.cut",
      });
    }
    return true;
  };
}

/** Escape closes completion, clears snippet, or collapses multi-cursor back to single cursor. */
const smartEscape: Command = (view) => {
  if (completionStatus(view.state)) return closeCompletion(view);
  if (hasNextSnippetField(view.state) || hasPrevSnippetField(view.state)) return clearSnippet(view);
  if (view.state.selection.ranges.length > 1) return simplifySelection(view);
  return false;
};

/** VS Code keybindings layered cleanly on top of CodeMirror defaults. */
export function vscodeKeymap(getSettings: () => EditorSettings): KeyBinding[] {
  return [
    { key: "Tab", run: smartTab(getSettings) },
    { key: "Shift-Tab", run: smartShiftTab },
    { key: "Backspace", run: smartBackspace(getSettings) },
    { key: "Escape", run: smartEscape },
    { key: "Ctrl-Space", run: startCompletion },

    // Comments & indentation
    { key: "Mod-/", run: toggleComment },
    { key: "Shift-Alt-a", run: toggleBlockComment },
    { key: "Mod-]", run: indentMore },
    { key: "Mod-[", run: indentLess },

    // Line operations
    { key: "Alt-ArrowUp", run: moveLineUp },
    { key: "Alt-ArrowDown", run: moveLineDown },
    { key: "Shift-Alt-ArrowUp", run: copyLineUp },
    { key: "Shift-Alt-ArrowDown", run: copyLineDown },
    { key: "Mod-Shift-k", run: deleteLine },
    { key: "Mod-Shift-Enter", run: insertLineAbove },
    { key: "Mod-l", run: selectLine },
    { key: "Mod-c", run: copyOrCutLineIfEmpty(false) },
    { key: "Mod-x", run: copyOrCutLineIfEmpty(true) },

    // Multi-cursor & selection
    { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
    { key: "Mod-Shift-l", run: selectSelectionMatches },
    { key: "Ctrl-Alt-ArrowUp", mac: "Cmd-Alt-ArrowUp", run: addCursorAbove },
    { key: "Ctrl-Alt-ArrowDown", mac: "Cmd-Alt-ArrowDown", run: addCursorBelow },

    // Search, replace & navigation
    { key: "Mod-f", run: openSearchPanel, preventDefault: true },
    { key: "Mod-h", run: openSearchPanel, preventDefault: true },
    { key: "Ctrl-g", mac: "Ctrl-g", run: gotoLine, preventDefault: true },
    { key: "Mod-Shift-\\", run: cursorMatchingBracket },

    // Undo / Redo (consistent on Windows, Linux, macOS)
    { key: "Mod-z", run: undo, preventDefault: true },
    { key: "Mod-Shift-z", run: redo, preventDefault: true },
    { key: "Mod-y", run: redo, preventDefault: true },

    // Folding
    { key: "Mod-Shift-[", run: foldCode },
    { key: "Mod-Shift-]", run: unfoldCode },
  ];
}

/** Shared editing shortcuts kept active even in Vim Insert mode. */
export function vimSharedKeymap(getSettings: () => EditorSettings): KeyBinding[] {
  return [
    { key: "Tab", run: smartTab(getSettings) },
    { key: "Shift-Tab", run: smartShiftTab },
    { key: "Backspace", run: smartBackspace(getSettings) },
    { key: "Ctrl-Space", run: startCompletion },
  ];
}
