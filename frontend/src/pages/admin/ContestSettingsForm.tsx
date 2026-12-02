import { useMemo, useState } from "react";
import { patch } from "../../api";
import { useAction } from "../../app";
import { LanguagePicker } from "../../components/LanguagePicker";
import { Badge, Field, formatDuration } from "../../ui";

export type ContestFormat = "STANDARD" | "BASIC" | "WARMUP";
export type ScoringSystem = "ICPC" | "IOI" | "CODEFORCES" | "ATCODER";

export type ContestSettingsVersion = {
  duration_seconds: number;
  mode: string;
  max_team_size?: number;
  freeze_before_end_seconds: number;
  wrong_attempt_penalty_seconds: number;
  penalize_compilation_errors?: boolean;
  scoring_system?: ScoringSystem;
  contest_format?: ContestFormat;
  publish_to_practice?: boolean;
  require_fullscreen?: boolean;
};

type FormState = {
  format: ContestFormat;
  mode: "INDIVIDUAL" | "TEAM";
  maxTeamSize: number;
  scoring: ScoringSystem;
  days: number;
  hours: number;
  minutes: number;
  freezeMinutes: number;
  penaltyMinutes: number;
  penalizeCE: boolean;
  publishToPractice: boolean;
  requireFullscreen: boolean;
  languages: string[];
};

const DURATION_PRESETS: { label: string; d: number; h: number; m: number }[] = [
  { label: "1h", d: 0, h: 1, m: 0 },
  { label: "2h", d: 0, h: 2, m: 0 },
  { label: "3h", d: 0, h: 3, m: 0 },
  { label: "5h", d: 0, h: 5, m: 0 },
];

function initialState(v: ContestSettingsVersion, languages: string[]): FormState {
  const totalMin = Math.max(1, Math.round(v.duration_seconds / 60));
  return {
    format: (v.contest_format ?? "STANDARD") as ContestFormat,
    mode: v.mode === "TEAM" ? "TEAM" : "INDIVIDUAL",
    maxTeamSize: Math.max(1, Math.min(10, v.max_team_size ?? 3)),
    scoring: (v.scoring_system ?? "ICPC") as ScoringSystem,
    days: Math.floor(totalMin / 1440),
    hours: Math.floor((totalMin % 1440) / 60),
    minutes: totalMin % 60,
    freezeMinutes: Math.max(0, Math.round(v.freeze_before_end_seconds / 60)),
    penaltyMinutes: Math.max(0, Math.round(v.wrong_attempt_penalty_seconds / 60)),
    penalizeCE: Boolean(v.penalize_compilation_errors),
    publishToPractice: Boolean(v.publish_to_practice),
    requireFullscreen: Boolean(v.require_fullscreen ?? (v.contest_format !== "WARMUP")),
    languages: [...languages].sort(),
  };
}

export function ContestSettingsForm({
  contestId,
  version,
  languages,
  hasRegistrations,
  onSaved,
}: {
  contestId: string;
  version: ContestSettingsVersion;
  languages: string[];
  hasRegistrations: boolean;
  onSaved: () => void;
}) {
  const baseline = useMemo(() => initialState(version, languages), [version, languages]);
  const [f, setF] = useState<FormState>(baseline);
  const { busy, run } = useAction();

  const durationSeconds = Math.max(60, f.days * 86400 + f.hours * 3600 + f.minutes * 60);
  const freezeSeconds = Math.min(Math.max(0, f.freezeMinutes) * 60, durationSeconds - 1);
  const dirty = JSON.stringify({ ...f, languages: [...f.languages].sort() }) !== JSON.stringify(baseline);
  const invalidLanguages = f.languages.length === 0;

  return (
    <form
      className="stack"
      style={{ gap: "1.15rem" }}
      onSubmit={(e) => {
        e.preventDefault();
        if (invalidLanguages) return;
        run(async () => {
          await patch("/api/manage/competitions/" + contestId, {
            format: f.format,
            mode: f.mode,
            maxTeamSize: f.mode === "TEAM" ? f.maxTeamSize : 1,
            scoringSystem: f.scoring,
            durationSeconds,
            freezeBeforeEndSeconds: freezeSeconds,
            wrongAttemptPenaltySeconds: Math.max(0, f.penaltyMinutes) * 60,
            penalizeCompilationErrors: f.penalizeCE,
            publishToPractice: f.publishToPractice,
            requireFullscreen: f.requireFullscreen,
            languages: f.languages,
          });
          onSaved();
        }, "Contest configuration saved");
      }}
    >
      <div className="row-between" style={{ gap: "0.75rem", flexWrap: "wrap" }}>
        <div className="row" style={{ gap: "0.5rem" }}>
          <h3 style={{ margin: 0 }}>Contest configuration</h3>
          {dirty && <Badge tone="warn">Unsaved changes</Badge>}
        </div>
        <span className="small muted">Total duration: <strong>{formatDuration(durationSeconds)}</strong></span>
      </div>

      {/* Section 1: Format & Participation */}
      <div className="card-flat stack" style={{ gap: "0.75rem" }}>
        <strong className="small">Format &amp; participation</strong>
        <div className="grid grid-3">
          <Field label="Category">
            <select value={f.format} onChange={(e) => setF({ ...f, format: e.target.value as ContestFormat })}>
              <option value="BASIC">Basic</option>
              <option value="WARMUP">Warmup</option>
              <option value="STANDARD">Normal</option>
            </select>
          </Field>
          <Field
            label="Participation mode"
            hint={hasRegistrations ? "Locked because participants have already registered." : undefined}
          >
            <select
              value={f.mode}
              disabled={hasRegistrations}
              onChange={(e) => setF({ ...f, mode: e.target.value as "INDIVIDUAL" | "TEAM" })}
            >
              <option value="INDIVIDUAL">Individual</option>
              <option value="TEAM">Teams</option>
            </select>
          </Field>
          {f.mode === "TEAM" ? (
            <Field label="Max team size (1–10)">
              <input
                type="number"
                min={1}
                max={10}
                value={f.maxTeamSize}
                onChange={(e) => setF({ ...f, maxTeamSize: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })}
              />
            </Field>
          ) : (
            <div />
          )}
        </div>
      </div>

      {/* Section 2: Timing & Scoring */}
      <div className="card-flat stack" style={{ gap: "0.75rem" }}>
        <div className="row-between" style={{ gap: "0.5rem", flexWrap: "wrap" }}>
          <strong className="small">Timing &amp; scoring</strong>
          <div className="row" style={{ gap: "0.3rem" }}>
            <span className="small muted">Quick duration:</span>
            {DURATION_PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                className="ghost small"
                onClick={() => setF({ ...f, days: p.d, hours: p.h, minutes: p.m })}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-2">
          <Field label="Duration (days / hours / min)">
            <div className="row" style={{ flexWrap: "nowrap", gap: "0.3rem" }}>
              <input type="number" min={0} max={60} value={f.days} onChange={(e) => setF({ ...f, days: Math.max(0, Number(e.target.value) || 0) })} aria-label="Days" />
              <span className="small muted">d</span>
              <input type="number" min={0} max={23} value={f.hours} onChange={(e) => setF({ ...f, hours: Math.max(0, Math.min(23, Number(e.target.value) || 0)) })} aria-label="Hours" />
              <span className="small muted">h</span>
              <input type="number" min={0} max={59} value={f.minutes} onChange={(e) => setF({ ...f, minutes: Math.max(0, Math.min(59, Number(e.target.value) || 0)) })} aria-label="Minutes" />
              <span className="small muted">m</span>
            </div>
          </Field>
          <Field label="Scoring system">
            <select value={f.scoring} onChange={(e) => setF({ ...f, scoring: e.target.value as ScoringSystem })}>
              <option value="ICPC">ICPC (solved count + penalty)</option>
              <option value="IOI">IOI (partial test points)</option>
              <option value="CODEFORCES">Codeforces (decaying points)</option>
              <option value="ATCODER">AtCoder (points + last solve time)</option>
            </select>
          </Field>
        </div>
        <div className="grid grid-2">
          <Field label="Scoreboard freeze before end (min)" hint="0 disables the scoreboard freeze.">
            <input type="number" min={0} value={f.freezeMinutes} onChange={(e) => setF({ ...f, freezeMinutes: Math.max(0, Number(e.target.value) || 0) })} />
          </Field>
          {f.scoring === "ICPC" ? (
            <Field label="Penalty per wrong submission (min)">
              <input type="number" min={0} value={f.penaltyMinutes} onChange={(e) => setF({ ...f, penaltyMinutes: Math.max(0, Number(e.target.value) || 0) })} />
            </Field>
          ) : (
            <div />
          )}
        </div>
        {f.scoring !== "IOI" && (
          <label className="check small">
            <input type="checkbox" checked={f.penalizeCE} onChange={(e) => setF({ ...f, penalizeCE: e.target.checked })} />
            Count compilation errors as penalized wrong attempts
          </label>
        )}
      </div>

      {/* Section 3: Languages & Arena Rules */}
      <div className="card-flat stack" style={{ gap: "0.75rem" }}>
        <strong className="small">Allowed languages &amp; arena rules</strong>
        <LanguagePicker value={f.languages} onChange={(langs) => setF({ ...f, languages: langs })} />
        {invalidLanguages && <span className="small" style={{ color: "var(--danger)" }}>Pick at least one language.</span>}
        <div className="row" style={{ gap: "1.25rem", flexWrap: "wrap", paddingTop: "0.25rem" }}>
          <label className="check small">
            <input type="checkbox" checked={f.requireFullscreen} onChange={(e) => setF({ ...f, requireFullscreen: e.target.checked })} />
            Require full screen in the arena
          </label>
          <label className="check small">
            <input type="checkbox" checked={f.publishToPractice} onChange={(e) => setF({ ...f, publishToPractice: e.target.checked })} />
            Publish problems to Problem Set when contest ends
          </label>
        </div>
      </div>

      <div className="row" style={{ gap: "0.6rem" }}>
        <button className="primary" disabled={busy || !dirty || invalidLanguages}>Save configuration</button>
        {dirty && <button type="button" className="ghost" disabled={busy} onClick={() => setF(baseline)}>Reset changes</button>}
      </div>
    </form>
  );
}
