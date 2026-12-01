package com.cpplatform.competition;

import com.cpplatform.identity.*;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import java.util.*;

/** Which sections the arena shows, and the organizer switch that turns them on and off. */
@RestController
public class SectionController {
    private final SectionService sections;
    public SectionController(SectionService sections){this.sections=sections;}
    @GetMapping("/api/sections")
    Object visibility(){return sections.visibility();}
    @GetMapping("/api/manage/sections")
    Object manage(Authentication auth){return Map.of("sections",sections.manage(Actor.of(auth)));}
    @PatchMapping("/api/manage/sections/{section}")
    Object update(Authentication auth,@PathVariable String section,@RequestBody Map<String,Object> body){
        sections.update(Actor.of(auth),section,body);return Map.of("ok",true);
    }
}
