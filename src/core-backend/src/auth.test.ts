import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import passport from 'passport';
import express from 'express';
import type { Server } from 'node:http';
import {
    createSessionMiddleware,
    createAuthRouter,
    registerGoogleStrategy,
    verifyCallback,
    userStore,
    type User,
} from './auth.js';

// ---- Mock Google Strategy ----
// Simulates a successful OAuth2 callback from Google without real credentials.

class MockGoogleStrategy extends passport.Strategy {
    private _profile: passport.Profile;

    constructor(profile: passport.Profile) {
        super();
        this.name = 'google';
        this._profile = profile;
    }

    authenticate(_req: express.Request, _options: any): void {
        // Simulate a successful Google profile
        const profile = { ...this._profile };
        // Call the same verify callback used by the real GoogleStrategy
        verifyCallback(
            'mock-access-token',
            'mock-refresh-token',
            profile,
            (err, user) => {
                if (err) return this.error(err);
                if (!user) return this.error(new Error('verifyCallback returned false'));
                this.success(user);
            },
        );
    }
}

// ---- helper ----

function makeProfile(id: string, email: string, name: string): passport.Profile {
    return {
        provider: 'google',
        id,
        displayName: name,
        emails: [{ value: email }],
        photos: [{ value: 'https://example.com/avatar.jpg' }],
    };
}

// ---- test app ----

function createTestApp(): express.Express {
    const app = express();
    app.use(createSessionMiddleware());
    // Create auth router — this init passport serializers but won't register
    // the real GoogleStrategy (no GOOGLE_CLIENT_ID in test env).
    const router = createAuthRouter();
    app.use(router);
    return app;
}

const PORT = 3199;
let app: express.Express;
let server: Server;
let baseUrl: string;

before(() => {
    app = createTestApp();
    server = app.listen(PORT);
    baseUrl = `http://localhost:${PORT}`;
});

after(() => {
    server.close();
});

beforeEach(() => {
    userStore.clear();
    // Re-apply passport serialisers (createAuthRouter already set them once)
});

// ---- helpers ----

function url(path: string): string {
    return `${baseUrl}${path}`;
}

/** Extract the first Set-Cookie value from a Response, or empty string. */
function sessionCookie(res: Response): string {
    const cookies = res.headers.getSetCookie?.() ?? [];
    // Return just the cookie name=value part (before first `;`)
    for (const c of cookies) {
        if (c.startsWith('connect.sid=')) {
            return c.split(';')[0];
        }
    }
    return '';
}

// ---- tests ----

describe('auth', () => {
    // 1. Unauthenticated GET /api/auth/session → 401
    describe('GET /api/auth/session', () => {
        it('returns 401 when not authenticated', async () => {
            const res = await fetch(url('/api/auth/session'));
            assert.strictEqual(res.status, 401);
            const body = await res.json() as { ok: boolean; error: string };
            assert.strictEqual(body.ok, false);
            assert.strictEqual(body.error, 'Unauthorized');
        });
    });

    // 2. Mock Google callback → session cookie set, subsequent session returns user
    describe('Google OAuth2 callback', () => {
        it('sets session cookie and returns user after mock callback', async () => {
            const profile = makeProfile('google-sub-1', 'alice@example.com', 'Alice');
            registerGoogleStrategy(new MockGoogleStrategy(profile));

            // Hit callback URL (simulating Google redirecting back)
            const res = await fetch(url('/api/auth/google/callback'), {
                redirect: 'manual',
            });
            assert.strictEqual(res.status, 302, 'callback should redirect to /');
            assert.strictEqual(
                res.headers.get('location'),
                '/',
                'redirect target should be /',
            );

            const cookie = sessionCookie(res);
            assert.ok(cookie, 'session cookie should be set');

            // Now hit /api/auth/session with the cookie
            const sessionRes = await fetch(url('/api/auth/session'), {
                headers: { Cookie: cookie },
            });
            assert.strictEqual(sessionRes.status, 200);
            const body = await sessionRes.json() as { ok: boolean; user: User };
            assert.strictEqual(body.ok, true);
            assert.strictEqual(body.user.email, 'alice@example.com');
            assert.strictEqual(body.user.name, 'Alice');
            assert.strictEqual(body.user.role, 'User');
            assert.deepStrictEqual(body.user.groups, []);
            assert.ok(body.user.id, 'user id should be set');
            assert.ok(body.user.avatar, 'avatar should be set');
        });
    });

    // 3. POST /api/auth/logout clears session → subsequent /api/auth/session returns 401
    describe('POST /api/auth/logout', () => {
        it('clears session so subsequent request returns 401', async () => {
            const profile = makeProfile('google-sub-2', 'bob@example.com', 'Bob');
            registerGoogleStrategy(new MockGoogleStrategy(profile));

            // Sign in
            const cbRes = await fetch(url('/api/auth/google/callback'), {
                redirect: 'manual',
            });
            const cookie = sessionCookie(cbRes);
            assert.ok(cookie, 'session cookie should be set');

            // Verify signed in
            const beforeLogout = await fetch(url('/api/auth/session'), {
                headers: { Cookie: cookie },
            });
            assert.strictEqual(beforeLogout.status, 200);

            // Log out
            const logoutRes = await fetch(url('/api/auth/logout'), {
                method: 'POST',
                headers: { Cookie: cookie },
            });
            assert.strictEqual(logoutRes.status, 200);
            const logoutBody = await logoutRes.json() as { ok: boolean };
            assert.strictEqual(logoutBody.ok, true);

            // Verify session is gone
            const afterLogout = await fetch(url('/api/auth/session'), {
                headers: { Cookie: cookie },
            });
            assert.strictEqual(afterLogout.status, 401);
        });
    });

    // 4. New Google user → upserted with role User
    describe('new user upsert', () => {
        it('creates a new user with role User on first sign-in', async () => {
            const profile = makeProfile('google-sub-3', 'carol@example.com', 'Carol');
            registerGoogleStrategy(new MockGoogleStrategy(profile));

            // Before sign-in, userStore is empty
            assert.strictEqual(userStore.size, 0);

            // Sign in
            const cbRes = await fetch(url('/api/auth/google/callback'), {
                redirect: 'manual',
            });
            const cookie = sessionCookie(cbRes);
            assert.ok(cookie);

            // Check userStore
            assert.strictEqual(userStore.size, 1);
            const user = userStore.get('google-sub-3');
            assert.ok(user);
            assert.strictEqual(user.role, 'User');
            assert.strictEqual(user.email, 'carol@example.com');
            assert.strictEqual(user.name, 'Carol');
            assert.deepStrictEqual(user.groups, []);
            assert.strictEqual(user.googleSub, 'google-sub-3');

            // Verify the session endpoint returns the new user
            const sessionRes = await fetch(url('/api/auth/session'), {
                headers: { Cookie: cookie },
            });
            assert.strictEqual(sessionRes.status, 200);
            const body = await sessionRes.json() as { ok: boolean; user: User };
            assert.strictEqual(body.ok, true);
            assert.strictEqual(body.user.email, 'carol@example.com');
        });
    });

    // 5. Returning Google user → existing user returned, not duplicated
    describe('returning user', () => {
        it('returns existing user without duplicating on second sign-in', async () => {
            const profile = makeProfile('google-sub-4', 'dan@example.com', 'Dan');
            registerGoogleStrategy(new MockGoogleStrategy(profile));

            // First sign-in
            const res1 = await fetch(url('/api/auth/google/callback'), {
                redirect: 'manual',
            });
            const cookie1 = sessionCookie(res1);
            assert.ok(cookie1);
            assert.strictEqual(userStore.size, 1);
            const user1 = userStore.get('google-sub-4');
            assert.ok(user1);

            // Second sign-in (simulate fresh browser: no cookie)
            const res2 = await fetch(url('/api/auth/google/callback'), {
                redirect: 'manual',
            });
            const cookie2 = sessionCookie(res2);
            assert.ok(cookie2);
            assert.notStrictEqual(cookie2, cookie1, 'new session cookie');

            // Must still have exactly 1 user, not 2
            assert.strictEqual(userStore.size, 1);
            const user2 = userStore.get('google-sub-4');
            assert.ok(user2);
            assert.strictEqual(user2.id, user1.id, 'same user id');
            assert.strictEqual(user2.email, user1.email);
            assert.strictEqual(user2.role, 'User');

            // Second session should also work
            const sessionRes = await fetch(url('/api/auth/session'), {
                headers: { Cookie: cookie2 },
            });
            assert.strictEqual(sessionRes.status, 200);
        });
    });

    // 6. Missing (invalid) session cookie → 401
    describe('invalid session cookie', () => {
        it('returns 401 with a bogus session cookie', async () => {
            const res = await fetch(url('/api/auth/session'), {
                headers: { Cookie: 'connect.sid=s:not-a-real-session-id' },
            });
            assert.strictEqual(res.status, 401);
            const body = await res.json() as { ok: boolean; error: string };
            assert.strictEqual(body.ok, false);
            assert.strictEqual(body.error, 'Unauthorized');
        });
    });
});