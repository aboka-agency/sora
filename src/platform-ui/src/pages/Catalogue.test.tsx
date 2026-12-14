import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import "@testing-library/jest-dom/vitest";

import Catalogue from "./Catalogue";
import type {
    CatalogueModel,
    ModelDetail,
    LineageResponse,
    Metric,
} from "./Catalogue";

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

const mockModels: CatalogueModel[] = [
    {
        id: "model.sora.stg_orders",
        name: "stg_orders",
        description: "Staging model for raw orders data",
        schema: "sora_stg",
        columnCount: 7,
    },
    {
        id: "model.sora.dim_customers",
        name: "dim_customers",
        description: "Customer dimension table",
        schema: "sora_dw",
        columnCount: 12,
    },
    {
        id: "model.sora.fct_sales",
        name: "fct_sales",
        description: "Fact table for sales transactions",
        schema: "sora_dw",
        columnCount: 15,
    },
];

const mockDetail: ModelDetail = {
    id: "model.sora.stg_orders",
    name: "stg_orders",
    description: "Staging model for raw orders data",
    schema: "sora_stg",
    columnCount: 7,
    columns: [
        { name: "order_id", type: "STRING", description: "Unique order identifier" },
        { name: "customer_id", type: "STRING", description: "FK to dim_customers" },
        { name: "order_date", type: "DATE", description: "Date the order was placed" },
        { name: "amount", type: "FLOAT64", description: "Order total in EUR" },
        { name: "status", type: "STRING", description: "Order status" },
        { name: "created_at", type: "TIMESTAMP", description: "Record creation timestamp" },
        { name: "updated_at", type: "TIMESTAMP", description: "Record last update timestamp" },
    ],
};

const mockLineage: LineageResponse = {
    upstream: [
        { id: "source.sora.raw_orders", name: "raw_orders", type: "source" },
    ],
    downstream: [
        { id: "model.sora.int_orders_enriched", name: "int_orders_enriched", type: "model" },
        { id: "model.sora.fct_sales", name: "fct_sales", type: "model" },
    ],
};

const mockMetrics: Metric[] = [
    {
        name: "total_revenue",
        description: "Sum of all sales amounts",
        type: "sum",
        dimensions: ["order_date", "customer_segment"],
        measures: ["amount"],
    },
    {
        name: "order_count",
        description: "Count of distinct orders",
        type: "count_distinct",
        dimensions: ["order_date", "status"],
        measures: ["order_id"],
    },
];

// ── Fetch implementations ────────────────────────────────────────────────

function makeSuccessFetch() {
    return async (url: string) => {
        switch (url) {
            case "/api/catalogue/models":
                return jsonResponse({ models: mockModels });
            case "/api/catalogue/models/model.sora.stg_orders":
                return jsonResponse(mockDetail);
            case "/api/catalogue/models/model.sora.stg_orders/lineage":
                return jsonResponse(mockLineage);
            case "/api/catalogue/metrics":
                return jsonResponse({ metrics: mockMetrics });
            default:
                return errorResponse(404, "Not Found");
        }
    };
}

function makeEmptyModelsFetch() {
    return async (url: string) => {
        switch (url) {
            case "/api/catalogue/models":
                return jsonResponse({ models: [] });
            case "/api/catalogue/metrics":
                return jsonResponse({ metrics: [] });
            default:
                return errorResponse(404, "Not Found");
        }
    };
}

function makeModelsErrorFetch() {
    return async (url: string) => {
        if (url === "/api/catalogue/models") {
            return errorResponse(500, "Internal Server Error");
        }
        if (url === "/api/catalogue/metrics") {
            return jsonResponse({ metrics: mockMetrics });
        }
        return errorResponse(404, "Not Found");
    };
}

function makeMetricsErrorFetch() {
    return async (url: string) => {
        if (url === "/api/catalogue/models") {
            return jsonResponse({ models: mockModels });
        }
        if (url === "/api/catalogue/metrics") {
            return errorResponse(500, "Internal Server Error");
        }
        return errorResponse(404, "Not Found");
    };
}

function makeDetailErrorFetch() {
    return async (url: string) => {
        switch (url) {
            case "/api/catalogue/models":
                return jsonResponse({ models: mockModels });
            case "/api/catalogue/models/model.sora.stg_orders":
                return errorResponse(500, "Internal Server Error");
            case "/api/catalogue/metrics":
                return jsonResponse({ metrics: mockMetrics });
            default:
                return errorResponse(404, "Not Found");
        }
    };
}

function makeLineageErrorFetch() {
    return async (url: string) => {
        switch (url) {
            case "/api/catalogue/models":
                return jsonResponse({ models: mockModels });
            case "/api/catalogue/models/model.sora.stg_orders":
                return jsonResponse(mockDetail);
            case "/api/catalogue/models/model.sora.stg_orders/lineage":
                return errorResponse(500, "Internal Server Error");
            case "/api/catalogue/metrics":
                return jsonResponse({ metrics: mockMetrics });
            default:
                return errorResponse(404, "Not Found");
        }
    };
}

// ── Test helper ──────────────────────────────────────────────────────────

function renderCatalogue() {
    return render(
        <MemoryRouter initialEntries={["/data"]}>
            <Routes>
                <Route path="/data" element={<Catalogue />} />
            </Routes>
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

describe("Catalogue — model list", () => {
    it("renders the page heading", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("Data Catalogue")).toBeInTheDocument();
        });
    });

    it("renders the model list from the mock API", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
            expect(screen.getByText("dim_customers")).toBeInTheDocument();
            expect(screen.getByText("fct_sales")).toBeInTheDocument();
        });
    });

    it("displays model descriptions and column counts", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(
                screen.getByText("Staging model for raw orders data"),
            ).toBeInTheDocument();
            expect(screen.getByText("7")).toBeInTheDocument();
            expect(screen.getByText("12")).toBeInTheDocument();
        });
    });

    it("filters models by search input", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("dim_customers")).toBeInTheDocument();
        });

        const input = screen.getByLabelText("Search models");
        fireEvent.change(input, { target: { value: "dim" } });

        await waitFor(() => {
            expect(screen.getByText("dim_customers")).toBeInTheDocument();
            expect(screen.queryByText("stg_orders")).not.toBeInTheDocument();
            expect(screen.queryByText("fct_sales")).not.toBeInTheDocument();
        });
    });

    it("shows empty state when search matches no models", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        const input = screen.getByLabelText("Search models");
        fireEvent.change(input, { target: { value: "nonexistentxyz" } });

        await waitFor(() => {
            expect(
                screen.getByText("No models match your search."),
            ).toBeInTheDocument();
        });
    });

    it("shows empty state when no models exist", async () => {
        mockFetch.mockImplementation(makeEmptyModelsFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("No models found.")).toBeInTheDocument();
        });
    });

    it("shows error state when models API fails", async () => {
        mockFetch.mockImplementation(makeModelsErrorFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(
                screen.getByText("Failed to load models"),
            ).toBeInTheDocument();
        });
    });
});

describe("Catalogue — model detail", () => {
    it("navigates to detail view when a model row is clicked", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("stg_orders"));

        await waitFor(() => {
            // Should now be in detail view
            expect(screen.getByText("← Back to models")).toBeInTheDocument();
        });
    });

    it("shows columns in detail view", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("stg_orders"));

        await waitFor(() => {
            // getByText throws on multiple matches; order_id appears in
            // both the columns table and the metrics panel. Use getAllByText.
            expect(screen.getAllByText("order_id").length).toBeGreaterThanOrEqual(1);
            expect(screen.getByText("customer_id")).toBeInTheDocument();
            // Multiple columns have type STRING — check the count
            expect(screen.getAllByText("STRING").length).toBeGreaterThanOrEqual(2);
            expect(
                screen.getByText("Unique order identifier"),
            ).toBeInTheDocument();
        });
    });

    it("shows 'View Lineage' button in detail view", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("stg_orders"));

        await waitFor(() => {
            expect(
                screen.getByRole("button", { name: "View Lineage" }),
            ).toBeInTheDocument();
        });
    });

    it("navigates back to list from detail", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("stg_orders"));

        await waitFor(() => {
            expect(screen.getByText("← Back to models")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("← Back to models"));

        await waitFor(() => {
            // Should be back to list view
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
            expect(screen.queryByText("← Back to models")).not.toBeInTheDocument();
        });
    });

    it("shows error state when detail API fails", async () => {
        mockFetch.mockImplementation(makeDetailErrorFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("stg_orders"));

        await waitFor(() => {
            expect(
                screen.getByText("Failed to load model detail"),
            ).toBeInTheDocument();
        });
    });
});

describe("Catalogue — lineage graph", () => {
    it("renders lineage graph when 'View Lineage' is clicked", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("stg_orders"));

        await waitFor(() => {
            expect(
                screen.getByRole("button", { name: "View Lineage" }),
            ).toBeInTheDocument();
        });

        fireEvent.click(screen.getByRole("button", { name: "View Lineage" }));

        await waitFor(() => {
            expect(
                screen.getByText("Upstream Dependencies"),
            ).toBeInTheDocument();
            expect(
                screen.getByText("Downstream Dependencies"),
            ).toBeInTheDocument();
            expect(screen.getByText("raw_orders")).toBeInTheDocument();
            expect(
                screen.getByText("int_orders_enriched"),
            ).toBeInTheDocument();
            expect(screen.getByText("fct_sales")).toBeInTheDocument();
        });
    });

    it("navigates back from lineage to detail view", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("stg_orders"));
        await waitFor(() => {
            expect(screen.getByText("View Lineage")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("View Lineage"));
        await waitFor(() => {
            expect(screen.getByText("← Back to model detail")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("← Back to model detail"));

        await waitFor(() => {
            // Should be back to detail
            expect(screen.getByText("← Back to models")).toBeInTheDocument();
        });
    });

    it("shows error state when lineage API fails", async () => {
        mockFetch.mockImplementation(makeLineageErrorFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("stg_orders")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("stg_orders"));
        await waitFor(() => {
            expect(screen.getByText("View Lineage")).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText("View Lineage"));

        await waitFor(() => {
            expect(
                screen.getByText("Failed to load lineage"),
            ).toBeInTheDocument();
        });
    });
});

describe("Catalogue — metrics panel", () => {
    it("shows metrics from the mock API", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("total_revenue")).toBeInTheDocument();
            expect(screen.getByText("order_count")).toBeInTheDocument();
        });
    });

    it("shows metric type badges", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("sum")).toBeInTheDocument();
            expect(screen.getByText("count_distinct")).toBeInTheDocument();
        });
    });

    it("shows metric dimensions and measures", async () => {
        mockFetch.mockImplementation(makeSuccessFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(
                screen.getByText(/order_date, customer_segment/),
            ).toBeInTheDocument();
            expect(screen.getByText(/order_date, status/)).toBeInTheDocument();
        });
    });

    it("shows error state when metrics API fails", async () => {
        mockFetch.mockImplementation(makeMetricsErrorFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(
                screen.getByText("Failed to load metrics"),
            ).toBeInTheDocument();
        });
    });

    it("shows empty state when no metrics exist", async () => {
        mockFetch.mockImplementation(makeEmptyModelsFetch());
        renderCatalogue();

        await waitFor(() => {
            expect(screen.getByText("No metrics defined.")).toBeInTheDocument();
        });
    });
});
