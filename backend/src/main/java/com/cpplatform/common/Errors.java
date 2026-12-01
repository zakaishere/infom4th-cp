package com.cpplatform.common;

import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.*;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingRequestHeaderException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.server.ResponseStatusException;
import java.util.Map;

@RestControllerAdvice
public class Errors {
    private static final org.slf4j.Logger log=org.slf4j.LoggerFactory.getLogger(Errors.class);
    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<?> rejected(ResponseStatusException error) {
        return ResponseEntity.status(error.getStatusCode()).body(Map.of("error", error.getReason() == null ? "Request rejected" : error.getReason()));
    }
    @ExceptionHandler(DataIntegrityViolationException.class)
    ResponseEntity<?> constraint(DataIntegrityViolationException error) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error","Conflicting data or invalid resource state"));
    }
    @ExceptionHandler(DataAccessException.class)
    ResponseEntity<?> database(DataAccessException error) {
        log.error("Database operation failed",error);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(Map.of("error","The server could not complete this action; nothing was changed. Try again, and check the server log if it continues."));
    }
    @ExceptionHandler({IllegalArgumentException.class, ClassCastException.class, HttpMessageNotReadableException.class, MethodArgumentTypeMismatchException.class, MissingRequestHeaderException.class})
    ResponseEntity<?> malformed(Exception error) {
        if(com.cpplatform.config.RequestSizeFilter.hasPayloadTooLarge(error))
            return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).body(Map.of("error","Request body is too large"));
        return ResponseEntity.badRequest().body(Map.of("error","Invalid request"));
    }
    @ExceptionHandler(MaxUploadSizeExceededException.class)
    ResponseEntity<?> tooLarge(MaxUploadSizeExceededException error) {
        return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).body(Map.of("error", "Uploaded file is too large (maximum 10 MB)"));
    }
    @ExceptionHandler(MultipartException.class)
    ResponseEntity<?> multipart(MultipartException error) {
        return ResponseEntity.badRequest().body(Map.of("error", "Could not read uploaded file. Please try again with a PNG, JPEG, GIF, WebP, or AVIF image under 10 MB."));
    }
    @ExceptionHandler(IllegalStateException.class)
    ResponseEntity<?> illegalState(IllegalStateException error) {
        log.error("Unexpected server state",error);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(Map.of("error","The server could not complete this action; try again later."));
    }
}
