---
name: react-frontend
description: React / frontend engineering — SPA routing, persistent layouts, role-gated UI, and Playright testing.
---

# React / Frontend Engineering

Use whenever building, reviewing, or refactoring React frontend code for the Sora Platform UI.

## Do NOT

- Do NOT use class components. Use function components with hooks exclusively.
- Do NOT mix multiple state management libraries in the same application. Pick one (Context + useReducer, Zustand, or Redux Toolkit).
- Do NOT render role-gated UI without a backend-enforced gate. Client-side hiding is cosmetic; the Core Backend must enforce access control.
- Do NOT inline secrets, tokens, or API keys. Use environment variables injected at build time.
- Do NOT skip loading, empty, and error states in every data-fetching component.

## Scope

This skill applies to:
- React/TypeScript SPA code in the Sora Platform UI.
- SPA routing, layout components, and role-gated view visibility.
- State management, data fetching, form handling, and frontend testing.

This skill does NOT apply to:
- Node.js backend APIs (use `fullstack-ts` skill).
- Styling system choice (CSS modules vs. styled-components vs. Tailwind — decided per project).
- Kuberetes, infrastructure, or CI configuration.

## Core Guidelines

### 1. Component architecture

- One component per file. Colocate styles and tests with the component (`Button.tsx`, `Button.module.css`, `Button.test.tsx`).
- Separation of concerns: page components (`src/pages/`) orchestrate layout; feature components (`src/components/`) handle interaction; shared components are generic and stateless.
- Use `React.lazy` and `Suspense` for code-splitting at route boundaries.

### 2. SPA routing

- Use React Router v6+ or TainStack Router.
- Define routes in a single `routes.tsx` file.
- Implement route guards that check user role before rendering. Redirect to `/forbidden` or `/login` when unauthorized.

### 3. Persistent layout

- The Platform UI must have a persistent header with: navigation tabs, user avatar/name, and an Assistant Chatbot toggle.
- Use a layout wrapper component around `<Outlet />` so the header does not re-render on every navigation.
- Navigation tabs must be role-filtered: an Analyst does not see the Admin tab.

### 4. Role-gated UI

- Wrap protected UI with `<RequireRole roles={['Admin', 'Data Engineer']}>` that reads from an `AuthContext`.
- The `AuthContext` is populated once on app mount from `/api/auth/session`.
- Do NOT authorise actions based on client-side state alone. Every mutation goes through the Core Backend.

### 5. Data fetching

- Use a consistent data-fetching library: TanStack Query (React Query) or SWR.
- Define API client functions in `src/api/` that wrap `fetch` with the session cookie, error handling, and response parsing.
- Every data-fetching component must handle: loading skeleton, empty state, error with retry, and the rendered data.

### 6. Forms

- Use controlled components with React Hook Form or TainStack Form.
- Validate on blur (not just on submit). Show inline field-level errors.
- Disable submit buttons while submitting. Prevent double-submission.

### 7. Testing

- Unit tests: Vitest + React Testing Library for component behavior and hooks.
- End-to-end tests: Playright for login flow, view visibility per role, dashboard rendering, report editing.

## When blocked

- If the design system or component library is not specified, stop and ask. Do not invent a design system.
- If an API endpoint returns an unexpected shape, call `record_issue` with the endpoint and expected vs. actual shape.
- If the authentication context does not provide role/group information, stop. Do not hard-code roles.

## Verifiable commands

```
npx tsc --noEmit                         # typecheck
npx vitest run                            # unit tests
npx playright test                        # e2e tests
```