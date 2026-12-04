package com.cpplatform.identity;

import jakarta.mail.Session;
import jakarta.mail.internet.MimeMessage;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.mail.MailException;
import org.springframework.mail.MailSendException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;

import java.io.InputStream;
import java.util.*;

import static org.junit.jupiter.api.Assertions.*;

class ArenaMailServiceTest {

    private static ObjectProvider<JavaMailSender> providerOf(JavaMailSender sender) {
        return new ObjectProvider<>() {
            @Override public JavaMailSender getObject(Object... args) { return sender; }
            @Override public JavaMailSender getIfAvailable() { return sender; }
            @Override public JavaMailSender getIfUnique() { return sender; }
            @Override public JavaMailSender getObject() { return sender; }
        };
    }

    private static class RecordingMailSender implements JavaMailSender {
        final List<MimeMessage> sent = new ArrayList<>();
        Integer failIndex = null;

        @Override public MimeMessage createMimeMessage() { return new MimeMessage((Session) null); }
        @Override public MimeMessage createMimeMessage(InputStream contentStream) { throw new UnsupportedOperationException(); }
        @Override public void send(MimeMessage mimeMessage) { sent.add(mimeMessage); }
        @Override public void send(MimeMessage... mimeMessages) throws MailException {
            Map<Object, Exception> failed = new LinkedHashMap<>();
            for (int i = 0; i < mimeMessages.length; i++) {
                if (failIndex != null && failIndex == i) {
                    failed.put(mimeMessages[i], new RuntimeException("550 Mailbox unavailable"));
                } else {
                    sent.add(mimeMessages[i]);
                }
            }
            if (!failed.isEmpty()) throw new MailSendException(failed);
        }
        @Override public void send(SimpleMailMessage simpleMessage) { throw new UnsupportedOperationException(); }
        @Override public void send(SimpleMailMessage... simpleMessages) { throw new UnsupportedOperationException(); }
    }

    @Test
    void detectsConfiguredStateAccurately() {
        var sender = new RecordingMailSender();
        assertFalse(new ArenaMailService(providerOf(sender), "localhost", "", "noreply@localhost", "https://arena.infom4th.com").configured());
        assertFalse(new ArenaMailService(providerOf(null), "mail.infom4th.com", "arena@infom4th.com", "arena@infom4th.com", "https://arena.infom4th.com").configured());
        assertTrue(new ArenaMailService(providerOf(sender), "mail.infom4th.com", "arena@infom4th.com", "arena@infom4th.com", "https://arena.infom4th.com").configured());
        assertTrue(new ArenaMailService(providerOf(sender), "localhost", "devuser", "arena@infom4th.com", "https://arena.infom4th.com").configured());
    }

    @Test
    void sendsSetupAndMemberNoticeDirectlyThroughArenaSmtp() throws Exception {
        var sender = new RecordingMailSender();
        var service = new ArenaMailService(providerOf(sender), "mail.infom4th.com", "arena@infom4th.com",
                "arena@infom4th.com", "https://arena.infom4th.com");

        var batch = List.of(
                new ArenaMailService.ContestMail("cp_contest_setup", "alice@example.com",
                        "https://arena.infom4th.com/reset-password?token=abc", "Alice", "alice_cp", "Spring Cup", 72),
                new ArenaMailService.ContestMail("cp_contest_member_notice", "bob@example.com",
                        "https://arena.infom4th.com", "Bob", "bob_im4", "Spring Cup", null)
        );
        var outcome = service.sendContestBatch(batch);

        assertEquals(2, outcome.sent());
        assertTrue(outcome.failedByIndex().isEmpty());
        assertEquals(2, sender.sent.size());
        assertTrue(sender.sent.get(0).getSubject().contains("Spring Cup"));
        assertEquals("alice@example.com", sender.sent.get(0).getAllRecipients()[0].toString());
        assertNotNull(sender.sent.get(0).getSentDate());
        assertTrue(sender.sent.get(1).getSubject().contains("Spring Cup"));
        assertEquals("bob@example.com", sender.sent.get(1).getAllRecipients()[0].toString());
    }

    @Test
    void reportsPartialBatchFailuresPerRecipient() {
        var sender = new RecordingMailSender();
        sender.failIndex = 1;
        var service = new ArenaMailService(providerOf(sender), "mail.infom4th.com", "arena@infom4th.com",
                "arena@infom4th.com", "https://arena.infom4th.com");

        var batch = List.of(
                new ArenaMailService.ContestMail("cp_contest_setup", "ok@example.com",
                        "https://arena.infom4th.com/reset-password?token=1", "OK", "ok_u", null, 72),
                new ArenaMailService.ContestMail("cp_contest_setup", "bad@example.com",
                        "https://arena.infom4th.com/reset-password?token=2", "Bad", "bad_u", null, 72)
        );
        var outcome = service.sendContestBatch(batch);

        assertEquals(1, outcome.sent());
        assertEquals(1, outcome.failedByIndex().size());
        assertEquals("550 Mailbox unavailable", outcome.failedByIndex().get(1));
    }
}
