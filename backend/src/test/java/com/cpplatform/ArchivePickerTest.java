package com.cpplatform;

import com.cpplatform.archivepicker.ArchivePickerService;
import com.cpplatform.common.Database;
import com.cpplatform.identity.Actor;
import com.cpplatform.identity.AuthService;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import org.junit.jupiter.api.*;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.security.web.FilterChainProxy;
import org.springframework.test.web.servlet.*;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/** Archive Picker: admin-only endpoints, text-only catalog and per-admin picks. */
class ArchivePickerTest {
    static EmbeddedPostgres postgres;
    static ConfigurableApplicationContext context;
    static Database db;
    static AuthService auth;
    static ArchivePickerService service;
    static MockMvc mvc;
    static final ObjectMapper JSON = new ObjectMapper();

    @BeforeAll
    static void start() throws Exception {
        postgres = EmbeddedPostgres.builder().setPort(0).setServerConfig("listen_addresses", "127.0.0.1").start();
        context = new SpringApplication(CpPlatformApplication.class).run("--server.port=0",
                "--spring.datasource.url=" + postgres.getJdbcUrl("postgres", "postgres"),
                "--spring.datasource.username=postgres", "--spring.datasource.password=",
                "--cp.dispatch.enabled=false", "--cp.scheduling.enabled=false",
                "--management.health.rabbit.enabled=false",
                "--management.endpoint.health.group.readiness.include=readinessState,db",
                "--spring.main.banner-mode=off");
        db = context.getBean(Database.class);
        auth = context.getBean(AuthService.class);
        service = context.getBean(ArchivePickerService.class);
        mvc = MockMvcBuilders.webAppContextSetup((WebApplicationContext) context)
                .addFilters(context.getBean(com.cpplatform.config.RequestSizeFilter.class),
                        context.getBean(FilterChainProxy.class))
                .build();
    }

    @AfterAll
    static void stop() throws Exception {
        if (context != null) context.close();
        if (postgres != null) postgres.close();
    }

    @BeforeEach
    void reset() {
        db.jdbc.update("DELETE FROM archive_picker_picks");
        db.jdbc.update("DELETE FROM archive_catalog_problems");
    }

    record User(UUID id, String token) {}

    User user(boolean admin) {
        String key = "ap" + UUID.randomUUID().toString().replace("-", "");
        var session = auth.register(Map.of("email", key + "@example.test", "handle", key.substring(0, 25),
                "displayName", key, "password", "TestPassword1!"));
        UUID id = (UUID) session.get("userId");
        if (admin) db.jdbc.update("INSERT INTO user_roles(user_id,role_code) VALUES (?,'SUPER_ADMIN')", id);
        return new User(id, (String) session.get("accessToken"));
    }

    Map<String, Object> problem(String id, String tier) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", id);
        row.put("title", "Problem " + id);
        row.put("sourceContest", "Test Cup");
        row.put("localPath", "test/pkg/" + id);
        row.put("estimatedTier", tier);
        row.put("solutionLines", 12);
        row.put("testCount", 3);
        row.put("testSizeKb", 12.5);
        row.put("statementText", "A long enough statement for the archive picker catalog.");
        row.put("samples", List.of(Map.of("input", "2\n", "output", "4\n")));
        row.put("secretCases", "MUST_NOT_BE_STORED");
        return row;
    }

    String json(Object value) throws Exception {
        return JSON.writeValueAsString(value);
    }

    @Test
    void onlySuperAdminsCanUseArchivePicker() throws Exception {
        User participant = user(false);
        mvc.perform(get("/api/admin/archive-picker/problems")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/admin/archive-picker/problems")
                .header("Authorization", "Bearer " + participant.token)).andExpect(status().isForbidden());
        mvc.perform(post("/api/admin/archive-picker/import")
                .header("Authorization", "Bearer " + participant.token)
                .contentType("application/json").content("{}")).andExpect(status().isForbidden());
        User admin = user(true);
        mvc.perform(get("/api/admin/archive-picker/problems")
                .header("Authorization", "Bearer " + admin.token)).andExpect(status().isOk());
    }

    @Test
    void importListFiltersPicksAndExports() throws Exception {
        User admin = user(true);
        User teammate = user(true);
        String payload = json(Map.of("problems", List.of(problem("a1", "EASY"), problem("b2", "HARD"))));

        mvc.perform(post("/api/admin/archive-picker/import")
                .header("Authorization", "Bearer " + admin.token)
                .contentType("application/json").content(payload)).andExpect(status().isOk());

        String listed = mvc.perform(get("/api/admin/archive-picker/problems")
                .header("Authorization", "Bearer " + admin.token)).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertTrue(listed.contains("Problem a1"));
        assertFalse(listed.contains("MUST_NOT_BE_STORED"));
        assertEquals(2, JSON.readTree(listed).at("/total").asInt());

        String filtered = mvc.perform(get("/api/admin/archive-picker/problems")
                .param("tier", "HARD").param("search", "b2")
                .header("Authorization", "Bearer " + admin.token)).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertEquals(1, JSON.readTree(filtered).at("/total").asInt());

        mvc.perform(post("/api/admin/archive-picker/picks/bulk")
                .header("Authorization", "Bearer " + admin.token).contentType("application/json")
                .content(json(Map.of("problemIds", List.of("a1"), "selectedTier", "EASY", "note", "shortlist"))))
                .andExpect(status().isOk());
        mvc.perform(post("/api/admin/archive-picker/picks/bulk")
                .header("Authorization", "Bearer " + teammate.token).contentType("application/json")
                .content(json(Map.of("problemIds", List.of("a1"), "selectedTier", "MEDIUM"))))
                .andExpect(status().isOk());

        String voted = mvc.perform(get("/api/admin/archive-picker/problems")
                .param("minVotes", "2")
                .header("Authorization", "Bearer " + admin.token)).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertEquals(1, JSON.readTree(voted).at("/total").asInt());
        assertEquals(2, JSON.readTree(voted).at("/problems/0/pickCount").asInt());
        assertEquals(2, JSON.readTree(voted).at("/problems/0/pickedBy").size());

        String myPicks = mvc.perform(get("/api/admin/archive-picker/problems")
                .param("onlyMyPicks", "true")
                .header("Authorization", "Bearer " + admin.token)).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        assertEquals(1, JSON.readTree(myPicks).at("/total").asInt());
        assertEquals("shortlist", JSON.readTree(myPicks).at("/problems/0/myNote").asText());

        String export = mvc.perform(get("/api/admin/archive-picker/export/picks")
                .header("Authorization", "Bearer " + admin.token)).andExpect(status().isOk())
                .andExpect(header().string("Content-Disposition", "attachment; filename=\"archive-picks.json\""))
                .andReturn().getResponse().getContentAsString();
        assertEquals(2, JSON.readTree(export).at("/picks").size());
        assertFalse(export.contains("MUST_NOT_BE_STORED"));
    }

    @Test
    void invalidTiersAndUnknownProblemsAreRejected() throws Exception {
        User admin = user(true);
        Actor actor = new Actor(admin.id(), Set.of("SUPER_ADMIN"));
        ResponseStatusException badTier = assertThrows(ResponseStatusException.class,
                () -> service.importCatalog(actor, Map.of("problems", List.of(problem("x", "IMPOSSIBLE")))));
        assertEquals(400, badTier.getStatusCode().value());

        mvc.perform(post("/api/admin/archive-picker/import")
                .header("Authorization", "Bearer " + admin.token).contentType("application/json")
                .content(json(Map.of("problems", List.of(problem("ok", "EASY")))))).andExpect(status().isOk());
        mvc.perform(post("/api/admin/archive-picker/picks/bulk")
                .header("Authorization", "Bearer " + admin.token).contentType("application/json")
                .content(json(Map.of("problemIds", List.of("missing"))))).andExpect(status().isBadRequest());
    }
}
