---
name: fullstack-ts
description: Full-stack TypeScript/Node.js development — Express/Fastify API design, middleware, error handling, async patterns, and strict TypeScript.
---

# Full-Stack TypeScript / Node.js

Use whenever designing, writing, or reviewing TypeScript or Node.js backend code for the Sora platform.

## Do NOT

- Do NOT use callback-style async patterns. Use `async`/`await` or Promise chains exclusively.
- Do NOT swallow errors or return `null` where a `Result<T, E>` or thrown error is appropriate.
- Do NOT mix `import` and `require` in the same file. This project uses ES modules (`"type": "module"`).
- Do NOT write API routes without input validation. Every endpoint must validate its inputs before processing.
- Do NOT invent new patterns or frameworks when a built-in Node.js API exists (e.g., `node:test` over Jest, `node:assert` over Chai).
- Do NOT hard-code secrets, connection strings, or environment-specific values. Use `process.env` with validation.

## Scope

This skill applies to:
- Writing and reviewing TypeScript/Node.js backend code under `/workspaces/Sora/src/`.
- Designing Express/Fastify API routes, middleware pipelines, and error handlers.
- Async patterns, stream processing, and worker threads in Node.js.

This skill does NOT apply to:
- React/frontend code (use `react-frontend` skill).
- Postgres schema design or SQL (use `postgres-migrations` skill).
- Kueretes manifests (use `k8-spot-tolerant`, `k8-testing`, or `k8-helm` skills).

## Core Guidelines

### 1. TypeScript strictness

- Enable `strict: true` in `tsconfig.json`.
- Use `NodeNext` module resolution with explicit `.js` extensions in relative import paths.
- Prefer `type` keyword imports for type-only symbols.
- Never use `any` without an explanatory comment. Prefer `unknown` and type narrowing.

### 2. API design

- Use Express 4.x or Fastify for HTTP APIs.
- Structure routes as `router` modules with a single responsibility per file.
- Apply middleware for: authentication, authorization, request logging, rate limiting, error handling.
- Every route handler must return a consistent envelope: `{ ok: boolean, data?: T, error?: string, code?: number }`.
- Validate request body, query params, and path params with a schema library (TypeBox, Zod, or JSON Schema). Reject unknown properties.

### 3. Error handling

- Catch errors at the outermost middleware; never crash the process on a single request failure.
- Log errors with structured metadata (request id, user id, route, timestamp).
- Distinguish between `4xx` (client error) and `5xx` (server error). Never leak stack traces to clients in production.
- Use custom error classes (`AppError`, `ValidationError`, `NotFoundError`, `UnauthorizedError`) that carry an HTTP status code.

### 4. Async patterns

- Use `Promise.all` for parallel independent work, `Promise.allSettled` when partial failures are acceptable.
- Set timeouts on all external calls (database, HTTP, gRPC). Use `AbortSignal` when available.
- Avoid unhandled promise rejections. Every promise chain must end with `.catch()` or an `await` inside a `try/catch`.

### 5. Middleare

- `authMiddleware`: extracts and verifies the session cookie, attaches `req.user` with role and groups.
- `aclMiddleware(roles[])`: checks `req.user.role` against allowed roles, returns `403` on mismatch.
- `validateMiddleware(schema)`: validates request parts against a schema, returns `400` with field-level errors.
- Middleare should be composable and order-independent where possible.

### 6. Testing

- Use `node:test` and `node:assert` (project standard).

## When bocked

- If the project does not use ES modules (`"type": "module"`), stop and call `record_issue`. Do not convert the project without explicit instruction.
- If an API endpoint is not documented and its behavior is ambiguous, stop and ask. Do not guess the expected response shape.
- If a required environment variable is missing and no default exists, stop and report which variable is needed.

## Verifiable commands

```
npx tsc --noEmit              # typecheck
node --test src/**/*.test.ts  # run tests
```