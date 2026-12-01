package com.cpplatform.competition;

import com.cpplatform.common.*;
import com.cpplatform.identity.*;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import java.util.*;
import java.util.regex.Pattern;

/**
 * On-demand post-contest / live code similarity scanner for jury review.
 * Normalizes source code into canonical tokens (stripping comments, whitespace, and literal values)
 * and computes k-gram Jaccard similarity across accepted submissions for each problem in a run.
 * Similarity is a review lead for the jury, never automatic proof of plagiarism.
 */
@Service
public class PlagiarismService {
    private static final int K = 5;
    private static final int MIN_TOKENS = 15;
    private static final int MAX_PAIRS = 200;
    private static final Pattern BLOCK_COMMENT = Pattern.compile("/\\*.*?\\*/", Pattern.DOTALL);
    private static final Pattern LINE_COMMENT = Pattern.compile("(//|#).*?$", Pattern.MULTILINE);
    private static final Pattern STRING_LITERAL = Pattern.compile("\"([^\"\\\\]|\\\\.)*\"|'([^'\\\\]|\\\\.)*'");
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z_][A-Za-z0-9_]*|[0-9]+(?:\\.[0-9]+)?|==|!=|<=|>=|&&|\\|\\||<<|>>|->|::|[{}()\\[\\];,.+\\-*/%<>=!&|^~?:]");
    private static final Set<String> KEYWORDS = Set.of(
            "if", "else", "for", "while", "do", "switch", "case", "break", "continue", "return",
            "int", "long", "double", "float", "char", "bool", "boolean", "void", "auto", "var", "const", "let",
            "class", "struct", "public", "private", "static", "final", "def", "fn", "func", "import", "from",
            "include", "using", "namespace", "std", "vector", "map", "set", "string", "true", "false", "null", "None",
            "and", "or", "not", "in", "try", "catch", "except", "throw", "new", "this", "self"
    );

    private final Database db;
    private final Permissions access;

    public PlagiarismService(Database db, Permissions access) {
        this.db = db;
        this.access = access;
    }

    public Map<String, Object> scan(Actor actor, UUID run, double threshold) {
        var r = db.one("SELECT competition_id, competition_version_id FROM contest_runs WHERE id=?", run);
        Api.require(access.jury(actor, (UUID) r.get("competition_id")), HttpStatus.FORBIDDEN, "Jury access required");
        double clampedThreshold = Math.max(0.4, Math.min(0.99, threshold));

        var labels = new HashMap<Integer, String>();
        for (var p : db.jdbc.queryForList("SELECT slot, label FROM competition_problems WHERE competition_version_id=?", r.get("competition_version_id"))) {
            labels.put(((Number) p.get("slot")).intValue(), String.valueOf(p.get("label")));
        }

        // Latest ACCEPTED submission per (entry_id, problem_slot) in this run.
        var rows = db.jdbc.queryForList(
                "SELECT DISTINCT ON (s.entry_id, s.problem_slot) " +
                "s.id AS submission_id, s.entry_id, e.display_name AS entry_name, e.team_id IS NOT NULL AS is_team, " +
                "u.handle, s.problem_slot, s.language_code, s.source_code, s.submitted_at " +
                "FROM submissions s " +
                "JOIN run_entries e ON e.id=s.entry_id " +
                "JOIN users u ON u.id=s.submitted_by " +
                "JOIN judging_jobs j ON j.submission_id=s.id AND j.status='COMPLETED' " +
                "JOIN judging_results jr ON jr.job_id=j.id AND jr.verdict='ACCEPTED' " +
                "WHERE s.run_id=? " +
                "ORDER BY s.entry_id, s.problem_slot, s.submitted_at DESC, j.generation DESC",
                run
        );

        record Sample(UUID submissionId, UUID entryId, String entryName, boolean isTeam, String handle,
                      int slot, String language, int lines, Set<String> shingles) {}

        Map<Integer, List<Sample>> byProblem = new HashMap<>();
        for (var row : rows) {
            String code = String.valueOf(row.get("source_code"));
            Set<String> shingles = shingles(code);
            if (shingles.isEmpty()) continue;
            int slot = ((Number) row.get("problem_slot")).intValue();
            int lines = (int) code.lines().filter(l -> !l.isBlank()).count();
            byProblem.computeIfAbsent(slot, k -> new ArrayList<>()).add(new Sample(
                    (UUID) row.get("submission_id"),
                    (UUID) row.get("entry_id"),
                    String.valueOf(row.get("entry_name")),
                    Boolean.TRUE.equals(row.get("is_team")),
                    String.valueOf(row.get("handle")),
                    slot,
                    String.valueOf(row.get("language_code")),
                    lines,
                    shingles
            ));
        }

        List<Map<String, Object>> pairs = new ArrayList<>();
        int compared = 0;
        for (var entry : byProblem.entrySet()) {
            List<Sample> list = entry.getValue();
            for (int i = 0; i < list.size(); i++) {
                Sample a = list.get(i);
                for (int j = i + 1; j < list.size(); j++) {
                    Sample b = list.get(j);
                    if (a.entryId.equals(b.entryId)) continue;
                    compared++;
                    double sim = jaccard(a.shingles, b.shingles);
                    if (sim >= clampedThreshold) {
                        var pair = new LinkedHashMap<String, Object>();
                        pair.put("problem_slot", a.slot);
                        pair.put("label", labels.getOrDefault(a.slot, String.valueOf(a.slot)));
                        pair.put("similarity", Math.round(sim * 1000.0) / 10.0);
                        pair.put("entry_a", a.entryName);
                        pair.put("handle_a", a.handle);
                        pair.put("submission_a", a.submissionId);
                        pair.put("language_a", a.language);
                        pair.put("lines_a", a.lines);
                        pair.put("entry_b", b.entryName);
                        pair.put("handle_b", b.handle);
                        pair.put("submission_b", b.submissionId);
                        pair.put("language_b", b.language);
                        pair.put("lines_b", b.lines);
                        pairs.add(pair);
                    }
                }
            }
        }
        pairs.sort((a, b) -> Double.compare(((Number) b.get("similarity")).doubleValue(), ((Number) a.get("similarity")).doubleValue()));
        if (pairs.size() > MAX_PAIRS) pairs = pairs.subList(0, MAX_PAIRS);

        var out = new LinkedHashMap<String, Object>();
        out.put("threshold", Math.round(clampedThreshold * 100.0));
        out.put("submissions_scanned", rows.size());
        out.put("pairs_compared", compared);
        out.put("matches", pairs);
        return out;
    }

    static Set<String> shingles(String source) {
        String cleaned = BLOCK_COMMENT.matcher(source).replaceAll(" ");
        cleaned = LINE_COMMENT.matcher(cleaned).replaceAll(" ");
        cleaned = STRING_LITERAL.matcher(cleaned).replaceAll(" STR ");
        var matcher = TOKEN.matcher(cleaned);
        List<String> tokens = new ArrayList<>();
        while (matcher.find()) {
            String t = matcher.group();
            if (Character.isDigit(t.charAt(0))) {
                tokens.add("NUM");
            } else if (Character.isLetter(t.charAt(0)) || t.charAt(0) == '_') {
                tokens.add(KEYWORDS.contains(t) ? t : "ID");
            } else {
                tokens.add(t);
            }
        }
        if (tokens.size() < MIN_TOKENS) return Set.of();
        Set<String> set = new HashSet<>(tokens.size());
        for (int i = 0; i <= tokens.size() - K; i++) {
            StringBuilder sb = new StringBuilder(32);
            for (int j = 0; j < K; j++) {
                if (j > 0) sb.append(' ');
                sb.append(tokens.get(i + j));
            }
            set.add(sb.toString());
        }
        return set;
    }

    static double jaccard(Set<String> a, Set<String> b) {
        if (a.isEmpty() || b.isEmpty()) return 0.0;
        Set<String> small = a.size() <= b.size() ? a : b;
        Set<String> large = a.size() <= b.size() ? b : a;
        int inter = 0;
        for (String s : small) if (large.contains(s)) inter++;
        int union = a.size() + b.size() - inter;
        return union == 0 ? 0.0 : (double) inter / union;
    }
}
