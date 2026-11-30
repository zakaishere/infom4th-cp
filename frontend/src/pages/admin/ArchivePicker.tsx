import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, download, post } from "../../api";
import { useAction, useData } from "../../app";
import { AdminIcon } from "../../components/AdminIcons";
import { Badge, Empty, ErrorBox, Loading } from "../../ui";

type Voter = { id: string; handle: string; displayName?: string };
type ArchiveProblem = {
  id: string;
  title: string;
  sourceContest: string;
  localPath: string;
  estimatedTier: string;
  solutionLines: number;
  testCount: number;
  testSizeKb: number;
  statementText: string;
  samples: { input: string; output: string }[];
  pickCount: number;
  pickedBy: Voter[];
  myTier: string | null;
  myNote: string;
};
type CatalogResponse = {
  problems: ArchiveProblem[];
  sources: string[];
  tiers: string[];
  total: number;
  importedAt: string | null;
};

const TIER_LABEL: Record<string, string> = {
  ALL: "All",
  SUPER_EASY: "Super Easy",
  EASY: "Easy",
  MEDIUM: "Medium",
  HARD: "Hard",
  UNRATED: "Unrated",
};
const TIER_TONE: Record<string, string> = {
  SUPER_EASY: "ok",
  EASY: "info",
  MEDIUM: "warn",
  HARD: "bad",
  UNRATED: "neutral",
};
const TIERS = ["SUPER_EASY", "EASY", "MEDIUM", "HARD", "UNRATED"];
const PILLS = ["ALL", ...TIERS];
// The API accepts at most 500 picks per request, while "Select all shown" can select up to 2000.
const PICKS_PER_REQUEST = 500;
const NOTE_LIMIT = 2000;

function TierBadge({ value }: { value: string }) {
  return <Badge tone={TIER_TONE[value] ?? "neutral"}>{TIER_LABEL[value] ?? value}</Badge>;
}

export default function ArchivePicker() {
  const { busy, run } = useAction();
  const [tier, setTier] = useState("ALL");
  const [source, setSource] = useState("");
  const [search, setSearch] = useState("");
  const [onlyMine, setOnlyMine] = useState(false);
  const [teamPicks, setTeamPicks] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkTier, setBulkTier] = useState("EASY");
  const [bulkNote, setBulkNote] = useState("");
  const [detailTier, setDetailTier] = useState("EASY");
  const [detailNote, setDetailNote] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (tier !== "ALL") params.set("tier", tier);
    if (source) params.set("source", source);
    if (search.trim()) params.set("search", search.trim());
    if (onlyMine) params.set("onlyMyPicks", "true");
    if (teamPicks) params.set("minVotes", "1");
    const suffix = params.toString();
    return "/api/admin/archive-picker/problems" + (suffix ? "?" + suffix : "");
  }, [tier, source, search, onlyMine, teamPicks]);

  const list = useData<CatalogResponse>(query, 30000);
  const problems = list.data?.problems ?? [];
  const selected = problems.find((p) => p.id === selectedId) ?? problems[0] ?? null;

  useEffect(() => {
    if (!selected) return;
    setDetailTier(selected.myTier || selected.estimatedTier);
    setDetailNote(selected.myNote || "");
  }, [selected?.id, selected?.myTier, selected?.myNote]);

  function toggleCheck(id: string) {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function savePicks(ids: string[], picked: boolean, selectedTier: string, note: string) {
    if (!ids.length) return;
    const saved = await run(
      async () => {
        let count = 0;
        for (let start = 0; start < ids.length; start += PICKS_PER_REQUEST) {
          const chunk = ids.slice(start, start + PICKS_PER_REQUEST);
          await post("/api/admin/archive-picker/picks/bulk", {
            picks: chunk.map((problemId) => ({ problemId, selectedTier, note, picked })),
          });
          count += chunk.length;
        }
        return count;
      },
      picked ? `Picked ${ids.length} problem${ids.length === 1 ? "" : "s"}` : `Removed ${ids.length} pick${ids.length === 1 ? "" : "s"}`,
    );
    if (!saved) return;
    setChecked(new Set());
    await list.reload();
  }

  async function importCatalog(file: File) {
    const parsed = JSON.parse(await file.text());
    const imported = Array.isArray(parsed) ? parsed : parsed?.problems;
    if (!Array.isArray(imported)) throw new Error("Expected a catalog JSON array or an object with problems");
    if (!imported.length) throw new Error("The catalog file contains no problems");
    if (
      !window.confirm(
        `Import ${imported.length} problems? This replaces the catalog and drops picks for problems that are no longer in the file.`,
      )
    ) {
      return;
    }
    await run(async () => {
      try {
        return await post("/api/admin/archive-picker/import", { problems: imported });
      } catch (error) {
        if (error instanceof ApiError && error.status === 413) {
          throw new Error("The catalog is too large for one import; split it into smaller files.");
        }
        throw error;
      }
    }, `Imported ${imported.length} problems`);
    await list.reload();
  }

  const selectedCount = checked.size;
  const allChecked = problems.length > 0 && problems.every((p) => checked.has(p.id));

  return (
    <section className="archive-picker">
      <header className="page-head">
        <div>
          <div className="eyebrow">Control room / archive</div>
          <h1>Archive picker</h1>
          <p className="muted">
            Filter a text-only catalog of archive problems, pick a shortlist, and export it locally. Secret tests are never
            part of the catalog.
          </p>
        </div>
        <div className="row-actions archive-actions">
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void run(() => importCatalog(file));
              event.target.value = "";
            }}
          />
          <button className="small" disabled={busy} onClick={() => fileInput.current?.click()}>
            <AdminIcon name="upload" size={13} /> Import catalog
          </button>
          <button
            className="small"
            disabled={busy}
            onClick={() => void run(() => download("/api/admin/archive-picker/export/full", "archive-catalog.json"), "Catalog downloaded")}
          >
            Download catalog
          </button>
          <button
            className="small"
            disabled={busy}
            onClick={() => void run(() => download("/api/admin/archive-picker/export/picks", "archive-picks.json"), "Picks downloaded")}
          >
            Download picks
          </button>
        </div>
      </header>

      <div className="admin-toolbar archive-toolbar">
        <input
          className="toolbar-search"
          aria-label="Search archive problems"
          placeholder="Search title, statement or path…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <select aria-label="Source contest" value={source} onChange={(event) => setSource(event.target.value)}>
          <option value="">All contests</option>
          {(list.data?.sources ?? []).map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={onlyMine ? "active" : ""}
          aria-pressed={onlyMine}
          onClick={() => setOnlyMine((value) => !value)}
        >
          My picks
        </button>
        <button
          type="button"
          className={teamPicks ? "active" : ""}
          aria-pressed={teamPicks}
          onClick={() => setTeamPicks((value) => !value)}
        >
          Team picks (1+ votes)
        </button>
      </div>

      <div className="seg-group archive-pills" role="tablist" aria-label="Estimated difficulty">
        {PILLS.map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tier === value}
            className={tier === value ? "active" : ""}
            onClick={() => setTier(value)}
          >
            {TIER_LABEL[value]}
          </button>
        ))}
      </div>

      <div className="archive-summary muted">
        {list.data ? `${list.data.total} problem${list.data.total === 1 ? "" : "s"}` : "Loading catalog…"}
        {list.data?.importedAt ? ` · imported ${new Date(list.data.importedAt).toLocaleString()}` : ""}
      </div>

      <ErrorBox error={list.error} />
      {list.loading && !list.data ? (
        <Loading />
      ) : !problems.length ? (
        <Empty>No archive problems match these filters. Import a catalog to get started.</Empty>
      ) : (
        <div className="archive-split">
          <section className="table-card archive-list-card">
            <div className="bulk-bar archive-bulk">
              <label title="Select all shown">
                <input
                  type="checkbox"
                  aria-label="Select all shown problems"
                  checked={allChecked}
                  onChange={() => setChecked(allChecked ? new Set() : new Set(problems.map((p) => p.id)))}
                />
              </label>
              <span>{selectedCount ? `${selectedCount} selected` : "Bulk actions"}</span>
              <select aria-label="Bulk tier" value={bulkTier} onChange={(event) => setBulkTier(event.target.value)}>
                {TIERS.map((value) => (
                  <option key={value} value={value}>
                    {TIER_LABEL[value]}
                  </option>
                ))}
              </select>
              <input
                aria-label="Bulk note"
                placeholder="Note (optional)"
                maxLength={NOTE_LIMIT}
                value={bulkNote}
                onChange={(event) => setBulkNote(event.target.value)}
              />
              <button
                className="small primary"
                disabled={busy || !selectedCount}
                onClick={() => void savePicks([...checked], true, bulkTier, bulkNote)}
              >
                Pick
              </button>
              <button
                className="small"
                disabled={busy || !selectedCount}
                onClick={() => void savePicks([...checked], false, bulkTier, bulkNote)}
              >
                Unpick
              </button>
              <button className="small ghost" disabled={!selectedCount} onClick={() => setChecked(new Set())}>
                Clear
              </button>
            </div>
            <div className="archive-list">
              {problems.map((problem) => (
                <div
                  key={problem.id}
                  className={"archive-row" + (selected?.id === problem.id ? " active" : "")}
                >
                  <input
                    type="checkbox"
                    aria-label={`Select ${problem.title}`}
                    checked={checked.has(problem.id)}
                    onChange={() => toggleCheck(problem.id)}
                  />
                  <button type="button" className="archive-row-main" onClick={() => setSelectedId(problem.id)}>
                    <span className="cell-primary">
                      <span className="cell-title">{problem.title}</span>
                      {problem.myTier && <span className="state-ind ok" title="In your picks">Picked</span>}
                    </span>
                    <span className="cell-secondary">
                      <TierBadge value={problem.estimatedTier} />
                      <span className="muted">{problem.sourceContest}</span>
                      <span className="archive-votes" title={problem.pickedBy.map((v) => v.handle).join(", ")}>
                        {problem.pickCount} vote{problem.pickCount === 1 ? "" : "s"}
                      </span>
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="table-card archive-detail">
            {!selected ? (
              <Empty>Choose a problem to read its statement and samples.</Empty>
            ) : (
              <>
                <header className="archive-detail-head">
                  <div>
                    <div className="eyebrow">{selected.sourceContest}</div>
                    <h2>{selected.title}</h2>
                  </div>
                  <TierBadge value={selected.estimatedTier} />
                </header>

                <div className="archive-pick-controls">
                  <label>
                    <span className="small muted">Your tier</span>
                    <select aria-label="Your tier" value={detailTier} onChange={(event) => setDetailTier(event.target.value)}>
                      {TIERS.map((value) => (
                        <option key={value} value={value}>
                          {TIER_LABEL[value]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="archive-note-field">
                    <span className="small muted">Note</span>
                    <input
                      aria-label="Your note"
                      placeholder="Why this problem?"
                      maxLength={NOTE_LIMIT}
                      value={detailNote}
                      onChange={(event) => setDetailNote(event.target.value)}
                    />
                  </label>
                  <button
                    className="small primary"
                    disabled={busy}
                    onClick={() => void savePicks([selected.id], true, detailTier, detailNote)}
                  >
                    {selected.myTier ? "Update pick" : "Pick"}
                  </button>
                  <button
                    className="small"
                    disabled={busy || !selected.myTier}
                    onClick={() => void savePicks([selected.id], false, detailTier, detailNote)}
                  >
                    Unpick
                  </button>
                </div>

                <dl className="archive-meta">
                  <div><dt>Estimated tier</dt><dd>{TIER_LABEL[selected.estimatedTier] ?? selected.estimatedTier}</dd></div>
                  <div><dt>Solution lines</dt><dd>{selected.solutionLines || "—"}</dd></div>
                  <div><dt>Tests</dt><dd>{selected.testCount}</dd></div>
                  <div><dt>Data size</dt><dd>{selected.testSizeKb} KB</dd></div>
                  <div><dt>Team votes</dt><dd>{selected.pickCount}</dd></div>
                  <div><dt>Picked by</dt><dd>{selected.pickedBy.map((v) => v.handle || v.displayName).join(", ") || "—"}</dd></div>
                </dl>
                <div className="archive-path" title={selected.localPath}>{selected.localPath}</div>

                <h3 className="archive-section-title">Statement</h3>
                <div className="archive-statement">{selected.statementText}</div>

                <h3 className="archive-section-title">Samples</h3>
                <div className="archive-samples">
                  {selected.samples.length ? (
                    selected.samples.map((sample, index) => (
                      <div className="sample-card" key={index}>
                        <div className="eyebrow">Sample {index + 1}</div>
                        <div className="sample-io">
                          <div>
                            <span className="small muted">Input</span>
                            <pre>{sample.input}</pre>
                          </div>
                          <div>
                            <span className="small muted">Output</span>
                            <pre>{sample.output}</pre>
                          </div>
                        </div>
                      </div>
                    ))
                  ) : (
                    <p className="muted">No samples in the catalog entry.</p>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </section>
  );
}
