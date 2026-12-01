import { useState } from "react";
import { patch } from "../../api";
import { useAction, useData, useSections } from "../../app";
import { Badge, ErrorBox, Loading, ReasonDialog, ago } from "../../ui";

type Row = { section: string; enabled: boolean; updated_at: string | null; updated_by: string | null };

const LABELS: Record<string, string> = { problem_set: "Problem Set", td: "TD", missions: "Missions", duels: "Duels" };
const HELP: Record<string, string> = {
  problem_set: "The public practice catalog and problem pages.",
  td: "The academic TD exercises, grouped by TD.",
  missions: "Mission sets, their leaderboards and score cards.",
  duels: "The blitz hub: new 1v1, team and free-for-all rooms.",
};

/** Organizer switch that shows or hides whole participant sections without deleting anything. */
export default function Sections() {
  const data = useData<{ sections: Row[] }>("/api/manage/sections", 15000);
  const sections = useSections();
  const { busy, run } = useAction();
  const [change, setChange] = useState<Row | null>(null);

  if (data.loading) return <Loading />;
  if (!data.data) return <ErrorBox error={data.error} />;

  const save = (row: Row, reason: string) =>
    run(async () => {
      await patch("/api/manage/sections/" + row.section, { enabled: !row.enabled, reason });
      setChange(null);
      await Promise.all([data.reload(), sections.reload()]);
    }, LABELS[row.section] + (row.enabled ? " turned off" : " turned on"));

  return (
    <div className="stack" style={{ gap: "1.1rem" }}>
      <div className="page-head" style={{ marginBottom: 0 }}>
        <div>
          <div className="eyebrow">Build</div>
          <h1>Sections</h1>
          <p>
            Show or hide whole participant sections. A turned-off section leaves the menu and its pages; nothing is
            deleted, and you and the problem setters keep access to prepare content.
          </p>
        </div>
      </div>

      <div className="card table-wrap">
        <table>
          <thead>
            <tr>
              <th>Section</th>
              <th>Status</th>
              <th>Last change</th>
              <th className="right">Visibility</th>
            </tr>
          </thead>
          <tbody>
            {data.data.sections.map((row) => (
              <tr key={row.section}>
                <td>
                  <strong>{LABELS[row.section] ?? row.section}</strong>
                  <div className="small muted">{HELP[row.section]}</div>
                </td>
                <td>
                  <Badge tone={row.enabled ? "ok" : "neutral"}>{row.enabled ? "Shown" : "Hidden"}</Badge>
                </td>
                <td className="small muted">
                  {row.updated_at ? (
                    <>
                      {ago(row.updated_at)}
                      {row.updated_by ? " by @" + row.updated_by : ""}
                    </>
                  ) : (
                    "Never changed"
                  )}
                </td>
                <td className="right">
                  <button
                    className={"small " + (row.enabled ? "danger" : "primary")}
                    disabled={busy}
                    onClick={() => setChange(row)}
                  >
                    {row.enabled ? "Turn off" : "Turn on"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="small muted" style={{ margin: 0 }}>
        A turned-off section also refuses its API routes to participants; staff keep their preview. Duels already in
        progress stay playable until they finish.
      </p>

      {change && (
        <ReasonDialog
          title={(change.enabled ? "Turn off " : "Turn on ") + (LABELS[change.section] ?? change.section)}
          confirm={change.enabled ? "Turn off" : "Turn on"}
          danger={change.enabled}
          onClose={() => setChange(null)}
          description={
            change.enabled
              ? "Participants no longer see this section: it leaves the menu and its pages stop opening. You and the setters keep access."
              : "Participants see this section again, exactly as it was before it was turned off."
          }
          onSubmit={(reason) => save(change, reason)}
        />
      )}
    </div>
  );
}
