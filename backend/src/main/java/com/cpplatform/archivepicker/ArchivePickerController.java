package com.cpplatform.archivepicker;

import com.cpplatform.common.Api;
import com.cpplatform.identity.Actor;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.*;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

/** SUPER_ADMIN-only Archive Picker endpoints. All catalog content is text only. */
@RestController
@RequestMapping("/api/admin/archive-picker")
public class ArchivePickerController {
    private final ArchivePickerService service;
    private final ObjectMapper json;

    public ArchivePickerController(ArchivePickerService service, ObjectMapper json) {
        this.service = service;
        this.json = json;
    }

    private static Actor admin(Authentication authentication) {
        Actor actor = Actor.of(authentication);
        Api.require(actor.superAdmin(), HttpStatus.FORBIDDEN, "Super administrator permission required");
        return actor;
    }

    @PostMapping("/import")
    Object importCatalog(Authentication auth, @RequestBody Object body) {
        return service.importCatalog(admin(auth), body);
    }

    @GetMapping("/problems")
    Object problems(Authentication auth,
                    @RequestParam(required = false) String tier,
                    @RequestParam(required = false) String source,
                    @RequestParam(required = false) String search,
                    @RequestParam(defaultValue = "false") boolean onlyMyPicks,
                    @RequestParam(defaultValue = "0") int minVotes) {
        return service.listProblems(admin(auth), tier, source, search, onlyMyPicks, minVotes);
    }

    @PostMapping("/picks/bulk")
    Object savePicks(Authentication auth, @RequestBody Map<String, Object> body) {
        return service.savePicks(admin(auth), body);
    }

    @GetMapping("/export/full")
    ResponseEntity<String> exportFull(Authentication auth) {
        admin(auth);
        return download("archive-catalog.json", service.fullCatalog());
    }

    @GetMapping("/export/picks")
    ResponseEntity<String> exportPicks(Authentication auth) {
        admin(auth);
        return download("archive-picks.json", service.exportPicks());
    }

    private ResponseEntity<String> download(String filename, Object payload) {
        try {
            return ResponseEntity.ok()
                    .contentType(MediaType.APPLICATION_JSON)
                    .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + filename + "\"")
                    .body(json.writeValueAsString(payload));
        } catch (Exception e) {
            throw new IllegalArgumentException("Unable to export archive data");
        }
    }
}
