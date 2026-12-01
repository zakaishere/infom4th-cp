package com.cpplatform.common;

import com.cpplatform.identity.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.*;
import org.springframework.http.*;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.file.*;
import java.util.*;

/** Uploads and serves contest cover images. Covers are stored on disk; the DB stores the served path. */
@RestController
public class MediaController {
    private static final long MAX_BYTES = 10L * 1024 * 1024;
    private static final Map<String, String> TYPES = Map.of(
            "image/png", "png",
            "image/jpeg", "jpg",
            "image/jpg", "jpg",
            "image/pjpeg", "jpg",
            "image/gif", "gif",
            "image/webp", "webp",
            "image/avif", "avif");
    private static final Map<String, MediaType> MEDIA = Map.of(
            "png", MediaType.IMAGE_PNG, "jpg", MediaType.IMAGE_JPEG, "gif", MediaType.IMAGE_GIF,
            "webp", MediaType.parseMediaType("image/webp"), "avif", MediaType.parseMediaType("image/avif"));

    private final Path coversDir;
    private final Permissions access;
    private final Database db;

    public MediaController(@Value("${cp.storage.dir:./data/uploads}") String dir, Permissions access, Database db) throws IOException {
        this.coversDir = Path.of(dir).toAbsolutePath().normalize().resolve("covers");
        Files.createDirectories(this.coversDir);
        this.access = access;
        this.db = db;
    }

    @PostMapping(value = "/api/media/covers", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public Map<String, String> uploadCover(Authentication auth, @RequestParam("file") MultipartFile file) throws IOException {
        access.organizer(Actor.of(auth));
        Api.require(file != null && !file.isEmpty(), HttpStatus.BAD_REQUEST, "Choose an image file");
        Api.require(file.getSize() <= MAX_BYTES, HttpStatus.BAD_REQUEST, "Cover image must be 10 MB or smaller");
        String rawType = file.getContentType();
        String contentType = rawType == null ? "" : rawType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
        String ext = TYPES.get(contentType);
        if (ext == null) ext = extFromName(file.getOriginalFilename());
        Api.require(ext != null, HttpStatus.BAD_REQUEST, "Cover must be a PNG, JPEG, GIF, WebP, or AVIF image");
        Files.createDirectories(coversDir);
        String name = UUID.randomUUID().toString().replace("-", "") + "." + ext;
        Path target = coversDir.resolve(name).normalize();
        Api.require(target.getParent().equals(coversDir), HttpStatus.BAD_REQUEST, "Invalid file name");
        Files.copy(file.getInputStream(), target, StandardCopyOption.REPLACE_EXISTING);
        return Map.of("coverUrl", "/api/media/covers/" + name);
    }

    @GetMapping("/api/media/covers/{name:.+}")
    public ResponseEntity<Resource> cover(@PathVariable String name) {
        Api.require(name != null && name.matches("(?i)[a-z0-9][a-z0-9._-]*\\.(png|jpe?g|gif|webp|avif)"), HttpStatus.NOT_FOUND, "Not found");
        Path file = coversDir.resolve(name).normalize();
        if (!file.getParent().equals(coversDir) || !Files.isRegularFile(file)) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        if ("jpeg".equals(ext)) ext = "jpg";
        MediaType type = MEDIA.getOrDefault(ext, MediaType.APPLICATION_OCTET_STREAM);
        return ResponseEntity.ok()
                .contentType(type)
                .cacheControl(CacheControl.maxAge(365, java.util.concurrent.TimeUnit.DAYS).cachePublic())
                .body(new FileSystemResource(file));
    }

    private static String extFromName(String name) {
        if (name == null) return null;
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".jpeg") || lower.endsWith(".jfif")) return "jpg";
        for (var e : TYPES.entrySet()) {
            String ext = "." + e.getValue();
            if (lower.endsWith(ext)) return e.getValue();
        }
        return null;
    }
}
