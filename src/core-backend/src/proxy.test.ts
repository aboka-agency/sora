import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { Server } from 'node:http';
import express from 'express';
import passport from 'passport';
import {
    createSessionMiddleware,
    createAuthRouter,
    registerGoogleStrategy,
    verifyCallback,
    userStore,
} from './auth.js';
import { createVSCodeProxy } from './proxy.js';

// ---- Mock Google Strategy ----

class MockGoogleStrategy extends passport.Strategy {
    private _profile: passport.Profile;

    constructor(profile: passport.Profile) {
        super();
        this.name = 'google';
        this._profile = profile;
    }

    authenticate(_req: express.Request, _options: unknown): void {
        verifyCallback(
            'mock-access-token',
            'mock-refresh-token',
            { ...this._profile },
            (err, user) => {
                if (err) return this.error(err);
                if (!user) return this.error(new Error('verifyCallback returned false'));
                this.success(user);
            },
        );
    }
}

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

const APP_PORT = 3299;
const UPSTREAM_PORT = 3298;

let app: express.Express;
let appServer: Server;
let upstreamServer: Server;
let upstreamRequests: Array<{ url: string | undefined; headers: http.IncomingHttpHeaders }>;
let upstreamUpgraded: boolean;
let baseUrl: string;
let upstreamUrl: string;

function sessionCookie(res: Response): string {
    const cookies = res.headers.getSetCookie?.() ?? [];
    for (const c of cookies) {
        if (c.startsWith('connect.sid=')) {
            return c.split(';')[0];
        }
    }
    return '';
}

async function getSessionCookie(): Promise<string> {
    const profile = makeProfile('vscode-sub-1', 'vscode-user@example.com', 'VSCode User');
    registerGoogleStrategy(new MockGoogleStrategy(profile));

    const res = await fetch(`${baseUrl}/api/auth/google/callback`, {
        redirect: 'manual',
    });
    assert.strictEqual(res.status, 302, 'mock callback should redirect');
    const cookie = sessionCookie(res);
    assert.ok(cookie, 'session cookie should be set');
    return cookie;
}

before(() => {
    // Mock upstream server (simulates code-server)
    upstreamRequests = [];
    upstreamUpgraded = false;
    upstreamServer = http.createServer((req, res) => {
        upstreamRequests.push({ url: req.url, headers: req.headers });
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('upstream');
    });
    upstreamServer.on('upgrade', (req, socket) => {
        upstreamUpgraded = true;
        upstreamRequests.push({ url: req.url, headers: req.headers });
        socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
                'Upgrade: websocket\r\n' +
                'Connection: Upgrade\r\n' +
                '\r\n',
        );
        socket.destroy();
    });
    upstreamServer.listen(UPSTREAM_PORT);
    upstreamUrl = `http://localhost:${UPSTREAM_PORT}`;

    // App server with auth-gated VS Code proxy
    app = express();
    const sessionMiddleware = createSessionMiddleware();
    app.use(sessionMiddleware);
    app.use(createAuthRouter());

    const vscodeProxy = createVSCodeProxy(upstreamUrl);
    app.use('/coder', vscodeProxy.middleware);
    app.use('/coder/*', vscodeProxy.middleware);

    appServer = app.listen(APP_PORT);
    vscodeProxy.attachUpgradeHandler(appServer, sessionMiddleware);
    baseUrl = `http://localhost:${APP_PORT}`;
});

after(() => {
    appServer.close();
    upstreamServer.close();
});

beforeEach(() => {
    userStore.clear();
    upstreamRequests = [];
    upstreamUpgraded = false;
});

// ---- tests ----

describe('VS Code proxy', () => {
    describe('unauthenticated GET /coder/', () => {
        it('returns 401 with ok: false and Unauthorized error', async () => {
            const res = await fetch(`${baseUrl}/coder/`);
            assert.strictEqual(res.status, 401);
            const body = (await res.json()) as { ok: boolean; error: string };
            assert.strictEqual(body.ok, false);
            assert.strictEqual(body.error, 'Unauthorized');
            assert.strictEqual(upstreamRequests.length, 0, 'upstream should not be reached');
        });
    });

    describe('authenticated GET /coder/', () => {
        it('proxies to the upstream target with the path rewritten to /', async () => {
            const cookie = await getSessionCookie();

            const res = await fetch(`${baseUrl}/coder/`, {
                headers: { Cookie: cookie },
            });
            assert.strictEqual(res.status, 200);
            const body = await res.text();
            assert.strictEqual(body, 'upstream');

            assert.strictEqual(upstreamRequests.length, 1);
            assert.strictEqual(upstreamRequests[0].url, '/');
        });
    });

    describe('unauthenticated WebSocket upgrade', () => {
        it('rejects the upgrade with 401 and does not reach upstream', async () => {
            const result = await new Promise<{ statusCode?: number; error?: Error }>((resolve) => {
                const req = http.request({
                    hostname: 'localhost',
                    port: APP_PORT,
                    path: '/coder/',
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
                        'Sec-WebSocket-Version': '13',
                    },
                    timeout: 2000,
                });

                req.on('upgrade', (response, socket) => {
                    socket.destroy();
                    resolve({ statusCode: response.statusCode });
                });
                req.on('response', (response) => {
                    resolve({ statusCode: response.statusCode });
                });
                req.on('error', (err) => {
                    resolve({ error: err });
                });
                req.end();
            });

            assert.strictEqual(upstreamUpgraded, false, 'upstream should not receive upgrade');
            assert.notStrictEqual(result.statusCode, 101, 'should not switch protocols');
            assert.strictEqual(result.statusCode ?? 401, 401);
        });
    });

    describe('authenticated WebSocket upgrade', () => {
        it('forwards the upgrade to the upstream target', async () => {
            const cookie = await getSessionCookie();

            const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
                const req = http.request({
                    hostname: 'localhost',
                    port: APP_PORT,
                    path: '/coder/',
                    headers: {
                        Upgrade: 'websocket',
                        Connection: 'Upgrade',
                        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
                        'Sec-WebSocket-Version': '13',
                        Cookie: cookie,
                    },
                    timeout: 2000,
                });

                req.on('upgrade', (response, socket) => {
                    socket.destroy();
                    resolve(response);
                });
                req.on('response', (response) => {
                    reject(new Error(`Expected 101, got ${response.statusCode}`));
                });
                req.on('error', reject);
                req.end();
            });

            assert.strictEqual(res.statusCode, 101);
            assert.strictEqual(upstreamUpgraded, true);
        });
    });
});
