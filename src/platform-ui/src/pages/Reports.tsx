import { useState, useEffect } from "react";
import ReportEditor from "../components/ReportEditor";
import type { FieldPermission, ReportData } from "../components/ReportEditor";

// ── Types ────────────────────────────────────────────────────────────────

export interface Report {
    id: string;
    name: string;
    description: string;
    lastUpdated: string;
    datasetQuery: string;
    fieldControls: Record<string, FieldPermission>;
}

interface ReportsResponse {
    reports: Report[];
}

interface ReportDetailResponse {
    data: ReportData;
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

// ── Report list card ─────────────────────────────────────────────────────

function ReportCard({
    report,
    onClick,
}: {
    report: Report;
    onClick(): void;
}) {
    return (
        <div
            onClick={onClick}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onClick();
                }
            }}
            style={{
                border: "1px solid #e0e0e0",
                borderRadius: "8px",
                padding: "1rem 1.25rem",
                marginBottom: "0.75rem",
                backgroundColor: "#fff",
                cursor: "pointer",
                transition: "box-shadow 0.15s",
            }}
            data-testid={`report-${report.id}`}
        >
            <h3
                style={{
                    margin: "0 0 0.35rem 0",
                    fontSize: "1.05rem",
                    color: "#1a73e8",
                }}
            >
                {report.name}
            </h3>
            <p
                style={{
                    margin: "0 0 0.5rem 0",
                    color: "#555",
                    fontSize: "0.9rem",
                }}
            >
                {report.description}
            </p>
            <span
                style={{
                    fontSize: "0.8rem",
                    color: "#888",
                }}
            >
                Last updated: {formatDate(report.lastUpdated)}
            </span>
        </div>
    );
}

// ── Page component ───────────────────────────────────────────────────────

export default function Reports() {
    const [reports, setReports] = useState<Report[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    // Selected report detail state
    const [selected, setSelected] = useState<Report | null>(null);
    const [detailData, setDetailData] = useState<ReportData | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [detailError, setDetailError] = useState<string | null>(null);

    const fetchReports = async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await fetch("/api/reports", {
                credentials: "include",
            });
            if (!res.ok) {
                throw new Error(
                    `Failed to load reports: HTTP ${res.status}`,
                );
            }
            const json = (await res.json()) as ReportsResponse;
            setReports(json.reports);
        } catch (err) {
            setError(
                err instanceof Error
                    ? err.message
                    : "Failed to load reports",
            );
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchReports();
    }, []);

    const handleSelect = async (report: Report) => {
        setSelected(report);
        setDetailData(null);
        setDetailLoading(true);
        setDetailError(null);

        try {
            const res = await fetch(`/api/reports/${report.id}`, {
                credentials: "include",
            });
            if (!res.ok) {
                throw new Error(
                    `Failed to load report data: HTTP ${res.status}`,
                );
            }
            const json = (await res.json()) as ReportDetailResponse;
            setDetailData(json.data);
        } catch (err) {
            setDetailError(
                err instanceof Error
                    ? err.message
                    : "Failed to load report data",
            );
        } finally {
            setDetailLoading(false);
        }
    };

    const handleBack = () => {
        setSelected(null);
        setDetailData(null);
        setDetailError(null);
    };

    return (
        <div>
            <h2 style={{ marginTop: 0 }}>Reports</h2>

            {/* ── List view ──────────────────────────────────── */}
            {!selected && (
                <>
                    {loading && <LoadingSpinner text="Loading reports…" />}

                    {error && (
                        <ErrorBanner
                            message={error}
                            onRetry={fetchReports}
                        />
                    )}

                    {!loading && !error && reports && reports.length === 0 && (
                        <EmptyState message="No reports available." />
                    )}

                    {!loading &&
                        !error &&
                        reports &&
                        reports.length > 0 &&
                        reports.map((r) => (
                            <ReportCard
                                key={r.id}
                                report={r}
                                onClick={() => handleSelect(r)}
                            />
                        ))}
                </>
            )}

            {/* ── Detail view ──────────────────────────────────── */}
            {selected && detailLoading && (
                <LoadingSpinner text="Loading report data…" />
            )}

            {selected && detailError && (
                <ErrorBanner
                    message={detailError}
                    onRetry={() => handleSelect(selected)}
                />
            )}

            {selected && detailData && (
                <ReportEditor
                    reportId={selected.id}
                    reportName={selected.name}
                    data={detailData}
                    fieldControls={selected.fieldControls}
                    onBack={handleBack}
                />
            )}
        </div>
    );
}
