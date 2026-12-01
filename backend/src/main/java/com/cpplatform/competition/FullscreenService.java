package com.cpplatform.competition;

import com.cpplatform.common.*;
import com.cpplatform.identity.*;
import com.cpplatform.judging.Xlsx;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import java.sql.Timestamp;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * Advanced live monitoring & anti-cheat telemetry for contests:
 * - Fullscreen exits, window focus loss, tab switches (exact left/returned timestamps & durations)
 * - External large paste events in the editor
 * - Presence heartbeats & concurrent multi-device/multi-tab session conflict detection
 * - Per-team & per-player risk scoring, unified investigation timeline, jury triage, and Excel export.
 *
 * Client-reported telemetry is evidence to weigh and never automatic proof of cheating.
 */
@Service
public class FullscreenService {
    private static final Set<String> KINDS = Set.of("LEFT_FULLSCREEN", "LOST_FOCUS", "TAB_HIDDEN", "FULLSCREEN_REFUSED", "LARGE_PASTE", "SESSION_CONFLICT");
    private static final Set<String> POINT_KINDS = Set.of("LARGE_PASTE", "SESSION_CONFLICT");
    private static final Set<String> REASONS = Set.of("EXITED", "PAGE_RELOAD", "EXIT_BUTTON", "OTHER_WINDOW", "BROWSER_REFUSED", "TAB_SWITCH", "EXTERNAL_PASTE", "MULTI_DEVICE");
    private static final Set<String> REVIEW_STATUSES = Set.of("UNREVIEWED", "WATCHING", "CLEARED", "FLAGGED");
    private static final int MAX_EVENTS_PER_PERSON = 2000, MAX_LOG = 500, MAX_DELAY_MS = 86_400_000;
    private static final ObjectMapper JSON = new ObjectMapper();

    // Time away stops counting at the end of the contest, even for someone who never came back.
    private static final String AWAY = "greatest(0,round(extract(epoch FROM least(coalesce(f.returned_at,now()),r.ends_at)-f.left_at)*1000))";
    private static final String EVENT = "SELECT f.id,f.entry_id,f.user_id,f.kind,f.reason,f.left_at,f.returned_at,f.returned_at IS NULL AS still_away," + AWAY + " AS away_ms,"
            + "f.problem_slot,f.metadata::text AS metadata_json,u.handle,u.display_name,e.display_name AS entry_name,e.team_id IS NOT NULL AS is_team,"
            + "ns.next_submission_seconds,ns.next_submission_id,ns.next_submission_verdict "
            + "FROM fullscreen_events f JOIN contest_runs r ON r.id=f.run_id JOIN users u ON u.id=f.user_id JOIN run_entries e ON e.id=f.entry_id "
            + "LEFT JOIN LATERAL ("
            + "  SELECT round(extract(epoch FROM s.submitted_at-coalesce(f.returned_at,f.left_at))) AS next_submission_seconds,"
            + "         s.id AS next_submission_id,"
            + "         (SELECT jr.verdict FROM judging_jobs j JOIN judging_results jr ON jr.job_id=j.id WHERE j.submission_id=s.id AND j.status='COMPLETED' ORDER BY j.generation DESC LIMIT 1) AS next_submission_verdict "
            + "  FROM submissions s WHERE s.entry_id=f.entry_id AND s.run_id=f.run_id AND s.submitted_at>=coalesce(f.returned_at,f.left_at) "
            + "  ORDER BY s.submitted_at ASC LIMIT 1"
            + ") ns ON true ";

    private final Database db;
    private final Permissions access;
    private final ZoneId zone;

    public FullscreenService(Database db, Permissions access, @Value("${cp.display-timezone:UTC}") String zone) {
        this.db = db;
        this.access = access;
        this.zone = ZoneId.of(zone);
    }

    /** A contestant's browser reporting an event. agoMs covers a report delayed by a lost connection. */
    public void report(Actor actor, UUID run, Map<String, Object> body) {
        String action = Api.text(body, "action", 16), kind = Api.text(body, "kind", 24);
        Api.require(KINDS.contains(kind), HttpStatus.BAD_REQUEST, "Invalid kind");
        Api.require(List.of("left", "returned").contains(action), HttpStatus.BAD_REQUEST, "Invalid action");
        int ago = Api.number(body, "agoMs", 0, 0, MAX_DELAY_MS);
        var entries = db.jdbc.queryForList("SELECT entry_id FROM run_entry_members WHERE run_id=? AND user_id=?", run, actor.id());
        Api.require(!entries.isEmpty(), HttpStatus.FORBIDDEN, "You are not an entrant of this contest");
        if (action.equals("returned")) {
            db.jdbc.update("UPDATE fullscreen_events SET returned_at=greatest(left_at,now()-make_interval(secs=>?)) WHERE run_id=? AND user_id=? AND kind=? AND returned_at IS NULL",
                    ago / 1000.0, run, actor.id(), kind);
            return;
        }
        String reason = Api.optional(body, "reason", "EXITED", 24);
        Api.require(REASONS.contains(reason), HttpStatus.BAD_REQUEST, "Invalid reason");
        UUID id = Api.uuid(body.get("id"));
        Integer problemSlot = body.get("problemSlot") instanceof Number n ? n.intValue() : null;
        String metadataJson = sanitizeMetadata(body.get("metadata"));
        if (((Number) db.jdbc.queryForObject("SELECT count(*) FROM fullscreen_events WHERE run_id=? AND user_id=?", Long.class, run, actor.id())).intValue() >= MAX_EVENTS_PER_PERSON)
            return;
        boolean pointEvent = POINT_KINDS.contains(kind);
        // Only while the contest is on; the database clock decides, not the laptop's.
        db.jdbc.update(
                "INSERT INTO fullscreen_events(id,run_id,entry_id,user_id,kind,reason,left_at,returned_at,problem_slot,metadata) "
                + "SELECT ?,r.id,?,?,?,?,greatest(r.starts_at,now()-make_interval(secs=>?)),"
                + (pointEvent ? "greatest(r.starts_at,now()-make_interval(secs=>?))" : "NULL")
                + ",?,?::jsonb "
                + "FROM contest_runs r WHERE r.id=? AND now()-make_interval(secs=>?)<r.ends_at AND now()-make_interval(secs=>?)>=r.starts_at "
                + "ON CONFLICT DO NOTHING",
                pointEvent
                        ? new Object[]{id, entries.get(0).get("entry_id"), actor.id(), kind, reason, ago / 1000.0, ago / 1000.0, problemSlot, metadataJson, run, ago / 1000.0, ago / 1000.0}
                        : new Object[]{id, entries.get(0).get("entry_id"), actor.id(), kind, reason, ago / 1000.0, problemSlot, metadataJson, run, ago / 1000.0, ago / 1000.0}
        );
    }

    /** Periodic browser presence heartbeat: tracks active sessions and flags multi-device/multi-tab conflicts. */
    public Map<String, Object> heartbeat(Actor actor, UUID run, Map<String, Object> body, String ip, String userAgent) {
        String sessionId = Api.text(body, "sessionId", 64);
        var entries = db.jdbc.queryForList("SELECT entry_id FROM run_entry_members WHERE run_id=? AND user_id=?", run, actor.id());
        Api.require(!entries.isEmpty(), HttpStatus.FORBIDDEN, "You are not an entrant of this contest");
        UUID entryId = (UUID) entries.get(0).get("entry_id");
        String safeIp = ip == null ? "" : ip.substring(0, Math.min(64, ip.length()));
        String safeUa = userAgent == null ? "" : userAgent.substring(0, Math.min(255, userAgent.length()));

        // Only record during active runs.
        boolean live = db.exists("SELECT EXISTS(SELECT 1 FROM contest_runs WHERE id=? AND status='RUNNING' AND starts_at<=now() AND ends_at>now())", run);
        if (!live) return Map.of("ok", true, "activeSessions", 0);

        db.jdbc.update(
                "INSERT INTO contest_presence_sessions(run_id,user_id,entry_id,session_id,ip_address,user_agent,first_seen_at,last_seen_at) "
                + "VALUES (?,?,?,?,?,?,now(),now()) "
                + "ON CONFLICT (run_id,user_id,session_id) DO UPDATE SET ip_address=EXCLUDED.ip_address,user_agent=EXCLUDED.user_agent,last_seen_at=now()",
                run, actor.id(), entryId, sessionId, safeIp, safeUa
        );

        long active = db.jdbc.queryForObject(
                "SELECT count(*) FROM contest_presence_sessions WHERE run_id=? AND user_id=? AND last_seen_at>now()-interval '45 seconds'",
                Long.class, run, actor.id()
        );
        if (active > 1) {
            boolean recentConflict = db.exists(
                    "SELECT EXISTS(SELECT 1 FROM fullscreen_events WHERE run_id=? AND user_id=? AND kind='SESSION_CONFLICT' AND left_at>now()-interval '2 minutes')",
                    run, actor.id()
            );
            if (!recentConflict) {
                String meta = sanitizeMetadata(Map.of("activeSessions", active, "ip", safeIp));
                db.jdbc.update(
                        "INSERT INTO fullscreen_events(id,run_id,entry_id,user_id,kind,reason,left_at,returned_at,metadata) "
                        + "VALUES (?,?,?,?, 'SESSION_CONFLICT','MULTI_DEVICE',now(),now(),?::jsonb)",
                        UUID.randomUUID(), run, entryId, actor.id(), meta
                );
            }
        }
        return Map.of("ok", true, "activeSessions", active);
    }

    private void jury(Actor actor, UUID run) {
        Api.require(access.jury(actor, (UUID) db.one("SELECT competition_id FROM contest_runs WHERE id=?", run).get("competition_id")),
                HttpStatus.FORBIDDEN, "Jury access required");
    }

    /** Full monitoring snapshot: per-team summary, per-player summary, and newest events. */
    public Map<String, Object> log(Actor actor, UUID run) {
        jury(actor, run);
        var peopleList = people(run);
        var teamsList = teams(run);
        var eventsList = db.jdbc.queryForList(EVENT + "WHERE f.run_id=? ORDER BY f.left_at DESC LIMIT " + MAX_LOG, run);
        for (var e : eventsList) parseMetadata(e);

        var out = new LinkedHashMap<String, Object>();
        out.put("teams", teamsList);
        out.put("people", peopleList);
        out.put("events", eventsList);
        out.put("entrants", db.jdbc.queryForObject("SELECT count(*) FROM run_entry_members WHERE run_id=?", Long.class, run));
        out.put("total", db.jdbc.queryForObject("SELECT count(*) FROM fullscreen_events WHERE run_id=?", Long.class, run));
        out.put("serverTime", Instant.now());
        return out;
    }

    /** Unified chronological investigation timeline for one team/entrant (events + submissions + active sessions + review). */
    public Map<String, Object> timeline(Actor actor, UUID run, UUID entryId) {
        jury(actor, run);
        var entry = db.one("SELECT e.id,e.display_name,e.team_id IS NOT NULL AS is_team,"
                + "(SELECT string_agg(u.handle,', ' ORDER BY u.handle) FROM run_entry_members m JOIN users u ON u.id=m.user_id WHERE m.entry_id=e.id) AS members "
                + "FROM run_entries e WHERE e.id=? AND e.run_id=?", entryId, run);
        var events = db.jdbc.queryForList(EVENT + "WHERE f.run_id=? AND f.entry_id=? ORDER BY f.left_at DESC LIMIT 300", run, entryId);
        for (var e : events) parseMetadata(e);

        var submissions = db.jdbc.queryForList(
                "SELECT s.id,s.problem_slot,cp.label,s.language_code,s.submitted_at,u.handle,"
                + "latest.status,latest.verdict,latest.passed_tests,latest.total_tests,latest.execution_time_ms "
                + "FROM submissions s "
                + "JOIN users u ON u.id=s.submitted_by "
                + "LEFT JOIN competition_problems cp ON cp.competition_version_id=s.competition_version_id AND cp.slot=s.problem_slot "
                + "LEFT JOIN LATERAL ("
                + "  SELECT j.status,jr.verdict,jr.passed_tests,jr.total_tests,jr.execution_time_ms "
                + "  FROM judging_jobs j LEFT JOIN judging_results jr ON jr.job_id=j.id "
                + "  WHERE j.submission_id=s.id ORDER BY j.generation DESC LIMIT 1"
                + ") latest ON true "
                + "WHERE s.run_id=? AND s.entry_id=? ORDER BY s.submitted_at DESC LIMIT 200",
                run, entryId
        );

        var sessions = db.jdbc.queryForList(
                "SELECT s.session_id,u.handle,s.ip_address,s.user_agent,s.first_seen_at,s.last_seen_at,"
                + "(s.last_seen_at>now()-interval '45 seconds') AS active "
                + "FROM contest_presence_sessions s JOIN users u ON u.id=s.user_id "
                + "WHERE s.run_id=? AND s.entry_id=? ORDER BY s.last_seen_at DESC LIMIT 50",
                run, entryId
        );

        var reviewRows = db.jdbc.queryForList(
                "SELECT r.status,r.note,r.updated_at,u.handle AS updated_by_handle "
                + "FROM contest_monitoring_reviews r LEFT JOIN users u ON u.id=r.updated_by "
                + "WHERE r.run_id=? AND r.entry_id=?",
                run, entryId
        );

        var out = new LinkedHashMap<String, Object>();
        out.put("entry", entry);
        out.put("events", events);
        out.put("submissions", submissions);
        out.put("sessions", sessions);
        out.put("review", reviewRows.isEmpty() ? Map.of("status", "UNREVIEWED", "note", "") : reviewRows.get(0));
        out.put("serverTime", Instant.now());
        return out;
    }

    /** Save jury triage status and note for a team/entrant. */
    public Map<String, Object> review(Actor actor, UUID run, UUID entryId, Map<String, Object> body) {
        jury(actor, run);
        String status = Api.text(body, "status", 16).toUpperCase(Locale.ROOT);
        Api.require(REVIEW_STATUSES.contains(status), HttpStatus.BAD_REQUEST, "Invalid review status");
        String note = Api.optional(body, "note", "", 2000);
        Api.require(db.exists("SELECT EXISTS(SELECT 1 FROM run_entries WHERE id=? AND run_id=?)", entryId, run),
                HttpStatus.NOT_FOUND, "Entrant not found in this run");
        db.jdbc.update(
                "INSERT INTO contest_monitoring_reviews(run_id,entry_id,status,note,updated_by,updated_at) VALUES (?,?,?,?,?,now()) "
                + "ON CONFLICT (run_id,entry_id) DO UPDATE SET status=EXCLUDED.status,note=EXCLUDED.note,updated_by=EXCLUDED.updated_by,updated_at=now()",
                run, entryId, status, note, actor.id()
        );
        db.audit(actor.id(), "MONITORING_REVIEW_" + status, "run_entry", entryId, note.isBlank() ? status : note);
        return Map.of("status", status, "note", note);
    }

    private List<Map<String, Object>> people(UUID run) {
        var rows = db.jdbc.queryForList(
                "SELECT f.entry_id,f.user_id,u.handle,u.display_name,e.display_name AS entry_name,e.team_id IS NOT NULL AS is_team,"
                + "count(*) FILTER (WHERE f.kind='LEFT_FULLSCREEN') AS left_count,"
                + "count(*) FILTER (WHERE f.kind='LOST_FOCUS') AS focus_count,"
                + "count(*) FILTER (WHERE f.kind='TAB_HIDDEN') AS tab_count,"
                + "count(*) FILTER (WHERE f.kind='LARGE_PASTE') AS paste_count,"
                + "count(*) FILTER (WHERE f.kind='SESSION_CONFLICT') AS conflict_count,"
                + "count(*) FILTER (WHERE f.kind='FULLSCREEN_REFUSED') AS refused_count,"
                + "count(*) FILTER (WHERE f.reason='PAGE_RELOAD') AS reload_count,"
                + "coalesce(sum(" + AWAY + "),0) AS total_away_ms,"
                + "coalesce(max(" + AWAY + "),0) AS longest_away_ms,"
                + "max(f.left_at) AS last_left_at,"
                + "bool_or(f.returned_at IS NULL AND r.ends_at>now()) AS away_now,"
                + "coalesce((SELECT count(*) FROM contest_presence_sessions ps WHERE ps.run_id=f.run_id AND ps.user_id=f.user_id AND ps.last_seen_at>now()-interval '45 seconds'),0) AS active_sessions,"
                + "(SELECT max(ps.last_seen_at) FROM contest_presence_sessions ps WHERE ps.run_id=f.run_id AND ps.user_id=f.user_id) AS last_seen_at,"
                + "coalesce(rv.status,'UNREVIEWED') AS review_status "
                + "FROM fullscreen_events f "
                + "JOIN contest_runs r ON r.id=f.run_id "
                + "JOIN users u ON u.id=f.user_id "
                + "JOIN run_entries e ON e.id=f.entry_id "
                + "LEFT JOIN contest_monitoring_reviews rv ON rv.run_id=f.run_id AND rv.entry_id=f.entry_id "
                + "WHERE f.run_id=? "
                + "GROUP BY f.run_id,f.entry_id,f.user_id,u.handle,u.display_name,e.display_name,e.team_id,rv.status "
                + "ORDER BY total_away_ms DESC,paste_count DESC,left_count DESC,u.handle",
                run
        );
        for (var row : rows) attachRisk(row);
        rows.sort((a, b) -> {
            int cmp = Integer.compare(((Number) b.get("risk_score")).intValue(), ((Number) a.get("risk_score")).intValue());
            if (cmp != 0) return cmp;
            return Long.compare(((Number) b.get("total_away_ms")).longValue(), ((Number) a.get("total_away_ms")).longValue());
        });
        return rows;
    }

    private List<Map<String, Object>> teams(UUID run) {
        var rows = db.jdbc.queryForList(
                "SELECT f.entry_id,e.display_name AS entry_name,e.team_id IS NOT NULL AS is_team,"
                + "(SELECT string_agg(u.handle,', ' ORDER BY u.handle) FROM run_entry_members m JOIN users u ON u.id=m.user_id WHERE m.entry_id=e.id) AS members,"
                + "(SELECT count(*) FROM run_entry_members m WHERE m.entry_id=e.id) AS member_count,"
                + "count(DISTINCT f.user_id) AS members_with_incidents,"
                + "count(*) FILTER (WHERE f.kind='LEFT_FULLSCREEN') AS left_count,"
                + "count(*) FILTER (WHERE f.kind='LOST_FOCUS') AS focus_count,"
                + "count(*) FILTER (WHERE f.kind='TAB_HIDDEN') AS tab_count,"
                + "count(*) FILTER (WHERE f.kind='LARGE_PASTE') AS paste_count,"
                + "count(*) FILTER (WHERE f.kind='SESSION_CONFLICT') AS conflict_count,"
                + "count(*) FILTER (WHERE f.kind='FULLSCREEN_REFUSED') AS refused_count,"
                + "count(*) FILTER (WHERE f.reason='PAGE_RELOAD') AS reload_count,"
                + "coalesce(sum(" + AWAY + "),0) AS total_away_ms,"
                + "coalesce(max(" + AWAY + "),0) AS longest_away_ms,"
                + "max(f.left_at) AS last_left_at,"
                + "bool_or(f.returned_at IS NULL AND r.ends_at>now()) AS away_now,"
                + "coalesce((SELECT count(*) FROM contest_presence_sessions ps WHERE ps.run_id=f.run_id AND ps.entry_id=f.entry_id AND ps.last_seen_at>now()-interval '45 seconds'),0) AS active_sessions,"
                + "coalesce(rv.status,'UNREVIEWED') AS review_status,"
                + "coalesce(rv.note,'') AS review_note "
                + "FROM fullscreen_events f "
                + "JOIN contest_runs r ON r.id=f.run_id "
                + "JOIN run_entries e ON e.id=f.entry_id "
                + "LEFT JOIN contest_monitoring_reviews rv ON rv.run_id=f.run_id AND rv.entry_id=f.entry_id "
                + "WHERE f.run_id=? "
                + "GROUP BY f.run_id,f.entry_id,e.id,e.display_name,e.team_id,rv.status,rv.note "
                + "ORDER BY total_away_ms DESC,paste_count DESC,left_count DESC,e.display_name",
                run
        );
        for (var row : rows) attachRisk(row);
        rows.sort((a, b) -> {
            int cmp = Integer.compare(((Number) b.get("risk_score")).intValue(), ((Number) a.get("risk_score")).intValue());
            if (cmp != 0) return cmp;
            return Long.compare(((Number) b.get("total_away_ms")).longValue(), ((Number) a.get("total_away_ms")).longValue());
        });
        return rows;
    }

    /** Heuristic risk score (0-100) to help the jury prioritize who to inspect first. */
    static void attachRisk(Map<String, Object> row) {
        long left = num(row.get("left_count"));
        long tab = num(row.get("tab_count"));
        long focus = num(row.get("focus_count"));
        long paste = num(row.get("paste_count"));
        long conflict = num(row.get("conflict_count"));
        long totalAwaySec = num(row.get("total_away_ms")) / 1000;
        long longestAwaySec = num(row.get("longest_away_ms")) / 1000;
        int score = 0;
        score += (int) Math.min(35, conflict * 35);
        score += (int) Math.min(35, paste * 18);
        score += (int) Math.min(25, (left + tab) * 5);
        score += (int) Math.min(10, focus * 2);
        if (longestAwaySec >= 30) score += 15;
        else if (longestAwaySec >= 10) score += 7;
        if (totalAwaySec >= 120) score += 15;
        else if (totalAwaySec >= 30) score += 7;
        score = Math.min(100, score);
        String level = score >= 45 ? "HIGH" : score >= 18 ? "MEDIUM" : "LOW";
        row.put("risk_score", score);
        row.put("risk_level", level);
    }

    private static long num(Object v) {
        return v instanceof Number n ? n.longValue() : 0L;
    }

    /**
     * What the control room warns about: running contests this person helps run. A brief loss of window
     * focus happens by accident all the time, so it only counts once it has lasted a few seconds.
     */
    public Map<String, Object> alerts(Actor actor, Instant after) {
        Timestamp since = Timestamp.from(after == null ? Instant.now().minusSeconds(600) : after);
        String where = "FROM fullscreen_events f JOIN contest_runs r ON r.id=f.run_id JOIN competitions c ON c.id=r.competition_id JOIN users u ON u.id=f.user_id JOIN run_entries e ON e.id=f.entry_id "
                + "WHERE r.status='RUNNING' AND f.left_at>? AND (f.kind<>'LOST_FOCUS' OR coalesce(f.returned_at,now())-f.left_at>interval '5 seconds') "
                + "AND (? OR c.owner_id=? OR EXISTS(SELECT 1 FROM competition_staff s WHERE s.competition_id=c.id AND s.user_id=? AND s.access_level IN ('MANAGER','JURY'))) ";
        Object[] args = {since, actor.superAdmin(), actor.id(), actor.id()};
        var out = new LinkedHashMap<String, Object>();
        out.put("count", db.jdbc.queryForObject("SELECT count(*) " + where, Long.class, args));
        out.put("latest", db.jdbc.queryForList("SELECT f.id,f.kind,f.reason,f.left_at,f.returned_at,u.handle,e.display_name AS entry_name,e.team_id IS NOT NULL AS is_team,c.id AS competition_id,c.title,r.kind AS run_kind " + where + "ORDER BY f.left_at DESC LIMIT 5", args));
        out.put("serverTime", Instant.now());
        return out;
    }

    /** Excel workbook for reviewing a contest afterwards: teams, players, and every event. */
    public byte[] workbook(Actor actor, UUID run) {
        jury(actor, run);
        DateTimeFormatter format = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss").withZone(zone);

        List<List<Object>> teamSheet = new ArrayList<>();
        for (var t : teams(run)) {
            teamSheet.add(new ArrayList<>(Arrays.asList(
                    t.get("entry_name"), t.get("members"), t.get("risk_level"), t.get("risk_score"),
                    t.get("left_count"), t.get("tab_count"), t.get("focus_count"), t.get("paste_count"), t.get("conflict_count"), t.get("reload_count"),
                    seconds(t.get("total_away_ms")), seconds(t.get("longest_away_ms")), moment(format, t.get("last_left_at")),
                    t.get("review_status"), t.get("review_note")
            )));
        }

        List<List<Object>> peopleSheet = new ArrayList<>();
        for (var p : people(run)) {
            peopleSheet.add(new ArrayList<>(Arrays.asList(
                    p.get("handle"), p.get("display_name"), Boolean.TRUE.equals(p.get("is_team")) ? p.get("entry_name") : null,
                    p.get("risk_level"), p.get("risk_score"),
                    p.get("left_count"), p.get("tab_count"), p.get("focus_count"), p.get("paste_count"), p.get("conflict_count"), p.get("reload_count"), p.get("refused_count"),
                    seconds(p.get("total_away_ms")), seconds(p.get("longest_away_ms")), moment(format, p.get("last_left_at"))
            )));
        }

        List<List<Object>> eventsSheet = new ArrayList<>();
        for (var e : db.jdbc.queryForList(EVENT + "WHERE f.run_id=? ORDER BY f.left_at", run)) {
            eventsSheet.add(new ArrayList<>(Arrays.asList(
                    moment(format, e.get("left_at")),
                    e.get("returned_at") == null ? "Did not return" : moment(format, e.get("returned_at")),
                    seconds(e.get("away_ms")),
                    e.get("handle"),
                    Boolean.TRUE.equals(e.get("is_team")) ? e.get("entry_name") : null,
                    label(e.get("kind")),
                    label(e.get("reason")),
                    e.get("problem_slot"),
                    e.get("metadata_json"),
                    e.get("next_submission_seconds"),
                    e.get("next_submission_verdict")
            )));
        }

        return Xlsx.write(List.of(
                new Xlsx.Sheet("Players", List.of("Player", "Name", "Team", "Risk", "Risk score", "Left fullscreen", "Tab switches", "Lost focus", "External pastes", "Multi-device", "Reloads", "Fullscreen refused", "Total away (s)", "Longest away (s)", "Last event (" + zone.getId() + ")"), peopleSheet),
                new Xlsx.Sheet("Events", List.of("Left at (" + zone.getId() + ")", "Returned at", "Away (s)", "Player", "Team", "What happened", "Cause", "Problem slot", "Details", "Next submission (s)", "Next verdict"), eventsSheet),
                new Xlsx.Sheet("Teams", List.of("Team / Entrant", "Members", "Risk", "Risk score", "Left fullscreen", "Tab switches", "Lost focus", "External pastes", "Multi-device", "Reloads", "Total away (s)", "Longest away (s)", "Last event (" + zone.getId() + ")", "Review status", "Jury note"), teamSheet)
        ));
    }

    private static String sanitizeMetadata(Object raw) {
        if (!(raw instanceof Map<?, ?> map) || map.isEmpty()) return "{}";
        Map<String, Object> clean = new LinkedHashMap<>();
        int count = 0;
        for (var e : map.entrySet()) {
            if (count++ >= 8) break;
            String k = String.valueOf(e.getKey());
            if (k.length() > 32) continue;
            Object v = e.getValue();
            if (v instanceof Number || v instanceof Boolean) clean.put(k, v);
            else if (v instanceof String s) clean.put(k, s.substring(0, Math.min(120, s.length())));
        }
        try {
            return JSON.writeValueAsString(clean);
        } catch (Exception ex) {
            return "{}";
        }
    }

    private static void parseMetadata(Map<String, Object> row) {
        Object raw = row.remove("metadata_json");
        if (raw instanceof String s && !s.isBlank() && !"{}".equals(s)) {
            try {
                row.put("metadata", JSON.readValue(s, Map.class));
                return;
            } catch (Exception ignored) {
            }
        }
        row.put("metadata", Map.of());
    }

    private static Object seconds(Object millis) {
        return millis == null ? null : Math.round(((Number) millis).doubleValue() / 100) / 10.0;
    }

    private static String moment(DateTimeFormatter format, Object value) {
        return value == null ? null : format.format(Api.time(value));
    }

    private static String label(Object code) {
        return switch (String.valueOf(code)) {
            case "LEFT_FULLSCREEN" -> "Left full screen";
            case "LOST_FOCUS" -> "Used another window";
            case "TAB_HIDDEN" -> "Switched browser tab";
            case "FULLSCREEN_REFUSED" -> "Full screen refused by browser";
            case "LARGE_PASTE" -> "Large external paste";
            case "SESSION_CONFLICT" -> "Multiple active sessions";
            case "EXITED" -> "Left full screen";
            case "PAGE_RELOAD" -> "Page reload or closed tab";
            case "EXIT_BUTTON" -> "Exit button";
            case "OTHER_WINDOW" -> "Another window";
            case "BROWSER_REFUSED" -> "Browser refused";
            case "TAB_SWITCH" -> "Switched tab / minimized";
            case "EXTERNAL_PASTE" -> "Pasted external code";
            case "MULTI_DEVICE" -> "Active on 2+ tabs/devices";
            default -> String.valueOf(code);
        };
    }
}
