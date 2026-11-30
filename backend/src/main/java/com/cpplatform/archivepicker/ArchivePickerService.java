package com.cpplatform.archivepicker;

import com.cpplatform.common.Api;
import com.cpplatform.common.Database;
import com.cpplatform.identity.Actor;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.*;

/** Read/write model for the lightweight archive catalog. All writes are SUPER_ADMIN-only. */
@Service
public class ArchivePickerService {
    private static final Set<String> TIERS = Set.of("SUPER_EASY", "EASY", "MEDIUM", "HARD", "UNRATED");
    private static final UUID CATALOG_ID = UUID.nameUUIDFromBytes("archive-picker-catalog".getBytes());

    private final Database db;
    private final ObjectMapper json;

    public ArchivePickerService(Database db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    static Actor requireAdmin(Actor actor) {
        Api.require(actor.superAdmin(), HttpStatus.FORBIDDEN, "Super administrator permission required");
        return actor;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> asMap(Object value, String label) {
        Api.require(value instanceof Map<?, ?>, HttpStatus.BAD_REQUEST, label + " must be an object");
        return (Map<String, Object>) value;
    }

    private String encode(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception e) {
            throw new IllegalArgumentException("Invalid JSON");
        }
    }

    @SuppressWarnings("unchecked")
    private List<Object> asList(Object value, String label, int max) {
        Api.require(value instanceof List<?>, HttpStatus.BAD_REQUEST, label + " must be a list");
        List<Object> list = (List<Object>) value;
        Api.require(list.size() <= max, HttpStatus.BAD_REQUEST, label + " is too large");
        return list;
    }

    private String noteValue(Object value) {
        if (value == null) return "";
        Api.require(value instanceof String, HttpStatus.BAD_REQUEST, "Invalid note");
        String note = ((String) value).trim();
        Api.require(note.length() <= 2000, HttpStatus.BAD_REQUEST, "Invalid note");
        return note;
    }

    private String tierValue(Object value, String fallback) {
        if (value == null) return fallback;
        Api.require(value instanceof String, HttpStatus.BAD_REQUEST, "Invalid selectedTier");
        String tier = ((String) value).trim().toUpperCase(Locale.ROOT);
        if (tier.isEmpty()) return fallback;
        Api.require(TIERS.contains(tier), HttpStatus.BAD_REQUEST, "Invalid selectedTier");
        return tier;
    }

    private double decimal(Map<String, Object> body, String key, double min, double max) {
        Object value = body.get(key);
        Api.require(value instanceof Number, HttpStatus.BAD_REQUEST, "Invalid " + key);
        double number = ((Number) value).doubleValue();
        Api.require(Double.isFinite(number) && number >= min && number <= max, HttpStatus.BAD_REQUEST, "Invalid " + key);
        return number;
    }

    private String cleanSamples(Object value) {
        if (value == null) return "[]";
        List<Object> raw = asList(value, "samples", 2);
        List<Map<String, String>> samples = new ArrayList<>();
        for (Object item : raw) {
            Map<String, Object> sample = asMap(item, "sample");
            samples.add(Map.of(
                    "input", Api.text(sample, "input", 20000),
                    "output", Api.text(sample, "output", 20000)));
        }
        return encode(samples);
    }

    /** Import a generated catalog, replacing stale problems while preserving picks for still-present ids. */
    @Transactional
    public Map<String, Object> importCatalog(Actor actor, Object payload) {
        requireAdmin(actor);
        Object source = payload;
        if (payload instanceof Map<?, ?>) {
            Map<String, Object> wrapper = asMap(payload, "import body");
            source = wrapper.getOrDefault("problems", payload);
        }
        List<Object> problems = asList(source, "problems", 5000);
        Set<String> ids = new HashSet<>();
        int imported = 0;
        for (Object item : problems) {
            Map<String, Object> problem = asMap(item, "problem");
            String id = Api.text(problem, "id", 64);
            String tier = Api.text(problem, "estimatedTier", 16).toUpperCase(Locale.ROOT);
            Api.require(TIERS.contains(tier), HttpStatus.BAD_REQUEST, "Invalid estimatedTier");
            String title = Api.text(problem, "title", 300);
            String sourceContest = Api.text(problem, "sourceContest", 300);
            String localPath = Api.text(problem, "localPath", 1000);
            String statement = Api.text(problem, "statementText", 200000);
            int lines = Api.number(problem, "solutionLines", 0, 0, 100000);
            int tests = Api.number(problem, "testCount", 0, 0, 100000);
            double sizeKb = decimal(problem, "testSizeKb", 0, 10_000_000);
            String samples = cleanSamples(problem.get("samples"));

            db.jdbc.update("""
                    INSERT INTO archive_catalog_problems
                        (problem_id, title, source_contest, local_path, estimated_tier, solution_lines,
                         test_count, test_size_kb, statement_text, samples, imported_at, imported_by)
                    VALUES (?,?,?,?,?,?,?,?,?,?::jsonb,now(),?)
                    ON CONFLICT (problem_id) DO UPDATE SET
                        title=excluded.title, source_contest=excluded.source_contest,
                        local_path=excluded.local_path, estimated_tier=excluded.estimated_tier,
                        solution_lines=excluded.solution_lines, test_count=excluded.test_count,
                        test_size_kb=excluded.test_size_kb, statement_text=excluded.statement_text,
                        samples=excluded.samples, imported_at=now(), imported_by=excluded.imported_by
                    """,
                    id, title, sourceContest, localPath, tier, lines, tests, sizeKb, statement, samples, actor.id());
            ids.add(id);
            imported++;
        }
        if (ids.isEmpty()) {
            db.jdbc.update("DELETE FROM archive_catalog_problems");
        } else {
            db.jdbc.update("DELETE FROM archive_catalog_problems WHERE NOT (problem_id = ANY(?::text[]))",
                    (Object) ids.toArray(String[]::new));
        }
        db.audit(actor.id(), "ARCHIVE_CATALOG_IMPORT", "archive_catalog", CATALOG_ID, "Imported archive catalog",
                encode(Map.of("problems", imported)));
        return Map.of("ok", true, "imported", imported, "catalogSize", db.jdbc.queryForObject(
                "SELECT count(*) FROM archive_catalog_problems", Long.class));
    }

    private Map<String, Object> catalogRow(ResultSet rs) throws SQLException {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", rs.getString("problem_id"));
        row.put("title", rs.getString("title"));
        row.put("sourceContest", rs.getString("source_contest"));
        row.put("localPath", rs.getString("local_path"));
        row.put("estimatedTier", rs.getString("estimated_tier"));
        row.put("solutionLines", rs.getInt("solution_lines"));
        row.put("testCount", rs.getInt("test_count"));
        row.put("testSizeKb", rs.getBigDecimal("test_size_kb").doubleValue());
        row.put("statementText", rs.getString("statement_text"));
        try {
            row.put("samples", json.readValue(rs.getString("samples"), Object.class));
        } catch (Exception e) {
            row.put("samples", List.of());
        }
        return row;
    }

    /** Filtered catalog view with vote counts, voter handles and the current admin's own pick. */
    public Map<String, Object> listProblems(Actor actor, String tier, String source, String search,
                                            boolean onlyMyPicks, int minVotes) {
        requireAdmin(actor);
        Api.require(minVotes >= 0 && minVotes <= 1000, HttpStatus.BAD_REQUEST, "Invalid minVotes");
        Api.require(search == null || search.length() <= 200, HttpStatus.BAD_REQUEST, "Invalid search");
        if (tier != null && !tier.isBlank()) {
            Api.require(TIERS.contains(tier.trim().toUpperCase(Locale.ROOT)), HttpStatus.BAD_REQUEST, "Invalid tier");
        }

        StringBuilder sql = new StringBuilder("""
                SELECT c.problem_id, c.title, c.source_contest, c.local_path, c.estimated_tier,
                       c.solution_lines, c.test_count, c.test_size_kb, c.statement_text, c.samples,
                       COALESCE(v.pick_count, 0) AS pick_count,
                       COALESCE(v.picked_by, '[]'::jsonb)::text AS picked_by,
                       mine.selected_tier AS my_tier, mine.note AS my_note
                FROM archive_catalog_problems c
                LEFT JOIN (
                    SELECT pick.problem_id, count(*) AS pick_count,
                           jsonb_agg(jsonb_build_object('id', u.id, 'handle', u.handle,
                                                       'displayName', u.display_name) ORDER BY u.handle) AS picked_by
                    FROM archive_picker_picks pick
                    JOIN users u ON u.id = pick.admin_user_id
                    GROUP BY pick.problem_id
                ) v ON v.problem_id = c.problem_id
                LEFT JOIN archive_picker_picks mine
                    ON mine.problem_id = c.problem_id AND mine.admin_user_id = ?
                WHERE 1 = 1
                """);
        List<Object> args = new ArrayList<>();
        args.add(actor.id());
        if (tier != null && !tier.isBlank()) {
            sql.append(" AND c.estimated_tier = ?");
            args.add(tier.trim().toUpperCase(Locale.ROOT));
        }
        if (source != null && !source.isBlank()) {
            sql.append(" AND c.source_contest = ?");
            args.add(source.trim());
        }
        if (search != null && !search.isBlank()) {
            String escaped = search.trim().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
            String needle = "%" + escaped + "%";
            sql.append(" AND (c.title ILIKE ? ESCAPE '\\' OR c.local_path ILIKE ? ESCAPE '\\'"
                    + " OR c.statement_text ILIKE ? ESCAPE '\\')");
            args.addAll(List.of(needle, needle, needle));
        }
        if (onlyMyPicks) sql.append(" AND mine.problem_id IS NOT NULL");
        if (minVotes > 0) {
            sql.append(" AND COALESCE(v.pick_count, 0) >= ?");
            args.add(minVotes);
        }
        sql.append(" ORDER BY c.source_contest, c.title LIMIT 2000");

        List<Map<String, Object>> problems = db.jdbc.query(sql.toString(), (rs, index) -> {
            Map<String, Object> row = catalogRow(rs);
            row.put("pickCount", rs.getLong("pick_count"));
            try {
                row.put("pickedBy", json.readValue(rs.getString("picked_by"), Object.class));
            } catch (Exception e) {
                row.put("pickedBy", List.of());
            }
            row.put("myTier", rs.getString("my_tier"));
            row.put("myNote", rs.getString("my_note") == null ? "" : rs.getString("my_note"));
            return row;
        }, args.toArray());

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("problems", problems);
        result.put("sources", db.jdbc.queryForList(
                "SELECT DISTINCT source_contest FROM archive_catalog_problems ORDER BY 1", String.class));
        result.put("tiers", TIERS.stream().sorted().toList());
        result.put("total", problems.size());
        result.put("importedAt", db.jdbc.queryForObject(
                "SELECT max(imported_at)::text FROM archive_catalog_problems", String.class));
        return result;
    }

    /** Save or clear picks in one request. Accepts explicit objects or a problemIds array. */
    @Transactional
    public Map<String, Object> savePicks(Actor actor, Map<String, Object> body) {
        requireAdmin(actor);
        List<Map<String, Object>> items = new ArrayList<>();
        Object explicit = body.get("picks");
        if (explicit instanceof List<?>) {
            for (Object item : asList(explicit, "picks", 500)) {
                Map<String, Object> pick = asMap(item, "pick");
                items.add(pick);
            }
        } else {
            for (Object id : asList(body.get("problemIds"), "problemIds", 500)) {
                Api.require(id != null, HttpStatus.BAD_REQUEST, "Invalid problemIds");
                Map<String, Object> pick = new LinkedHashMap<>();
                pick.put("problemId", id.toString());
                items.add(pick);
            }
        }
        Api.require(!items.isEmpty(), HttpStatus.BAD_REQUEST, "No picks supplied");

        int picked = 0;
        int unpicked = 0;
        for (Map<String, Object> item : items) {
            String problemId = Api.text(item, "problemId", 64);
            Api.require(db.exists("SELECT EXISTS(SELECT 1 FROM archive_catalog_problems WHERE problem_id=?)", problemId),
                    HttpStatus.BAD_REQUEST, "Unknown archive problem");
            Object pickedFlag = item.containsKey("picked") ? item.get("picked") : body.get("picked");
            boolean shouldPick = !(pickedFlag instanceof Boolean b) || b;
            if (!shouldPick) {
                db.jdbc.update("DELETE FROM archive_picker_picks WHERE problem_id=? AND admin_user_id=?",
                        problemId, actor.id());
                unpicked++;
                continue;
            }
            String estimated = db.jdbc.queryForObject(
                    "SELECT estimated_tier FROM archive_catalog_problems WHERE problem_id=?", String.class, problemId);
            String tier = tierValue(
                    item.containsKey("selectedTier") ? item.get("selectedTier") : body.get("selectedTier"),
                    estimated);
            Object noteValue = item.containsKey("note") ? item.get("note") : body.get("note");
            String note = noteValue(noteValue);
            db.jdbc.update("""
                    INSERT INTO archive_picker_picks(problem_id, admin_user_id, selected_tier, note, created_at)
                    VALUES (?,?,?,?,now())
                    ON CONFLICT (problem_id, admin_user_id) DO UPDATE SET
                        selected_tier=excluded.selected_tier, note=excluded.note
                    """, problemId, actor.id(), tier, note);
            picked++;
        }
        db.audit(actor.id(), "ARCHIVE_PICKS_UPDATE", "archive_catalog", CATALOG_ID, "Updated archive picks",
                encode(Map.of("picked", picked, "unpicked", unpicked)));
        return Map.of("ok", true, "picked", picked, "unpicked", unpicked);
    }

    public Map<String, Object> fullCatalog() {
        List<Map<String, Object>> problems = db.jdbc.query("""
                SELECT problem_id, title, source_contest, local_path, estimated_tier, solution_lines,
                       test_count, test_size_kb, statement_text, samples
                FROM archive_catalog_problems ORDER BY source_contest, title
                """, (rs, index) -> catalogRow(rs));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("version", 1);
        result.put("exportedAt", Instant.now().toString());
        result.put("problems", problems);
        return result;
    }

    public Map<String, Object> exportPicks() {
        List<Map<String, Object>> picks = db.jdbc.query("""
                SELECT p.problem_id, c.title, c.source_contest, c.local_path, c.estimated_tier,
                       p.selected_tier, p.note, p.created_at::text AS created_at,
                       u.handle AS admin_handle, u.display_name AS admin_name
                FROM archive_picker_picks p
                JOIN archive_catalog_problems c ON c.problem_id = p.problem_id
                JOIN users u ON u.id = p.admin_user_id
                ORDER BY u.handle, c.title
                """, (rs, index) -> {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("problemId", rs.getString("problem_id"));
            row.put("title", rs.getString("title"));
            row.put("sourceContest", rs.getString("source_contest"));
            row.put("localPath", rs.getString("local_path"));
            row.put("estimatedTier", rs.getString("estimated_tier"));
            row.put("selectedTier", rs.getString("selected_tier"));
            row.put("note", rs.getString("note"));
            row.put("createdAt", rs.getString("created_at"));
            row.put("adminHandle", rs.getString("admin_handle"));
            row.put("adminName", rs.getString("admin_name"));
            return row;
        });
        return Map.of("exportedAt", Instant.now().toString(), "picks", picks);
    }
}
