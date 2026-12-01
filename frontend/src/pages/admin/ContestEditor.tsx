import { useRef, useState, type DragEvent } from "react";
import { patch, upload } from "../../api";
import { useAction, useToast } from "../../app";
import { CONTEST_THEMES, contestTheme, themeStyle } from "../../contestTheme";
import { Field, Modal } from "../../ui";

const MAX_COVER_BYTES = 10 * 1024 * 1024;

export type ContestEditorValue = {
  id: string;
  title: string;
  description: string;
  rules: string;
  coverUrl: string | null;
  theme: string | null;
};

export function ContestEditor({ value, onClose, onSaved }: { value: ContestEditorValue; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    title: value.title,
    description: value.description,
    rules: value.rules,
    coverUrl: value.coverUrl ?? "",
    theme: value.theme ?? "aurora",
  });
  const [coverBroken, setCoverBroken] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction();
  const toast = useToast();
  const theme = contestTheme(f.theme);
  const cover = f.coverUrl.trim();
  const showImage = cover.length > 0 && !coverBroken;

  async function onUpload(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_COVER_BYTES) {
      toast("error", "Cover image must be 10 MB or smaller");
      return;
    }
    setUploading(true);
    try {
      const res = await upload<{ coverUrl: string }>("/api/media/covers", file);
      setCoverBroken(false);
      setF((prev) => ({ ...prev, coverUrl: res.coverUrl }));
      toast("success", "Cover banner uploaded");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) onUpload(file);
  }

  return (
    <Modal title="Edit contest details" onClose={onClose} size="xl">
      <form className="stack contest-editor-form" style={{ gap: "1.25rem" }} onSubmit={(e) => {
        e.preventDefault();
        run(async () => {
          await patch("/api/manage/competitions/" + value.id, {
            title: f.title,
            description: f.description,
            rules: f.rules,
            coverUrl: cover || null,
            theme: f.theme,
          });
          onSaved();
          onClose();
        }, "Contest details saved");
      }}>
        {/* Live interactive banner header */}
        <div
          className={"contest-cover-preview contest-cover-hero" + (showImage ? " has-image" : "") + (dragOver ? " drag-over" : "")}
          style={themeStyle(f.theme)}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
        >
          {showImage && <img src={cover} alt="" onError={() => setCoverBroken(true)} />}
          <div className="contest-cover-pattern" aria-hidden="true" />
          <div className="contest-cover-scrim" />
          <div className="contest-cover-toolbar">
            <button type="button" className="btn-banner" disabled={uploading} onClick={() => fileRef.current?.click()}>
              {uploading ? "Uploading…" : showImage ? "Change banner" : "Upload banner"}
            </button>
            {f.coverUrl && (
              <button type="button" className="btn-banner ghost-banner" onClick={() => { setCoverBroken(false); setF({ ...f, coverUrl: "" }); }}>
                Remove
              </button>
            )}
          </div>
          <div className="contest-cover-copy">
            <div className="contest-cover-badge">
              <span className="swatch-dot" style={{ background: theme.accent }} />
              <span>{theme.name} theme</span>
              {showImage && <span className="muted-sep">· Custom banner</span>}
            </div>
            <h3>{f.title.trim() || "Contest title"}</h3>
            <p className="contest-cover-hint">Drag &amp; drop an image here, upload a file, or paste a URL below (PNG, JPEG, WebP, GIF, AVIF · max 10 MB).</p>
          </div>
          {dragOver && <div className="contest-cover-drop-overlay">Drop image to set contest banner</div>}
        </div>
        {coverBroken && (
          <div className="notice warn small" style={{ marginTop: "-0.5rem" }}>
            Could not load this image preview. Check the URL — the contest will still save it.
          </div>
        )}

        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
          style={{ display: "none" }}
          onChange={(e) => onUpload(e.target.files?.[0])}
        />

        <div className="contest-editor-grid">
          <div className="stack" style={{ gap: "1rem" }}>
            <Field label="Banner image URL or uploaded path" hint="Upload a file or paste an https:// image URL. Leave empty to use the theme gradient.">
              <div className="cover-input-row">
                <input
                  type="text"
                  placeholder="https://example.com/banner.jpg or upload"
                  value={f.coverUrl}
                  onChange={(e) => { setCoverBroken(false); setF({ ...f, coverUrl: e.target.value }); }}
                />
                <button type="button" disabled={uploading} onClick={() => fileRef.current?.click()}>
                  {uploading ? "Uploading…" : "Upload"}
                </button>
                {f.coverUrl && (
                  <button type="button" className="ghost" onClick={() => { setCoverBroken(false); setF({ ...f, coverUrl: "" }); }}>
                    Clear
                  </button>
                )}
              </div>
            </Field>

            <div>
              <div className="small muted" style={{ marginBottom: "0.5rem", fontWeight: 700 }}>Colour theme</div>
              <div className="theme-swatches">
                {CONTEST_THEMES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={"theme-swatch" + (f.theme === t.id ? " active" : "")}
                    style={{ ["--swatch-accent" as string]: t.accent }}
                    onClick={() => setF({ ...f, theme: t.id })}
                    aria-pressed={f.theme === t.id}
                  >
                    <span className="swatch-color" style={{ background: t.gradient }}>
                      {f.theme === t.id && <span className="swatch-check" aria-hidden="true">✓</span>}
                    </span>
                    <span className="swatch-name">{t.name}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="stack" style={{ gap: "1rem" }}>
            <Field label="Contest name">
              <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required maxLength={255} />
            </Field>
            <Field label="Description (Markdown)">
              <textarea rows={5} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
            </Field>
            <Field label="Rules (Markdown)">
              <textarea rows={6} value={f.rules} onChange={(e) => setF({ ...f, rules: e.target.value })} />
            </Field>
          </div>
        </div>

        <div className="modal-actions-bar">
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !f.title.trim()}>Save details</button>
        </div>
      </form>
    </Modal>
  );
}
