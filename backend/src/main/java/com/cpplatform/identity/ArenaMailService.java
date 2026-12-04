package com.cpplatform.identity;

import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeMessage;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.mail.MailSendException;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.MimeMessageHelper;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * Arena-owned SMTP mail delivery (e.g. Mailu at mail.infom4th.com).
 * All outbound emails for Arena — password resets, contest account setup links, and
 * member access notices — are sent directly by Arena without depending on InfoM4th's mail outbox.
 */
@Service
public class ArenaMailService {
    private static final Logger LOG = LoggerFactory.getLogger(ArenaMailService.class);
    private static final String FROM_NAME = "InfoM4th Arena";

    public record ContestMail(
            String kind,
            String to,
            String url,
            String name,
            String handle,
            String contestTitle,
            Integer expiresHours) {}

    public record BatchOutcome(int sent, Map<Integer, String> failedByIndex) {}

    private final ObjectProvider<JavaMailSender> sender;
    private final String host;
    private final String username;
    private final String from;
    private final String publicUrl;

    public ArenaMailService(
            ObjectProvider<JavaMailSender> sender,
            @Value("${spring.mail.host:}") String host,
            @Value("${spring.mail.username:}") String username,
            @Value("${cp.mail.from:noreply@localhost}") String from,
            @Value("${cp.public-url:http://localhost:3000}") String publicUrl) {
        this.sender = sender;
        this.host = host == null ? "" : host.trim();
        this.username = username == null ? "" : username.trim();
        this.from = from == null || from.isBlank() ? "noreply@localhost" : from.trim();
        this.publicUrl = publicUrl == null ? "http://localhost:3000" : publicUrl.trim().replaceAll("/+$", "");
    }

    /** True when Arena's own SMTP transport is configured (not left at the default unauthenticated localhost). */
    public boolean configured() {
        if (sender.getIfAvailable() == null || host.isEmpty()) return false;
        return !"localhost".equalsIgnoreCase(host) || !username.isEmpty();
    }

    public String from() {
        return from;
    }

    /** Sends a password-reset email for a local Arena account. */
    public void sendPasswordReset(String to, String token) {
        JavaMailSender mail = sender.getIfAvailable();
        if (mail == null || !configured()) {
            LOG.warn("Password reset email unavailable for {}: Arena SMTP is not configured", to);
            return;
        }
        String link = publicUrl + "/reset-password?token=" + token;
        String subject = "Reset your InfoM4th Arena password";
        String text = "You requested a password reset for your InfoM4th Arena account.\n\n"
                + "Reset your password within 30 minutes:\n" + link + "\n\n"
                + "If you did not request this, you can safely ignore this email.\n";
        String html = wrapHtml(
                "Reset your password",
                "<p>You requested a password reset for your <strong>InfoM4th Arena</strong> account.</p>"
                        + "<p>This link expires in <strong>30 minutes</strong>:</p>"
                        + buttonHtml(link, "Reset password")
                        + "<p style=\"color:#6b7280;font-size:13px;\">Or copy this link into your browser:<br><a href=\""
                        + esc(link) + "\">" + esc(link) + "</a></p>"
                        + "<p style=\"color:#6b7280;font-size:13px;\">If you did not request this, you can safely ignore this email.</p>");
        try {
            mail.send(buildMessage(mail, to, subject, text, html));
        } catch (Exception error) {
            LOG.warn("Password reset email delivery failed for {}: {}", to, error.getMessage());
        }
    }

    /**
     * Sends a batch of contest onboarding emails directly over Arena's SMTP connection.
     * Uses JavaMailSender.send(MimeMessage[]) so the entire batch reuses a single SMTP session
     * while still reporting per-recipient delivery failures.
     */
    public BatchOutcome sendContestBatch(List<ContestMail> messages) {
        if (messages == null || messages.isEmpty()) return new BatchOutcome(0, Map.of());
        JavaMailSender mail = sender.getIfAvailable();
        if (mail == null || !configured()) {
            Map<Integer, String> failed = new LinkedHashMap<>();
            for (int i = 0; i < messages.size(); i++) failed.put(i, "Arena SMTP is not configured");
            return new BatchOutcome(0, failed);
        }

        List<MimeMessage> built = new ArrayList<>(messages.size());
        Map<MimeMessage, Integer> indexByMessage = new IdentityHashMap<>();
        Map<Integer, String> failed = new LinkedHashMap<>();

        for (int i = 0; i < messages.size(); i++) {
            ContestMail item = messages.get(i);
            try {
                MimeMessage mime = buildContestMessage(mail, item);
                built.add(mime);
                indexByMessage.put(mime, i);
            } catch (Exception e) {
                failed.put(i, safeMessage(e, "Failed to prepare email"));
            }
        }

        if (built.isEmpty()) return new BatchOutcome(0, failed);

        try {
            mail.send(built.toArray(new MimeMessage[0]));
        } catch (MailSendException mse) {
            Map<Object, Exception> failedMessages = mse.getFailedMessages();
            if (failedMessages != null && !failedMessages.isEmpty()) {
                for (var entry : failedMessages.entrySet()) {
                    Integer idx = entry.getKey() instanceof MimeMessage m ? indexByMessage.get(m) : null;
                    String err = safeMessage(entry.getValue(), "SMTP delivery failed");
                    if (idx != null) {
                        failed.put(idx, err);
                    } else {
                        for (int idxAll : indexByMessage.values()) failed.putIfAbsent(idxAll, err);
                    }
                }
            } else {
                String err = safeMessage(mse, "SMTP delivery failed");
                for (int idx : indexByMessage.values()) failed.put(idx, err);
            }
            LOG.warn("Arena bulk mail batch finished with {} failures: {}", failed.size(), mse.getMessage());
        } catch (Exception e) {
            String err = safeMessage(e, "SMTP delivery failed");
            for (int idx : indexByMessage.values()) failed.put(idx, err);
            LOG.warn("Arena bulk mail batch failed: {}", err);
        }

        int sent = Math.max(0, messages.size() - failed.size());
        return new BatchOutcome(sent, failed);
    }

    private MimeMessage buildContestMessage(JavaMailSender mail, ContestMail item) throws Exception {
        String greetingName = item.name() != null && !item.name().isBlank() ? item.name().trim() : "there";
        String handle = item.handle() != null && !item.handle().isBlank() ? item.handle().trim() : "";
        String contest = item.contestTitle() != null && !item.contestTitle().isBlank() ? item.contestTitle().trim() : null;
        String url = item.url() != null && !item.url().isBlank() ? item.url().trim() : publicUrl;

        if ("cp_contest_member_notice".equals(item.kind())) {
            String subject = contest != null
                    ? "You're registered for " + contest + " — InfoM4th Arena"
                    : "Your InfoM4th Arena access is ready";
            String contestLine = contest != null
                    ? "You have been added to " + contest + " on InfoM4th Arena."
                    : "Your InfoM4th Arena account is ready.";
            String text = "Hi " + greetingName + ",\n\n"
                    + contestLine + "\n"
                    + (handle.isEmpty() ? "" : "Handle: @" + handle + "\n")
                    + "\nSign in using your existing InfoM4th account:\n" + url + "\n";
            String html = wrapHtml(
                    contest != null ? "You're in: " + esc(contest) : "Your Arena access is ready",
                    "<p>Hi " + esc(greetingName) + ",</p>"
                            + "<p>" + esc(contestLine) + "</p>"
                            + (handle.isEmpty() ? "" : "<p>Your Arena handle: <code>@" + esc(handle) + "</code></p>")
                            + "<p>Sign in with your existing <strong>InfoM4th</strong> account:</p>"
                            + buttonHtml(url, "Open InfoM4th Arena")
                            + "<p style=\"color:#6b7280;font-size:13px;\"><a href=\"" + esc(url) + "\">" + esc(url) + "</a></p>");
            return buildMessage(mail, item.to(), subject, text, html);
        }

        int hours = item.expiresHours() != null ? item.expiresHours() : 72;
        String subject = contest != null
                ? "Set up your InfoM4th Arena account for " + contest
                : "Set up your InfoM4th Arena account";
        String intro = contest != null
                ? "An InfoM4th Arena account has been created for you for " + contest + "."
                : "An InfoM4th Arena account has been created for you.";
        String text = "Hi " + greetingName + ",\n\n"
                + intro + "\n"
                + (handle.isEmpty() ? "" : "Handle: @" + handle + "\n")
                + "Email: " + item.to() + "\n\n"
                + "Choose your password using this one-time link (valid for " + hours + " hours):\n"
                + url + "\n\n"
                + "After setting your password, sign in at " + publicUrl + " using \"Sign in with a non InfoM4th account\".\n";
        String html = wrapHtml(
                contest != null ? "Welcome to " + esc(contest) : "Set up your Arena account",
                "<p>Hi " + esc(greetingName) + ",</p>"
                        + "<p>" + esc(intro) + "</p>"
                        + "<p>"
                        + (handle.isEmpty() ? "" : "Handle: <code>@" + esc(handle) + "</code><br>")
                        + "Email: <code>" + esc(item.to()) + "</code></p>"
                        + "<p>Click below to set your password (this one-time link expires in <strong>" + hours + " hours</strong>):</p>"
                        + buttonHtml(url, "Set my password")
                        + "<p style=\"color:#6b7280;font-size:13px;\">Or copy this link into your browser:<br><a href=\""
                        + esc(url) + "\">" + esc(url) + "</a></p>"
                        + "<p style=\"color:#6b7280;font-size:13px;\">After setting your password, sign in at <a href=\""
                        + esc(publicUrl) + "\">" + esc(publicUrl)
                        + "</a> using <strong>Sign in with a non InfoM4th account</strong>.</p>");
        return buildMessage(mail, item.to(), subject, text, html);
    }

    private MimeMessage buildMessage(JavaMailSender mail, String to, String subject, String text, String html) throws Exception {
        MimeMessage mime = mail.createMimeMessage();
        MimeMessageHelper helper = new MimeMessageHelper(mime, true, StandardCharsets.UTF_8.name());
        helper.setFrom(new InternetAddress(from, FROM_NAME, StandardCharsets.UTF_8.name()));
        helper.setTo(to);
        helper.setSubject(subject);
        helper.setText(text, html);
        mime.setSentDate(new Date());
        return mime;
    }

    private static String wrapHtml(String heading, String body) {
        return "<!doctype html><html><body style=\"font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8fafc;color:#0f172a;padding:24px;\">"
                + "<div style=\"max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;padding:28px;\">"
                + "<div style=\"font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#0284c7;font-weight:700;margin-bottom:8px;\">InfoM4th Arena</div>"
                + "<h2 style=\"margin:0 0 16px;font-size:20px;color:#0f172a;\">" + heading + "</h2>"
                + body
                + "</div></body></html>";
    }

    private static String buttonHtml(String url, String label) {
        return "<p style=\"margin:20px 0;\"><a href=\"" + esc(url)
                + "\" style=\"display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;padding:10px 18px;border-radius:6px;\">"
                + esc(label) + "</a></p>";
    }

    private static String esc(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;");
    }

    private static String safeMessage(Exception e, String fallback) {
        if (e == null || e.getMessage() == null || e.getMessage().isBlank()) return fallback;
        String msg = e.getMessage().trim();
        return msg.length() > 240 ? msg.substring(0, 240) : msg;
    }
}
