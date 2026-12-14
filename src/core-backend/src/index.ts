import express from 'express';
import { fileURLToPath } from 'node:url';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { createSessionMiddleware, createAuthRouter, registerGoogleStrategy, verifyCallback } from './auth.js';

export const app = express();

const VERSION = '0.1.0';
const startTime = Date.now();

// ---- middleware ----
app.use(express.json());
app.use(createSessionMiddleware());

// ---- auth setup ----

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    const googleStrategy = new GoogleStrategy(
        {
            clientID: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            callbackURL: process.env.GOOGLE_CALLBACK_URL || 'http://localhost:7272/api/auth/google/callback',
        },
        (accessToken, refreshToken, profile, done) => {
            verifyCallback(accessToken, refreshToken, profile, done);
        },
    );
    registerGoogleStrategy(googleStrategy);
}

// ---- routes ----

// Health check — used by Kubernetes liveness/readiness probes and Docker HEALTHCHECK
app.get('/healthz', (_req, res) => {
    res.status(200).json({
        ok: true,
        uptime: Math.floor((Date.now() - startTime) / 1000),
        version: VERSION,
    });
});

// Auth routes — OAuth2 via Passport.js
app.use(createAuthRouter());

// ---- start ----

// Only start listening when run directly (not imported by tests)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const port = parseInt(process.env.PORT || '3000', 10);
    app.listen(port, () => {
        console.log(`Sora Core Backend v${VERSION} listening on port ${port}`);
    });
}