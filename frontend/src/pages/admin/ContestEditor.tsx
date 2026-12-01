import { useRef, useState } from "react";
import { patch, upload } from "../../api";
import { useAction, useToast } from "../../app";
import { CONTEST_THEMES, contestTheme, themeStyle } from "../../contestTheme";
import { Field, Modal } from "../../ui";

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
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction();
  const toast = useToast();
  const theme = contestTheme(f.theme);
  const cover = f.coverUrl.trim();
  const showImage = cover.length > 0 && !coverBroken;

  async function onUpload(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      const res = await upload<{ coverUrl: string }>("/api/media/covers", file);
      setCoverBroken(false);
      setF((prev) => ({ ...prev, coverUrl: res.coverUrl }));
      toast("success", "Cover uploaded");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <Modal title="Edit contest details" onClose={onClose} size="xl">
      <form className="stack" style={{ gap: "1.25rem" }} onSubmit={(e) => {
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
        <div className="contest-editor-grid">
          <div className="stack" style={{ gap: "1rem" }}>
            <Field label="Cover image" hint="Upload an image or paste a web URL. Leave empty for the theme gradient.">
              <div className="row" style={{ gap: "0.5rem", alignItems: "stretch" }}>
                <input
                  type="url"
                  inputMode="url"
                  placeholder="https://example.com/banner.jpg or upload"
                  value={f.coverUrl}
                  onChange={(e) => { setCoverBroken(false); setF({ ...f, coverUrl: e.target.value }); }}
                  style={{ flex: 1 }}
                />
                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" style={{ display: "none" }}
                  onChange={(e) => onUpload(e.target.files?.[0])} />
                <button type="button" className="small" disabled={uploading} onClick={() => fileRef.current?.click()}>
                  {uploading ? "Uploading..." : "Upload"}
                </button>
                {f.coverUrl && <button type="button" className="small ghost" onClick={() => { setCoverBroken(false); setF({ ...f, coverUrl: "" }); }}>Remove</button>}
              </div>
            </Field>

            <div>
              <div className="small muted" style={{ marginBottom: "0.45rem", fontWeight: 700 }}>Preview</div>
              <div className={"contest-cover-preview" + (showImage ? " has-image" : "")} style={themeStyle(f.theme)}>
                {showImage && <img src={cover} alt="" onError={() => setCoverBroken(true)} />}
                <div className="contest-cover-scrim" />
                <div className="contest-cover-copy">
                  <div className="eyebrow">{theme.name} theme</div>
                  <h3>{f.title.trim() || "Contest title"}</h3>
                </div>
              </div>
              {coverBroken && <div className="small muted" style={{ marginTop: "0.35rem", color: "var(--warn)" }}>Could not load this image. Check the URL — the contest will still save it.</div>}
            </div>

            <div>
              <div className="small muted" style={{ marginBottom: "0.45rem", fontWeight: 700 }}>Colour theme</div>
              <div className="theme-swatches">
                {CONTEST_THEMES.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className={"theme-swatch" + (f.theme === t.id ? " active" : "")}
                    onClick={() => setF({ ...f, theme: t.id })}
                    aria-pressed={f.theme === t.id}
                  >
                    <span className="swatch-color" style={{ background: t.gradient }} />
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
              <textarea rows={6} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
            </Field>
            <Field label="Rules (Markdown)">
              <textarea rows={8} value={f.rules} onChange={(e) => setF({ ...f, rules: e.target.value })} />
            </Field>
          </div>
        </div>

        <div className="row" style={{ justifyContent: "flex-end", gap: "0.5rem" }}>
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !f.title.trim()}>Save details</button>
        </div>
      </form>
    </Modal>
  );
}
