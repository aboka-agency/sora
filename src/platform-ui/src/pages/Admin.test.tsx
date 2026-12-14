import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import "@testing-library/jest-dom/vitest";

import Admin from "./Admin";
import Forbidden from "./Forbidden";
import RequireRole from "../components/RequireRole";
import { AuthProvider } from "../context/AuthContext";

// ── Mock fetch ───────────────────────────────────────────────────────────

const mockFetch = vi.fn();
globalThis.fetch = mockFetch as typeof globalThis.fetch;

type AdminUser = {
    id: string;
    email: string;
    name: string;
    role: string;
};

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

function jsonResponse(body: unknown): Response {
    return { ok: true, json: async () => body } as Response;
}

function makeAdminFetchImpl(): FetchImpl {
    return async (url: string, init?: RequestInit) => {
        // Echo back any PUT body as its own response.
        if (init?.method === "PUT") {
            return jsonResponse(JSON.parse(init.body as string));
        }

        switch (url) {
            case "/api/auth/session":
                return jsonResponse({
                    user: {
                        id: "1",
                        email: "admin@bank.lt",
                        name: "Admin User",
                        avatarUrl: null,
                        role: "Admin",
                    },
                });
            case "/api/admin/settings":
                return jsonResponse({
                    settings: [
                        { key: "platform_name", value: "Sora" },
                        { key: "max_users", value: "10" },
                    ],
                });
            case "/api/admin/access":
                return jsonResponse({
                    users: [
                        {
                            id: "u1",
                            email: "alice@bank.lt",
                            name: "Alice",
                            role: "Admin",
                        },
                        {
                            id: "u2",
                            email: "bob@bank.lt",
                            name: "Bob",
                            role: "Analyst",
                        },
                    ],
                });
            case "/api/admin/connections":
                return jsonResponse({
                    connections: {
                        bigquery: {
                            projectId: "my-project",
                            dataset: "sora_dw",
                        },
                        github: {
                            repoUrl: "https://github.com/example/repo",
                            branch: "main",
                        },
                        openrouter: { apiKey: "sk-or-123" },
                        litellm: { endpoint: "http://litellm:4000" },
                        slack: { webhookUrl: "https://hooks.slack.com/xxx" },
                    },
                });
            default:
                throw new Error(`Unexpected fetch: ${url}`);
        }
    };
}

function makeNonAdminFetchImpl(): FetchImpl {
    return async (url: string) => {
        if (url === "/api/auth/session") {
            return jsonResponse({
                user: {
                    id: "2",
                    email: "analyst@bank.lt",
                    name: "Bob Analyst",
                    avatarUrl: null,
                    role: "Analyst",
                },
            });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
}

// ── Test helper ──────────────────────────────────────────────────────────

function renderAdminPage() {
    return render(
        <MemoryRouter initialEntries={["/admin"]}>
            <AuthProvider>
                <Routes>
                    <Route
                        path="/admin"
                        element={
                            <RequireRole roles={["Admin"]}>
                                <Admin />
                            </RequireRole>
                        }
                    />
                    <Route path="/forbidden" element={<Forbidden />} />
                </Routes>
            </AuthProvider>
        </MemoryRouter>,
    );
}

beforeEach(() => {
    mockFetch.mockReset();
});

afterEach(() => {
    vi.clearAllMocks();
});

// ── Tests ────────────────────────────────────────────────────────────────

describe("RequireRole", () => {
    it("redirects a non-Admin user to /forbidden", async () => {
        mockFetch.mockImplementation(makeNonAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("403 — Forbidden")).toBeInTheDocument();
        });
    });

    it("renders children for an Admin user", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Admin")).toBeInTheDocument();
        });
    });
});

describe("Admin page — tabs", () => {
    it("renders three tabs: Settings, Access, Connections", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(
                screen.getByRole("tab", { name: "Settings" }),
            ).toBeInTheDocument();
            expect(
                screen.getByRole("tab", { name: "Access" }),
            ).toBeInTheDocument();
            expect(
                screen.getByRole("tab", { name: "Connections" }),
            ).toBeInTheDocument();
        });
    });

    it("shows the Settings tab content by default", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Platform Settings")).toBeInTheDocument();
        });
    });

    it("switches to Access tab when clicked", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(
                screen.getByRole("tab", { name: "Access" }),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole("tab", { name: "Access" }));

        await waitFor(() => {
            expect(screen.getByText("User Access")).toBeInTheDocument();
        });
    });

    it("switches to Connections tab when clicked", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(
                screen.getByRole("tab", { name: "Connections" }),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole("tab", { name: "Connections" }));

        await waitFor(() => {
            expect(
                screen.getByRole("heading", { name: "Connections" }),
            ).toBeInTheDocument();
        });
    });
});

describe("Admin page — read-only / edit toggle", () => {
    it("shows Edit button and hides Save/Cancel in read-only mode", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        // Save and Cancel should NOT be visible in read-only mode
        expect(screen.queryByText("Save")).not.toBeInTheDocument();
        expect(screen.queryByText("Cancel")).not.toBeInTheDocument();
    });

    it("reveals form fields when Edit is clicked", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Edit"));

        // After clicking Edit, input fields should appear
        await waitFor(() => {
            const inputs = screen.getAllByRole("textbox");
            expect(inputs.length).toBeGreaterThan(0);
        });

        // Save and Cancel should be visible
        expect(screen.getByText("Save")).toBeInTheDocument();
        expect(screen.getByText("Cancel")).toBeInTheDocument();

        // Edit should be gone
        expect(screen.queryByText("Edit")).not.toBeInTheDocument();
    });

    it("sends a PUT request when Save is clicked", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Edit"));

        await waitFor(() => {
            expect(screen.getByText("Save")).toBeInTheDocument();
        });

        // Modify a value
        const valueInput = screen.getByLabelText("Value 1");
        fireEvent.change(valueInput, {
            target: { value: "Sora v2" },
        });

        // Click Save
        fireEvent.click(screen.getByText("Save"));

        // Verify PUT was called
        await waitFor(() => {
            const putCalls = mockFetch.mock.calls.filter(
                (call: unknown[]) =>
                    (call[1] as RequestInit | undefined)?.method === "PUT",
            );
            expect(putCalls.length).toBe(1);

            // The body should contain the modified value
            const body = JSON.parse(
                (putCalls[0][1] as RequestInit).body as string,
            );
            const platformName = body.settings.find(
                (s: { key: string }) => s.key === "platform_name",
            );
            expect(platformName.value).toBe("Sora v2");
        });
    });

    it("reverts changes when Cancel is clicked", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Edit"));

        await waitFor(() => {
            expect(screen.getByText("Save")).toBeInTheDocument();
        });

        // Modify a value
        const valueInput = screen.getByLabelText("Value 1");
        fireEvent.change(valueInput, {
            target: { value: "should be reverted" },
        });

        // Click Cancel
        fireEvent.click(screen.getByText("Cancel"));

        // Should be back in read-only mode
        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        // No PUT should have been made
        const putCalls = mockFetch.mock.calls.filter(
            (call: unknown[]) =>
                (call[1] as RequestInit | undefined)?.method === "PUT",
        );
        expect(putCalls.length).toBe(0);
    });
});

describe("Admin page — Access tab", () => {
    it("shows user roles in read-only mode", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole("tab", { name: "Access" }));

        await waitFor(() => {
            expect(screen.getByText("alice@bank.lt")).toBeInTheDocument();
            expect(screen.getByText("bob@bank.lt")).toBeInTheDocument();
        });

        // Roles shown as text; Alice is Admin, no dropdowns yet
        const roleCells = screen.getAllByText("Admin");
        expect(roleCells.length).toBeGreaterThanOrEqual(1);
    });

    it("shows role dropdowns in edit mode", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole("tab", { name: "Access" }));

        await waitFor(() => {
            expect(screen.getByText("User Access")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Edit"));

        await waitFor(() => {
            const comboboxes = screen.getAllByRole("combobox");
            expect(comboboxes.length).toBe(2); // two users
        });
    });

    it("sends PUT with updated role on save", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole("tab", { name: "Access" }));
        await waitFor(() => {
            expect(screen.getByText("User Access")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Edit"));

        await waitFor(() => {
            expect(screen.getByText("Save")).toBeInTheDocument();
        });

        // Change Bob from Analyst to Data Engineer
        const bobSelect = screen.getByLabelText("Role for bob@bank.lt");
        fireEvent.change(bobSelect, {
            target: { value: "Data Engineer" },
        });

        fireEvent.click(screen.getByText("Save"));

        await waitFor(() => {
            const putCalls = mockFetch.mock.calls.filter(
                (call: unknown[]) =>
                    (call[1] as RequestInit | undefined)?.method === "PUT",
            );
            expect(putCalls.length).toBe(1);

            const body = JSON.parse(
                (putCalls[0][1] as RequestInit).body as string,
            );
            const bob = body.users.find(
                (u: AdminUser) => u.email === "bob@bank.lt",
            );
            expect(bob.role).toBe("Data Engineer");
        });
    });
});

describe("Admin page — Connections tab", () => {
    it("shows connection configs in read-only mode with masked secrets", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole("tab", { name: "Connections" }));

        await waitFor(() => {
            expect(screen.getByText("BigQuery")).toBeInTheDocument();
            const maskedEls = screen.getAllByText("••••••••");
            expect(maskedEls.length).toBeGreaterThanOrEqual(2); // apiKey + webhookUrl
        });
    });

    it("shows input fields in edit mode", async () => {
        mockFetch.mockImplementation(makeAdminFetchImpl());
        renderAdminPage();

        await waitFor(() => {
            expect(screen.getByText("Edit")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole("tab", { name: "Connections" }));
        await waitFor(() => {
            expect(
                screen.getByRole("heading", { name: "Connections" }),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Edit"));

        await waitFor(() => {
            const projectInput = screen.getByLabelText("BigQuery projectId");
            expect(projectInput).toBeInTheDocument();
            expect(projectInput).toHaveValue("my-project");
        });
    });
});