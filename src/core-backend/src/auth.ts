import { Router } from "express";
import type { Request, Response, NextFunction } from "express";
import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth20";
import crypto from "node:crypto";

// ── Types ──────────────────────────────────────────────

export interface User {
    id: string;
    email: string;
    name: string;
    avatarUrl: string;
    role: string;
    groups: string[];
}

interface SessionEntry {
    userId: string;
    createdAt: number;
}

// Extend Express Request
declare global {
    namespace Express {
        interface Request {
            user?: User;
            sessionId?: string;
        }
    }
}

// ── In-memory stores ──────────────────────────────────

const userStore = new Map<string, User>();           // key: google_sub
const sessionStore = new Map<string, SessionEntry>(); // key: sessionId

const SESSION_COOKIE = "sora_sid";
const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

// ── Cookie helpers ────────────────────────────────────

function parseCookies(header?: string): Record<string, string> {
    const map: Record<string, string> = {};
    if (!header) return map;
    for (const pair of header.split(";")) {
        const idx = pair.indexOf("=");
        if (idx === -1) continue;
        const key = pair.substring(0, idx).trim();
        const val = pair.substring(idx + 1).trim();
        if (key) map[key] = decodeURIComponent(val);
    }
    return map;
}

// ── Core functions (exported for testing) ─────────────

export function findOrCreateUser(profile: {
    googleSub: string;
    email: string;
    name: string;
    avatarUrl: string;
}): User {
    let user = userStore.get(profile.googleSub);
    if (!user) {
        user = {
            id: crypto.randomUUID(),
            email: profile.email,
            name: profile.name,
            avatarUrl: profile.avatarUrl,
            role: "User",
            groups: [],
        };
        userStore.set(profile.googleSub, user);
    }
    return user;
}

export function createSession(userId: string): string {
    const sessionId = crypto.randomUUID();
    sessionStore.set(sessionId, { userId, createdAt: Date.now() });
    return sessionId;
}

export function getSessionUser(sessionId: string): User | null {
    const entry = sessionStore.get(sessionId);
    if (!entry) return null;
    for (const user of userStore.values()) {
        if (user.id === entry.userId) return user;
    }
    return null;
}

export function destroySession(sessionId: string): void {
    sessionStore.delete(sessionId);
}

// ── Session middleware ────────────────────────────────

function sessionMiddleware(): (req: Request, _res: Response, next: NextFunction) => void {
    return (req: Request, _res: Response, next: NextFunction): void => {
        const cookies = parseCookies(req.headers.cookie);
        const sessionId = cookies[SESSION_COOKIE];
        if (sessionId) {
            const user = getSessionUser(sessionId);
            if (user) {
                req.user = user;
                req.sessionId = sessionId;
            }
        }
        next();
    };
}

// ── Router factory ────────────────────────────────────

export interface AuthRouterOptions {
    googleClientId?: string;
    googleClientSecret?: string;
    googleCallbackUrl?: string;
    /** For testing: bypass OAuth and use this mock profile. */
    mockUser?: {
        googleSub: string;
        email: string;
        name: string;
        avatarUrl: string;
    };
}

export function createAuthRouter(options: AuthRouterOptions): Router {
    const router = Router();

    // Session middleware runs first on all auth routes
    router.use(sessionMiddleware());

    const cookieOptions = {
        httpOnly: true,
        secure: false,
        sameSite: "lax" as const,
        maxAge: SESSION_MAX_AGE_MS,
        path: "/",
    };

    if (options.mockUser) {
        // ── Mock OAuth2 flow (for testing) ────────────
        const mock = options.mockUser;

        router.get("/google", (_req, res) => {
            res.redirect("/api/auth/google/callback?mock=1");
        });

        router.get("/google/callback", (req, res) => {
            if (req.query.mock !== "1") {
                return res.redirect("/login?error=auth_failed");
            }
            const user = findOrCreateUser(mock);
            const sessionId = createSession(user.id);
            res.cookie(SESSION_COOKIE, sessionId, cookieOptions);
            res.redirect("/");
        });
    } else if (options.googleClientId && options.googleClientSecret && options.googleCallbackUrl) {
        // ── Real Google OAuth2 flow ───────────────────
        passport.use(
            new GoogleStrategy(
                {
                    clientID: options.googleClientId,
                    clientSecret: options.googleClientSecret,
                    callbackURL: options.googleCallbackUrl,
                },
                (
                    _accessToken: string,
                    _refreshToken: string,
                    profile: {
                        id: string;
                        displayName: string;
                        emails?: Array<{ value: string }>;
                        photos?: Array<{ value: string }>;
                    },
                    done: (err: Error | null, user?: User) => void,
                ) => {
                    try {
                        const user = findOrCreateUser({
                            googleSub: profile.id,
                            email: profile.emails?.[0]?.value ?? "",
                            name: profile.displayName,
                            avatarUrl: profile.photos?.[0]?.value ?? "",
                        });
                        done(null, user);
                    } catch (err) {
                        done(err as Error);
                    }
                },
            ),
        );

        router.get(
            "/google",
            passport.authenticate("google", {
                scope: ["profile", "email"],
            }),
        );

        router.get(
            "/google/callback",
            passport.authenticate("google", {
                failureRedirect: "/login?error=auth_failed",
                session: false,
            }),
            (req, res) => {
                const user = req.user as User;
                const sessionId = createSession(user.id);
                res.cookie(SESSION_COOKIE, sessionId, cookieOptions);
                res.redirect("/");
            },
        );
    }

    // ── Common routes (available regardless of mode) ──

    router.get("/session", (req, res) => {
        if (req.user) {
            res.json({ ok: true, user: req.user });
        } else {
            res.status(401).json({ ok: false, error: "Unauthorized" });
        }
    });

    router.post("/logout", (req, res) => {
        if (req.sessionId) {
            destroySession(req.sessionId);
        }
        res.clearCookie(SESSION_COOKIE, { path: "/" });
        res.json({ ok: true });
    });

    return router;
}
