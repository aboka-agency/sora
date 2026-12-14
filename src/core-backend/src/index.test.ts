import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { app } from "./index.js";

let server: Server;
const PORT = 3099;
const BASE_URL = `http://localhost:${PORT}`;

before(() => {
    server = app.listen(PORT);
});

after(() => {
    server.close();
});

function url(path: string): string {
    return `${BASE_URL}${path}`;
}

describe("GET /healthz", () => {
    it("returns 200 with ok, uptime, and version", async () => {
        const res = await fetch(url("/healthz"));
        assert.strictEqual(res.status, 200);
        assert.ok(
            res.headers.get("content-type")?.includes("application/json"),
        );

        const body = await res.json() as {
            ok: boolean;
            uptime: number;
            version: string;
        };
        assert.strictEqual(body.ok, true);
        assert.ok(typeof body.uptime === "number", "uptime should be a number");
        assert.ok(body.uptime >= 0, "uptime should be non-negative");
        assert.strictEqual(body.version, "0.1.0");
    });
});

describe("GET /api/auth/session", () => {
    it("returns 401 Unauthorized when no session cookie is present", async () => {
        const res = await fetch(url("/api/auth/session"));
        assert.strictEqual(res.status, 401);
        const body = await res.json() as { ok: boolean; error: string };
        assert.strictEqual(body.ok, false);
        assert.strictEqual(body.error, "Unauthorized");
    });
});

describe("GET /api/auth/google", () => {
    it("returns 404 when Google OAuth is not configured (no env credentials)", async () => {
        const res = await fetch(url("/api/auth/google"));
        assert.strictEqual(res.status, 404);
    });
});

describe("GET /api/auth/google/callback", () => {
    it("returns 404 when Google OAuth is not configured (no env credentials)", async () => {
        const res = await fetch(url("/api/auth/google/callback"));
        assert.strictEqual(res.status, 404);
    });
});
