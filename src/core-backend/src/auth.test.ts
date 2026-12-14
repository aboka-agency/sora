import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import express from "express";
import { createAuthRouter } from "./auth.js";

const MOCK_USER = {
    googleSub: "google-12345",
    email: "ada@example.com",
    name: "Ada Lovelace",
    avatarUrl: "https://lh3.googleusercontent.com/a/photo.jpg",
};

let server: Server;
let app: express.Express;
const PORT = 3098;
const BASE_URL = `http://localhost:${PORT}`;

function url(path: string): string {
    return `${BASE_URL}${path}`;
}

/** Extract a cookie value from a Set-Cookie header string. */
function extractCookie(setCookie: string | null, name: string): string | null {
    if (!setCookie) return null;
    const match = setCookie.match(new RegExp(`^${name}=([^;]+)`));
    return match ? match[1] : null;
}

before(() => {
    // Fresh app and router per test run (state resets on re-import, but
    // for safety we create a new router instance each run via the factory).
    app = express();
    app.use(
        "/api/auth",
        createAuthRouter({ mockUser: MOCK_USER }),
    );
    server = app.listen(PORT);
});

after(() => {
    server.close();
});

describe("GET /api/auth/session — unauthenticated", () => {
    it("returns 401 when no session cookie is present", async () => {
        const res = await fetch(url("/api/auth/session"));
        assert.strictEqual(res.status, 401);
        const body = (await res.json()) as { ok: boolean; error: string };
        assert.strictEqual(body.ok, false);
        assert.strictEqual(body.error, "Unauthorized");
    });
});

describe("Mock Google OAuth2 flow", () => {
    it("callback creates session, sets cookie, and session endpoint returns user", async () => {
        // 1. Call the mock callback directly
        const cbRes = await fetch(
            url("/api/auth/google/callback?mock=1"),
            { redirect: "manual" },
        );
        assert.strictEqual(cbRes.status, 302);
        assert.strictEqual(cbRes.headers.get("location"), "/");

        const setCookie = cbRes.headers.get("set-cookie");
        assert.ok(setCookie, "Set-Cookie header must be present");
        const sessionId = extractCookie(setCookie, "sora_sid");
        assert.ok(sessionId, "sora_sid cookie must be present");

        // 2. Use the cookie to call /api/auth/session
        const sessionRes = await fetch(url("/api/auth/session"), {
            headers: { cookie: `sora_sid=${sessionId}` },
        });
        assert.strictEqual(sessionRes.status, 200);
        const body = (await sessionRes.json()) as {
            ok: boolean;
            user: {
                id: string;
                email: string;
                name: string;
                avatarUrl: string;
                role: string;
                groups: string[];
            };
        };
        assert.strictEqual(body.ok, true);
        assert.strictEqual(body.user.email, MOCK_USER.email);
        assert.strictEqual(body.user.name, MOCK_USER.name);
        assert.strictEqual(body.user.avatarUrl, MOCK_USER.avatarUrl);
        assert.ok(typeof body.user.id === "string", "user.id should be a string");
    });

    it("new user is assigned default role 'User' and empty groups", async () => {
        const cbRes = await fetch(
            url("/api/auth/google/callback?mock=1"),
            { redirect: "manual" },
        );
        const setCookie = cbRes.headers.get("set-cookie");
        const sessionId = extractCookie(setCookie, "sora_sid")!;

        const sessionRes = await fetch(url("/api/auth/session"), {
            headers: { cookie: `sora_sid=${sessionId}` },
        });
        const body = (await sessionRes.json()) as {
            ok: boolean;
            user: { role: string; groups: string[] };
        };
        assert.strictEqual(body.user.role, "User");
        assert.deepStrictEqual(body.user.groups, []);
    });

    it("returning Google user returns existing user, not a duplicate", async () => {
        // First callback creates the user
        const cbRes1 = await fetch(
            url("/api/auth/google/callback?mock=1"),
            { redirect: "manual" },
        );
        const sid1 = extractCookie(cbRes1.headers.get("set-cookie"), "sora_sid")!;

        const res1 = await fetch(url("/api/auth/session"), {
            headers: { cookie: `sora_sid=${sid1}` },
        });
        const body1 = (await res1.json()) as {
            ok: boolean;
            user: { id: string };
        };
        const firstUserId = body1.user.id;

        // Second callback with same mock user
        const cbRes2 = await fetch(
            url("/api/auth/google/callback?mock=1"),
            { redirect: "manual" },
        );
        const sid2 = extractCookie(cbRes2.headers.get("set-cookie"), "sora_sid")!;

        const res2 = await fetch(url("/api/auth/session"), {
            headers: { cookie: `sora_sid=${sid2}` },
        });
        const body2 = (await res2.json()) as {
            ok: boolean;
            user: { id: string; email: string };
        };
        // Same user id, not duplicated
        assert.strictEqual(body2.user.id, firstUserId);
        assert.strictEqual(body2.user.email, MOCK_USER.email);
    });
});

describe("POST /api/auth/logout", () => {
    it("clears the session and subsequent /api/auth/session returns 401", async () => {
        // First, log in
        const cbRes = await fetch(
            url("/api/auth/google/callback?mock=1"),
            { redirect: "manual" },
        );
        const sessionId = extractCookie(
            cbRes.headers.get("set-cookie"),
            "sora_sid",
        )!;

        // Verify logged in
        const preRes = await fetch(url("/api/auth/session"), {
            headers: { cookie: `sora_sid=${sessionId}` },
        });
        assert.strictEqual(preRes.status, 200);

        // Logout
        const logoutRes = await fetch(url("/api/auth/logout"), {
            method: "POST",
            headers: { cookie: `sora_sid=${sessionId}` },
            redirect: "manual",
        });
        assert.strictEqual(logoutRes.status, 200);
        const logoutBody = (await logoutRes.json()) as { ok: boolean };
        assert.strictEqual(logoutBody.ok, true);

        // Cookie should be cleared
        const clearCookie = logoutRes.headers.get("set-cookie");
        assert.ok(
            clearCookie?.includes("sora_sid=;"),
            "logout should clear the session cookie",
        );

        // Session should now be unauthorized
        const postRes = await fetch(url("/api/auth/session"), {
            headers: { cookie: `sora_sid=${sessionId}` },
        });
        assert.strictEqual(postRes.status, 401);
    });
});

describe("GET /api/auth/session — missing session cookie", () => {
    it("returns 401 with no cookie header at all", async () => {
        const res = await fetch(url("/api/auth/session"));
        assert.strictEqual(res.status, 401);
        const body = (await res.json()) as { ok: boolean; error: string };
        assert.strictEqual(body.ok, false);
        assert.strictEqual(body.error, "Unauthorized");
    });

    it("returns 401 with a bogus session cookie", async () => {
        const res = await fetch(url("/api/auth/session"), {
            headers: { cookie: "sora_sid=deadbeef-fake-session" },
        });
        assert.strictEqual(res.status, 401);
    });
});
