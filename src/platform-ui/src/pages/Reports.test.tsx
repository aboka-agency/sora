import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import "@testing-library/jest-dom/vitest";

import Reports from "./Reports";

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

const mockReports = [
    {
        id: "r1",
        name: "Quarterly Risk Report",
        description: "Regulatory risk metrics for Q4 2024",
        lastUpdated: "2025-01-10T09:00:00Z",
        datasetQuery: "SELECT * FROM risk.quarterly_metrics",
        fieldControls: {
            report_name: "edit",
            reporting_period: "edit",
            risk_score: "read",
            auditor_signoff: "read",
            notes: "edit",
        },
    },
    {
        id: "r2",
        name: "Capital Adequacy Summary",
        description: "CAR and leverage ratio report",
        lastUpdated: "2025-01-12T14:00:00Z",
        datasetQuery: "SELECT * FROM capital.car_summary",
        fieldControls: {
            report_name: "edit",
            reporting_date: "edit",
            car_ratio: "read",
            tier1_capital: "read",
            comments: "edit",
        },
    },
];

const mockReportData = {
    report_name: "Quarterly Risk Report Q4",
    reporting_period: "2024-Q4",
    risk_score: "3.7",
    auditor_signoff: "Approved",
    notes: "All metrics within acceptable thresholds.",
};

const mockReportDataAllReadOnly = {
    report_name: "Capital Adequacy Summary",
    reporting_date: "2025-01-01",
    car_ratio: "14.2%",
    tier1_capital: "EUR 1.2B",
    comments: "Stable.",
};

const mockReportsAllReadOnly = [
    {
        id: "r3",
        name: "All Read-Only Report",
        description: "A report where every field is read-only",
        lastUpdated: "2025-01-01T00:00:00Z",
        datasetQuery: "SELECT * FROM locked.audit_log",
        fieldControls: {
            report_name: "read",
            reporting_date: "read",
            car_ratio: "read",
            tier1_capital: "read",
            comments: "read",
        },
    },
];

function makeSuccessFetch() {
    return async (url: string, init?: RequestInit) => {
        if (init?.method === "PUT") {
            return jsonResponse(JSON.parse(init.body as string));
        }

        switch (url) {
            case "/api/reports":
                return jsonResponse({ reports: mockReports });
            case "/api/reports/r1":
                return jsonResponse({ data: mockReportData });
            case "/api/reports/r2":
                return jsonResponse({ data: mockReportDataAllReadOnly });
            default:
                return errorResponse(404, "Not Found");
        }
    };
}

function makeAllReadOnlyFetch() {
    return async (url: string) => {
        switch (url) {
            case "/api/reports":
                return jsonResponse({ reports: mockReportsAllReadOnly });
            case "/api/reports/r3":
                return jsonResponse({ data: mockReportDataAllReadOnly });
            default:
                return errorResponse(404, "Not Found");
        }
    };
}

function makeEmptyReportsFetch() {
    return async (url: string) => {
        if (url === "/api/reports") {
            return jsonResponse({ reports: [] });
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
}

function makeReportsErrorFetch() {
    return async (url: string) => {
        if (url === "/api/reports") {
            return errorResponse(500, "Internal Server Error");
        }
        throw new Error(`Unexpected fetch: ${url}`);
    };
}

function makeReportDetailErrorFetch() {
    return async (url: string) => {
        switch (url) {
            case "/api/reports":
                return jsonResponse({ reports: mockReports });
            case "/api/reports/r1":
                return errorResponse(500, "Internal Server Error");
            default:
                return errorResponse(404, "Not Found");
        }
    };
}

// ── Test helper ──────────────────────────────────────────────────────────

function renderReports() {
    return render(
        <MemoryRouter initialEntries={["/reports"]}>
            <Routes>
                <Route path="/reports" element={<Reports />} />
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

// ── Tests: Report list ───────────────────────────────────────────────────

describe("Reports — list", () => {
    it("renders the page heading", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(screen.getByText("Reports")).toBeInTheDocument();
        });
    });

    it("renders all reports from the API", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
            expect(
                screen.getByText("Capital Adequacy Summary"),
            ).toBeInTheDocument();
        });
    });

    it("renders report descriptions", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Regulatory risk metrics for Q4 2024"),
            ).toBeInTheDocument();
            expect(
                screen.getByText("CAR and leverage ratio report"),
            ).toBeInTheDocument();
        });
    });

    it("shows loading state initially", async () => {
        mockFetch.mockImplementation(
            () => new Promise<Response>(() => {}),
        );
        renderReports();

        expect(screen.getByText("Loading reports…")).toBeInTheDocument();
    });

    it("shows empty state when no reports exist", async () => {
        mockFetch.mockImplementation(makeEmptyReportsFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("No reports available."),
            ).toBeInTheDocument();
        });
    });

    it("shows error state when API fails", async () => {
        mockFetch.mockImplementation(makeReportsErrorFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText(/Failed to load reports/),
            ).toBeInTheDocument();
        });
    });

    it("shows retry button on error", async () => {
        mockFetch.mockImplementation(makeReportsErrorFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByRole("button", { name: "Retry" }),
            ).toBeInTheDocument();
        });
    });
});

// ── Tests: Report detail & editing ──────────────────────────────────────

describe("Reports — detail and editing", () => {
    it("navigates to detail view when a report is clicked", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            expect(screen.getByText("← Back to reports")).toBeInTheDocument();
        });
    });

    it("renders report data fields in detail view", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            // Values render as text spans initially (before clicking Edit)
            expect(
                screen.getByText("Quarterly Risk Report Q4"),
            ).toBeInTheDocument();
            expect(screen.getByText("2024-Q4")).toBeInTheDocument();
            // risk_score is read-only
            expect(screen.getByText("3.7")).toBeInTheDocument();
            // auditor_signoff is read-only
            expect(screen.getByText("Approved")).toBeInTheDocument();
            // notes is editable
            expect(
                screen.getByText(
                    "All metrics within acceptable thresholds.",
                ),
            ).toBeInTheDocument();
        });
    });

    it("shows Edit buttons only on editable fields", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            // Editable fields should have Edit buttons
            // report_name, reporting_period, notes each have an Edit button
            const editButtons = screen.getAllByRole("button", {
                name: "Edit",
            });
            // 3 editable fields: report_name, reporting_period, notes
            expect(editButtons.length).toBe(3);
        });
    });

    it("does NOT show Edit buttons on read-only fields", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            // Read-only values should be in the DOM as text nodes
            expect(screen.getByText("3.7")).toBeInTheDocument();
            expect(screen.getByText("Approved")).toBeInTheDocument();
        });

        // Verify no Edit button appears inside read-only field rows
        const editButtons = screen.getAllByRole("button", {
            name: "Edit",
        });
        expect(editButtons.length).toBe(3);

        // Each edit button should be associated with editable fields only
        // Check that read-only fields have no button at all
        // by verifying the read-only fields show as plain text
        expect(screen.getByText("risk_score")).toBeInTheDocument();
        expect(screen.getByText("auditor_signoff")).toBeInTheDocument();
    });

    it("shows Save and Cancel buttons when editing a field", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            expect(screen.getByText("← Back to reports")).toBeInTheDocument();
        });

        // Click the first Edit button (report_name field)
        const editButtons = screen.getAllByRole("button", { name: "Edit" });
        fireEvent.click(editButtons[0]);

        await waitFor(() => {
            expect(
                screen.getByRole("button", { name: "Save" }),
            ).toBeInTheDocument();
            expect(
                screen.getByRole("button", { name: "Cancel" }),
            ).toBeInTheDocument();
        });
    });

    it("saves an editable field and sends API call", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            expect(screen.getByText("← Back to reports")).toBeInTheDocument();
        });

        // Click Edit on report_name
        const editButtons = screen.getAllByRole("button", { name: "Edit" });
        fireEvent.click(editButtons[0]);

        // Change the value (now the input is visible)
        const input = screen.getByDisplayValue("Quarterly Risk Report Q4");
        fireEvent.change(input, {
            target: { value: "Updated Risk Report Q4" },
        });

        // Click Save
        fireEvent.click(screen.getByRole("button", { name: "Save" }));

        await waitFor(() => {
            // Should have called PUT
            const puts = (mockFetch.mock.calls as [string, RequestInit?][]).filter(
                (call) =>
                    call[1]?.method === "PUT",
            );
            expect(puts.length).toBe(1);
            expect(puts[0][0]).toBe("/api/reports/r1");
        });
    });

    it("reverts field value on Cancel", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            expect(screen.getByText("← Back to reports")).toBeInTheDocument();
        });

        // Click Edit on report_name
        const editButtons = screen.getAllByRole("button", { name: "Edit" });
        fireEvent.click(editButtons[0]);

        // Change the value
        const input = screen.getByDisplayValue("Quarterly Risk Report Q4");
        fireEvent.change(input, {
            target: { value: "Changed value" },
        });

        expect(
            screen.getByDisplayValue("Changed value"),
        ).toBeInTheDocument();

        // Click Cancel
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

        await waitFor(() => {
            // Original value should be restored as text
            expect(
                screen.getByText("Quarterly Risk Report Q4"),
            ).toBeInTheDocument();
            // Cancel button should be gone
            expect(
                screen.queryByRole("button", { name: "Cancel" }),
            ).not.toBeInTheDocument();
        });
    });

    it("navigates back to list from detail", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            expect(screen.getByText("← Back to reports")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("← Back to reports"));

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
            expect(
                screen.queryByText("← Back to reports"),
            ).not.toBeInTheDocument();
        });
    });

    it("shows error state when report detail API fails", async () => {
        mockFetch.mockImplementation(makeReportDetailErrorFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("Quarterly Risk Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("Quarterly Risk Report"));

        await waitFor(() => {
            expect(
                screen.getByText(/Failed to load report data/),
            ).toBeInTheDocument();
        });
    });
});

// ── Tests: All read-only report ──────────────────────────────────────────

describe("Reports — all read-only fields", () => {
    it("renders fields without Edit buttons when none are editable", async () => {
        mockFetch.mockImplementation(makeAllReadOnlyFetch());
        renderReports();

        await waitFor(() => {
            expect(
                screen.getByText("All Read-Only Report"),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("All Read-Only Report"));

        await waitFor(() => {
            // All fields should be read-only text, no inputs
            expect(screen.getByText("Capital Adequacy Summary")).toBeInTheDocument();
            expect(screen.getByText("2025-01-01")).toBeInTheDocument();
            expect(screen.getByText("14.2%")).toBeInTheDocument();
            expect(screen.getByText("EUR 1.2B")).toBeInTheDocument();
            expect(screen.getByText("Stable.")).toBeInTheDocument();

            // No edit buttons
            expect(
                screen.queryByRole("button", { name: "Edit" }),
            ).not.toBeInTheDocument();
        });
    });
});
