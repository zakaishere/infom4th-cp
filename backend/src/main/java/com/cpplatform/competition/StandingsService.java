package com.cpplatform.competition;

import com.cpplatform.common.*;
import com.cpplatform.identity.*;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.http.HttpStatus;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.time.Instant;

@Service
public class StandingsService {
    private record Cached(long until,Object value) {}
    private final ConcurrentHashMap<String,Cached> cache=new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String,Object> locks=new ConcurrentHashMap<>();
    private final Database db;private final CompetitionService contests;private final Permissions access;
    public StandingsService(Database db,CompetitionService contests,Permissions access){this.db=db;this.contests=contests;this.access=access;}

    @EventListener
    public void onRunChanged(CompetitionService.RunChangedEvent event) {
        invalidate(event.runId());
    }

    public void invalidate(UUID run) {
        cache.remove(run+":false");
        cache.remove(run+":true");
    }

    public Object get(Actor actor,UUID run,boolean jury) {
        var r=contests.runAccess(actor,run,false);
        if(jury)Api.require(access.jury(actor,(UUID)r.get("competition_id")),HttpStatus.FORBIDDEN,"Jury access required");
        String key=run+":"+jury;long now=System.currentTimeMillis();
        Cached existing=cache.get(key);if(existing!=null && existing.until>now)return existing.value;
        Object lock=locks.computeIfAbsent(key,k->new Object());
        synchronized(lock) {
            long refreshedAt=System.currentTimeMillis();
            existing=cache.get(key);if(existing!=null && existing.until>refreshedAt)return existing.value;
            var v=db.one("SELECT * FROM competition_versions WHERE id=?",r.get("competition_version_id"));
            long freezeSeconds=((Number)v.get("freeze_before_end_seconds")).longValue();
            Instant cutoff=freezeCutoff(r,freezeSeconds,jury);
            var input=input(run,v);
            if(!jury && CompetitionService.warmup(v))input=opened(input,Api.time(r.get("starts_at")),Instant.now());
            var board=board(input,Api.time(r.get("starts_at")),cutoff);
            var result=new LinkedHashMap<String,Object>();
            result.put("scoring",v.get("scoring_system"));
            result.put("standings",board.rows());
            result.put("entries",input.entries());
            result.put("problems",input.problems().stream().map(p->Map.of("slot",p.get("slot"),"label",p.get("label"),"points",board.points().get(((Number)p.get("slot")).intValue()))).toList());
            result.put("problemStats",board.stats());
            result.put("frozen",cutoff!=null && !Instant.now().isBefore(cutoff));
            result.put("serverTime",Instant.now());
            if(cache.size()>200)cache.entrySet().removeIf(e->e.getValue().until<refreshedAt);
            if(locks.size()>400)locks.keySet().removeIf(k->!cache.containsKey(k));
            cache.put(key,new Cached(refreshedAt+1000,result));return result;
        }
    }

    public static Instant freezeCutoff(Map<String,Object> run,long freezeSeconds,boolean jury) {
        if(jury || run.get("final_standings_released_at")!=null)return null;
        if(run.get("frozen_at")!=null)return Api.time(run.get("frozen_at"));
        return freezeSeconds>0?Api.time(run.get("ends_at")).minusSeconds(freezeSeconds):null;
    }

    /** Everything a board is calculated from, for callers that need the board more than once. */
    public record Input(Map<String,Object> version,List<Map<String,Object>> entries,List<Map<String,Object>> problems,List<Integer> slots,Map<Integer,Integer> points,List<ContestScoring.Submission> submissions,List<ContestScoring.PauseInterval> pauses) {}
    public Input input(UUID run,Map<String,Object> version){return load(Map.of(run,version)).get(run);}
    /** Inputs for several runs in five queries in total, rather than five per run. */
    public Map<UUID,Input> inputs(Collection<UUID> runs) {
        if(runs.isEmpty())return Map.of();
        var versions=new HashMap<UUID,Map<String,Object>>();
        group(db.jdbc.queryForList("SELECT r.id AS run_id,v.* FROM contest_runs r JOIN competition_versions v ON v.id=r.competition_version_id WHERE r.id=ANY(?::uuid[])",(Object)ids(runs)),"run_id")
                .forEach((run,rows)->versions.put(run,rows.get(0)));
        return load(versions);
    }
    private Map<UUID,Input> load(Map<UUID,Map<String,Object>> versions) {
        Object runs=ids(versions.keySet()),versionIds=ids(versions.values().stream().map(v->(UUID)v.get("id")).distinct().toList());
        var entries=group(db.jdbc.queryForList("SELECT e.run_id,e.id,e.display_name,(SELECT string_agg(u.handle,', ' ORDER BY u.handle) FROM run_entry_members m JOIN users u ON u.id=m.user_id WHERE m.entry_id=e.id) AS members FROM run_entries e WHERE e.run_id=ANY(?::uuid[]) AND e.disqualified_at IS NULL ORDER BY e.id",runs),"run_id");
        var problems=group(db.jdbc.queryForList("SELECT competition_version_id,slot,label,points,release_day FROM competition_problems WHERE competition_version_id=ANY(?::uuid[]) ORDER BY slot",versionIds),"competition_version_id");
        var rows=group(db.jdbc.queryForList("SELECT s.run_id,s.id,s.entry_id,s.problem_slot,s.submitted_at,latest.verdict,latest.passed_tests,latest.total_tests FROM submissions s JOIN run_entries e ON e.id=s.entry_id LEFT JOIN LATERAL (SELECT jr.verdict,jr.passed_tests,jr.total_tests FROM judging_jobs j JOIN judging_results jr ON jr.job_id=j.id WHERE j.submission_id=s.id AND j.status='COMPLETED' ORDER BY j.generation DESC LIMIT 1) latest ON true WHERE s.run_id=ANY(?::uuid[]) AND e.disqualified_at IS NULL",runs),"run_id");
        var pauses=group(db.jdbc.queryForList("SELECT run_id,paused_at,resumed_at FROM contest_run_pauses WHERE run_id=ANY(?::uuid[]) ORDER BY paused_at",runs),"run_id");
        var result=new HashMap<UUID,Input>();
        versions.forEach((run,version)->result.put(run,assemble(version,entries.getOrDefault(run,List.of()),problems.getOrDefault((UUID)version.get("id"),List.of()),rows.getOrDefault(run,List.of()),pauses.getOrDefault(run,List.of()))));
        return result;
    }
    private static Input assemble(Map<String,Object> version,List<Map<String,Object>> entries,List<Map<String,Object>> problems,List<Map<String,Object>> rows,List<Map<String,Object>> pauseRows) {
        List<Integer> slots=new ArrayList<>();Map<Integer,Integer> points=new HashMap<>();
        for(var p:problems){int slot=((Number)p.get("slot")).intValue();slots.add(slot);if(p.get("points")!=null)points.put(slot,((Number)p.get("points")).intValue());}
        var submissions=rows.stream().map(s->new ContestScoring.Submission((UUID)s.get("id"),(UUID)s.get("entry_id"),((Number)s.get("problem_slot")).intValue(),Api.time(s.get("submitted_at")),(String)s.get("verdict"),
                s.get("passed_tests")==null?0:((Number)s.get("passed_tests")).intValue(),s.get("total_tests")==null?0:((Number)s.get("total_tests")).intValue())).toList();
        var pauses=pauseRows.stream().map(p->new ContestScoring.PauseInterval(Api.time(p.get("paused_at")),p.get("resumed_at")==null?null:Api.time(p.get("resumed_at")))).toList();
        return new Input(version,entries,problems,slots,points,submissions,pauses);
    }
    /** The board of a warmup shows only the problems whose day has come. */
    static Input opened(Input in,Instant starts,Instant now) {
        var problems=in.problems().stream().filter(p->!now.isBefore(CompetitionService.opensAt(starts,p.get("release_day")))).toList();
        var slots=problems.stream().map(p->((Number)p.get("slot")).intValue()).toList();
        var open=new HashSet<>(slots);
        return new Input(in.version(),in.entries(),problems,slots,in.points(),in.submissions().stream().filter(s->open.contains(s.slot())).toList(),in.pauses());
    }
    private static String[] ids(Collection<UUID> ids){return ids.stream().map(UUID::toString).toArray(String[]::new);}
    /** Groups rows by a key column, keeping their order and removing the key so responses look as they did per run. */
    private static Map<UUID,List<Map<String,Object>>> group(List<Map<String,Object>> rows,String key) {
        var grouped=new HashMap<UUID,List<Map<String,Object>>>();
        for(var row:rows)grouped.computeIfAbsent((UUID)row.remove(key),k->new ArrayList<>()).add(row);
        return grouped;
    }
    public ContestScoring.Board board(Input in,Instant starts,Instant cutoff) {
        var v=in.version();
        return ContestScoring.calculate((String)v.get("scoring_system"),in.entries().stream().map(e->(UUID)e.get("id")).toList(),in.slots(),in.points(),in.submissions(),
                starts,cutoff,((Number)v.get("wrong_attempt_penalty_seconds")).longValue(),Boolean.TRUE.equals(v.get("penalize_compilation_errors")),in.pauses());
    }
}
