import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import "@testing-library/jest-dom/vitest";

import Dashboards from "./Dashboards";

// ── Mock fetch ───────────────────────────────────────────────────────────

const mockFetch = vi.fn();
globalThis.fetch = mockFetch as typeof globalThis.fetch;

function jsonResponse(body: unknown): Response {
    return { ok: true, json: async () => body } as Response;
}

function errorResponse(status: number, statusText: string): Response {
    return {
        ok: false,
        status,
        statusText,
        json: async () => ({ error: statusText }),
    } as Response;
}

// ── Test data ────────────────────────────────────────────────────────────

const publishedDashboards = [
    {
        id: "d1",
        name: "Sales Overview",
        description: "Key sales metrics across all regions",
        lastUpdated: "2025-01-15T10:00:00Z",
        status: "published",
        allowedGroupIds: ["g1", "g2"],
    },
    {
        id: "d2",
        name: "Customer Analytics",
        description: "Customer acquisition and retention trends",
        lastUpdated: "2025-01-14T08:30:00Z",
        status: "published",
        allowedGroupIds: ["g1"],
    },
] as const;

const draftDashboard = {
    id: "d3",
    name: "New Product Launch (Draft)",
    description: "Upcoming product metrics — under review",
    lastUpdated: "2025-01-16T12:00:00Z",
    status: "draft",
    allowedGroupIds: ["g1", "g2"],
} as const;

function makeDataEngineerFetch() {
    return async (url: string) => {
        if (url === "/api/dashboards") {
            // Data Engineer sees published + draft
            return jsonResponse({
                dashboards: [...publishedDashboards, draftDashboard],
            });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
}

function makeAnalystFetch() {
    return async (url: string) => {
        if (url === "/api/dashboards") {
            // Analyst only sees published
            return jsonResponse({ dashboards: publishedDashboards });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
}

function makeEmptyDashboardsFetch() {
    return async (url: string) => {
        if (url === "/api/dashboards") {
            return jsonResponse({ dashboards: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
}

function makeErrorFetch() {
    return async (url: string) => {
        if (url === "/api/dashboards") {
            return errorResponse(500, "Internal Server Error");
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
}

// ── Test helper ──────────────────────────────────────────────────────────

function renderDashboards() {
    return render(
        <MemoryRouter initialEntries={["/bi"]}>
            <Routes>
                <Route path="/bi" element={<Dashboards />} />
            </Routes>
        </MemoryRouter>,
    );
}

// ── Setup / teardown ─────────────────────────────────────────────────────

beforeEach(() => {
    mockFetch.mockReset();
});

afterEach(() => {
    vi.clearAllMocks();
});

// ── Tests ────────────────────────────────────────────────────────────────

describe("Dashboards — rendering", () => {
    it("renders the page heading", async () => {
        mockFetch.mockImplementation(makeAnalystFetch());
        renderDashboards();

        await waitFor(() => {
            expect(screen.getByText("BI Dashboards")).toBeInTheDocument();
        });
    });

    it("renders published dashboards for an Analyst", async () => {
        mockFetch.mockImplementation(makeAnalystFetch());
        renderDashboards();

        await waitFor(() => {
            expect(screen.getByText("Sales Overview")).toBeInTheDocument();
            expect(
                screen.getByText("Customer Analytics"),
            ).toBeInTheDocument();
        });
    });

    it("renders dashboard descriptions", async () => {
        mockFetch.mockImplementation(makeAnalystFetch());
        renderDashboards();

        await waitFor(() => {
            expect(
                screen.getByText("Key sales metrics across all regions"),
            ).toBeInTheDocument();
            expect(
                screen.getByText(
                    "Customer acquisition and retention trends",
                ),
            ).toBeInTheDocument();
        });
    });

    it("shows draft dashboards for Data Engineer", async () => {
        mockFetch.mockImplementation(makeDataEngineerFetch());
        renderDashboards();

        await waitFor(() => {
            expect(
                screen.getByText("Sales Overview"),
            ).toBeInTheDocument();
            expect(
                screen.getByText("New Product Launch (Draft)"),
            ).toBeInTheDocument();
        });
    });

    it("does NOT show draft dashboards for Analyst", async () => {
        mockFetch.mockImplementation(makeAnalystFetch());
        renderDashboards();

        await waitFor(() => {
            expect(
                screen.getByText("Sales Overview"),
            ).toBeInTheDocument();
        });

        expect(
            screen.queryByText("New Product Launch (Draft)"),
        ).not.toBeInTheDocument();
    });

    it("renders status badges for published dashboards", async () => {
        mockFetch.mockImplementation(makeAnalystFetch());
        renderDashboards();

        await waitFor(() => {
            const badges = screen.getAllByText("published");
            expect(badges.length).toBeGreaterThanOrEqual(2);
        });
    });

    it("renders status badge for draft dashboard", async () => {
        mockFetch.mockImplementation(makeDataEngineerFetch());
        renderDashboards();

        await waitFor(() => {
            expect(screen.getByText("draft")).toBeInTheDocument();
        });
    });

    it("renders last updated timestamps", async () => {
        mockFetch.mockImplementation(makeAnalystFetch());
        renderDashboards();

        await waitFor(() => {
            // The formatted date should appear
            expect(screen.getByText(/2025-01-15/)).toBeInTheDocument();
            expect(screen.getByText(/2025-01-14/)).toBeInTheDocument();
        });
    });
});

describe("Dashboards — states", () => {
    it("shows loading state initially", async () => {
        // Never resolve
        mockFetch.mockImplementation(
            () => new Promise<Response>(() => {}),
        );
        renderDashboards();

        expect(screen.getByText("Loading dashboards…")).toBeInTheDocument();
    });

    it("shows empty state when no dashboards exist", async () => {
        mockFetch.mockImplementation(makeEmptyDashboardsFetch());
        renderDashboards();

        await waitFor(() => {
            expect(
                screen.getByText("No dashboards available."),
            ).toBeInTheDocument();
        });
    });

    it("shows error state when API fails", async () => {
        mockFetch.mockImplementation(makeErrorFetch());
        renderDashboards();

        await waitFor(() => {
            expect(
                screen.getByText(/Failed to load dashboards/),
            ).toBeInTheDocument();
        });
    });

    it("shows retry button on error", async () => {
        mockFetch.mockImplementation(makeErrorFetch());
        renderDashboards();

        await waitFor(() => {
            expect(
                screen.getByRole("button", { name: "Retry" }),
            ).toBeInTheDocument();
        });
    });
});
