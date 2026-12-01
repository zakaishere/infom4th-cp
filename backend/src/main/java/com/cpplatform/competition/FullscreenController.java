package com.cpplatform.competition;

import com.cpplatform.common.*;
import com.cpplatform.identity.*;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.*;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import java.util.*;

@RestController
public class FullscreenController {
    private final FullscreenService fullscreen;
    private final PlagiarismService plagiarism;
    private final RateLimits limits;

    public FullscreenController(FullscreenService fullscreen, PlagiarismService plagiarism, RateLimits limits) {
        this.fullscreen = fullscreen;
        this.plagiarism = plagiarism;
        this.limits = limits;
    }

    @PostMapping("/api/runs/{run}/fullscreen-events")
    Object report(Authentication auth, @PathVariable UUID run, @RequestBody Map<String, Object> body) {
        Actor actor = Actor.of(auth);
        limits.check("fullscreen:" + actor.id(), 180, 60);
        fullscreen.report(actor, run, body);
        return Map.of("ok", true);
    }

    @PostMapping("/api/runs/{run}/presence")
    Object heartbeat(Authentication auth, @PathVariable UUID run, @RequestBody Map<String, Object> body, HttpServletRequest request) {
        Actor actor = Actor.of(auth);
        limits.check("presence:" + actor.id(), 30, 60);
        return fullscreen.heartbeat(actor, run, body, request.getRemoteAddr(), request.getHeader("User-Agent"));
    }

    @GetMapping("/api/manage/runs/{run}/fullscreen")
    Object log(Authentication auth, @PathVariable UUID run) {
        return fullscreen.log(Actor.of(auth), run);
    }

    @GetMapping("/api/manage/runs/{run}/fullscreen/entries/{entry}")
    Object timeline(Authentication auth, @PathVariable UUID run, @PathVariable UUID entry) {
        return fullscreen.timeline(Actor.of(auth), run, entry);
    }

    @PutMapping("/api/manage/runs/{run}/fullscreen/entries/{entry}/review")
    Object review(Authentication auth, @PathVariable UUID run, @PathVariable UUID entry, @RequestBody Map<String, Object> body) {
        return fullscreen.review(Actor.of(auth), run, entry, body);
    }

    @GetMapping("/api/manage/runs/{run}/similarity")
    Object similarity(Authentication auth, @PathVariable UUID run, @RequestParam(defaultValue = "0.75") double threshold) {
        return plagiarism.scan(Actor.of(auth), run, threshold);
    }

    @GetMapping("/api/manage/fullscreen/alerts")
    Object alerts(Authentication auth, @RequestParam(required = false) String after) {
        return fullscreen.alerts(Actor.of(auth), after == null || after.isBlank() ? null : Api.instant(after));
    }

    @GetMapping("/api/manage/runs/{run}/fullscreen/report.xlsx")
    ResponseEntity<byte[]> download(Authentication auth, @PathVariable UUID run) {
        return ResponseEntity.ok()
                .contentType(MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"monitoring-" + run.toString().substring(0, 8) + ".xlsx\"")
                .body(fullscreen.workbook(Actor.of(auth), run));
    }
}
