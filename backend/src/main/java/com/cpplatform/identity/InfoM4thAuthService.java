package com.cpplatform.identity;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigInteger;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.RSAPublicKeySpec;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Delegated identity: exchange an InfoM4th email/password for an RS256 access token
 * and verify it against InfoM4th's published JWKS. Uses only the JDK (java.security +
 * java.net.http) plus the already-present Jackson, so the offline build needs no new
 * JWT/OAuth jars. Token verification happens once, at login; CP then signs its own
 * opaque session tokens (AuthService.issue) and the rest of the app is unchanged.
 */
@Service
public class InfoM4thAuthService {
    private final String tokenUrl, jwksUrl, issuer, clientId, clientSecret;
    private final int timeoutSeconds;
    private final ObjectMapper json;
    private final HttpClient http = HttpClient.newHttpClient();

    private volatile Cache cache = new Cache(0, Map.of());

    public InfoM4thAuthService(
            @Value("${cp.infom4th.token-url:}") String tokenUrl,
            @Value("${cp.infom4th.jwks-url:}") String jwksUrl,
            @Value("${cp.infom4th.issuer:}") String issuer,
            @Value("${cp.infom4th.client-id:}") String clientId,
            @Value("${cp.infom4th.client-secret:}") String clientSecret,
            @Value("${cp.infom4th.timeout-seconds:5}") int timeoutSeconds,
            ObjectMapper json) {
        this.tokenUrl = blankToEmpty(tokenUrl);
        this.jwksUrl = blankToEmpty(jwksUrl);
        this.issuer = blankToEmpty(issuer);
        this.clientId = blankToEmpty(clientId);
        this.clientSecret = blankToEmpty(clientSecret);
        this.timeoutSeconds = Math.max(1, timeoutSeconds);
        this.json = json;
    }

    private static String blankToEmpty(String v) { return v == null || v.isBlank() ? "" : v.trim(); }

    /** The verified identity we care about, extracted from a valid InfoM4th JWT. */
    public record Identity(String sub, String email, String username, String name, boolean emailVerified) {}

    /** Read-only member match returned by InfoM4th /api/auth/oauth/members/lookup. */
    public record MemberMatch(String sub, String email, String name, String preferredUsername, boolean emailVerified, String memberStatus) {}

    /** Daily mail quota reported by InfoM4th's outbox worker. */
    public record MailQuota(int dailyLimit, int usedToday, int remainingToday, String transport) {}

    /** Result of a batched member lookup against InfoM4th. */
    public record LookupResult(Map<String, MemberMatch> byEmail, MailQuota mailQuota) {}

    /** Outgoing contest participant email queued through InfoM4th's encrypted mail_outbox. */
    public record ContestMail(String kind, String to, String url, String name, String handle, String contestTitle, Integer expiresHours) {}

    /** True when the legacy ROPC IdP is configured. */
    public boolean enabled() {
        return !tokenUrl.isEmpty() && !jwksUrl.isEmpty() && !issuer.isEmpty() && !clientId.isEmpty();
    }

    /** True when server-to-server InfoM4th integration (member lookup + contest mail) is configured. */
    public boolean integrationEnabled() {
        return !oauthBaseUrl().isEmpty() && !clientId.isEmpty() && !clientSecret.isEmpty();
    }

    /** Derives InfoM4th's /api/auth/oauth base URL from issuer (OIDC) or tokenUrl (legacy). */
    private String oauthBaseUrl() {
        if (!issuer.isEmpty()) {
            String base = issuer.replaceAll("/+$", "");
            if (base.endsWith("/api/auth")) base = base.substring(0, base.length() - "/api/auth".length());
            return base + "/api/auth/oauth";
        }
        if (!tokenUrl.isEmpty()) {
            String base = tokenUrl.replaceAll("/+$", "");
            if (base.endsWith("/token")) return base.substring(0, base.length() - "/token".length());
            return base;
        }
        return "";
    }

    /**
     * Read-only lookup of existing InfoM4th members by email.
     * Chunked into batches of 40 so every request stays well below InfoM4th's 16 KB body cap.
     */
    public LookupResult lookupMembers(Collection<String> emails) {
        if (!integrationEnabled()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "InfoM4th integration is not configured");
        }
        List<String> unique = emails.stream()
                .filter(e -> e != null && !e.isBlank())
                .map(e -> e.trim().toLowerCase(Locale.ROOT))
                .distinct()
                .toList();
        Map<String, MemberMatch> byEmail = new LinkedHashMap<>();
        MailQuota quota = null;
        String endpoint = oauthBaseUrl() + "/members/lookup";
        for (int i = 0; i < unique.size(); i += 40) {
            List<String> chunk = unique.subList(i, Math.min(unique.size(), i + 40));
            JsonNode root = postJson(endpoint, Map.of(
                    "client_id", clientId,
                    "client_secret", clientSecret,
                    "emails", chunk));
            JsonNode members = root.path("members");
            if (members.isArray()) {
                for (JsonNode m : members) {
                    String email = m.path("email").asText("").trim().toLowerCase(Locale.ROOT);
                    String sub = m.path("sub").asText("");
                    if (!email.isEmpty() && !sub.isEmpty()) {
                        byEmail.put(email, new MemberMatch(
                                sub,
                                email,
                                m.path("name").asText(""),
                                m.path("preferred_username").asText(""),
                                m.path("email_verified").asBoolean(false),
                                m.path("member_status").asText("pending")));
                    }
                }
            }
            MailQuota parsedQuota = parseQuota(root.path("mailQuota"));
            if (parsedQuota != null) quota = parsedQuota;
        }
        return new LookupResult(byEmail, quota);
    }

    /**
     * Queue contest participant emails via InfoM4th's encrypted mail_outbox.
     * Chunked into batches of 25 so every request stays well below InfoM4th's 16 KB body cap.
     */
    public MailQuota queueContestMail(List<ContestMail> messages) {
        if (!integrationEnabled()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "InfoM4th integration is not configured");
        }
        MailQuota quota = null;
        String endpoint = oauthBaseUrl() + "/mail/contest-access";
        for (int i = 0; i < messages.size(); i += 25) {
            List<ContestMail> chunk = messages.subList(i, Math.min(messages.size(), i + 25));
            List<Map<String, Object>> serialized = new ArrayList<>(chunk.size());
            for (ContestMail msg : chunk) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("kind", msg.kind());
                item.put("to", msg.to());
                item.put("url", msg.url());
                if (msg.name() != null && !msg.name().isBlank()) item.put("name", msg.name().trim());
                if (msg.handle() != null && !msg.handle().isBlank()) item.put("handle", msg.handle().trim());
                if (msg.contestTitle() != null && !msg.contestTitle().isBlank()) item.put("contestTitle", msg.contestTitle().trim());
                if (msg.expiresHours() != null) item.put("expiresHours", msg.expiresHours());
                serialized.add(item);
            }
            JsonNode root = postJson(endpoint, Map.of(
                    "client_id", clientId,
                    "client_secret", clientSecret,
                    "messages", serialized));
            MailQuota parsedQuota = parseQuota(root.path("mailQuota"));
            if (parsedQuota != null) quota = parsedQuota;
        }
        return quota;
    }

    private JsonNode postJson(String url, Map<String, Object> bodyMap) {
        try {
            String payload = json.writeValueAsString(bodyMap);
            HttpRequest request = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofSeconds(Math.max(timeoutSeconds, 10)))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(payload))
                    .build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            int status = response.statusCode();
            if (status == 401 || status == 403) {
                throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "InfoM4th rejected client credentials");
            }
            if (status < 200 || status >= 300) {
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "InfoM4th service unavailable (" + status + ")");
            }
            return json.readTree(response.body());
        } catch (ResponseStatusException e) {
            throw e;
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Could not reach InfoM4th service");
        }
    }

    private static MailQuota parseQuota(JsonNode node) {
        if (node == null || !node.isObject()) return null;
        return new MailQuota(
                node.path("dailyLimit").asInt(0),
                node.path("usedToday").asInt(0),
                node.path("remainingToday").asInt(0),
                node.path("transport").asText("unknown"));
    }

    /** Exchange credentials at InfoM4th and return the verified identity. */
    public Identity exchangeAndVerify(String email, String password) {
        if (!enabled()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Delegated sign-in is not configured");
        String body;
        try {
            String payload = json.writeValueAsString(Map.of(
                    "grant_type", "password", "client_id", clientId, "client_secret", clientSecret,
                    "email", email, "password", password));
            HttpRequest request = HttpRequest.newBuilder(URI.create(tokenUrl))
                    .timeout(Duration.ofSeconds(timeoutSeconds))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(payload))
                    .build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            int status = response.statusCode();
            if (status == 400 || status == 401 || status == 403) {
                // Never reveal whether the email exists in InfoM4th.
                throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid credentials");
            }
            if (status < 200 || status >= 300) {
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Identity provider unavailable");
            }
            body = response.body();
        } catch (ResponseStatusException e) {
            throw e;
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Identity provider unavailable");
        }

        JsonNode token;
        try { token = json.readTree(body); }
        catch (Exception e) { throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Identity provider returned an invalid response"); }
        if (token == null || !token.path("access_token").isTextual()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Identity provider returned no token");
        }
        return verifyToken(token.get("access_token").asText());
    }

    /** Verify an RS256 JWT from InfoM4th (signature, issuer, audience and expiry). */
    public Identity verifyToken(String token) {
        String[] parts = token == null ? new String[0] : token.split("\\.", -1);
        if (parts.length != 3) throw invalid();
        JsonNode header, claims;
        try {
            header = json.readTree(decode(parts[0]));
            claims = json.readTree(decode(parts[1]));
        } catch (Exception e) { throw invalid(); }
        if (header == null || claims == null) throw invalid();
        if (!"RS256".equals(header.path("alg").asText())) throw invalid();

        String kid = header.path("kid").asText("");
        PublicKey key = key(kid);
        try {
            Signature verifier = Signature.getInstance("SHA256withRSA");
            verifier.initVerify(key);
            verifier.update((parts[0] + "." + parts[1]).getBytes(StandardCharsets.US_ASCII));
            if (!verifier.verify(Base64.getUrlDecoder().decode(parts[2]))) throw invalid();
        } catch (ResponseStatusException e) {
            throw e;
        } catch (Exception e) {
            throw invalid();
        }

        if (issuer.isEmpty() || !issuer.equals(claims.path("iss").asText())) throw invalid();
        JsonNode aud = claims.path("aud");
        boolean audienceOk = aud.isArray()
                ? containsText(aud, clientId)
                : clientId.equals(aud.asText());
        if (!audienceOk) throw invalid();
        long exp = claims.path("exp").asLong(0);
        if (exp <= Instant.now().getEpochSecond()) throw invalid();
        String sub = claims.path("sub").asText("");
        if (sub.isBlank()) throw invalid();

        String email = claims.path("email").asText("");
        String username = claims.path("preferred_username").asText("");
        String name = claims.path("name").asText("");
        boolean verified = claims.path("email_verified").asBoolean(false);
        return new Identity(sub, email, username, name, verified);
    }

    private static boolean containsText(JsonNode array, String value) {
        for (JsonNode n : array) if (value.equals(n.asText())) return true;
        return false;
    }

    private static ResponseStatusException invalid() {
        return new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid identity token");
    }

    private static byte[] decode(String segment) {
        return Base64.getUrlDecoder().decode(segment);
    }

    private static BigInteger toBigInteger(String base64Url) {
        return new BigInteger(1, Base64.getUrlDecoder().decode(base64Url));
    }

    private record Cache(long at, Map<String, PublicKey> keys) {}

    /** Resolve the signing key for a kid, refreshing the cached JWKS once on a miss. */
    private PublicKey key(String kid) {
        Cache snapshot = cache;
        PublicKey key = snapshot.keys().get(kid);
        if (key != null) return key;
        // Unknown kid (or cold cache): refetch and try again.
        snapshot = refresh();
        key = snapshot.keys().get(kid);
        if (key == null) throw invalid();
        return key;
    }

    private Cache refresh() {
        JsonNode set;
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(jwksUrl))
                    .timeout(Duration.ofSeconds(timeoutSeconds))
                    .header("Accept", "application/json")
                    .GET().build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() < 200 || response.statusCode() >= 300) {
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Identity provider unavailable");
            }
            set = json.readTree(response.body());
        } catch (ResponseStatusException e) {
            throw e;
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Identity provider unavailable");
        }
        if (set == null || !set.path("keys").isArray()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Identity provider published no keys");
        }
        java.util.Map<String, PublicKey> keys = new java.util.HashMap<>();
        for (JsonNode jwk : set.get("keys")) {
            if (!"RSA".equals(jwk.path("kty").asText())) continue;
            String id = jwk.path("kid").asText("");
            if (id.isEmpty() || !jwk.path("n").isTextual() || !jwk.path("e").isTextual()) continue;
            try {
                PublicKey pub = KeyFactory.getInstance("RSA").generatePublic(
                        new RSAPublicKeySpec(toBigInteger(jwk.get("n").asText()), toBigInteger(jwk.get("e").asText())));
                keys.put(id, pub);
            } catch (Exception ignored) {
                // Skip a malformed key; a valid one may still be present.
            }
        }
        if (keys.isEmpty()) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Identity provider published no usable keys");
        Cache fresh = new Cache(System.currentTimeMillis(), java.util.Map.copyOf(keys));
        cache = fresh;
        return fresh;
    }
}
