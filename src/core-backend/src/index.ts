import express from "express";
import { fileURLToPath } from "node:url";
import { createAuthRouter } from "./auth.js";

export const app = express();

const startTime = Date.now();

// ---- middleware ----
app.use(express.json());

// ---- routes ----

// GET /healthz — Kubernetes liveness/readiness probe and Docker HEALTHCHECK
app.get("/healthz", (_req, res) => {
    res.status(200).json({
        ok: true,
        uptime: Math.floor((Date.now() - startTime) / 1000),
        version: "0.1.0",
    });
});

// Auth routes — Google OAuth2, sessions, logout
app.use(
    "/api/auth",
    createAuthRouter({
        googleClientId: process.env.GOOGLE_CLIENT_ID,
        googleClientSecret: process.env.GOOGLE_CLIENT_SECRET,
        googleCallbackUrl: process.env.GOOGLE_CALLBACK_URL,
    }),
);

// ---- start ----

// Only start listening when run directly (not imported by tests)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const port = parseInt(process.env.PORT || "3000", 10);
    app.listen(port, () => {
        console.log(`Sora Core Backend listening on port ${port}`);
    });
}
