import { useState, useEffect, useMemo, type ChangeEvent } from "react";
import LineageGraph from "../components/LineageGraph";

// ── Types ────────────────────────────────────────────────────────────────

export interface CatalogueModel {
    id: string;
    name: string;
    description: string;
    schema: string;
    columnCount: number;
}

export interface ModelColumn {
    name: string;
    type: string;
    description: string;
}

export interface ModelDetail extends CatalogueModel {
    columns: ModelColumn[];
}

export interface LineageNode {
    id: string;
    name: string;
    type: "model" | "source";
}

export interface LineageResponse {
    upstream: LineageNode[];
    downstream: LineageNode[];
}

export interface Metric {
    name: string;
    description: string;
    type: string;
    dimensions: string[];
    measures: string[];
}

// ── API helpers ──────────────────────────────────────────────────────────

async function fetchJSON<T>(url: string): Promise<T> {
    const res = await fetch(url, { credentials: "include" });
    if (!res.ok) {
        throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
    }
    return res.json() as Promise<T>;
}

// ── Sub-components ───────────────────────────────────────────────────────

function LoadingSpinner({ text = "Loading…" }: { text?: string }) {
    return <p style={{ color: "#888" }}>{text}</p>;
}

function ErrorBanner({
    message,
    onRetry,
}: {
    message: string;
    onRetry?(): void;
}) {
    return (
        <div
            role="alert"
            style={{
                border: "1px solid #e53935",
                backgroundColor: "#ffebee",
                color: "#c62828",
                padding: "1rem",
                borderRadius: "4px",
                marginBottom: "1rem",
            }}
        >
            <p style={{ margin: 0 }}>{message}</p>
            {onRetry && (
                <button
                    onClick={onRetry}
                    style={{
                        marginTop: "0.5rem",
                        padding: "0.25rem 0.75rem",
                        cursor: "pointer",
                    }}
                >
                    Retry
                </button>
            )}
        </div>
    );
}

function EmptyState({ message }: { message: string }) {
    return (
        <div
            style={{
                padding: "2rem",
                textAlign: "center",
                color: "#888",
                border: "1px dashed #ccc",
                borderRadius: "4px",
            }}
        >
            <p>{message}</p>
        </div>
    );
}

// ── Model list table ─────────────────────────────────────────────────────

interface ModelListProps {
    models: CatalogueModel[];
    search: string;
    onSearchChange(value: string): void;
    onSelectModel(model: CatalogueModel): void;
}

function ModelList({
    models,
    search,
    onSearchChange,
    onSelectModel,
}: ModelListProps) {
    const [sortKey, setSortKey] = useState<keyof CatalogueModel>("name");
    const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

    const filtered = useMemo(() => {
        const q = search.toLowerCase();
        return models.filter(
            (m) =>
                m.name.toLowerCase().includes(q) ||
                m.description.toLowerCase().includes(q),
        );
    }, [models, search]);

    const sorted = useMemo(() => {
        const dir = sortDir === "asc" ? 1 : -1;
        return [...filtered].sort((a, b) => {
            const aVal = a[sortKey];
            const bVal = b[sortKey];
            if (typeof aVal === "string" && typeof bVal === "string") {
                return aVal.localeCompare(bVal) * dir;
            }
            return ((aVal as number) - (bVal as number)) * dir;
        });
    }, [filtered, sortKey, sortDir]);

    const handleSort = (key: keyof CatalogueModel) => {
        if (key === sortKey) {
            setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        } else {
            setSortKey(key);
            setSortDir("asc");
        }
    };

    const sortIndicator = (key: keyof CatalogueModel) => {
        if (key !== sortKey) return "";
        return sortDir === "asc" ? " ▲" : " ▼";
    };

    return (
        <div>
            <div style={{ marginBottom: "1rem" }}>
                <input
                    type="text"
                    placeholder="Search models by name or description…"
                    value={search}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                        onSearchChange(e.target.value)
                    }
                    aria-label="Search models"
                    style={{
                        width: "100%",
                        padding: "0.5rem",
                        fontSize: "0.9rem",
                        border: "1px solid #ccc",
                        borderRadius: "4px",
                        boxSizing: "border-box",
                    }}
                />
            </div>

            {sorted.length === 0 ? (
                <EmptyState
                    message={
                        search
                            ? "No models match your search."
                            : "No models found."
                    }
                />
            ) : (
                <table
                    style={{
                        width: "100%",
                        borderCollapse: "collapse",
                    }}
                >
                    <thead>
                        <tr
                            style={{
                                borderBottom: "2px solid #e0e0e0",
                                textAlign: "left",
                            }}
                        >
                            <th
                                style={thStyle}
                                onClick={() => handleSort("name")}
                                role="columnheader"
                                aria-sort={
                                    sortKey === "name"
                                        ? sortDir === "asc"
                                            ? "ascending"
                                            : "descending"
                                        : "none"
                                }
                            >
                                Name{sortIndicator("name")}
                            </th>
                            <th
                                style={thStyle}
                                onClick={() => handleSort("description")}
                                role="columnheader"
                            >
                                Description{sortIndicator("description")}
                            </th>
                            <th
                                style={{
                                    ...thStyle,
                                    textAlign: "center",
                                    width: "120px",
                                }}
                                onClick={() => handleSort("columnCount")}
                                role="columnheader"
                            >
                                Columns{sortIndicator("columnCount")}
                            </th>
                        </tr>
                    </thead>
                    <tbody>
                        {sorted.map((model) => (
                            <tr
                                key={model.id}
                                onClick={() => onSelectModel(model)}
                                style={{
                                    borderBottom: "1px solid #f0f0f0",
                                    cursor: "pointer",
                                }}
                                role="row"
                                tabIndex={0}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" || e.key === " ") {
                                        onSelectModel(model);
                                    }
                                }}
                            >
                                <td style={tdStyle}>
                                    <span style={{ fontWeight: 600 }}>
                                        {model.name}
                                    </span>
                                    <span
                                        style={{
                                            marginLeft: "0.5rem",
                                            fontSize: "0.8rem",
                                            color: "#888",
                                        }}
                                    >
                                        {model.schema}
                                    </span>
                                </td>
                                <td style={tdStyle}>{model.description}</td>
                                <td style={{ ...tdStyle, textAlign: "center" }}>
                                    {model.columnCount}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    );
}

const thStyle: React.CSSProperties = {
    padding: "0.5rem",
    fontWeight: 600,
    cursor: "pointer",
    userSelect: "none",
    whiteSpace: "nowrap",
};

const tdStyle: React.CSSProperties = {
    padding: "0.5rem",
    verticalAlign: "top",
};

// ── Model detail ─────────────────────────────────────────────────────────

interface ModelDetailViewProps {
    detail: ModelDetail;
    onBack(): void;
    onViewLineage(): void;
}

function ModelDetailView({
    detail,
    onBack,
    onViewLineage,
}: ModelDetailViewProps) {
    return (
        <div>
            <button onClick={onBack} style={linkButtonStyle}>
                ← Back to models
            </button>

            <h2 style={{ marginTop: "0.5rem" }}>{detail.name}</h2>
            <p style={{ color: "#555" }}>{detail.description}</p>
            <p style={{ fontSize: "0.85rem", color: "#888" }}>
                Schema: {detail.schema}
            </p>

            <h3>Columns</h3>
            {detail.columns.length === 0 ? (
                <EmptyState message="No column metadata available." />
            ) : (
                <table
                    style={{ width: "100%", borderCollapse: "collapse" }}
                >
                    <thead>
                        <tr
                            style={{
                                borderBottom: "2px solid #e0e0e0",
                                textAlign: "left",
                            }}
                        >
                            <th style={thStyle}>Name</th>
                            <th style={{ ...thStyle, width: "120px" }}>
                                Type
                            </th>
                            <th style={thStyle}>Description</th>
                        </tr>
                    </thead>
                    <tbody>
                        {detail.columns.map((col) => (
                            <tr
                                key={col.name}
                                style={{ borderBottom: "1px solid #f0f0f0" }}
                            >
                                <td style={tdStyle}>
                                    <code>{col.name}</code>
                                </td>
                                <td style={tdStyle}>
                                    <code
                                        style={{
                                            fontSize: "0.85rem",
                                            color: "#555",
                                        }}
                                    >
                                        {col.type}
                                    </code>
                                </td>
                                <td style={tdStyle}>{col.description}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}

            <div style={{ marginTop: "1rem" }}>
                <button onClick={onViewLineage} style={primaryButtonStyle}>
                    View Lineage
                </button>
            </div>
        </div>
    );
}

// ── Metrics panel ────────────────────────────────────────────────────────

interface MetricsPanelProps {
    metrics: Metric[];
}

function MetricsPanel({ metrics }: MetricsPanelProps) {
    if (metrics.length === 0) {
        return <EmptyState message="No metrics defined." />;
    }

    return (
        <div>
            {metrics.map((metric) => (
                <div
                    key={metric.name}
                    style={{
                        border: "1px solid #e0e0e0",
                        borderRadius: "4px",
                        padding: "0.75rem",
                        marginBottom: "0.75rem",
                    }}
                >
                    <h4
                        style={{ margin: "0 0 0.25rem 0", fontSize: "0.95rem" }}
                    >
                        {metric.name}
                    </h4>
                    <span
                        style={{
                            fontSize: "0.75rem",
                            backgroundColor: "#e8f0fe",
                            color: "#1a73e8",
                            padding: "0.1rem 0.4rem",
                            borderRadius: "3px",
                        }}
                    >
                        {metric.type}
                    </span>
                    <p
                        style={{
                            fontSize: "0.85rem",
                            color: "#555",
                            margin: "0.5rem 0",
                        }}
                    >
                        {metric.description}
                    </p>
                    {metric.dimensions.length > 0 && (
                        <p
                            style={{
                                fontSize: "0.8rem",
                                margin: "0.25rem 0",
                            }}
                        >
                            <strong>Dimensions:</strong>{" "}
                            {metric.dimensions.join(", ")}
                        </p>
                    )}
                    {metric.measures.length > 0 && (
                        <p
                            style={{
                                fontSize: "0.8rem",
                                margin: "0.25rem 0",
                            }}
                        >
                            <strong>Measures:</strong>{" "}
                            {metric.measures.join(", ")}
                        </p>
                    )}
                </div>
            ))}
        </div>
    );
}

// ── Styles ───────────────────────────────────────────────────────────────

const linkButtonStyle: React.CSSProperties = {
    background: "none",
    border: "none",
    color: "#1a73e8",
    cursor: "pointer",
    fontSize: "0.9rem",
    padding: 0,
    textDecoration: "underline",
};

const primaryButtonStyle: React.CSSProperties = {
    padding: "0.5rem 1rem",
    backgroundColor: "#1a73e8",
    color: "#fff",
    border: "none",
    borderRadius: "4px",
    cursor: "pointer",
    fontSize: "0.9rem",
    fontWeight: 500,
};

// ── Main Catalogue page ──────────────────────────────────────────────────

type View = "list" | "detail" | "lineage";

export default function Catalogue() {
    // ── Model list state
    const [models, setModels] = useState<CatalogueModel[] | null>(null);
    const [modelsLoading, setModelsLoading] = useState(true);
    const [modelsError, setModelsError] = useState<string | null>(null);
    const [search, setSearch] = useState("");

    // ── Detail state
    const [selectedModel, setSelectedModel] = useState<CatalogueModel | null>(
        null,
    );
    const [detail, setDetail] = useState<ModelDetail | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [detailError, setDetailError] = useState<string | null>(null);

    // ── Lineage state
    const [lineage, setLineage] = useState<LineageResponse | null>(null);
    const [lineageLoading, setLineageLoading] = useState(false);
    const [lineageError, setLineageError] = useState<string | null>(null);

    // ── Metrics state
    const [metrics, setMetrics] = useState<Metric[] | null>(null);
    const [metricsLoading, setMetricsLoading] = useState(true);
    const [metricsError, setMetricsError] = useState<string | null>(null);

    // ── View
    const [view, setView] = useState<View>("list");

    // ── Fetch models on mount
    const loadModels = async () => {
        setModelsLoading(true);
        setModelsError(null);
        try {
            const data = await fetchJSON<{ models: CatalogueModel[] }>(
                "/api/catalogue/models",
            );
            setModels(data.models);
        } catch {
            setModelsError("Failed to load models");
        } finally {
            setModelsLoading(false);
        }
    };

    // ── Fetch metrics on mount
    const loadMetrics = async () => {
        setMetricsLoading(true);
        setMetricsError(null);
        try {
            const data = await fetchJSON<{ metrics: Metric[] }>(
                "/api/catalogue/metrics",
            );
            setMetrics(data.metrics);
        } catch {
            setMetricsError("Failed to load metrics");
        } finally {
            setMetricsLoading(false);
        }
    };

    useEffect(() => {
        void loadModels();
        void loadMetrics();
    }, []);

    // ── Handlers
    const handleSelectModel = (model: CatalogueModel) => {
        setSelectedModel(model);
        setDetail(null);
        setDetailError(null);
        setDetailLoading(true);
        setView("detail");

        (async () => {
            try {
                const data = await fetchJSON<ModelDetail>(
                    `/api/catalogue/models/${encodeURIComponent(model.id)}`,
                );
                setDetail(data);
            } catch {
                setDetailError("Failed to load model detail");
            } finally {
                setDetailLoading(false);
            }
        })();
    };

    const handleViewLineage = () => {
        if (!selectedModel) return;
        setLineage(null);
        setLineageError(null);
        setLineageLoading(true);
        setView("lineage");

        (async () => {
            try {
                const data = await fetchJSON<LineageResponse>(
                    `/api/catalogue/models/${encodeURIComponent(selectedModel.id)}/lineage`,
                );
                setLineage(data);
            } catch {
                setLineageError("Failed to load lineage");
            } finally {
                setLineageLoading(false);
            }
        })();
    };

    const handleBack = () => {
        if (view === "lineage") {
            setView("detail");
        } else {
            setView("list");
            setSelectedModel(null);
            setDetail(null);
        }
    };

    // ── Render
    return (
        <div>
            <h1>Data Catalogue</h1>

            <div
                style={{
                    display: "grid",
                    gridTemplateColumns: "1fr 300px",
                    gap: "2rem",
                }}
            >
                {/* ── Left: models / detail / lineage ── */}
                <div>
                    {modelsLoading && <LoadingSpinner text="Loading models…" />}
                    {modelsError && (
                        <ErrorBanner
                            message={modelsError}
                            onRetry={loadModels}
                        />
                    )}

                    {!modelsLoading && !modelsError && models && (
                        <>
                            {view === "list" && (
                                <ModelList
                                    models={models}
                                    search={search}
                                    onSearchChange={setSearch}
                                    onSelectModel={handleSelectModel}
                                />
                            )}

                            {view === "detail" && (
                                <>
                                    {detailLoading && (
                                        <LoadingSpinner text="Loading model detail…" />
                                    )}
                                    {detailError && (
                                        <ErrorBanner message={detailError} />
                                    )}
                                    {detail && (
                                        <ModelDetailView
                                            detail={detail}
                                            onBack={handleBack}
                                            onViewLineage={
                                                handleViewLineage
                                            }
                                        />
                                    )}
                                </>
                            )}

                            {view === "lineage" && (
                                <div>
                                    <button
                                        onClick={handleBack}
                                        style={linkButtonStyle}
                                    >
                                        ← Back to model detail
                                    </button>
                                    {lineageLoading && (
                                        <LoadingSpinner text="Loading lineage…" />
                                    )}
                                    {lineageError && (
                                        <ErrorBanner message={lineageError} />
                                    )}
                                    {lineage && (
                                        <LineageGraph
                                            upstream={lineage.upstream}
                                            downstream={lineage.downstream}
                                        />
                                    )}
                                </div>
                            )}
                        </>
                    )}
                </div>

                {/* ── Right: metrics panel ── */}
                <div>
                    <h3
                        style={{
                            borderBottom: "1px solid #e0e0e0",
                            paddingBottom: "0.5rem",
                        }}
                    >
                        Metrics
                    </h3>
                    {metricsLoading && (
                        <LoadingSpinner text="Loading metrics…" />
                    )}
                    {metricsError && <ErrorBanner message={metricsError} />}
                    {!metricsLoading &&
                        !metricsError &&
                        metrics && <MetricsPanel metrics={metrics} />}
                </div>
            </div>
        </div>
    );
}
