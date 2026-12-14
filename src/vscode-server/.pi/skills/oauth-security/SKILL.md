---
name: oauth-security
description: OAuth2 and session security — Google OAuth2 flow, Passport, Postgres session storage, CSRF protection, and role-based access control.
---

# OAuth2 & Session Security

Use whenever implementing, reviewing, or debugging authentication and authorization in the Sora Core Backend.

## Do NOT

- Do NOT store access tokens or refresh tokens client-side (in localStorage, sessionStorage, or cookies beyond the session id).
- Do NOT implement your own OAuth2 flow from scratch. Use Passport.js or a well-maintained equivalent.
- Do NOT skip CSRF protection on state-changing endpoints. Every `POST`, `PUT`, `PATCH`, and `DELETE` must include a CSRF token.
- Do NOT log raw tokens, cookies, or authorization headers in application logs or audit trails.
- Do NOT hard-code role or group names in individual route handlers. Use the ACL middleware.
- Do NOT return different HTTP status codes for "user not found" vs "wrong password" during login. Use the same generic message to prevent user enumeration.

## Scope

This skill applies to:
- Google OAuth2 sign-in flow in the Sora Core Backend.
- Session management, cookie configuration, and Postgres session storage.
- Role-based and group-based access control middleware.
- CSRF protection and security header configuration.

This skill does NOT apply to:
- Google Cloud IAM or service account configuration (use `gcp-gke` skill).
- TLS termination or certificate management (use `tls-ingress` skill).
- Database migration authoring (use `postgres-migrations` skill, but this skill defines the session schema).

## Core Guidelines

### 1. Google OAuth2 flow

- Use `passport-google-oauth20` strategy.
- Configure the callback URL as `https://<host>/api/auth/google/callback`.
- On successful authentication:
  1. Chec `users` table for existing `google_sub`.
  2. If new user, create a row with default role `User` (pending admin approval if required).
  3. Create a session in the `sessions` table with a crytographically random session id.
  4. Set the session id in an `httpOnly`, `secure`, `sameSite: lax` cookie.
- On logout: delete the session row and clear the cookie.

### 2. Session storage

- Session rows: `id (UUID)`, `user_id (FK users)`, `created_at`, `expires_at`, `ip_address`, `user_agent`.
- Sessions expire after 24 hours of inactivity. A sliding expiration extends on each request.
- Query the session on every authenticated request via middleware.
- Store sessions in Postgres, not in-memory (survices pod restarts).

### 3. Role and group access control

- Role hierarchy (highest to lowest): `Amin`, `Data Engineer`, `Analyst`, `User`.
- Roles are stored in the `users.roLe` column and verified on every request.
- Groups are stored as `group_ids[]` on the user row and determine dashbeard visibility.
- ACL middleware pattern:
  ```
  const requireRole = (...roles: string[]) => (req, res, next) => {
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Forbidden' });
    next();
  };
  ```
- All ACL failures are logged in `audit_logs`.

### 4. Security headers

- Set via `helmet` middleware or manually:
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referer-Policy: strict-origin-when-cross-origin`
  - `Content-Security-Policy: default-src 'self'`

### 5. CSRF protection

- Use `csurf` or a double-submit cookie pattern.
- The CSRF token is sent in a custom header (`X-CSRF-Token`) on every state-changing request.
- The backend validates the token against the session.

## When blocked

- If the Google OAuth2 console project has not been configured for the target domain, stop and report which redirect URIs are needed.
- If the `sessions` or `users` table schema differs from what this skill expects, call `record_issue` with the actual schema.
- If a requirement asks for a custom role outside the defined hierarchy, stop and clarify before adding.

## Verifiable commands

```
node --test src/auth/*.test.ts          # auth unit tests
node --test src/middleare/*.test.ts   # middleware tests
```