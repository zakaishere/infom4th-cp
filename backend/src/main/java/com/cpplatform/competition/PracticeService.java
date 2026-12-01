package com.cpplatform.competition;

import com.cpplatform.common.*;
import com.cpplatform.identity.*;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.*;

/**
 * Public practice set: the catalog with community statistics and the caller's own status,
 * the academic TD section (practice problems with a TD number, listed on their own page),
 * plus organizer management (tags, visibility). Statistics count real submissions only:
 * "run examples" submissions (samples_only) and rejudged generations never inflate them.
 */
@Service
public class PracticeService {
    private final Database db;private final Permissions access;private final SectionService sections;
    public PracticeService(Database db,Permissions access,SectionService sections){this.db=db;this.access=access;this.sections=sections;}

    /** Latest verdict of every counted practice submission, by problem (any published version). */
    private static final String RESULTS="WITH res AS (SELECT v2.problem_id,s.submitted_by,r.verdict FROM submissions s "
            +"JOIN problem_versions v2 ON v2.id=s.problem_version_id "
            +"JOIN LATERAL (SELECT j.id FROM judging_jobs j WHERE j.submission_id=s.id ORDER BY j.generation DESC LIMIT 1) j ON true "
            +"JOIN judging_results r ON r.job_id=j.id WHERE s.context='PRACTICE' AND NOT s.samples_only) ";
    private static final String COLUMNS="pp.problem_id,v.id,v.title,p.slug,p.contest_flag,v.difficulty,pp.tags,pp.hidden,pp.published_at,pp.td_number,pp.td_position,v.time_limit_ms,v.memory_limit_mb,"
            +"(SELECT count(DISTINCT submitted_by) FROM res WHERE res.problem_id=pp.problem_id AND verdict='ACCEPTED') AS solved_by,"
            +"(SELECT count(DISTINCT submitted_by) FROM res WHERE res.problem_id=pp.problem_id) AS tried_by,"
            +"(SELECT count(*) FROM res WHERE res.problem_id=pp.problem_id) AS submissions,"
            +"(SELECT count(*) FROM res WHERE res.problem_id=pp.problem_id AND verdict='ACCEPTED') AS accepted,"
            +"(SELECT CASE WHEN bool_or(verdict='ACCEPTED') THEN 'SOLVED' WHEN count(*)>0 THEN 'TRIED' END FROM res WHERE res.problem_id=pp.problem_id AND res.submitted_by=?) AS my_status ";

    /** JDBC returns text[] as java.sql.Array; JSON needs a plain list. */
    private static List<Map<String,Object>> plain(List<Map<String,Object>> rows) {
        for(var row:rows) if(row.get("tags") instanceof java.sql.Array array) {
            try{row.put("tags",List.of((String[])array.getArray()));}catch(java.sql.SQLException e){throw new IllegalStateException(e);}
        }
        return rows;
    }

    public List<Map<String,Object>> catalog(Actor actor) {
        sections.requireVisible(actor,"problem_set");
        return plain(db.jdbc.queryForList(RESULTS+"SELECT "+COLUMNS+"FROM practice_publications pp JOIN problem_versions v ON v.id=pp.problem_version_id "
                +"JOIN problems p ON p.id=pp.problem_id WHERE NOT pp.hidden AND pp.td_number IS NULL AND NOT EXISTS(SELECT 1 FROM mission_problems mp WHERE mp.problem_id=pp.problem_id) ORDER BY pp.published_at DESC LIMIT 1000",actor.id()));
    }

    /** The academic section: TD problems, by TD number then position inside the TD. */
    public List<Map<String,Object>> tdCatalog(Actor actor) {
        sections.requireVisible(actor,"td");
        return plain(db.jdbc.queryForList(RESULTS+"SELECT "+COLUMNS+"FROM practice_publications pp JOIN problem_versions v ON v.id=pp.problem_version_id "
                +"JOIN problems p ON p.id=pp.problem_id WHERE NOT pp.hidden AND pp.td_number IS NOT NULL ORDER BY pp.td_number,pp.td_position,v.title LIMIT 1000",actor.id()));
    }

    /** The section a published problem belongs to: a mission, a TD, or the public Problem Set. */
    public String sectionOf(UUID version) {
        var rows=db.jdbc.queryForList("SELECT CASE WHEN mp.problem_id IS NOT NULL THEN 'missions' WHEN pp.td_number IS NOT NULL THEN 'td' ELSE 'problem_set' END AS section "
                +"FROM practice_publications pp LEFT JOIN mission_problems mp ON mp.problem_id=pp.problem_id WHERE pp.problem_version_id=?",version);
        return rows.isEmpty()?null:String.valueOf(rows.get(0).get("section"));
    }

    /** Refuses submissions to a problem whose section is turned off. */
    public void requireSubmittable(Actor actor,UUID version) {
        sections.requireVisible(actor,sectionOf(version));
    }

    public Map<String,Object> stats(Actor actor,UUID version) {
        sections.requireVisible(actor,sectionOf(version));
        var rows=plain(db.jdbc.queryForList(RESULTS+"SELECT "+COLUMNS+"FROM practice_publications pp JOIN problem_versions v ON v.id=pp.problem_version_id "
                +"JOIN problems p ON p.id=pp.problem_id WHERE pp.problem_version_id=? AND NOT pp.hidden",actor.id(),version));
        Api.require(!rows.isEmpty(),HttpStatus.NOT_FOUND,"Practice problem not found");
        return rows.get(0);
    }

    /** Organizer view: every practice/TD publication (excluding mission-only exercises) and approved problems not yet published. */
    public Map<String,Object> manage(Actor actor) {
        access.organizer(actor);
        var published=plain(db.jdbc.queryForList(RESULTS+"SELECT "+COLUMNS+"FROM practice_publications pp JOIN problem_versions v ON v.id=pp.problem_version_id "
                +"JOIN problems p ON p.id=pp.problem_id WHERE p.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM mission_problems mp WHERE mp.problem_id=pp.problem_id) ORDER BY pp.published_at DESC",actor.id()));
        var candidates=db.jdbc.queryForList("SELECT p.id AS problem_id,p.contest_flag,v.id AS version_id,v.title,p.slug,v.difficulty,v.status,v.version_number FROM problem_versions v JOIN problems p ON p.id=v.problem_id "
                +"WHERE v.status IN ('APPROVED','PUBLISHED') AND p.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM practice_publications pp WHERE pp.problem_version_id=v.id) ORDER BY v.created_at DESC LIMIT 500");
        return Map.of("published",published,"candidates",candidates,"tags",allTags());
    }

    public List<String> allTags() {
        return db.jdbc.queryForList("SELECT DISTINCT unnest(tags) AS tag FROM practice_publications WHERE NOT hidden AND td_number IS NULL AND NOT EXISTS(SELECT 1 FROM mission_problems mp WHERE mp.problem_id=practice_publications.problem_id) ORDER BY 1",String.class);
    }

    @Transactional
    public void update(Actor actor,UUID problem,Map<String,Object> body) {
        access.organizer(actor);
        Api.require(db.exists("SELECT EXISTS(SELECT 1 FROM practice_publications WHERE problem_id=?)",problem),HttpStatus.NOT_FOUND,"Not a practice problem");
        if(body.containsKey("tags")) {
            Api.require(body.get("tags") instanceof List<?>,HttpStatus.BAD_REQUEST,"tags must be a list");
            LinkedHashSet<String> tags=new LinkedHashSet<>();
            for(Object raw:(List<?>)body.get("tags")) {
                String tag=String.valueOf(raw).trim().toLowerCase(Locale.ROOT).replaceAll("\\s+"," ");
                if(tag.isEmpty())continue;
                Api.require(tag.matches("[a-z0-9][a-z0-9 +#.-]{0,23}"),HttpStatus.BAD_REQUEST,"Tags use letters, digits, space, + # . - (max 24 characters)");
                tags.add(tag);
            }
            Api.require(tags.size()<=8,HttpStatus.BAD_REQUEST,"At most 8 tags");
            String[] arr=tags.toArray(new String[0]);
            db.jdbc.update("UPDATE practice_publications SET tags=?::text[] WHERE problem_id=?",arr,problem);
            db.jdbc.update("UPDATE problems SET tags=?::text[] WHERE id=?",arr,problem);
        }
        if(body.containsKey("td")) {
            // null moves the problem back to the general practice list; a number puts it in that TD.
            Object td=body.get("td");
            Api.require(td==null || (td instanceof Number n && n.doubleValue()==Math.rint(n.doubleValue()) && n.intValue()>=1 && n.intValue()<=99),HttpStatus.BAD_REQUEST,"td must be a TD number from 1 to 99, or null");
            Object position=body.getOrDefault("tdPosition",0);
            Api.require(position instanceof Number p && p.intValue()>=0 && p.intValue()<=999,HttpStatus.BAD_REQUEST,"tdPosition must be from 0 to 999");
            db.jdbc.update("UPDATE practice_publications SET td_number=?,td_position=? WHERE problem_id=?",td==null?null:((Number)td).intValue(),((Number)position).intValue(),problem);
        }
        if(body.containsKey("hidden"))
            db.jdbc.update("UPDATE practice_publications SET hidden=? WHERE problem_id=?",Boolean.TRUE.equals(body.get("hidden")),problem);
        db.audit(actor.id(),"PRACTICE_UPDATE","problem",problem,Api.optional(body,"reason","Practice settings",2000));
    }
}
