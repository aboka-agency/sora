import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import session from 'express-session';
import crypto from 'node:crypto';
import type { Router, RequestHandler } from 'express';
import { Router as createRouter } from 'express';

// ---- types ----

export interface User {
    id: string;
    email: string;
    name: string;
    avatar: string;
    role: string;
    groups: string[];
    googleSub: string;
}

// ---- session typing ----

declare module 'express-session' {
    interface SessionData {
        returnTo?: string;
    }
}

// ---- in-memory stores ----

export const userStore = new Map<string, User>();  // googleSub → User

/**
 * Accept only safe, same-origin absolute paths as a post-login redirect target.
 * Rejects non-strings, protocol-relative URLs (`//evil.com`), and anything that
 * does not start with `/`, which prevents open-redirect attacks.
 */
export function sanitizeReturnPath(value: unknown): string | undefined {
    if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) {
        return value;
    }
    return undefined;
}

// ---- passport setup ----

function verifyCallback(
    _accessToken: string,
    _refreshToken: string,
    profile: passport.Profile,
    done: (err: Error | null, user?: User | false) => void,
): void {
    const googleSub = profile.id;
    const email = profile.emails?.[0]?.value ?? '';
    const name = profile.displayName || '';
    const avatar = profile.photos?.[0]?.value ?? '';

    // Upsert user
    let user = userStore.get(googleSub);
    if (!user) {
        user = {
            id: crypto.randomUUID(),
            email,
            name,
            avatar,
            role: 'User',
            groups: [],
            googleSub,
        };
        userStore.set(googleSub, user);
    }

    done(null, user);
}

// ---- session middleware ----

export function createSessionMiddleware(): RequestHandler {
    return session({
        secret: process.env.SESSION_SECRET || 'sora-dev-secret-change-me',
        resave: false,
        saveUninitialized: false,
        genid: () => crypto.randomUUID(),
        cookie: {
            httpOnly: true,
            secure: false, // local dev is HTTP
            sameSite: 'lax',
            maxAge: 24 * 60 * 60 * 1000, // 24 hours
            path: '/',
        },
        store: new session.MemoryStore(),
    }) as unknown as RequestHandler;
}

// ---- strategy registration (testable) ----

/**
 * Register a Google strategy. Called automatically for the real strategy
 * when GOOGLE_CLIENT_ID is set, or by tests to inject a mock.
 */
export function registerGoogleStrategy(strategy: passport.Strategy): void {
    passport.use('google', strategy);
}

export function isGoogleConfigured(): boolean {
    return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function registerRealGoogleStrategy(): void {
    // passport-oauth2 throws if clientID is empty, so only register with real
    // credentials. When unconfigured, the /api/auth/google route returns 503.
    if (!isGoogleConfigured()) return;
    registerGoogleStrategy(
        new GoogleStrategy(
            {
                clientID: process.env.GOOGLE_CLIENT_ID!,
                clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
                callbackURL:
                    process.env.GOOGLE_CALLBACK_URL ||
                    'http://localhost:3000/api/auth/google/callback',
            },
            verifyCallback,
        ),
    );
}

export { verifyCallback };

export function createAuthRouter(): Router {
    // Init passport
    passport.serializeUser((user, done) => {
        done(null, (user as User).id);
    });

    passport.deserializeUser((id: string, done) => {
        for (const u of userStore.values()) {
            if (u.id === id) return done(null, u);
        }
        done(null, null);
    });

    registerRealGoogleStrategy();

    const router = createRouter();

    // Middleware: init passport on this router
    router.use(passport.initialize() as RequestHandler);
    router.use(passport.session() as RequestHandler);

    // GET /api/auth/google — start Google OAuth2
    router.get('/api/auth/google', (req, res, next) => {
        if (!isGoogleConfigured()) {
            return res.status(503).json({ ok: false, error: 'Google OAuth is not configured' });
        }
        const returnTo = sanitizeReturnPath(req.query.return);
        if (returnTo) req.session.returnTo = returnTo;
        next();
    }, passport.authenticate('google', {
        scope: ['profile', 'email'],
    }) as RequestHandler);

    // GET /api/auth/google/callback — Google OAuth2 callback
    router.get(
        '/api/auth/google/callback',
        passport.authenticate('google', {
            failureRedirect: '/login?error=auth_failed',
            // Preserve req.session.returnTo (set at /api/auth/google) across the
            // session regeneration that passport performs on login.
            keepSessionInfo: true,
            successReturnToOrRedirect: '/',
        }) as RequestHandler,
    );

    // GET /api/auth/session — return current user
    router.get('/api/auth/session', (req, res) => {
        if (req.isAuthenticated()) {
            const user = req.user as User;
            return res.json({
                ok: true,
                user: {
                    id: user.id,
                    email: user.email,
                    name: user.name,
                    avatar: user.avatar,
                    role: user.role,
                    groups: user.groups,
                },
            });
        }
        res.status(401).json({ ok: false, error: 'Unauthorized' });
    });

    // POST /api/auth/logout — destroy session
    router.post('/api/auth/logout', (req, res, next) => {
        req.logout((err) => {
            if (err) return next(err);
            req.session.destroy((err2) => {
                if (err2) return next(err2);
                res.clearCookie('connect.sid', { path: '/' });
                res.json({ ok: true });
            });
        });
    });

    return router;
}