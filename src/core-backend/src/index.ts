import express from 'express';
import { fileURLToPath } from 'node:url';
import { createSessionMiddleware, createAuthRouter } from './auth.js';
import { createVSCodeProxy } from './proxy.js';

export const app = express();

const VERSION = '0.1.0';
const startTime = Date.now();

// ---- middleware ----
app.use(express.json());
const sessionMiddleware = createSessionMiddleware();
app.use(sessionMiddleware);

// ---- auth setup ----
// (The Google strategy is registered inside createAuthRouter() below.)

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

// VS Code server proxy — auth-gated reverse proxy for code-server
const vscodeTarget =
    process.env.VSCODE_SERVER_URL || 'http://vscode-server.default.svc.cluster.local:8080';
const vscodeProxy = createVSCodeProxy(vscodeTarget);
app.use('/coder', vscodeProxy.middleware);
app.use('/coder/*', vscodeProxy.middleware);

// ---- start ----

// Only start listening when run directly (not imported by tests)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const port = parseInt(process.env.PORT || '3000', 10);
    const server = app.listen(port, () => {
        console.log(`Sora Core Backend v${VERSION} listening on port ${port}`);
    });
    vscodeProxy.attachUpgradeHandler(server, sessionMiddleware);
}