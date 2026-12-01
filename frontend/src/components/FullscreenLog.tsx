import { useMemo, useState } from "react";
import { download, get, put } from "../api";
import { useAction, useData } from "../app";
import { SubmissionModal } from "./Problem";
import { Badge, Empty, ErrorBox, LANGUAGE_NAMES, Loading, Modal, Stat, UserLink, Verdict, timeOf } from "../ui";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";
export type ReviewStatus = "UNREVIEWED" | "WATCHING" | "CLEARED" | "FLAGGED";

export type FullscreenTeam = {
  entry_id: string;
  entry_name: string;
  is_team: boolean;
  members: string | null;
  member_count: number;
  members_with_incidents: number;
  left_count: number;
  focus_count: number;
  tab_count: number;
  paste_count: number;
  conflict_count: number;
  refused_count: number;
  reload_count: number;
  total_away_ms: number;
  longest_away_ms: number;
  last_left_at: string;
  away_now: boolean;
  active_sessions: number;
  risk_score: number;
  risk_level: RiskLevel;
  review_status: ReviewStatus;
  review_note: string;
};

export type FullscreenPerson = {
  entry_id: string;
  user_id: string;
  handle: string;
  display_name: string;
  entry_name: string;
  is_team: boolean;
  left_count: number;
  focus_count: number;
  tab_count: number;
  paste_count: number;
  conflict_count: number;
  refused_count: number;
  reload_count: number;
  total_away_ms: number;
  longest_away_ms: number;
  last_left_at: string;
  away_now: boolean;
  active_sessions: number;
  last_seen_at: string | null;
  risk_score: number;
  risk_level: RiskLevel;
  review_status: ReviewStatus;
};

type FullscreenEvent = {
  id: string;
  entry_id: string;
  kind: string;
  reason: string;
  left_at: string;
  returned_at: string | null;
  still_away: boolean;
  away_ms: number;
  problem_slot: number | null;
  metadata?: Record<string, unknown>;
  handle: string;
  entry_name: string;
  is_team: boolean;
  next_submission_seconds: number | null;
  next_submission_id: string | null;
  next_submission_verdict: string | null;
};

export type FullscreenData = {
  teams?: FullscreenTeam[];
  people: FullscreenPerson[];
  events: FullscreenEvent[];
  entrants: number;
  total: number;
  serverTime?: string;
};

export type FullscreenAlert = {
  count: number;
  latest: {
    id: string; kind: string; reason: string; left_at: string; returned_at: string | null;
    handle: string; entry_name: string; is_team: boolean; competition_id: string; title: string; run_kind: string;
  }[];
  serverTime: string;
};

type TimelineData = {
  entry: { id: string; display_name: string; is_team: boolean; members: string | null };
  events: FullscreenEvent[];
  submissions: {
    id: string; problem_slot: number; label: string | null; language_code: string; submitted_at: string;
    handle: string; status: string; verdict: string | null; passed_tests: number | null; total_tests: number | null; execution_time_ms: number | null;
  }[];
  sessions: {
    session_id: string; handle: string; ip_address: string; user_agent: string;
    first_seen_at: string; last_seen_at: string; active: boolean;
  }[];
  review: { status: ReviewStatus; note: string; updated_at?: string; updated_by_handle?: string };
};

type SimilarityResult = {
  threshold: number;
  submissions_scanned: number;
  pairs_compared: number;
  matches: {
    problem_slot: number; label: string; similarity: number;
    entry_a: string; handle_a: string; submission_a: string; language_a: string; lines_a: number;
    entry_b: string; handle_b: string; submission_b: string; language_b: string; lines_b: number;
  }[];
};

const BRIEF_MS = 5000, LONG_MS = 30000;
export const WHAT: Record<string, string> = {
  LEFT_FULLSCREEN: "Left full screen",
  LOST_FOCUS: "Used another window",
  TAB_HIDDEN: "Switched browser tab",
  FULLSCREEN_REFUSED: "Browser refused full screen",
  LARGE_PASTE: "Large external paste",
  SESSION_CONFLICT: "Multiple active sessions",
};
const CAUSE: Record<string, string> = {
  PAGE_RELOAD: "Page reload or closed tab",
  EXIT_BUTTON: "Exit button",
  TAB_SWITCH: "Switched tab / minimized",
  EXTERNAL_PASTE: "Pasted external code",
  MULTI_DEVICE: "Active on 2+ tabs/devices",
};

export function away(ms: number) {
  if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " s";
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function Length({ ms, still, point }: { ms: number; still?: boolean; point?: boolean }) {
  if (point) return <Badge tone="warn">Signal</Badge>;
  if (still) return <Badge tone="bad">Away now</Badge>;
  if (ms < BRIEF_MS) return <Badge>Brief</Badge>;
  if (ms < LONG_MS) return <Badge tone="warn">Noticeable</Badge>;
  return <Badge tone="bad">Long</Badge>;
}

function RiskBadge({ level, score }: { level: RiskLevel; score: number }) {
  const tone = level === "HIGH" ? "bad" : level === "MEDIUM" ? "warn" : "neutral";
  return <Badge tone={tone}>{level} · {score}</Badge>;
}

function ReviewBadge({ status }: { status?: ReviewStatus }) {
  if (!status || status === "UNREVIEWED") return <Badge tone="neutral">Unreviewed</Badge>;
  if (status === "FLAGGED") return <Badge tone="bad">Flagged</Badge>;
  if (status === "WATCHING") return <Badge tone="warn">Watching</Badge>;
  return <Badge tone="ok">Cleared</Badge>;
}

function eventDetail(e: FullscreenEvent, labels?: Record<number, string>): string {
  const base = CAUSE[e.reason] ?? WHAT[e.kind] ?? e.kind;
  const meta = e.metadata ?? {};
  if (e.kind === "LARGE_PASTE") {
    const lines = typeof meta.lines === "number" ? `${meta.lines} lines` : "";
    const chars = typeof meta.chars === "number" ? `${meta.chars} chars` : "";
    const prob = e.problem_slot != null ? ` on ${labels?.[e.problem_slot] ?? "#" + e.problem_slot}` : "";
    const detail = [lines, chars].filter(Boolean).join(", ");
    return `${base}${prob}${detail ? ` (${detail})` : ""}`;
  }
  if (e.kind === "SESSION_CONFLICT") {
    const count = typeof meta.activeSessions === "number" ? `${meta.activeSessions} active sessions` : "";
    return `${base}${count ? ` (${count})` : ""}`;
  }
  return base;
}

function InvestigationModal({ runId, entryId, ended, labels, onClose, onSaved }: {
  runId: string; entryId: string; ended: boolean; labels?: Record<number, string>; onClose: () => void; onSaved?: () => void;
}) {
  const tl = useData<TimelineData>(`/api/manage/runs/${runId}/fullscreen/entries/${entryId}`, 5000);
  const { busy, run } = useAction();
  const [status, setStatus] = useState<ReviewStatus | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);

  const activeStatus = status ?? tl.data?.review.status ?? "UNREVIEWED";
  const activeNote = note ?? tl.data?.review.note ?? "";

  const unified = useMemo(() => {
    if (!tl.data) return [];
    type Item =
      | { kind: "event"; at: number; event: FullscreenEvent }
      | { kind: "submission"; at: number; sub: TimelineData["submissions"][number] };
    const items: Item[] = [
      ...tl.data.events.map((event) => ({ kind: "event" as const, at: new Date(event.left_at).getTime(), event })),
      ...tl.data.submissions.map((sub) => ({ kind: "submission" as const, at: new Date(sub.submitted_at).getTime(), sub })),
    ];
    items.sort((a, b) => b.at - a.at);
    return items;
  }, [tl.data]);

  return (
    <Modal title={tl.data ? `Investigation · ${tl.data.entry.display_name}` : "Investigation"} onClose={onClose} size="xl">
      {!tl.data ? (tl.error ? <ErrorBox error={tl.error} /> : <Loading />) : (
        <div className="stack">
          {tl.data.entry.members && (
            <div className="small muted">Members: <strong>{tl.data.entry.members}</strong></div>
          )}

          <div className="card-flat stack" style={{ gap: "0.6rem" }}>
            <div className="row-between">
              <strong className="small">Jury triage</strong>
              <div className="row" style={{ gap: "0.4rem" }}>
                <ReviewBadge status={tl.data.review.status} />
                {tl.data.review.updated_by_handle && <span className="small muted">by @{tl.data.review.updated_by_handle}</span>}
              </div>
            </div>
            <div className="row" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
              {(["UNREVIEWED", "WATCHING", "CLEARED", "FLAGGED"] as ReviewStatus[]).map((st) => (
                <button key={st} type="button" className={"small" + (activeStatus === st ? " primary" : " ghost")} onClick={() => setStatus(st)}>
                  {st.charAt(0) + st.slice(1).toLowerCase()}
                </button>
              ))}
            </div>
            <textarea rows={2} placeholder="Jury note (e.g. checked laptop in room, browser notification, suspected external help…)" value={activeNote} onChange={(e) => setNote(e.target.value)} />
            <div>
              <button type="button" className="primary small" disabled={busy} onClick={() => run(async () => {
                await put(`/api/manage/runs/${runId}/fullscreen/entries/${entryId}/review`, { status: activeStatus, note: activeNote });
                tl.reload();
                onSaved?.();
              }, "Review saved")}>Save triage</button>
            </div>
          </div>

          <div className="stack" style={{ gap: "0.4rem" }}>
            <strong className="small">Sessions & devices ({tl.data.sessions.length})</strong>
            {tl.data.sessions.length === 0 ? <div className="small muted">No presence heartbeats recorded yet.</div> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Player</th><th>Status</th><th>IP address</th><th>First seen</th><th>Last seen</th><th>Browser</th></tr></thead>
                  <tbody>
                    {tl.data.sessions.map((s) => (
                      <tr key={s.session_id}>
                        <td className="small"><UserLink handle={s.handle} /></td>
                        <td>{s.active ? <Badge tone="ok">Online</Badge> : <Badge tone="neutral">Idle</Badge>}</td>
                        <td className="small mono">{s.ip_address || "–"}</td>
                        <td className="small mono">{timeOf(s.first_seen_at)}</td>
                        <td className="small mono">{timeOf(s.last_seen_at)}</td>
                        <td className="small muted" style={{ maxWidth: 240, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.user_agent}>{s.user_agent || "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="stack" style={{ gap: "0.4rem" }}>
            <strong className="small">Unified timeline ({unified.length} items)</strong>
            {unified.length === 0 ? <Empty>No events or submissions yet.</Empty> : (
              <div className="table-wrap" style={{ maxHeight: 360, overflowY: "auto" }}>
                <table>
                  <thead><tr><th>Time</th><th>Type</th><th>Player</th><th>Details</th><th className="right">Duration / Verdict</th></tr></thead>
                  <tbody>
                    {unified.map((item) => item.kind === "event" ? (
                      <tr key={"e-" + item.event.id}>
                        <td className="small mono">{timeOf(item.event.left_at)}</td>
                        <td><Badge tone={item.event.kind === "LARGE_PASTE" || item.event.kind === "SESSION_CONFLICT" ? "bad" : "warn"}>{WHAT[item.event.kind] ?? item.event.kind}</Badge></td>
                        <td className="small"><UserLink handle={item.event.handle} /></td>
                        <td className="small">{eventDetail(item.event, labels)}{item.event.returned_at && item.event.kind !== "LARGE_PASTE" && item.event.kind !== "SESSION_CONFLICT" ? ` · back ${timeOf(item.event.returned_at)}` : ""}</td>
                        <td className="right small mono">
                          {item.event.kind === "LARGE_PASTE" || item.event.kind === "SESSION_CONFLICT"
                            ? "—"
                            : item.event.still_away && !ended ? <Badge tone="bad">Away now ({away(Number(item.event.away_ms))})</Badge> : away(Number(item.event.away_ms))}
                        </td>
                      </tr>
                    ) : (
                      <tr key={"s-" + item.sub.id}>
                        <td className="small mono">{timeOf(item.sub.submitted_at)}</td>
                        <td><Badge tone="info">Submission</Badge></td>
                        <td className="small"><UserLink handle={item.sub.handle} /></td>
                        <td className="small">
                          <strong>Problem {item.sub.label ?? labels?.[item.sub.problem_slot] ?? item.sub.problem_slot}</strong> · {LANGUAGE_NAMES[item.sub.language_code] ?? item.sub.language_code}
                          {" "}<button type="button" className="ghost small" onClick={() => setOpenSub(item.sub.id)}>Source</button>
                        </td>
                        <td className="right"><Verdict status={item.sub.status} verdict={item.sub.verdict} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {openSub && <SubmissionModal id={openSub} onClose={() => setOpenSub(null)} />}
        </div>
      )}
    </Modal>
  );
}

export function FullscreenPanel({ runId, ended, data, labels, onRefresh }: {
  runId: string; ended: boolean; data?: FullscreenData; labels?: Record<number, string>; onRefresh?: () => void;
}) {
  const { busy, run } = useAction();
  const [view, setView] = useState<"teams" | "people" | "events" | "similarity">("teams");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "high" | "away" | "signals" | "flagged">("all");
  const [inspectEntry, setInspectEntry] = useState<string | null>(null);
  const [openSub, setOpenSub] = useState<string | null>(null);
  const [threshold, setThreshold] = useState(0.75);
  const [similarity, setSimilarity] = useState<SimilarityResult | null>(null);

  const teams = data?.teams ?? [];
  const people = data?.people ?? [];
  const events = data?.events ?? [];

  const q = search.trim().toLowerCase();
  const filteredTeams = useMemo(() => teams.filter((t) => {
    if (q && !(t.entry_name + " " + (t.members ?? "")).toLowerCase().includes(q)) return false;
    if (filter === "high") return t.risk_level === "HIGH";
    if (filter === "away") return t.away_now && !ended;
    if (filter === "signals") return Number(t.paste_count) > 0 || Number(t.conflict_count) > 0;
    if (filter === "flagged") return t.review_status === "FLAGGED" || t.review_status === "WATCHING";
    return true;
  }), [teams, q, filter, ended]);

  const filteredPeople = useMemo(() => people.filter((p) => {
    if (q && !(p.handle + " " + p.display_name + " " + p.entry_name).toLowerCase().includes(q)) return false;
    if (filter === "high") return p.risk_level === "HIGH";
    if (filter === "away") return p.away_now && !ended;
    if (filter === "signals") return Number(p.paste_count) > 0 || Number(p.conflict_count) > 0;
    if (filter === "flagged") return p.review_status === "FLAGGED" || p.review_status === "WATCHING";
    return true;
  }), [people, q, filter, ended]);

  const filteredEvents = useMemo(() => events.filter((e) => {
    if (q && !(e.handle + " " + e.entry_name).toLowerCase().includes(q)) return false;
    if (filter === "away") return e.still_away && !ended;
    if (filter === "signals") return e.kind === "LARGE_PASTE" || e.kind === "SESSION_CONFLICT";
    return true;
  }), [events, q, filter, ended]);

  if (!data) return <Loading />;

  const awayNow = people.filter((p) => p.away_now);
  const highRiskCount = teams.filter((t) => t.risk_level === "HIGH").length;
  const exitsTotal = people.reduce((sum, p) => sum + Number(p.left_count) + Number(p.tab_count ?? 0), 0);
  const pastesTotal = people.reduce((sum, p) => sum + Number(p.paste_count ?? 0), 0);
  const conflictsTotal = people.reduce((sum, p) => sum + Number(p.conflict_count ?? 0), 0);

  return (
    <div className="stack">
      <div className="row-between">
        <p className="small muted" style={{ margin: 0, maxWidth: 700 }}>
          Tracks fullscreen exits, tab switches, window focus loss, large external pastes, and multi-device sessions per team and per player. Use these signals to prioritize jury review—never as automatic proof.
        </p>
        <button className="small" disabled={busy || data.total === 0} onClick={() => run(() => download(`/api/manage/runs/${runId}/fullscreen/report.xlsx`, `monitoring-${runId.slice(0, 8)}.xlsx`))}>
          Download Excel
        </button>
      </div>

      <div className="grid fullscreen-stats">
        <Stat label="High risk" value={highRiskCount} tone={highRiskCount ? "bad" : undefined} hint={`of ${teams.length} with events`} />
        <Stat label="Away right now" value={ended ? "–" : awayNow.length} tone={!ended && awayNow.length ? "bad" : undefined} />
        <Stat label="Screen / tab exits" value={exitsTotal} hint={`${people.length} of ${data.entrants} players`} />
        <Stat label="External pastes" value={pastesTotal} tone={pastesTotal ? "warn" : undefined} />
        <Stat label="Multi-device alerts" value={conflictsTotal} tone={conflictsTotal ? "bad" : undefined} />
      </div>

      <div className="row-between" style={{ gap: "0.75rem", flexWrap: "wrap" }}>
        <div className="tabs" style={{ margin: 0 }}>
          <button className={view === "teams" ? "active" : ""} onClick={() => setView("teams")}>By team ({teams.length})</button>
          <button className={view === "people" ? "active" : ""} onClick={() => setView("people")}>By player ({people.length})</button>
          <button className={view === "events" ? "active" : ""} onClick={() => setView("events")}>Event log ({events.length})</button>
          <button className={view === "similarity" ? "active" : ""} onClick={() => setView("similarity")}>Code similarity</button>
        </div>
        {view !== "similarity" && (
          <div className="row" style={{ gap: "0.4rem", flexWrap: "wrap" }}>
            <input placeholder="Filter team or player…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ width: 200 }} />
            {(["all", "high", "away", "signals", "flagged"] as const).map((f) => (
              <button key={f} type="button" className={"small" + (filter === f ? " primary" : " ghost")} onClick={() => setFilter(f)}>
                {f === "all" ? "All" : f === "high" ? "High risk" : f === "away" ? "Away now" : f === "signals" ? "Pastes / Multi-device" : "Flagged"}
              </button>
            ))}
          </div>
        )}
      </div>

      {view === "teams" && (
        filteredTeams.length === 0 ? <Empty>No team or entrant incidents match this filter.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Team / Entrant</th><th>Risk</th><th className="right">Left FS</th><th className="right">Tabs</th>
                  <th className="right">Pastes</th><th className="right">Multi-dev</th><th className="right">Total away</th>
                  <th className="right">Longest</th><th>Review</th><th />
                </tr>
              </thead>
              <tbody>
                {filteredTeams.map((t) => (
                  <tr key={t.entry_id} className={t.away_now && !ended ? "fullscreen-away" : ""}>
                    <td>
                      <strong>{t.entry_name}</strong>{t.away_now && !ended && <> <Badge tone="bad">Away now</Badge></>}
                      {t.members && <div className="small muted">{t.members}</div>}
                    </td>
                    <td><RiskBadge level={t.risk_level} score={t.risk_score} /></td>
                    <td className="right mono">{t.left_count}</td>
                    <td className="right mono">{t.tab_count}</td>
                    <td className="right mono">{t.paste_count > 0 ? <strong>{t.paste_count}</strong> : 0}</td>
                    <td className="right mono">{t.conflict_count > 0 ? <strong>{t.conflict_count}</strong> : 0}</td>
                    <td className="right mono">{away(Number(t.total_away_ms))}</td>
                    <td className="right mono">{away(Number(t.longest_away_ms))}</td>
                    <td><ReviewBadge status={t.review_status} /></td>
                    <td className="right"><button type="button" className="small" onClick={() => setInspectEntry(t.entry_id)}>Timeline</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {view === "people" && (
        filteredPeople.length === 0 ? <Empty>No player incidents match this filter.</Empty> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Player</th><th>Team</th><th>Risk</th><th className="right">Left FS</th><th className="right">Tabs</th>
                  <th className="right">Focus</th><th className="right">Pastes</th><th className="right">Multi-dev</th>
                  <th className="right">Total away</th><th className="right">Longest</th><th>Last event</th><th />
                </tr>
              </thead>
              <tbody>
                {filteredPeople.map((p) => (
                  <tr key={p.handle} className={p.away_now && !ended ? "fullscreen-away" : ""}>
                    <td>
                      <strong><UserLink handle={p.handle} /></strong>
                      {p.away_now && !ended && <> <Badge tone="bad">Away now</Badge></>}
                      {p.active_sessions > 1 && <> <Badge tone="bad">{p.active_sessions} tabs</Badge></>}
                      <div className="small muted">{p.display_name}</div>
                    </td>
                    <td className="small">{p.is_team ? p.entry_name : "–"}</td>
                    <td><RiskBadge level={p.risk_level} score={p.risk_score} /></td>
                    <td className="right mono">{p.left_count}</td>
                    <td className="right mono">{p.tab_count}</td>
                    <td className="right mono">{p.focus_count}</td>
                    <td className="right mono">{p.paste_count > 0 ? <strong>{p.paste_count}</strong> : 0}</td>
                    <td className="right mono">{p.conflict_count > 0 ? <strong>{p.conflict_count}</strong> : 0}</td>
                    <td className="right mono">{away(Number(p.total_away_ms))}</td>
                    <td className="right mono">{away(Number(p.longest_away_ms))}</td>
                    <td className="small mono">{timeOf(p.last_left_at)}</td>
                    <td className="right"><button type="button" className="small" onClick={() => setInspectEntry(p.entry_id)}>Timeline</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {view === "events" && (
        filteredEvents.length === 0 ? <Empty>No events match this filter.</Empty> : (
          <div className="table-wrap fullscreen-events">
            <table>
              <thead>
                <tr>
                  <th>Left at</th><th>Back at</th><th className="right">Away</th><th>Severity</th>
                  <th>Player</th><th>Team</th><th>What happened</th>
                  <th className="right" title="How soon the next submission arrived after returning.">Next submission</th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.map((e) => {
                  const isPoint = e.kind === "LARGE_PASTE" || e.kind === "SESSION_CONFLICT";
                  return (
                    <tr key={e.id}>
                      <td className="small mono">{timeOf(e.left_at)}</td>
                      <td className="small mono">{isPoint ? "–" : e.returned_at ? timeOf(e.returned_at) : e.still_away && !ended ? "–" : "Never"}</td>
                      <td className="right mono">{isPoint ? "–" : away(Number(e.away_ms))}</td>
                      <td><Length ms={Number(e.away_ms)} still={e.still_away && !ended} point={isPoint} /></td>
                      <td className="small"><UserLink handle={e.handle} /></td>
                      <td className="small">{e.is_team ? e.entry_name : "–"}</td>
                      <td className="small">{eventDetail(e, labels)}</td>
                      <td className="right small mono">
                        {e.next_submission_seconds == null ? "–" : (
                          <button type="button" className="ghost small" onClick={() => e.next_submission_id && setOpenSub(e.next_submission_id)}>
                            {e.next_submission_seconds < 60 ? e.next_submission_seconds + " s" : Math.round(e.next_submission_seconds / 60) + " min"}
                            {e.next_submission_verdict ? ` · ${e.next_submission_verdict === "ACCEPTED" ? "AC" : e.next_submission_verdict.slice(0, 3)}` : ""}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      {view === "similarity" && (
        <div className="stack">
          <div className="row" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
            <label className="small muted">Minimum similarity:</label>
            <select value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} style={{ width: "auto" }}>
              <option value={0.65}>65%</option>
              <option value={0.75}>75% (recommended)</option>
              <option value={0.85}>85%</option>
              <option value={0.9}>90%</option>
            </select>
            <button type="button" className="primary small" disabled={busy} onClick={() => run(async () => {
              const res = await get<SimilarityResult>(`/api/manage/runs/${runId}/similarity?threshold=${threshold}`);
              setSimilarity(res);
            })}>Run similarity scan</button>
            {similarity && (
              <span className="small muted">
                Scanned {similarity.submissions_scanned} accepted submissions ({similarity.pairs_compared} pairs compared) · {similarity.matches.length} matches ≥ {similarity.threshold}%
              </span>
            )}
          </div>
          {similarity && (
            similarity.matches.length === 0 ? <Empty>No accepted submission pairs exceeded {similarity.threshold}% token similarity.</Empty> : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>Problem</th><th className="right">Similarity</th><th>Submission A</th><th>Submission B</th></tr>
                  </thead>
                  <tbody>
                    {similarity.matches.map((m, idx) => (
                      <tr key={idx}>
                        <td><strong>{m.label}</strong></td>
                        <td className="right mono"><Badge tone={m.similarity >= 90 ? "bad" : "warn"}>{m.similarity}%</Badge></td>
                        <td className="small">
                          <strong>{m.entry_a}</strong> (@{m.handle_a}) · {LANGUAGE_NAMES[m.language_a] ?? m.language_a} ({m.lines_a}L)
                          {" "}<button type="button" className="ghost small" onClick={() => setOpenSub(m.submission_a)}>View</button>
                        </td>
                        <td className="small">
                          <strong>{m.entry_b}</strong> (@{m.handle_b}) · {LANGUAGE_NAMES[m.language_b] ?? m.language_b} ({m.lines_b}L)
                          {" "}<button type="button" className="ghost small" onClick={() => setOpenSub(m.submission_b)}>View</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </div>
      )}

      {inspectEntry && (
        <InvestigationModal runId={runId} entryId={inspectEntry} ended={ended} labels={labels} onClose={() => setInspectEntry(null)} onSaved={onRefresh} />
      )}
      {openSub && <SubmissionModal id={openSub} onClose={() => setOpenSub(null)} />}
    </div>
  );
}

const SEEN_KEY = "cp.fullscreen.alerts.seen";
const readSeen = () => { try { return localStorage.getItem(SEEN_KEY); } catch { return null; } };

/** The control room's warning: red and shaking until an organizer has looked at it. */
export function useFullscreenAlerts(enabled: boolean) {
  const [seen, setSeen] = useState(readSeen);
  const alerts = useData<FullscreenAlert>(enabled ? "/api/manage/fullscreen/alerts" + (seen ? "?after=" + encodeURIComponent(seen) : "") : null, 5000);
  const dismiss = () => {
    const now = alerts.data?.serverTime ?? new Date().toISOString();
    try { localStorage.setItem(SEEN_KEY, now); } catch { /* it just stays for this session */ }
    setSeen(now);
    alerts.setData(undefined);
  };
  return { data: alerts.data, error: alerts.error, dismiss };
}

export function FullscreenAlertBanner({ alert, onDismiss }: { alert: FullscreenAlert; onDismiss: () => void }) {
  const latest = alert.latest[0];
  if (!latest) return null;
  return (
    <div className="fullscreen-alert" role="alert">
      <div style={{ minWidth: 0 }}>
        <strong>⚠ {alert.count} monitoring warning{alert.count === 1 ? "" : "s"}</strong>
        <ul>
          {alert.latest.slice(0, 3).map((a) => (
            <li key={a.id}>
              <strong><UserLink handle={a.handle} className="quiet" /></strong>{a.is_team ? ` (${a.entry_name})` : ""}: {CAUSE[a.reason] ?? WHAT[a.kind] ?? a.kind} at {timeOf(a.left_at)}
              {a.kind === "LARGE_PASTE" || a.kind === "SESSION_CONFLICT" ? "" : a.returned_at ? ", now back" : ", still away"}
              <span className="fullscreen-alert-contest"> · {a.title}{a.run_kind === "REHEARSAL" ? " (rehearsal)" : ""}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="row" style={{ flexShrink: 0 }}>
        <a className="btn small primary" href={`#/admin/contests/${latest.competition_id}?tab=fullscreen`}>Open monitor</a>
        <button className="small ghost" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  );
}
