package com.cpplatform.competition;

import com.cpplatform.common.*;
import com.cpplatform.identity.*;
import com.cpplatform.laboratory.LaboratoryService;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.http.HttpStatus;
import java.util.*;
import java.time.Instant;
import java.sql.Timestamp;

@Service
public class CompetitionService {
    public record RunChangedEvent(UUID runId) {}
    private final Database db;private final Permissions access;private final LaboratoryService lab;
    private final ContestResults results;private final LeaderboardService leaderboard;private final ApplicationEventPublisher events;
    public CompetitionService(Database db,Permissions access,LaboratoryService lab,@org.springframework.context.annotation.Lazy ContestResults results,LeaderboardService leaderboard,ApplicationEventPublisher events){
        this.db=db;this.access=access;this.lab=lab;this.results=results;this.leaderboard=leaderboard;this.events=events;
    }
    @Transactional
    public UUID create(Actor actor,Map<String,Object> body) {
        access.organizer(actor);
        UUID id=db.id("INSERT INTO competitions(slug,title,owner_id,cover_url,theme) VALUES (?,?,?,?,?) RETURNING id",
                Api.text(body,"slug",120),Api.text(body,"title",255),actor.id(),
                coverUrl(body.get("coverUrl")),body.containsKey("theme")?contestTheme(body.get("theme")):"aurora");
        String mode=Api.optional(body,"mode","INDIVIDUAL",16);
        Api.require(List.of("INDIVIDUAL","TEAM").contains(mode),HttpStatus.BAD_REQUEST,"Invalid competition mode");
        int size=mode.equals("TEAM")?Api.number(body,"maxTeamSize",3,1,10):1;
        String format=format(body);
        boolean warmup=WARMUP.equals(format),basic=BASIC.equals(format);
        // Format acts primarily as a category/preset: every contest can customize scoring, duration (minutes to multi-day), freeze and full screen.
        String scoring=body.containsKey("scoringSystem")?scoring(body,warmup?"IOI":"ICPC"):(warmup?"IOI":"ICPC");
        int duration=body.containsKey("durationSeconds")?Api.number(body,"durationSeconds",10800,60,MAX_DURATION_SECONDS)
                :(warmup || body.containsKey("days"))?Api.number(body,"days",7,1,60)*DAY
                :(basic?5400:10800);
        int freeze=Api.number(body,"freezeBeforeEndSeconds",0,0,duration-1);
        boolean practice=body.containsKey("publishToPractice")?Boolean.TRUE.equals(body.get("publishToPractice")):warmup;
        boolean requireFullscreen=body.containsKey("requireFullscreen")?Boolean.TRUE.equals(body.get("requireFullscreen")):(!warmup && duration<=DAY);
        boolean rated=body.containsKey("rated")?Boolean.TRUE.equals(body.get("rated")):(!warmup && !basic);
        UUID version=db.id("INSERT INTO competition_versions(competition_id,version_number,duration_seconds,mode,max_team_size,description_md,rules_md,wrong_attempt_penalty_seconds,penalize_compilation_errors,freeze_before_end_seconds,created_by,scoring_system,contest_format,publish_to_practice,require_fullscreen) VALUES (?,1,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
                id,duration,mode,size,Api.optional(body,"description","",262144),
                Api.optional(body,"rules","",262144),Api.number(body,"wrongAttemptPenaltySeconds",1200,0,86400),
                Boolean.TRUE.equals(body.get("penalizeCompilationErrors")),freeze,actor.id(),scoring,format,practice,requireFullscreen);
        if(!rated)db.jdbc.update("UPDATE competitions SET rated=false WHERE id=?",id);
        for(String language:Api.languages(body))db.jdbc.update("INSERT INTO competition_version_languages VALUES (?,?)",version,language);
        db.audit(actor.id(),"COMPETITION_CREATE","competition",id,null);return id;
    }
    static final String WARMUP="WARMUP",BASIC="BASIC";
    static final int DAY=86400,MAX_WARMUP_DAYS=60,MAX_DURATION_SECONDS=60*DAY;
    static final List<String> FORMATS=List.of("STANDARD",BASIC,WARMUP);
    /** Colour themes offered by the contest builder; the frontend maps each to its palette. */
    static final List<String> THEMES=List.of("aurora","emerald","violet","amber","rose","ocean","sunset","graphite");
    /** Settings that form the sealed snapshot and therefore cannot change after publishing. */
    static final Set<String> CONFIGURATION_FIELDS=Set.of("format","mode","maxTeamSize","durationSeconds","days",
            "freezeBeforeEndSeconds","publishToPractice","requireFullscreen","scoringSystem","penalizeCompilationErrors",
            "wrongAttemptPenaltySeconds","languages","registrationOpensAt","registrationClosesAt","rated");
    /** A cover is a web image URL or an uploaded cover path served by the platform. */
    static String coverUrl(Object value) {
        if(value==null)return null;
        String url=String.valueOf(value).trim();
        if(url.isEmpty())return null;
        boolean web=url.matches("(?i)^https?://\\S+$");
        boolean uploaded=url.matches("(?i)^/api/media/covers/[a-z0-9][a-z0-9._-]*\\.(png|jpe?g|gif|webp|avif)$");
        Api.require(url.length()<=2048 && (web||uploaded),HttpStatus.BAD_REQUEST,"Cover must be an http(s) image URL or an uploaded image");
        return url;
    }
    static String contestTheme(Object value) {
        String theme=String.valueOf(value);
        Api.require(THEMES.contains(theme),HttpStatus.BAD_REQUEST,"Pick a theme from "+THEMES);
        return theme;
    }
    /** Public text may be as long as a problem statement; blank is allowed. */
    static String markdown(Map<String,Object> body,String key) {
        Object value=body.get(key);
        Api.require(value instanceof String && ((String)value).length()<=262144,HttpStatus.BAD_REQUEST,"Invalid "+key);
        return (String)value;
    }
    static String format(Map<String,Object> body) {
        String value=Api.optional(body,"format","STANDARD",16);
        Api.require(FORMATS.contains(value),HttpStatus.BAD_REQUEST,"Format must be one of "+FORMATS);
        return value;
    }
    static boolean warmup(Map<String,Object> version){return WARMUP.equals(version.get("contest_format"));}
    /** Number of days covered by a contest (at least 1). */
    static int days(Map<String,Object> version){return Math.max(1,(int)Math.ceil(((Number)version.get("duration_seconds")).doubleValue()/DAY));}
    /** When a problem of a run opens: the start for day 1, or start + (day - 1) days when staggered. */
    static Instant opensAt(Instant runStart,Object releaseDay){return runStart.plusSeconds((long)DAY*(((Number)releaseDay).intValue()-1));}
    static String scoring(Map<String,Object> body,String fallback) {
        String value=Api.optional(body,"scoringSystem",fallback,16);
        Api.require(ContestScoring.SYSTEMS.contains(value),HttpStatus.BAD_REQUEST,"Scoring must be one of "+ContestScoring.SYSTEMS);
        return value;
    }
    /**
     * Edits a contest before it starts. Both presentation and configuration (duration, freeze,
     * scoring, fullscreen, languages, etc.) stay editable until the official run starts, and any
     * pending official run's end time is automatically synced when duration changes.
     */
    @Transactional
    public void edit(Actor actor,UUID competition,Map<String,Object> body) {
        access.competition(actor,competition,false);
        var c=db.one("SELECT status FROM competitions WHERE id=? FOR UPDATE",competition);
        Api.require(List.of("DRAFT","INTERNAL_TESTING","READY","SCHEDULED").contains(c.get("status")),HttpStatus.CONFLICT,"Contest settings are locked once the contest has started");
        var v=version(competition);
        boolean sealed=v.get("sealed_at")!=null;
        Api.require(canEditPresentation(v),HttpStatus.CONFLICT,"Contest settings are locked once the contest has started");
        if(sealed) {
            db.jdbc.queryForList("SELECT set_config('cp.competition_presentation_edit','on',true)");
            db.jdbc.queryForList("SELECT set_config('cp.competition_prestart_edit','on',true)");
        }
        if(body.containsKey("title"))db.jdbc.update("UPDATE competitions SET title=? WHERE id=?",Api.text(body,"title",255),competition);
        if(body.containsKey("coverUrl"))db.jdbc.update("UPDATE competitions SET cover_url=? WHERE id=?",coverUrl(body.get("coverUrl")),competition);
        if(body.containsKey("theme"))db.jdbc.update("UPDATE competitions SET theme=? WHERE id=?",contestTheme(body.get("theme")),competition);
        for(var field:Map.of("description","description_md","rules","rules_md").entrySet())
            if(body.containsKey(field.getKey()))db.jdbc.update("UPDATE competition_versions SET "+field.getValue()+"=? WHERE id=?",markdown(body,field.getKey()),v.get("id"));
        if(body.containsKey("rated"))db.jdbc.update("UPDATE competitions SET rated=? WHERE id=?",Boolean.TRUE.equals(body.get("rated")),competition);
        if(body.containsKey("format"))db.jdbc.update("UPDATE competition_versions SET contest_format=? WHERE id=?",format(body),v.get("id"));
        if(body.containsKey("mode")) {
            String mode=Api.text(body,"mode",16);
            Api.require(List.of("INDIVIDUAL","TEAM").contains(mode),HttpStatus.BAD_REQUEST,"Invalid competition mode");
            if(!mode.equals(v.get("mode"))) {
                Api.require(!db.exists("SELECT EXISTS(SELECT 1 FROM registrations WHERE competition_id=?)",competition),HttpStatus.CONFLICT,"Cannot switch between individual and team mode after participants have registered");
            }
            int size=mode.equals("TEAM")?Api.number(body,"maxTeamSize",3,1,10):1;
            db.jdbc.update("UPDATE competition_versions SET mode=?,max_team_size=? WHERE id=?",mode,size,v.get("id"));
        } else if(body.containsKey("maxTeamSize") && "TEAM".equals(v.get("mode"))) {
            db.jdbc.update("UPDATE competition_versions SET max_team_size=? WHERE id=?",Api.number(body,"maxTeamSize",3,1,10),v.get("id"));
        }
        int nextDuration=((Number)v.get("duration_seconds")).intValue();
        if(body.containsKey("durationSeconds")) {
            nextDuration=Api.number(body,"durationSeconds",3600,60,MAX_DURATION_SECONDS);
        } else if(body.containsKey("days")) {
            int days=Api.number(body,"days",7,1,60);
            Api.require(!db.exists("SELECT EXISTS(SELECT 1 FROM competition_problems WHERE competition_version_id=? AND release_day>?)",v.get("id"),days),HttpStatus.CONFLICT,"Some problems open after day "+days+"; move them to an earlier day first");
            nextDuration=days*DAY;
        }
        int nextFreeze=body.containsKey("freezeBeforeEndSeconds")
                ?Api.number(body,"freezeBeforeEndSeconds",0,0,nextDuration-1)
                :Math.min(((Number)v.get("freeze_before_end_seconds")).intValue(),nextDuration-1);
        if(body.containsKey("durationSeconds") || body.containsKey("days") || body.containsKey("freezeBeforeEndSeconds")) {
            int maxSpanDays=Math.max(1,(int)Math.ceil(nextDuration/(double)DAY));
            Api.require(!db.exists("SELECT EXISTS(SELECT 1 FROM competition_problems WHERE competition_version_id=? AND release_day>?)",v.get("id"),maxSpanDays),HttpStatus.CONFLICT,"Some problems open after day "+maxSpanDays+"; move them to an earlier day first");
            db.jdbc.update("UPDATE competition_versions SET duration_seconds=?,freeze_before_end_seconds=? WHERE id=?",nextDuration,nextFreeze,v.get("id"));
            // Keep any pending official run's end time aligned with the updated duration.
            var pendingRuns=db.jdbc.queryForList("SELECT id FROM contest_runs WHERE competition_id=? AND kind='OFFICIAL' AND status='PENDING'",competition);
            if(!pendingRuns.isEmpty()) {
                db.jdbc.queryForList("SELECT set_config('cp.run_clock_change','on',true)");
                for(var pr:pendingRuns) {
                    UUID runId=(UUID)pr.get("id");
                    db.jdbc.update("UPDATE contest_runs SET ends_at=starts_at+make_interval(secs=>?) WHERE id=?",nextDuration,runId);
                    db.jdbc.update("INSERT INTO run_events(run_id,kind) VALUES (?,'RUN_UPDATED')",runId);
                }
            }
        }
        if(body.containsKey("publishToPractice"))db.jdbc.update("UPDATE competition_versions SET publish_to_practice=? WHERE id=?",Boolean.TRUE.equals(body.get("publishToPractice")),v.get("id"));
        if(body.containsKey("requireFullscreen"))db.jdbc.update("UPDATE competition_versions SET require_fullscreen=? WHERE id=?",Boolean.TRUE.equals(body.get("requireFullscreen")),v.get("id"));
        if(body.containsKey("scoringSystem"))db.jdbc.update("UPDATE competition_versions SET scoring_system=? WHERE id=?",scoring(body,"ICPC"),v.get("id"));
        if(body.containsKey("penalizeCompilationErrors"))db.jdbc.update("UPDATE competition_versions SET penalize_compilation_errors=? WHERE id=?",Boolean.TRUE.equals(body.get("penalizeCompilationErrors")),v.get("id"));
        if(body.containsKey("wrongAttemptPenaltySeconds"))db.jdbc.update("UPDATE competition_versions SET wrong_attempt_penalty_seconds=? WHERE id=?",Api.number(body,"wrongAttemptPenaltySeconds",1200,0,86400),v.get("id"));
        if(body.containsKey("languages")) {
            Set<String> nextLangs=new LinkedHashSet<>(Api.languages(body));
            Set<String> currentLangs=new HashSet<>(db.jdbc.queryForList("SELECT language_code FROM competition_version_languages WHERE competition_version_id=?",String.class,v.get("id")));
            for(String removed:currentLangs) {
                if(!nextLangs.contains(removed)) {
                    Api.require(!db.exists("SELECT EXISTS(SELECT 1 FROM submissions WHERE competition_version_id=? AND language_code=?)",v.get("id"),removed),
                            HttpStatus.CONFLICT,"Cannot remove language "+removed+" because submissions already exist in it");
                    db.jdbc.update("DELETE FROM competition_version_languages WHERE competition_version_id=? AND language_code=?",v.get("id"),removed);
                }
            }
            for(String added:nextLangs) {
                if(!currentLangs.contains(added))
                    db.jdbc.update("INSERT INTO competition_version_languages VALUES (?,?) ON CONFLICT DO NOTHING",v.get("id"),added);
            }
        }
        for(var field:Map.of("registrationOpensAt","registration_opens_at","registrationClosesAt","registration_closes_at").entrySet())
            if(body.containsKey(field.getKey()))db.jdbc.update("UPDATE competition_versions SET "+field.getValue()+"=? WHERE id=?",Timestamp.from(Api.instant(body.get(field.getKey()))),v.get("id"));
        db.audit(actor.id(),"COMPETITION_EDIT","competition",competition,null);
    }
    /** A sealed snapshot may still receive new public text until its official run has started. */
    private boolean canEditPresentation(Map<String,Object> v) {
        if(v.get("sealed_at")==null)return true;
        return !db.exists("SELECT EXISTS(SELECT 1 FROM contest_runs r WHERE r.competition_version_id=? AND r.kind='OFFICIAL' AND (r.status<>'PENDING' OR r.starts_at<=now()))",v.get("id"));
    }
    /** Permanently deletes a competition and all of its runs, registrations, entries, and submissions. */
    @Transactional
    public void delete(Actor actor,UUID competition,String reason) {
        access.competition(actor,competition,true);
        var c=db.one("SELECT id,title,slug FROM competitions WHERE id=? FOR UPDATE",competition);
        db.jdbc.queryForList("SELECT set_config('cp.contest_delete','on',true)");
        db.jdbc.update("DELETE FROM test_case_results WHERE job_id IN (SELECT j.id FROM judging_jobs j JOIN submissions s ON s.id=j.submission_id JOIN contest_runs r ON r.id=s.run_id WHERE r.competition_id=?)",competition);
        db.jdbc.update("DELETE FROM judging_results WHERE job_id IN (SELECT j.id FROM judging_jobs j JOIN submissions s ON s.id=j.submission_id JOIN contest_runs r ON r.id=s.run_id WHERE r.competition_id=?)",competition);
        db.jdbc.update("DELETE FROM judge_outbox WHERE job_id IN (SELECT j.id FROM judging_jobs j JOIN submissions s ON s.id=j.submission_id JOIN contest_runs r ON r.id=s.run_id WHERE r.competition_id=?)",competition);
        db.jdbc.update("DELETE FROM judging_jobs WHERE submission_id IN (SELECT s.id FROM submissions s JOIN contest_runs r ON r.id=s.run_id WHERE r.competition_id=?)",competition);
        db.jdbc.update("DELETE FROM submissions WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM fullscreen_events WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM contest_results WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM contest_result_runs WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM clarifications WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM announcements WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM run_events WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM run_entry_members WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM run_entries WHERE run_id IN (SELECT id FROM contest_runs WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM contest_runs WHERE competition_id=?",competition);
        db.jdbc.update("DELETE FROM registrations WHERE competition_id=?",competition);
        db.jdbc.update("DELETE FROM competition_invitations WHERE competition_id=?",competition);
        db.jdbc.update("DELETE FROM competition_problems WHERE competition_version_id IN (SELECT id FROM competition_versions WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM competition_version_languages WHERE competition_version_id IN (SELECT id FROM competition_versions WHERE competition_id=?)",competition);
        db.jdbc.update("DELETE FROM competition_versions WHERE competition_id=?",competition);
        db.jdbc.update("DELETE FROM competition_staff WHERE competition_id=?",competition);
        db.jdbc.update("DELETE FROM competitions WHERE id=?",competition);
        results.invalidate();leaderboard.invalidate();
        db.audit(actor.id(),"COMPETITION_DELETE","competition",competition,c.get("title")+" ("+c.get("slug")+")"+(reason!=null&&!reason.isBlank()?": "+reason:""));
    }
    /** Problems can be edited before sealing, or while a scheduled/manual-start official run has not started yet. */
    private boolean canEditProblems(Map<String,Object> v) {
        if(v.get("sealed_at")==null)return true;
        return db.exists("SELECT EXISTS(SELECT 1 FROM contest_runs r WHERE r.competition_version_id=? AND r.kind='OFFICIAL' AND r.status='PENDING' AND r.starts_at>now())",v.get("id"))
                && !db.exists("SELECT EXISTS(SELECT 1 FROM contest_runs r WHERE r.competition_version_id=? AND r.kind='OFFICIAL' AND (r.status<>'PENDING' OR r.starts_at<=now()))",v.get("id"));
    }
    @Transactional
    public void detach(Actor actor,UUID competition,int slot) {
        access.competition(actor,competition,false);db.one("SELECT id FROM competitions WHERE id=? FOR UPDATE",competition);
        var v=version(competition);Api.require(canEditProblems(v),HttpStatus.CONFLICT,"Problems are locked once the contest has started");
        Api.require(!db.exists("SELECT EXISTS(SELECT 1 FROM submissions WHERE competition_version_id=? AND problem_slot=?)",v.get("id"),slot),HttpStatus.CONFLICT,"Cannot remove a problem that already has submissions");
        db.jdbc.update("DELETE FROM competition_problems WHERE competition_version_id=? AND slot=?",v.get("id"),slot);
    }
    public Map<String,Object> version(UUID competition) {
        return db.one("SELECT * FROM competition_versions WHERE competition_id=? ORDER BY version_number DESC LIMIT 1",competition);
    }
    @Transactional
    public UUID cloneVersion(Actor actor,UUID competition) {
        access.competition(actor,competition,false);
        var contest=db.one("SELECT * FROM competitions WHERE id=? FOR UPDATE",competition);
        Api.require(List.of("DRAFT","INTERNAL_TESTING","READY").contains(contest.get("status")),HttpStatus.CONFLICT,"Contest is already scheduled");
        var v=version(competition);Api.require(v.get("sealed_at")!=null,HttpStatus.CONFLICT,"Current snapshot is editable");
        UUID next=db.id("INSERT INTO competition_versions(competition_id,version_number,description_md,rules_md,mode,max_team_size,duration_seconds,scoring_system,wrong_attempt_penalty_seconds,penalize_compilation_errors,freeze_before_end_seconds,created_by,contest_format,publish_to_practice,require_fullscreen) SELECT competition_id,version_number+1,description_md,rules_md,mode,max_team_size,duration_seconds,scoring_system,wrong_attempt_penalty_seconds,penalize_compilation_errors,freeze_before_end_seconds,?,contest_format,publish_to_practice,require_fullscreen FROM competition_versions WHERE id=? RETURNING id",actor.id(),v.get("id"));
        db.jdbc.update("INSERT INTO competition_problems(competition_version_id,slot,label,problem_id,problem_version_id,points,release_day) SELECT ?,slot,label,problem_id,problem_version_id,points,release_day FROM competition_problems WHERE competition_version_id=?",next,v.get("id"));
        db.jdbc.update("INSERT INTO competition_version_languages SELECT ?,language_code FROM competition_version_languages WHERE competition_version_id=?",next,v.get("id"));
        if("READY".equals(contest.get("status")))db.jdbc.update("UPDATE competitions SET status='INTERNAL_TESTING' WHERE id=?",competition);
        return next;
    }
    @Transactional
    public void attach(Actor actor,UUID competition,UUID problemVersion,int slot,String label){attach(actor,competition,problemVersion,slot,label,null,1);}
    @Transactional
    public void attach(Actor actor,UUID competition,UUID problemVersion,int slot,String label,Integer points){attach(actor,competition,problemVersion,slot,label,points,1);}
    /**
     * points: optional value for IOI, Codeforces and AtCoder scoring; null uses the system default.
     * releaseDay: the day a warmup problem opens (1 = at the start); always 1 in other contests.
     */
    @Transactional
    public void attach(Actor actor,UUID competition,UUID problemVersion,int slot,String label,Integer points,int releaseDay) {
        access.competition(actor,competition,false);access.problemRead(actor,problemVersion);
        Api.require(!db.exists("SELECT EXISTS(SELECT 1 FROM problems p JOIN problem_versions v ON v.problem_id=p.id WHERE v.id=? AND p.system_benchmark)",problemVersion),HttpStatus.CONFLICT,"The benchmark problem cannot be used in a contest");
        db.one("SELECT id FROM competitions WHERE id=? FOR UPDATE",competition);
        var v=version(competition);Api.require(canEditProblems(v),HttpStatus.CONFLICT,"Problems are locked once the contest has started");
        if(v.get("sealed_at")!=null)
            Api.require(db.exists("SELECT EXISTS(SELECT 1 FROM problem_versions pv WHERE pv.id=? AND pv.status IN ('APPROVED','PUBLISHED') AND EXISTS(SELECT 1 FROM problem_validation_results r WHERE r.problem_version_id=pv.id AND r.status='PASSED'))",problemVersion),HttpStatus.CONFLICT,"Only approved and validated problems can be added to a published contest");
        Api.require(!db.exists("SELECT EXISTS(SELECT 1 FROM problem_versions pv JOIN problems p ON p.id=pv.problem_id WHERE pv.id=? AND p.archived_at IS NOT NULL)",problemVersion),HttpStatus.CONFLICT,"This problem was deleted; restore it first");
        Api.require(!db.exists("SELECT EXISTS(SELECT 1 FROM competition_problems cp JOIN problem_versions pv ON pv.problem_id=cp.problem_id WHERE cp.competition_version_id=? AND pv.id=?)",v.get("id"),problemVersion),HttpStatus.CONFLICT,"This problem is already in the contest");
        Api.require(releaseDay>=1 && releaseDay<=(warmup(v)?days(v):1),HttpStatus.BAD_REQUEST,warmup(v)?"Pick a day from 1 to "+days(v):"Problems of this contest all open at the start");
        db.jdbc.update("INSERT INTO competition_problems(competition_version_id,slot,label,problem_id,problem_version_id,points,release_day) SELECT ?,?,?,problem_id,id,?,? FROM problem_versions WHERE id=?",
                v.get("id"),slot,label,points,releaseDay,problemVersion);
    }
    /** Moves a warmup problem to another day before the contest starts. */
    @Transactional
    public void setReleaseDay(Actor actor,UUID competition,int slot,int releaseDay) {
        access.competition(actor,competition,false);db.one("SELECT id FROM competitions WHERE id=? FOR UPDATE",competition);
        var v=version(competition);Api.require(canEditProblems(v),HttpStatus.CONFLICT,"Problems are locked once the contest has started");
        Api.require(warmup(v),HttpStatus.BAD_REQUEST,"Only warmup problems open by day");
        Api.require(releaseDay>=1 && releaseDay<=days(v),HttpStatus.BAD_REQUEST,"Pick a day from 1 to "+days(v));
        Api.require(db.jdbc.update("UPDATE competition_problems SET release_day=? WHERE competition_version_id=? AND slot=?",releaseDay,v.get("id"),slot)==1,HttpStatus.NOT_FOUND,"No problem in that slot");
    }
    /** Whether a problem of the run is open now; the jury always sees everything. */
    public boolean released(Map<String,Object> run,int slot) {
        var p=db.jdbc.queryForList("SELECT release_day FROM competition_problems WHERE competition_version_id=? AND slot=?",run.get("competition_version_id"),slot);
        Api.require(!p.isEmpty(),HttpStatus.NOT_FOUND,"Problem not found");
        return !Instant.now().isBefore(opensAt(Api.time(run.get("starts_at")),p.get(0).get("release_day")));
    }
    public List<String> readiness(Actor actor,UUID competition){access.competition(actor,competition,false);return readiness(competition);}
    public List<String> readiness(UUID competition) {
        var v=version(competition);List<String> errors=new ArrayList<>();
        var problems=db.jdbc.queryForList("SELECT p.* FROM competition_problems cp JOIN problem_versions p ON p.id=cp.problem_version_id WHERE cp.competition_version_id=?",v.get("id"));
        if(problems.isEmpty())errors.add("No problems assigned");
        for(var p:problems) {
            if(!List.of("APPROVED","PUBLISHED").contains(p.get("status")))errors.add("Problem is not approved: "+p.get("title"));
            if(!db.exists("SELECT EXISTS(SELECT 1 FROM problem_validation_results WHERE problem_version_id=? AND status='PASSED')",p.get("id")))errors.add("Missing passing validation: "+p.get("title"));
            if(!db.exists("SELECT EXISTS(SELECT 1 FROM competition_version_languages c JOIN problem_version_languages p ON p.language_code=c.language_code WHERE c.competition_version_id=? AND p.problem_version_id=?)",v.get("id"),p.get("id")))errors.add("No allowed language for "+p.get("title"));
        }
        for(var p:problems) {
            if(db.exists("SELECT EXISTS(SELECT 1 FROM problem_version_languages pl JOIN competition_version_languages cl ON cl.language_code=pl.language_code LEFT JOIN languages l ON l.code=pl.language_code WHERE pl.problem_version_id=? AND cl.competition_version_id=? AND NOT(l.enabled AND EXISTS(SELECT 1 FROM judge_workers w WHERE w.status='ONLINE' AND w.last_heartbeat_at>now()-interval '90 seconds' AND w.runtime_manifest->>'lane'='official' AND w.runtime_manifest->l.code->>'imageId'=(SELECT image_id FROM problem_runtime_pins pin WHERE pin.problem_version_id=pl.problem_version_id AND pin.language_code=l.code) AND w.runtime_manifest->l.code->>'verified'='true' AND (w.runtime_manifest->>'maxMemoryMb')::integer>=?)))",p.get("id"),v.get("id"),p.get("memory_limit_mb")))
                errors.add("No official worker with sufficient memory for "+p.get("title"));
        }
        return errors;
    }
    @Transactional
    public UUID rehearsal(Actor actor,UUID competition,Map<String,Object> body) {
        access.competition(actor,competition,false);
        var c=db.one("SELECT * FROM competitions WHERE id=? FOR UPDATE",competition);
        Api.require(List.of("DRAFT","INTERNAL_TESTING","READY").contains(c.get("status")),HttpStatus.CONFLICT,"Cannot rehearse a scheduled or finished contest");
        if("DRAFT".equals(c.get("status")))db.jdbc.update("UPDATE competitions SET status='INTERNAL_TESTING' WHERE id=?",competition);
        var v=version(competition);
        if(v.get("sealed_at")==null)db.jdbc.update("UPDATE competition_versions SET sealed_at=now() WHERE id=?",v.get("id"));
        UUID run=createRun(competition,v,"REHEARSAL",actor.id(),Instant.now());
        if("INDIVIDUAL".equals(v.get("mode"))) {
            Object users=body.getOrDefault("userIds",List.of(actor.id().toString()));
            Api.require(users instanceof List<?> && ((List<?>)users).size()<=100,HttpStatus.BAD_REQUEST,"Invalid rehearsal users");
            for(Object user:(List<?>)users)addIndividual(run,Api.uuid(user));
        } else {
            Object teams=body.get("teamIds");Api.require(teams instanceof List<?> && !((List<?>)teams).isEmpty(),HttpStatus.BAD_REQUEST,"Specify rehearsal teamIds");
            for(Object team:(List<?>)teams)addTeam(run,Api.uuid(team),((Number)v.get("max_team_size")).intValue());
        }
        db.audit(actor.id(),"REHEARSAL_START","run",run,null);return run;
    }
    private UUID createRun(UUID competition,Map<String,Object> v,String kind,UUID actor,Instant start,boolean manualStart) {
        return db.id("INSERT INTO contest_runs(competition_id,competition_version_id,kind,created_by,starts_at,ends_at,status,manual_start) VALUES (?,?,?,?,?,?,?,?) RETURNING id",
                competition,v.get("id"),kind,actor,Timestamp.from(start),Timestamp.from(start.plusSeconds(((Number)v.get("duration_seconds")).longValue())),kind.equals("REHEARSAL")?"RUNNING":"PENDING",manualStart);
    }
    private UUID createRun(UUID competition,Map<String,Object> v,String kind,UUID actor,Instant start) {
        return createRun(competition,v,kind,actor,start,false);
    }
    /** Publishes the contest for registration without auto-starting; it begins only when the organizer clicks Start now. */
    @Transactional
    public UUID scheduleManual(Actor actor,UUID competition,String visibility) {
        return scheduleInternal(actor,competition,Instant.now().plusSeconds(3650L*DAY),visibility,true);
    }
    @Transactional
    public UUID schedule(Actor actor,UUID competition,Instant start,String visibility) {
        return scheduleInternal(actor,competition,start,visibility,false);
    }
    private UUID scheduleInternal(Actor actor,UUID competition,Instant start,String visibility,boolean manualStart) {
        access.competition(actor,competition,true);
        var c=db.one("SELECT * FROM competitions WHERE id=? FOR UPDATE",competition);
        Api.require(List.of("INTERNAL_TESTING","READY").contains(c.get("status")),HttpStatus.CONFLICT,"Run internal testing first");
        var errors=readiness(competition);Api.require(errors.isEmpty(),HttpStatus.CONFLICT,String.join("; ",errors));
        Api.require(start.isAfter(Instant.now()),HttpStatus.BAD_REQUEST,"Schedule a future start time");
        Api.require(List.of("PUBLIC","UNLISTED","PRIVATE").contains(visibility),HttpStatus.BAD_REQUEST,"Invalid visibility");
        var v=version(competition);
        if(v.get("sealed_at")==null)db.jdbc.update("UPDATE competition_versions SET sealed_at=now() WHERE id=?",v.get("id"));
        if("INTERNAL_TESTING".equals(c.get("status")))db.jdbc.update("UPDATE competitions SET status='READY' WHERE id=?",competition);
        db.jdbc.update("UPDATE competitions SET status='SCHEDULED',published_at=now(),visibility=? WHERE id=?",visibility,competition);
        UUID run=createRun(competition,v,"OFFICIAL",actor.id(),start,manualStart);
        for(var reg:db.jdbc.queryForList("SELECT * FROM registrations WHERE competition_id=? AND status='APPROVED'",competition))
            if(reg.get("user_id")!=null)addIndividual(run,(UUID)reg.get("user_id"));else addTeam(run,(UUID)reg.get("team_id"),((Number)v.get("max_team_size")).intValue());
        db.audit(actor.id(),"COMPETITION_SCHEDULE","competition",competition,manualStart?"Manual start (registration open)":null);return run;
    }
    /** Reschedules a pending official run (change start time, toggle manual start, or change visibility) before it starts. */
    @Transactional
    public void reschedule(Actor actor,UUID competition,Map<String,Object> body) {
        access.competition(actor,competition,true);
        var c=db.one("SELECT status FROM competitions WHERE id=? FOR UPDATE",competition);
        Api.require("SCHEDULED".equals(c.get("status")),HttpStatus.CONFLICT,"Only a scheduled contest that has not started yet can be rescheduled");
        var run=db.one("SELECT * FROM contest_runs WHERE competition_id=? AND kind='OFFICIAL' FOR UPDATE",competition);
        Api.require("PENDING".equals(run.get("status")) && Instant.now().isBefore(Api.time(run.get("starts_at"))),HttpStatus.CONFLICT,"The contest has already started");
        if(body.containsKey("visibility")) {
            String visibility=Api.text(body,"visibility",16);
            Api.require(List.of("PUBLIC","UNLISTED","PRIVATE").contains(visibility),HttpStatus.BAD_REQUEST,"Invalid visibility");
            db.jdbc.update("UPDATE competitions SET visibility=? WHERE id=?",visibility,competition);
        }
        boolean manual=Boolean.TRUE.equals(body.get("manualStart"));
        if(body.containsKey("manualStart") || body.containsKey("startsAt")) {
            Instant start=manual?Instant.now().plusSeconds(3650L*DAY):Api.instant(body.get("startsAt"));
            Api.require(start.isAfter(Instant.now()),HttpStatus.BAD_REQUEST,"Schedule a future start time");
            var v=version(competition);
            long duration=((Number)v.get("duration_seconds")).longValue();
            db.jdbc.queryForList("SELECT set_config('cp.run_clock_change','on',true)");
            db.jdbc.update("UPDATE contest_runs SET starts_at=?,ends_at=?,manual_start=? WHERE id=?",
                    Timestamp.from(start),Timestamp.from(start.plusSeconds(duration)),manual,run.get("id"));
            db.jdbc.update("INSERT INTO run_events(run_id,kind) VALUES (?,'RUN_UPDATED')",run.get("id"));
        }
        db.audit(actor.id(),"COMPETITION_RESCHEDULE","competition",competition,manual?"Switched to manual start":null);
    }
    @Transactional
    public UUID register(Actor actor,UUID competition,UUID team) {
        var c=db.one("SELECT * FROM competitions WHERE id=? FOR UPDATE",competition);
        // Late registration is allowed while the contest runs (late entrants simply have less time).
        Api.require(c.get("published_at")!=null && List.of("SCHEDULED","RUNNING").contains(c.get("status")),HttpStatus.CONFLICT,"Registration is not open");
        Api.require(!"PRIVATE".equals(c.get("visibility")) || access.jury(actor,competition) || db.exists("SELECT EXISTS(SELECT 1 FROM competition_invitations WHERE competition_id=? AND user_id=?)",competition,actor.id()),HttpStatus.FORBIDDEN,"Private contest invitation required");
        var v=version(competition);
        if(v.get("registration_opens_at")!=null)Api.require(!Instant.now().isBefore(Api.time(v.get("registration_opens_at"))),HttpStatus.CONFLICT,"Registration is not open");
        if(v.get("registration_closes_at")!=null)Api.require(Instant.now().isBefore(Api.time(v.get("registration_closes_at"))),HttpStatus.CONFLICT,"Registration is closed");
        var run=db.one("SELECT * FROM contest_runs WHERE competition_id=? AND kind='OFFICIAL'",competition);
        Api.require(Instant.now().isBefore(Api.time(run.get("ends_at"))),HttpStatus.CONFLICT,"The contest has ended");
        if(team==null) {
            Api.require("INDIVIDUAL".equals(v.get("mode")),HttpStatus.BAD_REQUEST,"Register a team for this contest");
            UUID id=db.id("INSERT INTO registrations(competition_id,user_id,status) VALUES (?,?,'APPROVED') RETURNING id",competition,actor.id());
            addIndividual((UUID)run.get("id"),actor.id());return id;
        }
        Api.require("TEAM".equals(v.get("mode")),HttpStatus.BAD_REQUEST,"This is an individual contest");
        var t=db.one("SELECT * FROM teams WHERE id=? FOR UPDATE",team);
        Api.require(actor.id().equals(t.get("captain_id")),HttpStatus.FORBIDDEN,"Only the captain can register the team");
        UUID id=db.id("INSERT INTO registrations(competition_id,team_id,status) VALUES (?,?,'APPROVED') RETURNING id",competition,team);
        addTeam((UUID)run.get("id"),team,((Number)v.get("max_team_size")).intValue());return id;
    }
    /** Keeps a contest out of the rating or brings it back; the rating recalculates from saved results. */
    @Transactional
    public void setRated(Actor actor,UUID competition,boolean rated,String reason) {
        access.competition(actor,competition,false);
        db.jdbc.update("UPDATE competitions SET rated=? WHERE id=?",rated,competition);
        results.invalidate();leaderboard.invalidate();
        db.audit(actor.id(),rated?"COMPETITION_RATED":"COMPETITION_UNRATED","competition",competition,reason);
    }
    /** Lets a user register for a private competition. */
    @Transactional
    public void invite(Actor actor,UUID competition,UUID user) {
        access.competition(actor,competition,false);
        db.jdbc.update("INSERT INTO competition_invitations VALUES (?,?,?) ON CONFLICT DO NOTHING",competition,user,actor.id());
        db.audit(actor.id(),"PARTICIPANT_INVITE","competition",competition,null);
    }
    /** Grants or changes a user's staff access (MANAGER, JURY or TESTER); only the owner or a super administrator delegates. */
    @Transactional
    public void grantStaff(Actor actor,UUID competition,UUID user,String accessLevel,boolean canPublish,String reason) {
        var c=db.one("SELECT owner_id FROM competitions WHERE id=?",competition);
        Api.require(actor.superAdmin() || actor.id().equals(c.get("owner_id")),HttpStatus.FORBIDDEN,"Only the owner can delegate contest permissions");
        db.jdbc.update("INSERT INTO competition_staff(competition_id,user_id,access_level,can_publish,granted_by) VALUES (?,?,?,?,?) ON CONFLICT(competition_id,user_id) DO UPDATE SET access_level=excluded.access_level,can_publish=excluded.can_publish,granted_by=excluded.granted_by",
                competition,user,accessLevel,canPublish,actor.id());
        db.audit(actor.id(),"STAFF_GRANT","competition",competition,reason);
    }
    /**
     * Organizer registration of existing users by handle or email (individual contests).
     * Before scheduling, rows wait in registrations and join the official run at schedule
     * time; after scheduling they join immediately, until the contest ends.
     */
    @Transactional
    public List<Map<String,Object>> registerUsers(Actor actor,UUID competition,List<String> identifiers) {
        access.competition(actor,competition,false);
        var c=db.one("SELECT * FROM competitions WHERE id=? FOR UPDATE",competition);
        Api.require(!List.of("FINISHED","ARCHIVED").contains(c.get("status")),HttpStatus.CONFLICT,"The contest has ended");
        Api.require("INDIVIDUAL".equals(version(competition).get("mode")),HttpStatus.BAD_REQUEST,"Team contests are registered by team captains");
        var runs=db.jdbc.queryForList("SELECT * FROM contest_runs WHERE competition_id=? AND kind='OFFICIAL'",competition);
        if(!runs.isEmpty())Api.require(Instant.now().isBefore(Api.time(runs.get(0).get("ends_at"))),HttpStatus.CONFLICT,"The contest has ended");
        List<Map<String,Object>> results=new ArrayList<>();
        for(String raw:identifiers) {
            String key=raw.trim();if(key.isEmpty())continue;
            var row=new LinkedHashMap<String,Object>();row.put("user",key);results.add(row);
            var users=db.jdbc.queryForList("SELECT id,status FROM users WHERE lower(handle)=lower(?) OR email=lower(?)",key,key);
            if(users.isEmpty()){row.put("status","NOT_FOUND");continue;}
            if(!"ACTIVE".equals(users.get(0).get("status"))){row.put("status","INACTIVE");continue;}
            UUID user=(UUID)users.get(0).get("id");
            if(db.exists("SELECT EXISTS(SELECT 1 FROM registrations WHERE competition_id=? AND user_id=?)",competition,user)){row.put("status","ALREADY_REGISTERED");continue;}
            db.jdbc.update("INSERT INTO registrations(competition_id,user_id,status,decided_by) VALUES (?,?,'APPROVED',?)",competition,user,actor.id());
            db.jdbc.update("INSERT INTO competition_invitations VALUES (?,?,?) ON CONFLICT DO NOTHING",competition,user,actor.id());
            if(!runs.isEmpty())addIndividual((UUID)runs.get(0).get("id"),user);
            row.put("status","REGISTERED");
        }
        db.audit(actor.id(),"PARTICIPANTS_REGISTER","competition",competition,results.size()+" requested");
        return results;
    }
    /**
     * Organizer registration/invitation of existing teams by team ID (team contests, including private contests).
     * Before scheduling, rows wait in registrations and join the official run at schedule time;
     * after scheduling they join immediately, until the contest ends.
     */
    @Transactional
    public List<Map<String,Object>> registerTeams(Actor actor,UUID competition,List<UUID> teamIds) {
        access.competition(actor,competition,false);
        var c=db.one("SELECT * FROM competitions WHERE id=? FOR UPDATE",competition);
        Api.require(!List.of("FINISHED","ARCHIVED").contains(c.get("status")),HttpStatus.CONFLICT,"The contest has ended");
        var v=version(competition);
        Api.require("TEAM".equals(v.get("mode")),HttpStatus.BAD_REQUEST,"This is an individual contest");
        int maxTeamSize=((Number)v.get("max_team_size")).intValue();
        var runs=db.jdbc.queryForList("SELECT * FROM contest_runs WHERE competition_id=? AND kind='OFFICIAL'",competition);
        if(!runs.isEmpty())Api.require(Instant.now().isBefore(Api.time(runs.get(0).get("ends_at"))),HttpStatus.CONFLICT,"The contest has ended");
        UUID runId=runs.isEmpty()?null:(UUID)runs.get(0).get("id");
        List<Map<String,Object>> results=new ArrayList<>();
        for(UUID teamId:teamIds) {
            var row=new LinkedHashMap<String,Object>();row.put("teamId",teamId);results.add(row);
            var teams=db.jdbc.queryForList("SELECT id,name FROM teams WHERE id=? FOR UPDATE",teamId);
            if(teams.isEmpty()){row.put("status","NOT_FOUND");continue;}
            row.put("team",teams.get(0).get("name"));
            if(db.exists("SELECT EXISTS(SELECT 1 FROM registrations WHERE competition_id=? AND team_id=?)",competition,teamId)){row.put("status","ALREADY_REGISTERED");continue;}
            var members=db.jdbc.queryForList("SELECT m.user_id FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=? AND u.status='ACTIVE'",teamId);
            long total=db.jdbc.queryForObject("SELECT count(*) FROM team_members WHERE team_id=?",Long.class,teamId);
            if(members.isEmpty() || total>maxTeamSize){row.put("status","INVALID_SIZE");continue;}
            if(members.size()!=total){row.put("status","INACTIVE_MEMBER");continue;}
            boolean conflict=false;
            for(var m:members) {
                UUID uid=(UUID)m.get("user_id");
                if(runId!=null && db.exists("SELECT EXISTS(SELECT 1 FROM run_entry_members WHERE run_id=? AND user_id=?)",runId,uid)) {conflict=true;break;}
                if(runId==null && db.exists("SELECT EXISTS(SELECT 1 FROM registrations r JOIN team_members tm ON tm.team_id=r.team_id WHERE r.competition_id=? AND tm.user_id=?)",competition,uid)) {conflict=true;break;}
            }
            if(conflict){row.put("status","MEMBER_CONFLICT");continue;}
            db.jdbc.update("INSERT INTO registrations(competition_id,team_id,status,decided_by) VALUES (?,?,'APPROVED',?)",competition,teamId,actor.id());
            for(var m:members) db.jdbc.update("INSERT INTO competition_invitations VALUES (?,?,?) ON CONFLICT DO NOTHING",competition,m.get("user_id"),actor.id());
            if(runId!=null) addTeam(runId,teamId,maxTeamSize);
            row.put("status","REGISTERED");
        }
        db.audit(actor.id(),"TEAMS_REGISTER","competition",competition,results.size()+" requested");
        return results;
    }
    private void addIndividual(UUID run,UUID user) {
        var u=db.one("SELECT display_name,status FROM users WHERE id=?",user);
        Api.require("ACTIVE".equals(u.get("status")),HttpStatus.CONFLICT,"Participant is inactive");
        UUID entry=db.id("INSERT INTO run_entries(run_id,display_name,user_id) VALUES (?,?,?) RETURNING id",run,u.get("display_name"),user);
        db.jdbc.update("INSERT INTO run_entry_members VALUES (?,?,?)",entry,run,user);
    }
    private void addTeam(UUID run,UUID team,int max) {
        var t=db.one("SELECT * FROM teams WHERE id=? FOR UPDATE",team);
        var members=db.jdbc.queryForList("SELECT m.user_id FROM team_members m JOIN users u ON u.id=m.user_id WHERE m.team_id=? AND u.status='ACTIVE'",team);
        long all=db.jdbc.queryForObject("SELECT count(*) FROM team_members WHERE team_id=?",Long.class,team);
        Api.require(!members.isEmpty() && members.size()==all && members.size()<=max,HttpStatus.CONFLICT,"Invalid team size or inactive member");
        UUID entry=db.id("INSERT INTO run_entries(run_id,display_name,team_id) VALUES (?,?,?) RETURNING id",run,t.get("name"),team);
        for(var m:members)db.jdbc.update("INSERT INTO run_entry_members VALUES (?,?,?)",entry,run,m.get("user_id"));
    }
    public Map<String,Object> runAccess(Actor actor,UUID run,boolean releasedProblems) {
        var r=db.one("SELECT r.*,c.visibility,c.published_at FROM contest_runs r JOIN competitions c ON c.id=r.competition_id WHERE r.id=?",run);
        boolean jury=access.jury(actor,(UUID)r.get("competition_id"));
        boolean member=db.exists("SELECT EXISTS(SELECT 1 FROM run_entry_members WHERE run_id=? AND user_id=?)",run,actor.id());
        if("REHEARSAL".equals(r.get("kind")))Api.require(jury||member,HttpStatus.FORBIDDEN,"Private rehearsal");
        else {
            boolean invited=!releasedProblems && db.exists("SELECT EXISTS(SELECT 1 FROM competition_invitations WHERE competition_id=? AND user_id=?)",r.get("competition_id"),actor.id());
            Api.require(jury || member || (r.get("published_at")!=null && (!"PRIVATE".equals(r.get("visibility")) || invited)),HttpStatus.FORBIDDEN,"Private contest");
        }
        if(releasedProblems)Api.require(jury || !Instant.now().isBefore(Api.time(r.get("starts_at"))),HttpStatus.FORBIDDEN,"Problems are not released");
        return r;
    }
    @Transactional
    public void control(Actor actor,UUID run,Map<String,Object> body) {
        var r=db.one("SELECT * FROM contest_runs WHERE id=? FOR UPDATE",run);access.competition(actor,(UUID)r.get("competition_id"),false);
        var v=db.one("SELECT freeze_before_end_seconds FROM competition_versions WHERE id=?",r.get("competition_version_id"));
        long freezeSeconds=((Number)v.get("freeze_before_end_seconds")).longValue();
        Instant now=Instant.now(),ends=Api.time(r.get("ends_at"));
        boolean paused=Boolean.TRUE.equals(r.get("submissions_paused"));
        boolean alreadyFrozen=freezeSeconds>0 && r.get("final_standings_released_at")==null
                && (r.get("frozen_at")!=null || !now.isBefore(ends.minusSeconds(freezeSeconds)));
        String action=Api.text(body,"action",32),reason=Api.text(body,"reason",2000);
        // The run clock is immutable except for these audited organizer actions (see V11/V14).
        if(List.of("start-now","end-now","extend","end-rehearsal","resume").contains(action))db.jdbc.queryForList("SELECT set_config('cp.run_clock_change','on',true)");
        switch(action) {
            case "pause" -> {
                Api.require("RUNNING".equals(r.get("status")),HttpStatus.CONFLICT,"Only a running contest can be paused");
                Api.require(!paused,HttpStatus.CONFLICT,"Contest is already paused");
                Api.require(now.isBefore(ends),HttpStatus.CONFLICT,"The contest has already ended");
                if(alreadyFrozen && r.get("frozen_at")==null)
                    db.jdbc.update("UPDATE contest_runs SET frozen_at=ends_at-make_interval(secs=>?) WHERE id=?",freezeSeconds,run);
                db.jdbc.update("UPDATE contest_runs SET submissions_paused=true,paused_at=now() WHERE id=?",run);
                db.jdbc.update("INSERT INTO contest_run_pauses(run_id,paused_at) VALUES (?,now())",run);
            }
            case "resume" -> {
                Api.require("RUNNING".equals(r.get("status")),HttpStatus.CONFLICT,"Only a running contest can be resumed");
                Api.require(paused,HttpStatus.CONFLICT,"Contest is not paused");
                db.jdbc.update("UPDATE contest_run_pauses SET resumed_at=now() WHERE run_id=? AND resumed_at IS NULL",run);
                db.jdbc.update("UPDATE contest_runs SET ends_at=CASE WHEN paused_at IS NOT NULL THEN ends_at+(now()-paused_at) ELSE ends_at END,"
                        +"paused_seconds=paused_seconds+CASE WHEN paused_at IS NOT NULL THEN greatest(0,extract(epoch FROM (now()-paused_at))::integer) ELSE 0 END,"
                        +"submissions_paused=false,paused_at=NULL WHERE id=?",run);
            }
            case "start-now" -> {
                // Starts a scheduled or manual-start contest immediately; it still ends after its configured duration.
                Api.require("OFFICIAL".equals(r.get("kind")) && "PENDING".equals(r.get("status")),HttpStatus.CONFLICT,"Only a contest that has not started yet can be started now");
                var errors=readiness((UUID)r.get("competition_id"));
                Api.require(errors.isEmpty(),HttpStatus.CONFLICT,"Contest is not ready to start: "+String.join("; ",errors));
                db.jdbc.update("UPDATE contest_runs SET starts_at=now(),ends_at=now()+(ends_at-starts_at),status='RUNNING',manual_start=false WHERE id=?",run);
                db.jdbc.update("UPDATE competitions SET status='RUNNING' WHERE id=? AND status='SCHEDULED'",r.get("competition_id"));
            }
            case "end-now" -> {
                Api.require("RUNNING".equals(r.get("status")),HttpStatus.CONFLICT,"The contest is not running");
                if(paused) {
                    db.jdbc.update("UPDATE contest_run_pauses SET resumed_at=now() WHERE run_id=? AND resumed_at IS NULL",run);
                }
                if(freezeSeconds>0 && r.get("frozen_at")==null && r.get("final_standings_released_at")==null) {
                    if(alreadyFrozen)
                        db.jdbc.update("UPDATE contest_runs SET frozen_at=ends_at-make_interval(secs=>?) WHERE id=?",freezeSeconds,run);
                    else
                        db.jdbc.update("UPDATE contest_runs SET frozen_at=now() WHERE id=?",run);
                }
                db.jdbc.update("UPDATE contest_runs SET ends_at=greatest(now(),starts_at+interval '1 second'),status='FINISHED',submissions_paused=false,paused_at=NULL WHERE id=?",run);
                if("OFFICIAL".equals(r.get("kind")))db.jdbc.update("UPDATE competitions SET status='FINISHED' WHERE id=? AND status='RUNNING'",r.get("competition_id"));
            }
            case "extend" -> {
                int minutes=Api.number(body,"minutes",0,1,1440);
                Api.require("RUNNING".equals(r.get("status")),HttpStatus.CONFLICT,"Only a running contest can be extended");
                Api.require(paused || now.isBefore(ends),HttpStatus.CONFLICT,"The contest has finished");
                // Latch frozen_at before shifting ends_at so extending during a freeze never unfreezes already-frozen submissions.
                if(alreadyFrozen && r.get("frozen_at")==null)
                    db.jdbc.update("UPDATE contest_runs SET frozen_at=ends_at-make_interval(secs=>?) WHERE id=?",freezeSeconds,run);
                db.jdbc.update("UPDATE contest_runs SET ends_at=ends_at+make_interval(mins=>?) WHERE id=?",minutes,run);
            }
            case "end-rehearsal" -> {
                Api.require("REHEARSAL".equals(r.get("kind")),HttpStatus.CONFLICT,"Only rehearsals may be ended early");
                db.jdbc.update("UPDATE contest_runs SET ends_at=least(ends_at,greatest(now(),starts_at+interval '1 second')),status='FINISHED',submissions_paused=false,paused_at=NULL WHERE id=?",run);
            }
            case "release-standings" -> {
                Api.require(!now.isBefore(ends) || "FINISHED".equals(r.get("status")),HttpStatus.CONFLICT,"Contest has not ended");
                db.jdbc.update("UPDATE contest_runs SET final_standings_released_at=now() WHERE id=?",run);
            }
            default -> throw new org.springframework.web.server.ResponseStatusException(HttpStatus.BAD_REQUEST,"Unknown action");
        }
        // Open arenas reload the run at once instead of showing the old clock until their next refresh.
        db.jdbc.update("INSERT INTO run_events(run_id,kind) VALUES (?,'RUN_UPDATED')",run);
        db.audit(actor.id(),"RUN_"+action.toUpperCase(Locale.ROOT),"run",run,reason);
        events.publishEvent(new RunChangedEvent(run));
    }
    /** Lists all scoreboard entries for a run (including disqualified ones) for organizer management. */
    public List<Map<String,Object>> listRunEntries(Actor actor,UUID run) {
        var r=db.one("SELECT competition_id FROM contest_runs WHERE id=?",run);
        access.competition(actor,(UUID)r.get("competition_id"),false);
        return db.jdbc.queryForList(
                "SELECT e.id,e.display_name,e.disqualified_at,e.disqualification_reason,"
                +"dbu.handle AS disqualified_by_handle,"
                +"(SELECT string_agg(u.handle,', ' ORDER BY u.handle) FROM run_entry_members m JOIN users u ON u.id=m.user_id WHERE m.entry_id=e.id) AS members,"
                +"(SELECT count(*) FROM submissions s WHERE s.entry_id=e.id AND s.run_id=e.run_id) AS submissions "
                +"FROM run_entries e LEFT JOIN users dbu ON dbu.id=e.disqualified_by "
                +"WHERE e.run_id=? ORDER BY (e.disqualified_at IS NOT NULL), lower(e.display_name), e.id",run);
    }
    /** Disqualifies an entry from the scoreboard & final results, or reinstates a disqualified entry. */
    @Transactional
    public void setEntryDisqualified(Actor actor,UUID run,UUID entry,boolean disqualified,String reason) {
        var r=db.one("SELECT competition_id FROM contest_runs WHERE id=?",run);
        access.competition(actor,(UUID)r.get("competition_id"),false);
        int updated;
        if(disqualified) {
            updated=db.jdbc.update("UPDATE run_entries SET disqualified_at=now(),disqualified_by=?,disqualification_reason=? WHERE id=? AND run_id=?",
                    actor.id(),reason,entry,run);
        } else {
            updated=db.jdbc.update("UPDATE run_entries SET disqualified_at=NULL,disqualified_by=NULL,disqualification_reason=NULL WHERE id=? AND run_id=?",
                    entry,run);
        }
        Api.require(updated==1,HttpStatus.NOT_FOUND,"Entry not found in this run");
        // Force ContestResults to recompute if final standings were already materialized.
        db.jdbc.update("DELETE FROM contest_results WHERE run_id=?",run);
        db.jdbc.update("DELETE FROM contest_result_runs WHERE run_id=?",run);
        db.jdbc.update("INSERT INTO run_events(run_id,kind) VALUES (?,'RUN_UPDATED')",run);
        db.audit(actor.id(),disqualified?"ENTRY_DISQUALIFY":"ENTRY_REINSTATE","run_entry",entry,reason);
        events.publishEvent(new RunChangedEvent(run));
    }
    @Transactional
    public void tick() {
        db.jdbc.update("UPDATE contest_runs SET status='RUNNING' WHERE status='PENDING' AND NOT manual_start AND starts_at<=now() AND ends_at>now()");
        db.jdbc.update("UPDATE contest_runs SET status='FINISHED' WHERE status IN ('PENDING','RUNNING') AND NOT manual_start AND NOT submissions_paused AND ends_at<=now()");
        db.jdbc.update("UPDATE competitions c SET status='RUNNING' WHERE c.status='SCHEDULED' AND EXISTS(SELECT 1 FROM contest_runs r WHERE r.competition_id=c.id AND r.kind='OFFICIAL' AND NOT r.manual_start AND r.starts_at<=now())");
        db.jdbc.update("UPDATE competitions c SET status='FINISHED' WHERE c.status='RUNNING' AND EXISTS(SELECT 1 FROM contest_runs r WHERE r.competition_id=c.id AND r.kind='OFFICIAL' AND NOT r.submissions_paused AND r.ends_at<=now())");
        publishFinishedToPractice();
    }
    /**
     * Once a contest that asked for it has finished, its problems join Practice (as the contest owner),
     * so everyone can keep solving them. A problem already in Practice keeps its published version,
     * and one an organizer hid stays hidden. Each contest is published once.
     */
    void publishFinishedToPractice() {
        var finished=db.jdbc.queryForList("SELECT c.id,c.owner_id,r.competition_version_id FROM competitions c JOIN contest_runs r ON r.competition_id=c.id AND r.kind='OFFICIAL' "
                +"JOIN competition_versions v ON v.id=r.competition_version_id WHERE c.status IN ('FINISHED','ARCHIVED') AND v.publish_to_practice AND c.practice_published_at IS NULL FOR UPDATE OF c SKIP LOCKED");
        for(var c:finished) {
            var problems=db.jdbc.queryForList("SELECT cp.problem_id,cp.problem_version_id,pv.status FROM competition_problems cp JOIN problem_versions pv ON pv.id=cp.problem_version_id "
                    +"JOIN problems p ON p.id=cp.problem_id WHERE cp.competition_version_id=? AND p.archived_at IS NULL",c.get("competition_version_id"));
            for(var p:problems) {
                if("APPROVED".equals(p.get("status")))db.jdbc.update("UPDATE problem_versions SET status='PUBLISHED' WHERE id=?",p.get("problem_version_id"));
                db.jdbc.update("INSERT INTO practice_publications(problem_id,problem_version_id,published_by,tags) SELECT ?,?,?,p.tags FROM problems p WHERE p.id=? ON CONFLICT DO NOTHING",
                        p.get("problem_id"),p.get("problem_version_id"),c.get("owner_id"),p.get("problem_id"));
            }
            db.jdbc.update("UPDATE competitions SET practice_published_at=now() WHERE id=?",c.get("id"));
            db.audit((UUID)c.get("owner_id"),"PRACTICE_PUBLISH_CONTEST","competition",(UUID)c.get("id"),problems.size()+" problems");
        }
    }
}
