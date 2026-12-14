import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { app } from './index.js';

let server: ReturnType<typeof app.listen>;
const PORT = 3099;

before(() => {
    server = app.listen(PORT);
});

after(() => {
    server.close();
});

function url(path: string): string {
    return `http://localhost:${PORT}${path}`;
}

describe('GET /healthz', () => {
    it('returns 200 with ok, uptime, and version', async () => {
        const res = await fetch(url('/healthz'));
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.headers.get('content-type')?.includes('application/json'), true);

        const body: { ok: boolean; uptime: number; version: string } = await res.json();
        assert.strictEqual(body.ok, true);
        assert.strictEqual(body.version, '0.1.0');
        assert.ok(typeof body.uptime === 'number', 'uptime should be a number');
        assert.ok(body.uptime >= 0, 'uptime should be non-negative');
    });
});

describe('GET /api/auth/session', () => {
    it('returns 401 when unauthenticated', async () => {
        const res = await fetch(url('/api/auth/session'));
        assert.strictEqual(res.status, 401);
        const body = await res.json() as { ok: boolean; error: string };
        assert.strictEqual(body.ok, false);
        assert.strictEqual(body.error, 'Unauthorized');
    });
});