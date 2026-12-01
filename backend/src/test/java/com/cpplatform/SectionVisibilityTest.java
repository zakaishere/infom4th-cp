package com.cpplatform;

import com.cpplatform.common.*;
import com.cpplatform.competition.*;
import com.cpplatform.identity.*;
import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import org.junit.jupiter.api.*;
import org.springframework.boot.SpringApplication;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

/**
 * Sections: an organizer can hide the Problem Set, TDs, Missions or Duels from participants.
 * A hidden section refuses its pages to participants, keeps working for staff previews, and
 * nothing is deleted, so turning it back on restores it.
 */
class SectionVisibilityTest {
    static EmbeddedPostgres postgres;
    static ConfigurableApplicationContext context;
    static Database db;static AuthService auth;static SectionService sections;
    static PracticeService practice;static MissionService missions;static DuelService duels;
    static Actor admin,player;
    @BeforeAll static void start() throws Exception {
        postgres=EmbeddedPostgres.builder().setPort(0).setServerConfig("listen_addresses","127.0.0.1").start();
        context=new SpringApplication(CpPlatformApplication.class).run("--server.port=0",
                "--spring.datasource.url="+postgres.getJdbcUrl("postgres","postgres"),
                "--spring.datasource.username=postgres","--spring.datasource.password=",
                "--cp.dispatch.enabled=false","--cp.scheduling.enabled=false","--management.health.rabbit.enabled=false",
                "--management.endpoint.health.group.readiness.include=readinessState,db",
                "--cp.judge.worker-token="+"w".repeat(40),"--spring.main.banner-mode=off");
        db=context.getBean(Database.class);auth=context.getBean(AuthService.class);sections=context.getBean(SectionService.class);
        practice=context.getBean(PracticeService.class);missions=context.getBean(MissionService.class);duels=context.getBean(DuelService.class);
        admin=user(true);player=user(false);
    }
    @AfterAll static void stop() throws Exception {if(context!=null)context.close();if(postgres!=null)postgres.close();}

    static Actor user(boolean staff) {
        String key="u"+UUID.randomUUID().toString().replace("-","");
        UUID id=(UUID)auth.register(Map.of("email",key+"@example.test","handle",key.substring(0,25),"displayName",key,"password","TestPassword1!")).get("userId");
        if(staff)db.jdbc.update("INSERT INTO user_roles(user_id,role_code) VALUES (?,'SUPER_ADMIN')",id);
        return new Actor(id,staff?Set.of("SUPER_ADMIN","PARTICIPANT"):Set.of("PARTICIPANT"));
    }
    static ResponseStatusException error(org.junit.jupiter.api.function.Executable call) {
        return assertThrows(ResponseStatusException.class,call);
    }
    static void set(String section,boolean enabled) {
        sections.update(admin,section,Map.of("enabled",enabled,"reason","Test: "+(enabled?"show":"hide")+" "+section));
    }
    @BeforeEach void reset() {for(String section:SectionService.SECTIONS)set(section,true);}

    @Test void everySectionStartsVisible() {
        assertEquals(Map.of("problem_set",true,"td",true,"missions",true,"duels",true),sections.visibility());
        assertTrue(sections.enabled("missions"));
    }

    @Test void anOrganizerHidesDuelsFromParticipants() {
        set("duels",false);
        assertFalse(sections.enabled("duels"));
        assertEquals(404,error(()->duels.list(player)).getStatusCode().value());
        assertDoesNotThrow(()->duels.list(admin),"staff keep their preview");
        assertEquals(1,db.jdbc.queryForObject("SELECT count(*) FROM audit_logs WHERE action='SECTION_UPDATE' AND metadata->>'section'='duels' AND metadata->>'new'='false'",Integer.class));
        set("duels",true);
        assertDoesNotThrow(()->duels.list(player));
    }

    @Test void problemSetAndTdHideIndependently() {
        set("problem_set",false);
        assertEquals(404,error(()->practice.catalog(player)).getStatusCode().value());
        assertTrue(practice.catalog(admin).isEmpty(),"staff still get the catalog, even when empty");
        assertDoesNotThrow(()->practice.tdCatalog(player),"TD stays on");
        set("td",false);
        assertEquals(404,error(()->practice.tdCatalog(player)).getStatusCode().value());
        set("problem_set",true);
        assertDoesNotThrow(()->practice.catalog(player));
    }

    @Test void missionsHiddenFromParticipantsButReadableByStaff() {
        set("missions",false);
        assertEquals(404,error(()->missions.list(player)).getStatusCode().value());
        assertTrue(((List<?>)missions.list(admin)).isEmpty());
        set("missions",true);
        assertDoesNotThrow(()->missions.list(player));
    }

    @Test void onlyOrganizersCanChangeSections() {
        assertEquals(403,error(()->sections.update(player,"missions",Map.of("enabled",false))).getStatusCode().value());
        assertTrue(sections.visibility().get("missions"));
        assertEquals(400,error(()->sections.update(admin,"leaderboard",Map.of("enabled",false))).getStatusCode().value());
        assertEquals(400,error(()->sections.update(admin,"missions",Map.of("enabled","yes"))).getStatusCode().value());
    }
}
