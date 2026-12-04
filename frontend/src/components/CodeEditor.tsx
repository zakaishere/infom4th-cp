import { useEffect, useRef, useState } from "react";
import { Compartment, EditorState, Prec, type Extension } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection,
  dropCursor, rectangularSelection, crosshairCursor, highlightSpecialChars,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit, syntaxHighlighting,
  StreamLanguage, type LanguageSupport,
} from "@codemirror/language";
import {
  autocompletion, closeBrackets, closeBracketsKeymap, moveCompletionSelection,
} from "@codemirror/autocomplete";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { oneDarkHighlightStyle } from "@codemirror/theme-one-dark";
import { vim } from "@replit/codemirror-vim";
import { cpp } from "@codemirror/lang-cpp";
import { java } from "@codemirror/lang-java";
import { python } from "@codemirror/lang-python";
import { javascript } from "@codemirror/lang-javascript";
import { rust } from "@codemirror/lang-rust";
import { go } from "@codemirror/lang-go";
import { php } from "@codemirror/lang-php";
import { kotlin, csharp } from "@codemirror/legacy-modes/mode/clike";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { brainfuck } from "@codemirror/legacy-modes/mode/brainfuck";
import { completionsFor } from "../lib/completions";
import { markInternalCopy, wasCopiedInternally } from "../lib/fullscreenLog";
import { useEditorSettings, type EditorSettings } from "../lib/editorSettings";
import { vimSharedKeymap, vscodeKeymap } from "../lib/editorKeymap";

/** Syntax support per judge language code. */
function languageSupport(language?: string): Extension {
  const table: Record<string, () => LanguageSupport | Extension> = {
    CPP: cpp, CPP20: cpp, C: cpp, JAVA: java, PYTHON: python, PYPY: python,
    JAVASCRIPT: javascript, RUST: rust, GO: go, PHP: () => php({ plain: false }),
    KOTLIN: () => StreamLanguage.define(kotlin), CSHARP: () => StreamLanguage.define(csharp),
    RUBY: () => StreamLanguage.define(ruby),
    // No Zig grammar is packaged; Rust's colours its keywords, strings and comments well.
    ZIG: rust, BRAINFUCK: () => StreamLanguage.define(brainfuck),
  };
  return (language && table[language]?.()) || [];
}

/** InfoM4th code colours on the One Dark syntax palette. */
const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "#0b2633", color: "#d9eef3" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "#35c7e8", padding: "10px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#35c7e8", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "#1d5a72 !important" },
  ".cm-gutters": { backgroundColor: "#071d27", color: "#4f7f8f", border: "none", borderRight: "1px solid #12384a" },
  ".cm-activeLine": { backgroundColor: "rgba(53, 199, 232, 0.06)" },
  ".cm-activeLineGutter": { backgroundColor: "rgba(53, 199, 232, 0.1)", color: "#9fd8e6" },
  ".cm-matchingBracket": { backgroundColor: "rgba(53, 199, 232, 0.25) !important", outline: "1px solid #35c7e8" },
  ".cm-selectionMatch": { backgroundColor: "rgba(53, 199, 232, 0.14)" },
  ".cm-foldGutter span": { color: "#4f7f8f" },
  ".cm-tooltip": { backgroundColor: "#0c3547", border: "1px solid #1d6f86", color: "#d9eef3" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "#1d6f86", color: "#ffffff" },
  ".cm-tooltip-autocomplete ul": { fontFamily: "var(--font-mono)" },
  ".cm-completionDetail": { color: "#9fc6d1", fontStyle: "normal", marginLeft: "0.75em" },
  ".cm-completionMatchedText": { color: "#35c7e8", textDecoration: "none", fontWeight: "700" },
  ".cm-panels": { backgroundColor: "#071d27", color: "#d9eef3", borderTop: "1px solid #12384a" },
  ".cm-panels input, .cm-panels button": { width: "auto", padding: "2px 6px" },
  ".cm-vim-panel": { fontFamily: "var(--font-mono)", fontSize: "12px", padding: "3px 8px", color: "#9fd8e6" },
  ".cm-vim-panel input": { backgroundColor: "transparent", border: "none", color: "#d9eef3", outline: "none" },
  ".cm-fat-cursor": { background: "rgba(53, 199, 232, 0.7) !important", color: "#071d27 !important" },
  "&:not(.cm-focused) .cm-fat-cursor": { background: "none !important", outline: "1px solid rgba(53, 199, 232, 0.65) !important" },
}, { dark: true });

function indentExtension(s: EditorSettings): Extension {
  const unit = s.indentMode === "tabs" ? "\t" : " ".repeat(s.tabSize);
  return [indentUnit.of(unit), EditorState.tabSize.of(s.tabSize)];
}

function fontSizeExtension(fontSize: number): Extension {
  return EditorView.theme({ "&": { fontSize: `${fontSize}px` } });
}

function keymapExtension(s: EditorSettings, getSettings: () => EditorSettings): Extension {
  if (s.keymap === "vim") {
    return [
      vim({ status: true }),
      keymap.of(vimSharedKeymap(getSettings)),
    ];
  }
  return [
    Prec.high(keymap.of(vscodeKeymap(getSettings))),
    EditorView.clickAddsSelectionRange.of((e) => e.altKey),
  ];
}

const SHORTCUTS: Array<[string, string]> = [
  ["Tab / Shift+Tab", "Indent at cursor / Outdent lines"],
  ["Ctrl+/", "Toggle line comment"],
  ["Alt+↑ / Alt+↓", "Move line up / down"],
  ["Shift+Alt+↑ / ↓", "Duplicate line up / down"],
  ["Ctrl+Shift+K", "Delete line"],
  ["Ctrl+Shift+Enter", "Insert line above"],
  ["Ctrl+D", "Select next occurrence"],
  ["Ctrl+Shift+L", "Select all occurrences"],
  ["Alt+Click", "Add cursor"],
  ["Ctrl+F / Ctrl+H", "Find / Find & Replace"],
  ["Ctrl+G", "Go to line"],
  ["Ctrl+Space", "Trigger autocomplete"],
  ["Ctrl+Enter", "Submit solution"],
  ["Ctrl+'", "Run sample tests"],
  ["F1", "Language reference"],
];

export function CodeEditor({ value, onChange, onSubmit, onRun, onLookup, onExternalPaste, readOnly, language }: {
  value: string; onChange?: (v: string) => void; onSubmit?: () => void; onRun?: () => void; readOnly?: boolean; language?: string;
  /** F1: look up the word under the cursor in the reference. */
  onLookup?: (word: string) => void;
  /** Fired when a large block of text not copied from inside the editor is pasted. */
  onExternalPaste?: (info: { chars: number; lines: number }) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [settings, setSettings] = useEditorSettings();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [cursor, setCursor] = useState({ line: 1, col: 1 });
  const [panel, setPanel] = useState<"none" | "settings" | "shortcuts">("none");
  const barRef = useRef<HTMLDivElement>(null);

  const languageSlot = useRef(new Compartment());
  const readOnlySlot = useRef(new Compartment());
  const keymapSlot = useRef(new Compartment());
  const indentSlot = useRef(new Compartment());
  const wrapSlot = useRef(new Compartment());
  const fontSlot = useRef(new Compartment());
  const acSlot = useRef(new Compartment());

  // Latest callbacks without recreating the editor.
  const callbacks = useRef({ onChange, onSubmit, onRun, onLookup, onExternalPaste });
  callbacks.current = { onChange, onSubmit, onRun, onLookup, onExternalPaste };
  const suggestions = useRef(completionsFor(language));
  useEffect(() => { suggestions.current = completionsFor(language); }, [language]);

  // Close popovers when clicking outside the status bar.
  useEffect(() => {
    if (panel === "none") return;
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) setPanel("none");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPanel("none");
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [panel]);

  const buildAutocomplete = (mode: EditorSettings["autocomplete"]) =>
    autocompletion({
      activateOnTyping: mode === "auto",
      defaultKeymap: false,
      interactionDelay: 120,
      override: [(context) => suggestions.current(context)],
    });

  useEffect(() => {
    if (!host.current) return;
    const initial = settingsRef.current;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(),
          drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true), indentOnInput(),
          syntaxHighlighting(oneDarkHighlightStyle, { fallback: true }), bracketMatching(), closeBrackets(),
          acSlot.current.of(buildAutocomplete(initial.autocomplete)),
          rectangularSelection(), crosshairCursor(), highlightActiveLine(),
          highlightSelectionMatches(),
          indentSlot.current.of(indentExtension(initial)),
          wrapSlot.current.of(initial.wordWrap ? EditorView.lineWrapping : []),
          fontSlot.current.of(fontSizeExtension(initial.fontSize)),
          theme,
          EditorView.domEventHandlers({
            copy(_e, v) {
              const sel = v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
              if (sel) markInternalCopy(sel);
            },
            cut(_e, v) {
              const sel = v.state.sliceDoc(v.state.selection.main.from, v.state.selection.main.to);
              if (sel) markInternalCopy(sel);
            },
            paste(e) {
              const text = e.clipboardData?.getData("text/plain") ?? "";
              if (!text || wasCopiedInternally(text)) return;
              const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
              if (text.length >= 120 || lines >= 5) {
                callbacks.current.onExternalPaste?.({ chars: text.length, lines });
              }
            },
          }),
          Prec.highest(keymap.of([
            { key: "Mod-Enter", run: () => { callbacks.current.onSubmit?.(); return true; } },
            { key: "Mod-'", run: () => { callbacks.current.onRun?.(); return true; } },
            { key: "F1", run: (v) => {
              const lookup = callbacks.current.onLookup;
              if (!lookup) return false;
              const range = v.state.selection.main;
              const word = range.empty ? v.state.wordAt(range.head) : range;
              lookup(word ? v.state.sliceDoc(word.from, word.to).trim().slice(0, 80) : "");
              return true;
            } },
          ])),
          // Navigate completion list without interfering when popup is closed.
          Prec.high(keymap.of([
            { key: "ArrowDown", run: moveCompletionSelection(true) },
            { key: "ArrowUp", run: moveCompletionSelection(false) },
          ])),
          keymapSlot.current.of(keymapExtension(initial, () => settingsRef.current)),
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap]),
          languageSlot.current.of(languageSupport(language)),
          readOnlySlot.current.of(EditorState.readOnly.of(Boolean(readOnly))),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) callbacks.current.onChange?.(u.state.doc.toString());
            if (u.selectionSet || u.docChanged) {
              const head = u.state.selection.main.head;
              const line = u.state.doc.lineAt(head);
              setCursor({ line: line.number, col: head - line.from + 1 });
            }
          }),
          EditorView.contentAttributes.of({ "aria-label": "Source code" }),
        ],
      }),
    });
    view.current = editor;
    return () => { editor.destroy(); view.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // External changes (template reset, language switch, loaded draft) replace the document.
  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== value)
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
  }, [value]);
  useEffect(() => { view.current?.dispatch({ effects: languageSlot.current.reconfigure(languageSupport(language)) }); }, [language]);
  useEffect(() => { view.current?.dispatch({ effects: readOnlySlot.current.reconfigure(EditorState.readOnly.of(Boolean(readOnly))) }); }, [readOnly]);

  // Live-reconfigure editor when settings change.
  useEffect(() => {
    view.current?.dispatch({ effects: keymapSlot.current.reconfigure(keymapExtension(settings, () => settingsRef.current)) });
  }, [settings.keymap]);
  useEffect(() => {
    view.current?.dispatch({ effects: indentSlot.current.reconfigure(indentExtension(settings)) });
  }, [settings.tabSize, settings.indentMode]);
  useEffect(() => {
    view.current?.dispatch({ effects: wrapSlot.current.reconfigure(settings.wordWrap ? EditorView.lineWrapping : []) });
  }, [settings.wordWrap]);
  useEffect(() => {
    view.current?.dispatch({ effects: fontSlot.current.reconfigure(fontSizeExtension(settings.fontSize)) });
  }, [settings.fontSize]);
  useEffect(() => {
    view.current?.dispatch({ effects: acSlot.current.reconfigure(buildAutocomplete(settings.autocomplete)) });
  }, [settings.autocomplete]);

  const indentLabel = settings.indentMode === "tabs" ? `Tabs: ${settings.tabSize}` : `Spaces: ${settings.tabSize}`;

  return (
    <div className="code-editor">
      <div className="code-editor-host" ref={host} />
      {!readOnly && (
        <div className="code-editor-bar" ref={barRef}>
          <div className="code-editor-bar-group">
            <button
              type="button"
              className={`ce-pill ${settings.keymap === "vim" ? "active" : ""}`}
              onClick={() => {
                setSettings({ keymap: settings.keymap === "vscode" ? "vim" : "vscode" });
                view.current?.focus();
              }}
              title="Switch keymap between VS Code and Vim"
            >
              {settings.keymap === "vim" ? "VIM" : "VS Code"}
            </button>
            <span className="ce-meta">Ln {cursor.line}, Col {cursor.col}</span>
          </div>

          <div className="code-editor-bar-group">
            <button
              type="button"
              className="ce-btn"
              onClick={() => setPanel((p) => (p === "settings" ? "none" : "settings"))}
              title="Editor indentation and preferences"
            >
              {indentLabel}
            </button>
            <button
              type="button"
              className={`ce-btn ${panel === "settings" ? "open" : ""}`}
              onClick={() => setPanel((p) => (p === "settings" ? "none" : "settings"))}
              aria-expanded={panel === "settings"}
              title="Editor settings"
            >
              Settings
            </button>
            <button
              type="button"
              className={`ce-btn ${panel === "shortcuts" ? "open" : ""}`}
              onClick={() => setPanel((p) => (p === "shortcuts" ? "none" : "shortcuts"))}
              aria-expanded={panel === "shortcuts"}
              title="Keyboard shortcuts"
            >
              ?
            </button>
          </div>

          {panel === "settings" && (
            <div className="ce-popover" role="dialog" aria-label="Editor settings">
              <div className="ce-pop-title">Editor Settings</div>
              <div className="ce-pop-row">
                <span>Keymap</span>
                <div className="ce-seg">
                  <button type="button" className={settings.keymap === "vscode" ? "active" : ""} onClick={() => setSettings({ keymap: "vscode" })}>VS Code</button>
                  <button type="button" className={settings.keymap === "vim" ? "active" : ""} onClick={() => setSettings({ keymap: "vim" })}>Vim</button>
                </div>
              </div>
              <div className="ce-pop-row">
                <span>Indent</span>
                <div className="ce-seg">
                  <button type="button" className={settings.indentMode === "spaces" && settings.tabSize === 2 ? "active" : ""} onClick={() => setSettings({ indentMode: "spaces", tabSize: 2 })}>2 sp</button>
                  <button type="button" className={settings.indentMode === "spaces" && settings.tabSize === 4 ? "active" : ""} onClick={() => setSettings({ indentMode: "spaces", tabSize: 4 })}>4 sp</button>
                  <button type="button" className={settings.indentMode === "tabs" ? "active" : ""} onClick={() => setSettings({ indentMode: "tabs" })}>Tabs</button>
                </div>
              </div>
              <div className="ce-pop-row">
                <span>Autocomplete</span>
                <div className="ce-seg">
                  <button type="button" className={settings.autocomplete === "auto" ? "active" : ""} onClick={() => setSettings({ autocomplete: "auto" })}>Auto</button>
                  <button type="button" className={settings.autocomplete === "manual" ? "active" : ""} onClick={() => setSettings({ autocomplete: "manual" })}>Manual</button>
                </div>
              </div>
              <div className="ce-pop-row">
                <span>Word wrap</span>
                <div className="ce-seg">
                  <button type="button" className={!settings.wordWrap ? "active" : ""} onClick={() => setSettings({ wordWrap: false })}>Off</button>
                  <button type="button" className={settings.wordWrap ? "active" : ""} onClick={() => setSettings({ wordWrap: true })}>On</button>
                </div>
              </div>
              <div className="ce-pop-row">
                <span>Font size</span>
                <div className="ce-seg">
                  <button type="button" onClick={() => setSettings({ fontSize: settings.fontSize - 1 })} aria-label="Decrease font size">−</button>
                  <span className="ce-seg-val">{settings.fontSize}px</span>
                  <button type="button" onClick={() => setSettings({ fontSize: settings.fontSize + 1 })} aria-label="Increase font size">+</button>
                </div>
              </div>
            </div>
          )}

          {panel === "shortcuts" && (
            <div className="ce-popover ce-popover-wide" role="dialog" aria-label="Keyboard shortcuts">
              <div className="ce-pop-title">
                Shortcuts {settings.keymap === "vim" ? "(Vim + Platform)" : "(VS Code)"}
              </div>
              {settings.keymap === "vim" && (
                <div className="ce-pop-note">
                  Vim mode is active (Normal / Insert / Visual, <code>/</code> search, <code>:</code> ex commands). Switch back to VS Code anytime from the status bar.
                </div>
              )}
              <div className="ce-shortcuts">
                {SHORTCUTS.map(([keys, desc]) => (
                  <div className="ce-shortcut-row" key={keys}>
                    <kbd>{keys}</kbd>
                    <span>{desc}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
