import { useState } from "react";
import { navigate, useAuth, useData, useServerClock } from "../app";
import { SCORING_INFO } from "../components/Standings";
import { themeStyle } from "../contestTheme";
import { Badge, CONTEST_FORMAT_LABEL, Empty, ErrorBox, LiveDot, Loading, clock, formatDuration, when } from "../ui";

type ContestFormat = "STANDARD" | "BASIC" | "WARMUP";
type Competition = {
  id: string; slug: string; title: string; status: string; run_id: string; starts_at: string; ends_at: string; manual_start?: boolean;
  mode?: string; scoring_system?: keyof typeof SCORING_INFO; max_team_size?: number; problem_count?: number; entrant_count?: number;
  contest_format?: ContestFormat; require_fullscreen?: boolean; cover_url?: string | null; theme?: string | null;
};
type MyRun = {
  run_id: string; kind: string; status: string; starts_at: string; ends_at: string; manual_start?: boolean;
  title: string; competition_id: string; submissions_paused: boolean; contest_format?: ContestFormat;
  entry_name?: string; members?: string | null; team_id?: string | null;
};

export function runPhase(now: number, start: string, end: string, status?: string, pausedAt?: string | null) {
  if (status === "FINISHED" || status === "ARCHIVED") return { phase: "ended" as const, ms: 0 };
  const s = new Date(start).getTime(), e = new Date(end).getTime();
  if (pausedAt) return { phase: "live" as const, ms: Math.max(0, e - new Date(pausedAt).getTime()) };
  if (now < s) return { phase: "upcoming" as const, ms: s - now };
  if (now < e) return { phase: "live" as const, ms: e - now };
  return { phase: "ended" as const, ms: 0 };
}

export function PhaseBadge({ phase, ms, manualStart }: { phase: string; ms: number; manualStart?: boolean }) {
  if (phase === "live") return <Badge tone="ok">LIVE · {clock(ms)} left</Badge>;
  if (phase === "upcoming") return <Badge tone="info">{manualStart ? "Registration open" : `Starts in ${clock(ms)}`}</Badge>;
  return <Badge>Ended</Badge>;
}

const duration = (c: { starts_at: string; ends_at: string }) =>
  formatDuration(Math.max(60, Math.round((new Date(c.ends_at).getTime() - new Date(c.starts_at).getTime()) / 1000)));

const FORMAT_STYLE: Record<ContestFormat, { borderColor?: string; color?: string }> = {
  BASIC: { borderColor: "var(--ok)", color: "var(--ok)" },
  WARMUP: { borderColor: "#35c7e8", color: "#35c7e8" },
  STANDARD: {},
};

const SPOTLIGHT_KEY = "cp.home.spotlight";
const readSpotlight = () => { try { return localStorage.getItem(SPOTLIGHT_KEY); } catch { return null; } };

function SpotlightCard({ c, now, myRun, organizer }: { c: Competition; now: number; myRun?: MyRun; organizer: boolean }) {
  const registered = Boolean(myRun);
  const p = runPhase(now, c.starts_at, c.ends_at, c.status);
  const total = Math.max(1, new Date(c.ends_at).getTime() - new Date(c.starts_at).getTime());
  const enter = p.phase === "live" && registered;
  const waitingManual = Boolean(c.manual_start && p.phase === "upcoming");
  const fmt: ContestFormat = c.contest_format ?? "STANDARD";

  return (
    <section className={"card contest-spotlight rise " + p.phase} style={themeStyle(c.theme)}>
      <div className="spotlight-media">
        {c.cover_url ? (
          <img src={c.cover_url} alt="" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />
        ) : (
          <div className="spotlight-fallback">
            <span className="eyebrow">{CONTEST_FORMAT_LABEL[fmt] ?? "Competition"}</span>
            <h2>{c.title}</h2>
          </div>
        )}
        <div className="spotlight-media-badge">
          {p.phase === "live" ? (
            <span className="tag live"><LiveDot /> Live now</span>
          ) : waitingManual ? (
            <span className="tag" style={{ borderColor: "#35c7e8", color: "#35c7e8", background: "rgba(5, 22, 30, 0.85)" }}>Registration open</span>
          ) : p.phase === "upcoming" ? (
            <span className="tag" style={{ background: "rgba(5, 22, 30, 0.85)" }}>Upcoming</span>
          ) : (
            <span className="tag" style={{ background: "rgba(5, 22, 30, 0.85)" }}>Finished</span>
          )}
        </div>
      </div>

      <div className="spotlight-body">
        <div className="stack" style={{ gap: "0.45rem" }}>
          <div className="row" style={{ gap: "0.35rem", flexWrap: "wrap" }}>
            <span className="tag" style={FORMAT_STYLE[fmt]}>{CONTEST_FORMAT_LABEL[fmt] ?? "Normal"}</span>
            {c.scoring_system && <span className="tag scoring">{SCORING_INFO[c.scoring_system]?.name}</span>}
            {c.mode && <span className="tag">{c.mode === "TEAM" ? `Teams of ≤${c.max_team_size}` : "Individual"}</span>}
            {registered && <span className="tag" style={{ color: "var(--ok)", borderColor: "var(--ok)" }}>✓ Registered{myRun?.entry_name && c.mode === "TEAM" ? ` · ${myRun.entry_name}` : ""}</span>}
          </div>
          <h1 className="spotlight-title">{c.title}</h1>
        </div>

        <div className="spotlight-clock-box">
          {p.phase === "ended" ? (
            <div className="small muted">Ended {when(c.ends_at)}</div>
          ) : waitingManual ? (
            <div>
              <div className="small muted">Start time</div>
              <div className="spotlight-manual-msg">Waiting for organizer to start</div>
            </div>
          ) : (
            <div>
              <div className="small muted">{p.phase === "live" ? "Time remaining" : "Starts in"}</div>
              <div className="spotlight-clock">{clock(p.ms)}</div>
              {p.phase === "live" && <div className="bar" style={{ marginTop: 8 }}><div style={{ width: Math.min(100, (100 * (total - p.ms)) / total) + "%" }} /></div>}
            </div>
          )}
        </div>

        <div className="meta-row">
          <span>{waitingManual ? "📢 Opens when organizer starts" : `🗓 ${when(c.starts_at)}`}</span>
          <span>⏱ {duration(c)}</span>
          {c.problem_count != null && <span>▤ {c.problem_count} problems</span>}
          {c.entrant_count != null && <span>👥 {c.entrant_count} {c.mode === "TEAM" ? "teams" : "entrants"}</span>}
        </div>

        <div className="spotlight-actions">
          <a className={"btn" + (enter || (p.phase === "upcoming" && !registered) || p.phase === "live" ? " primary" : "")} href={(enter ? "#/arena/" : "#/run/") + c.run_id}>
            {enter ? "Enter arena ▸" : p.phase === "ended" ? "Results & scoreboard" : registered ? "Open lobby ▸" : p.phase === "live" ? "Join now ▸" : "Register now ▸"}
          </a>
          {organizer && (
            <>
              <a className="btn" href={"#/admin/contests/" + c.id}>{p.phase === "live" ? "Monitor" : "Manage"}</a>
              <a className="btn ghost" href={"#/arena/" + c.run_id}>Preview arena</a>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function ContestCard({ c, now, registered, organizer, onPin }: {
  c: Competition; now: number; registered: boolean; organizer: boolean; onPin?: () => void;
}) {
  const p = runPhase(now, c.starts_at, c.ends_at, c.status);
  const total = Math.max(1, new Date(c.ends_at).getTime() - new Date(c.starts_at).getTime());
  const enter = p.phase === "live" && registered;
  const waitingManual = Boolean(c.manual_start && p.phase === "upcoming");
  const fmt: ContestFormat = c.contest_format ?? "STANDARD";
  const hasCover = Boolean(c.cover_url || c.theme);
  const body = (
    <>
      <div className="contest-top">
        <div className="stack" style={{ gap: "0.3rem" }}>
          <h3>{c.title}</h3>
          <div className="row" style={{ gap: "0.3rem" }}>
            <span className="tag" style={FORMAT_STYLE[fmt]}>{CONTEST_FORMAT_LABEL[fmt] ?? "Normal"}</span>
            {c.scoring_system && <span className="tag scoring">{SCORING_INFO[c.scoring_system]?.name}</span>}
            {c.mode && <span className="tag">{c.mode === "TEAM" ? `Teams of ≤${c.max_team_size}` : "Individual"}</span>}
            {registered && <span className="tag" style={{ color: "var(--ok)", borderColor: "var(--ok)" }}>Registered</span>}
          </div>
        </div>
        {p.phase === "live" ? <span className="tag live">● Live</span> : waitingManual ? <span className="tag" style={{ borderColor: "#35c7e8", color: "#35c7e8" }}>Registration open</span> : p.phase === "upcoming" ? <span className="tag">Upcoming</span> : <span className="tag">Finished</span>}
      </div>
      {p.phase === "ended" ? (
        <div className="small muted">Ended {when(c.ends_at)}</div>
      ) : waitingManual ? (
        <div>
          <div className="small muted">Start time</div>
          <div style={{ fontWeight: 700, fontSize: "1.05rem", color: "#35c7e8", marginTop: "0.15rem" }}>Waiting for organizer to start</div>
        </div>
      ) : (
        <div>
          <div className="small muted">{p.phase === "live" ? "Time left" : "Starts in"}</div>
          <div className="big-clock">{clock(p.ms)}</div>
          {p.phase === "live" && <div className="bar" style={{ marginTop: 6 }}><div style={{ width: (100 * (total - p.ms)) / total + "%" }} /></div>}
        </div>
      )}
      <div className="meta-row">
        <span>{waitingManual ? "📢 Starts when organizer opens" : `🗓 ${when(c.starts_at)}`}</span><span>⏱ {duration(c)}</span>
        {c.problem_count != null && <span>▤ {c.problem_count} problems</span>}
        {c.entrant_count != null && <span>👥 {c.entrant_count} {c.mode === "TEAM" ? "teams" : "entrants"}</span>}
      </div>
      <div className="contest-card-actions">
        <a className={"btn" + (enter || (p.phase === "upcoming" && !registered) ? " primary" : "")} href={(enter ? "#/arena/" : "#/run/") + c.run_id}>
          {enter ? "Enter arena ▸" : p.phase === "ended" ? "Results & scoreboard" : registered ? "Open lobby" : p.phase === "live" ? "Join now" : "Register"}
        </a>
        {organizer && <a className="btn" href={"#/admin/contests/" + c.id}>Manage</a>}
        {organizer && onPin && <button type="button" className="btn ghost small" onClick={onPin} title="Feature this contest at the top">Spotlight</button>}
      </div>
    </>
  );
  return (
    <div className={"card hover contest-card rise " + p.phase + (hasCover ? " has-cover" : "")} style={hasCover ? themeStyle(c.theme) : undefined}>
      {hasCover && (
        <div className="contest-cover-wrap">
          {c.cover_url && <img src={c.cover_url} alt="" loading="lazy" onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = "none"; }} />}
        </div>
      )}
      {hasCover ? <div className="contest-body">{body}</div> : body}
    </div>
  );
}

export default function Home() {
  const { me, organizer } = useAuth();
  const competitions = useData<Competition[]>("/api/competitions", 30000);
  const mine = useData<MyRun[]>("/api/me/runs", 30000);
  const now = useServerClock();
  const [filter, setFilter] = useState<"all" | "live" | "upcoming" | "ended">("all");
  const [kindFilter, setKindFilter] = useState<"ALL" | ContestFormat>("ALL");
  const [pinnedId, setPinnedId] = useState<string | null>(readSpotlight);

  const myByRun = new Map((mine.data ?? []).map((r) => [r.run_id, r]));
  const all = competitions.data ?? [];
  const phaseOf = (c: Competition) => runPhase(now, c.starts_at, c.ends_at, c.status).phase;

  const allLive = all.filter((c) => phaseOf(c) === "live");
  const allUpcoming = all.filter((c) => phaseOf(c) === "upcoming").sort((a, b) => (a.manual_start ? 0 : 1) - (b.manual_start ? 0 : 1) || a.starts_at.localeCompare(b.starts_at));
  const allEnded = all.filter((c) => phaseOf(c) === "ended");

  // Featured Spotlight: pinned by organizer (if still present), otherwise first live, then next upcoming, then latest finished.
  const spotlight = (pinnedId ? all.find((c) => c.id === pinnedId) : undefined) ?? allLive[0] ?? allUpcoming[0] ?? allEnded[0] ?? null;
  const others = spotlight ? all.filter((c) => c.id !== spotlight.id) : [];

  const byKind = kindFilter === "ALL" ? others : others.filter((c) => (c.contest_format ?? "STANDARD") === kindFilter);
  const live = byKind.filter((c) => phaseOf(c) === "live");
  const upcoming = byKind.filter((c) => phaseOf(c) === "upcoming");
  const ended = byKind.filter((c) => phaseOf(c) === "ended");
  const shown = filter === "live" ? live : filter === "upcoming" ? upcoming : filter === "ended" ? ended : [...live, ...upcoming, ...ended];

  // Rehearsals and private contests the user entered are not in the public list.
  const privateActive = (mine.data ?? []).filter((r) => !all.some((c) => c.run_id === r.run_id) && runPhase(now, r.starts_at, r.ends_at, r.status).phase !== "ended");
  const countOfKind = (k: ContestFormat) => others.filter((c) => (c.contest_format ?? "STANDARD") === k).length;
  const presentKinds = (["BASIC", "WARMUP", "STANDARD"] as ContestFormat[]).filter((k) => countOfKind(k) > 0);

  const pinContest = (id: string) => {
    setPinnedId(id);
    try { localStorage.setItem(SPOTLIGHT_KEY, id); } catch { /* ignore */ }
  };

  return (
    <main className="page">
      <header className="home-topbar">
        <div className="stack" style={{ gap: "0.15rem" }}>
          <div className="eyebrow" style={{ color: "#35c7e8", margin: 0 }}>Welcome back, {me?.display_name}</div>
          <div className="row small muted" style={{ gap: "0.75rem" }}>
            <span><strong>{allLive.length}</strong> live</span>
            <span>·</span>
            <span><strong>{allUpcoming.length}</strong> upcoming</span>
            <span>·</span>
            <span><strong>{(mine.data ?? []).length}</strong> entered</span>
          </div>
        </div>
        <div className="row" style={{ gap: "0.5rem" }}>
          {organizer && <button className="primary small" onClick={() => navigate("/admin/contests/new")}>+ New contest</button>}
          {organizer && <a className="btn small ghost" href="#/admin/contests">Manage all</a>}
        </div>
      </header>

      <ErrorBox error={competitions.error} />

      {competitions.loading ? (
        <Loading />
      ) : !spotlight ? (
        <Empty>
          No public contests yet. {organizer ? <button className="primary small" style={{ marginLeft: "0.5rem" }} onClick={() => navigate("/admin/contests/new")}>Create your first contest</button> : "Check back soon!"}
        </Empty>
      ) : (
        <>
          <SpotlightCard c={spotlight} now={now} myRun={myByRun.get(spotlight.run_id)} organizer={organizer} />

          <section className="readiness-strip">
            <div className="card-flat readiness-tile">
              <div>
                <div className="eyebrow" style={{ margin: 0 }}>Your status</div>
                <strong>
                  {myByRun.has(spotlight.run_id)
                    ? `Registered for ${spotlight.title}`
                    : spotlight.mode === "TEAM"
                      ? "Form or join a team to compete"
                      : "Ready to register"}
                </strong>
              </div>
              {spotlight.mode === "TEAM" ? (
                <a className="btn small" href="#/teams">My teams</a>
              ) : (
                <a className="btn small" href={"#/run/" + spotlight.run_id}>{myByRun.has(spotlight.run_id) ? "Open lobby" : "Register"}</a>
              )}
            </div>
            <div className="card-flat readiness-tile">
              <div>
                <div className="eyebrow" style={{ margin: 0 }}>Warm up</div>
                <strong>Practice problems before start</strong>
              </div>
              <a className="btn small" href="#/practice">Problem Set</a>
            </div>
            <div className="card-flat readiness-tile">
              <div>
                <div className="eyebrow" style={{ margin: 0 }}>Rankings</div>
                <strong>See top coders &amp; ratings</strong>
              </div>
              <a className="btn small" href="#/leaderboard">Leaderboard</a>
            </div>
          </section>
        </>
      )}

      {privateActive.length > 0 && (
        <section style={{ marginTop: "1.75rem" }}>
          <div className="section-title"><h2>Your private sessions</h2><span className="count">{privateActive.length}</span></div>
          <div className="contest-grid">
            {privateActive.map((r) => {
              const p = runPhase(now, r.starts_at, r.ends_at, r.status);
              return (
                <div key={r.run_id} className="card hover contest-card">
                  <div className="contest-top"><h3>{r.title}</h3>{r.kind === "REHEARSAL" && <span className="tag">Rehearsal</span>}</div>
                  <PhaseBadge {...p} manualStart={r.manual_start} />
                  <a className={"btn" + (p.phase === "live" ? " primary" : "")} href={(p.phase === "live" ? "#/arena/" : "#/run/") + r.run_id}>{p.phase === "live" ? "Enter arena ▸" : "Open lobby"}</a>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {others.length > 0 && (
        <section style={{ marginTop: "2rem" }}>
          <div className="row-between" style={{ marginBottom: "0.85rem", gap: "0.75rem", flexWrap: "wrap" }}>
            <div className="section-title" style={{ margin: 0 }}><h2>More contests</h2><span className="count">{byKind.length}</span></div>
            <div className="row" style={{ gap: "0.6rem", flexWrap: "wrap" }}>
              {presentKinds.length > 1 && (
                <div className="filters" role="group" aria-label="Contest category">
                  <button className={kindFilter === "ALL" ? "active" : ""} onClick={() => setKindFilter("ALL")}>All ({others.length})</button>
                  {presentKinds.map((k) => (
                    <button key={k} className={kindFilter === k ? "active" : ""} onClick={() => setKindFilter(k)}>
                      {CONTEST_FORMAT_LABEL[k] ?? k} ({countOfKind(k)})
                    </button>
                  ))}
                </div>
              )}
              {(live.length > 0 || upcoming.length > 0) && ended.length > 0 && (
                <div className="filters" role="group" aria-label="Contest status">
                  <button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>All</button>
                  {live.length > 0 && <button className={filter === "live" ? "active" : ""} onClick={() => setFilter("live")}>Live ({live.length})</button>}
                  {upcoming.length > 0 && <button className={filter === "upcoming" ? "active" : ""} onClick={() => setFilter("upcoming")}>Upcoming ({upcoming.length})</button>}
                  <button className={filter === "ended" ? "active" : ""} onClick={() => setFilter("ended")}>Finished ({ended.length})</button>
                </div>
              )}
            </div>
          </div>
          {shown.length === 0 ? (
            <Empty>No contest matches these filters.</Empty>
          ) : (
            <div className="contest-grid">
              {shown.map((c) => (
                <ContestCard key={c.id} c={c} now={now} registered={myByRun.has(c.run_id)} organizer={organizer} onPin={() => pinContest(c.id)} />
              ))}
            </div>
          )}
        </section>
      )}

      <p className="small muted" style={{ marginTop: "1.5rem" }}>Times follow the server clock so every laptop stays in sync.</p>
    </main>
  );
}
