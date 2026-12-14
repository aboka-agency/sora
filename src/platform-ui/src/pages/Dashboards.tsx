import { useState, useEffect } from "react";

// ── Types ────────────────────────────────────────────────────────────────

export interface Dashboard {
    id: string;
    name: string;
    description: string;
    lastUpdated: string;
    status: "draft" | "published";
    allowedGroupIds: string[];
}

interface DashboardsResponse {
    dashboards: Dashboard[];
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

function formatDate(iso: string): string {
    try {
        return new Date(iso).toISOString().slice(0, 10);
    } catch {
        return iso;
    }
}

// ── Dashboard card ───────────────────────────────────────────────────────

function DashboardCard({ dashboard }: { dashboard: Dashboard }) {
    const statusColor =
        dashboard.status === "published" ? "#2e7d32" : "#e65100";

    return (
        <div
            style={{
                border: "1px solid #e0e0e0",
                borderRadius: "8px",
                padding: "1rem 1.25rem",
                marginBottom: "0.75rem",
                backgroundColor: "#fff",
            }}
            data-testid={`dashboard-${dashboard.id}`}
        >
            <div
                style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: "0.75rem",
                }}
            >
                <div style={{ flex: 1 }}>
                    <h3
                        style={{
                            margin: "0 0 0.35rem 0",
                            fontSize: "1.05rem",
                        }}
                    >
                        {dashboard.name}
                    </h3>
                    <p
                        style={{
                            margin: "0 0 0.5rem 0",
                            color: "#555",
                            fontSize: "0.9rem",
                        }}
                    >
                        {dashboard.description}
                    </p>
                    <span
                        style={{
                            fontSize: "0.8rem",
                            color: "#888",
                        }}
                    >
                        Last updated: {formatDate(dashboard.lastUpdated)}
                    </span>
                </div>
                <span
                    style={{
                        padding: "0.2rem 0.6rem",
                        borderRadius: "12px",
                        backgroundColor: statusColor,
                        color: "#fff",
                        fontSize: "0.75rem",
                        fontWeight: 600,
                        textTransform: "uppercase",
                        whiteSpace: "nowrap",
                    }}
                >
                    {dashboard.status}
                </span>
            </div>
        </div>
    );
}

// ── Page component ───────────────────────────────────────────────────────

export default function Dashboards() {
    const [dashboards, setDashboards] = useState<Dashboard[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const fetchDashboards = async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await fetch("/api/dashboards", {
                credentials: "include",
            });
            if (!res.ok) {
                throw new Error(
                    `Failed to load dashboards: HTTP ${res.status}`,
                );
            }
            const json = (await res.json()) as DashboardsResponse;
            setDashboards(json.dashboards);
        } catch (err) {
            setError(
                err instanceof Error
                    ? err.message
                    : "Failed to load dashboards",
            );
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchDashboards();
    }, []);

    return (
        <div>
            <h2 style={{ marginTop: 0 }}>BI Dashboards</h2>

            {loading && <LoadingSpinner text="Loading dashboards…" />}

            {error && (
                <ErrorBanner message={error} onRetry={fetchDashboards} />
            )}

            {!loading && !error && dashboards && dashboards.length === 0 && (
                <EmptyState message="No dashboards available." />
            )}

            {!loading &&
                !error &&
                dashboards &&
                dashboards.length > 0 &&
                dashboards.map((d) => (
                    <DashboardCard key={d.id} dashboard={d} />
                ))}
        </div>
    );
}
