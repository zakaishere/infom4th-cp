package com.cpplatform.identity;

import org.springframework.stereotype.Component;
import org.springframework.transaction.event.*;
import org.springframework.scheduling.annotation.Async;

@Component
public class ResetMail {
    public record Request(String email,String token) {}
    private final ArenaMailService mail;
    public ResetMail(ArenaMailService mail) { this.mail=mail; }
    @Async
    @TransactionalEventListener(phase=TransactionPhase.AFTER_COMMIT)
    public void send(Request request) {
        mail.sendPasswordReset(request.email(),request.token());
    }
}
