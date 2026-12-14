import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";

import App from "./App";
import Layout from "./components/Layout";
import { AuthProvider, useAuth } from "./context/AuthContext";

// Tiny consumer component that exposes user.groups for testing
function GroupsConsumer() {
    const { user, loading } = useAuth();
    if (loading) return <div>Loading...</div>;
    if (!user) return <div>No user</div>;
    return <div>groups:{user.groups.length}</div>;
}

// Mock fetch globally so AuthProvider can call /api/auth/session.
const mockFetch = vi.fn();
globalThis.fetch = mockFetch as typeof globalThis.fetch;

function mockSession(user: object | null) {
    mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ user }),
    } as Response);
}

function renderLayout() {
    return render(
        <MemoryRouter>
            <AuthProvider>
                <Layout />
            </AuthProvider>
        </MemoryRouter>,
    );
}

function renderApp() {
    return render(<App />);
}

beforeEach(() => {
    mockFetch.mockReset();
});

afterEach(() => {
    vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Layout component tests (the behaviour lives here; App is a thin router).
// ---------------------------------------------------------------------------

describe("Layout", () => {
    it("renders the header with the Sora branding", () => {
        mockSession(null);
        renderLayout();
        expect(screen.getByText("Sora")).toBeInTheDocument();
    });

    it("shows a 'Sign in with Google' link when the user is unauthenticated", async () => {
        mockSession(null);
        renderLayout();

        await waitFor(() => {
            expect(
                screen.getByText("Sign in with Google"),
            ).toBeInTheDocument();
        });
    });

    it("shows a loading indicator while the session is being fetched", () => {
        // Don't resolve the promise so loading stays true.
        mockFetch.mockImplementationOnce(
            () =>
                new Promise(() => {
                    /* never resolves */
                }),
        );
        renderLayout();
        expect(screen.getByText("Loading…")).toBeInTheDocument();
    });

    it("exposes user.groups as an array from the session response", async () => {
        mockSession({
            id: "1",
            email: "alice@bank.lt",
            name: "Alice Bank",
            avatarUrl: null,
            role: "Admin",
            groups: ["engineering", "platform"],
        });

        // Render a tiny consumer that reads useAuth directly.
        const { container } = render(
            <MemoryRouter>
                <AuthProvider>
                    <GroupsConsumer />
                </AuthProvider>
            </MemoryRouter>,
        );

        await waitFor(() => {
            expect(container.textContent).toContain("groups:2");
        });
    });

    it("shows all five nav tabs when the user is authenticated", async () => {
        mockSession({
            id: "1",
            email: "alice@bank.lt",
            name: "Alice Bank",
            avatarUrl: null,
            role: "Admin",
            groups: [],
        });
        renderLayout();

        await waitFor(() => {
            expect(screen.getByText("Home")).toBeInTheDocument();
            expect(screen.getByText("Admin")).toBeInTheDocument();
            expect(screen.getByText("Data")).toBeInTheDocument();
            expect(screen.getByText("Reports")).toBeInTheDocument();
            expect(screen.getByText("BI")).toBeInTheDocument();
        });
    });

    it("shows the user avatar initials when authenticated", async () => {
        mockSession({
            id: "2",
            email: "bob@bank.lt",
            name: "Bob Builder",
            avatarUrl: null,
            role: "Data Engineer",
            groups: [],
        });
        renderLayout();

        await waitFor(() => {
            expect(screen.getByText("BB")).toBeInTheDocument();
        });
    });

    it("hides the sign-in link when the user is authenticated", async () => {
        mockSession({
            id: "3",
            email: "carol@bank.lt",
            name: "Carol",
            avatarUrl: null,
            role: "Analyst",
            groups: [],
        });
        renderLayout();

        await waitFor(() => {
            expect(
                screen.queryByText("Sign in with Google"),
            ).not.toBeInTheDocument();
        });
    });
});

// ---------------------------------------------------------------------------
// App smoke tests
// ---------------------------------------------------------------------------

describe("App", () => {
    it("renders without crashing", () => {
        mockSession(null);
        renderApp();
        expect(screen.getByText("Sora")).toBeInTheDocument();
    });

    it("redirects unauthenticated users away from the /admin route", async () => {
        mockSession(null);
        window.history.pushState({}, "", "/admin");
        renderApp();

        await waitFor(() => {
            expect(
                screen.getByText("403 — Forbidden"),
            ).toBeInTheDocument();
            expect(
                screen.getByText(
                    "You do not have permission to view this page.",
                ),
            ).toBeInTheDocument();
        });
    });
});
