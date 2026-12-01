package com.cpplatform.config;

import jakarta.servlet.*;
import jakarta.servlet.http.*;
import org.springframework.stereotype.Component;
import org.springframework.core.annotation.Order;
import org.springframework.core.Ordered;
import java.io.*;

/** Bound JSON before deserialization, including chunked requests, without pre-auth heap buffering. */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RequestSizeFilter extends org.springframework.web.filter.OncePerRequestFilter {
    private static final class PayloadTooLargeException extends IOException {}

    @Override protected void doFilterInternal(HttpServletRequest request,HttpServletResponse response,FilterChain chain)
            throws IOException,ServletException {
        if(!java.util.Set.of("POST","PUT","PATCH").contains(request.getMethod())){chain.doFilter(request,response);return;}
        // Multipart uploads are parsed directly by Tomcat (getParts()) and bounded by spring.servlet.multipart.*.
        String ct=request.getContentType();
        if(ct!=null && ct.toLowerCase(java.util.Locale.ROOT).startsWith("multipart/")) {
            if(request.getContentLengthLong()>12L*1024*1024){response.sendError(413);return;}
            chain.doFilter(request,response);
            return;
        }
        String uri=request.getRequestURI();
        long max=uri.startsWith("/api/lab/")?20L*1024*1024
                :uri.equals("/api/admin/archive-picker/import")?32L*1024*1024
                :1024L*1024;
        if(request.getContentLengthLong()>max){response.sendError(413);return;}
        HttpServletRequestWrapper wrapped=new HttpServletRequestWrapper(request) {
            private ServletInputStream bounded;
            @Override public ServletInputStream getInputStream() throws IOException {
                if(bounded==null) {
                    ServletInputStream delegate=super.getInputStream();
                    bounded=new ServletInputStream() {
                        private long count=0;
                        private void check(int n) throws IOException {
                            if(n>0){count+=n;if(count>max)throw new PayloadTooLargeException();}
                        }
                        @Override public int read() throws IOException {int b=delegate.read();if(b!=-1)check(1);return b;}
                        @Override public int read(byte[] b,int off,int len) throws IOException {int n=delegate.read(b,off,len);check(n);return n;}
                        @Override public boolean isFinished(){return delegate.isFinished();}
                        @Override public boolean isReady(){return delegate.isReady();}
                        @Override public void setReadListener(ReadListener listener){delegate.setReadListener(listener);}
                    };
                }
                return bounded;
            }
            @Override public BufferedReader getReader() throws IOException {
                return new BufferedReader(new InputStreamReader(getInputStream(),java.nio.charset.StandardCharsets.UTF_8));
            }
        };
        try {
            chain.doFilter(wrapped,response);
        } catch (Throwable ex) {
            if(hasPayloadTooLarge(ex)) {
                if(!response.isCommitted())response.sendError(413);
                return;
            }
            if(ex instanceof IOException io)throw io;
            if(ex instanceof ServletException se)throw se;
            if(ex instanceof RuntimeException re)throw re;
            throw new ServletException(ex);
        }
    }

    public static boolean hasPayloadTooLarge(Throwable ex) {
        for(Throwable cur=ex;cur!=null;cur=cur.getCause())
            if(cur instanceof PayloadTooLargeException)return true;
        return false;
    }
}
