package com.cpplatform.competition;

import com.cpplatform.common.*;
import com.cpplatform.identity.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.util.*;

/**
 * Which participant-facing sections the arena shows: the public Problem Set, the academic TDs,
 * Missions and Duels. A turned-off section disappears from the navigation and its pages; staff keep
 * access so they can still preview and manage the content. Nothing is deleted: turning a section
 * back on restores it exactly as it was. Rooms already running are not interrupted.
 */
@Service
public class SectionService {
    public static final List<String> SECTIONS=List.of("problem_set","td","missions","duels");
    private static final Map<String,String> LABELS=Map.of(
            "problem_set","Problem Set","td","TD","missions","Missions","duels","Duels");
    private final Database db;private final Permissions access;private final ObjectMapper json;
    public SectionService(Database db,Permissions access,ObjectMapper json){this.db=db;this.access=access;this.json=json;}

    public static String label(String section){return LABELS.getOrDefault(section,section);}

    /** Organizers and problem setters may always look, so previews and the control room keep working. */
    private static boolean staff(Actor actor){return actor.organizer()||actor.roles().contains("MODERATOR");}

    /** Every section and whether participants can see it; a missing row counts as enabled. */
    public Map<String,Boolean> visibility() {
        var result=new LinkedHashMap<String,Boolean>();
        for(String section:SECTIONS)result.put(section,true);
        for(var row:db.jdbc.queryForList("SELECT section,enabled FROM section_visibility"))
            result.put(String.valueOf(row.get("section")),Boolean.TRUE.equals(row.get("enabled")));
        return result;
    }

    public boolean enabled(String section) {
        var rows=db.jdbc.queryForList("SELECT enabled FROM section_visibility WHERE section=?",section);
        return rows.isEmpty()||Boolean.TRUE.equals(rows.get(0).get("enabled"));
    }

    /** Refuses a turned-off section to participants; staff keep read access for previews and management. */
    public void requireVisible(Actor actor,String section) {
        if(section==null||staff(actor))return;
        Api.require(enabled(section),HttpStatus.NOT_FOUND,label(section)+" is turned off");
    }

    /** Organizer view, in menu order. */
    public List<Map<String,Object>> manage(Actor actor) {
        access.organizer(actor);
        var bySection=new HashMap<String,Map<String,Object>>();
        for(var row:db.jdbc.queryForList("SELECT sv.section,sv.enabled,sv.updated_at,u.handle AS updated_by FROM section_visibility sv "
                +"LEFT JOIN users u ON u.id=sv.updated_by"))bySection.put(String.valueOf(row.get("section")),row);
        var result=new ArrayList<Map<String,Object>>();
        for(String section:SECTIONS) {
            var row=bySection.get(section);
            if(row==null) {
                row=new LinkedHashMap<String,Object>();
                row.put("section",section);row.put("enabled",true);row.put("updated_at",null);row.put("updated_by",null);
            }
            result.add(row);
        }
        return result;
    }

    /** Organizer: shows or hides one section. The reason is recorded in the audit log. */
    @Transactional
    public void update(Actor actor,String section,Map<String,Object> body) {
        access.organizer(actor);
        Api.require(SECTIONS.contains(section),HttpStatus.BAD_REQUEST,"Unknown section");
        Api.require(body.get("enabled") instanceof Boolean,HttpStatus.BAD_REQUEST,"enabled must be true or false");
        boolean enabled=Boolean.TRUE.equals(body.get("enabled"));
        boolean previous=enabled(section);
        String reason=Api.optional(body,"reason",(enabled?"Shown again: ":"Turned off: ")+label(section),2000);
        db.jdbc.update("INSERT INTO section_visibility(section,enabled,updated_at,updated_by) VALUES (?,?,now(),?) "
                +"ON CONFLICT(section) DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=now(),updated_by=EXCLUDED.updated_by",
                section,enabled,actor.id());
        db.audit(actor.id(),"SECTION_UPDATE","section",null,reason,encode(Map.of("section",section,"previous",previous,"new",enabled)));
    }

    private String encode(Object value) {
        try {return json.writeValueAsString(value);}
        catch(Exception e) {throw new IllegalStateException(e);}
    }
}
