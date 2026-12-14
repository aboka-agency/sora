import { useState } from "react";

// ── Types ────────────────────────────────────────────────────────────────

export type FieldPermission = "edit" | "read";

export interface ReportData {
    [fieldName: string]: string;
}

// ── Component props ──────────────────────────────────────────────────────

interface ReportEditorProps {
    reportId: string;
    reportName: string;
    data: ReportData;
    fieldControls: Record<string, FieldPermission>;
    onBack(): void;
}

// ── Field row sub-component ──────────────────────────────────────────────

function FieldRow({
    fieldName,
    value,
    permission,
    onSave,
}: {
    fieldName: string;
    value: string;
    permission: FieldPermission;
    onSave(fieldName: string, newValue: string): Promise<void>;
}) {
    const [editing, setEditing] = useState(false);
    const [draftValue, setDraftValue] = useState(value);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const isEditable = permission === "edit";

    const handleEdit = () => {
        setDraftValue(value);
        setEditing(true);
        setError(null);
    };

    const handleCancel = () => {
        setEditing(false);
        setDraftValue(value);
        setError(null);
    };

    const handleSave = async () => {
        setSaving(true);
        setError(null);
        try {
            await onSave(fieldName, draftValue);
            setEditing(false);
        } catch (err) {
            setError(
                err instanceof Error ? err.message : "Save failed",
            );
        } finally {
            setSaving(false);
        }
    };

    return (
        <div
            style={{
                display: "flex",
                alignItems: "center",
                gap: "0.75rem",
                padding: "0.5rem 0",
                borderBottom: "1px solid #f0f0f0",
            }}
            data-testid={`field-${fieldName}`}
        >
            <span
                style={{
                    fontWeight: 600,
                    minWidth: "160px",
                    fontSize: "0.9rem",
                    color: "#333",
                }}
            >
                {fieldName}
            </span>

            <div style={{ flex: 1, minWidth: 0 }}>
                {editing ? (
                    <input
                        type="text"
                        value={draftValue}
                        onChange={(e) => setDraftValue(e.target.value)}
                        style={{
                            width: "100%",
                            padding: "0.4rem",
                            fontSize: "0.9rem",
                            border: "1px solid #1a73e8",
                            borderRadius: "4px",
                            boxSizing: "border-box",
                        }}
                        aria-label={`Edit ${fieldName}`}
                    />
                ) : (
                    <span style={{ fontSize: "0.9rem", color: "#555" }}>
                        {value}
                    </span>
                )}
            </div>

            <div
                style={{
                    display: "flex",
                    gap: "0.5rem",
                    minWidth: "140px",
                    justifyContent: "flex-end",
                }}
            >
                {editing ? (
                    <>
                        <button
                            onClick={handleSave}
                            disabled={saving}
                            style={{
                                padding: "0.3rem 0.75rem",
                                fontSize: "0.85rem",
                                cursor: saving ? "not-allowed" : "pointer",
                                backgroundColor: "#1a73e8",
                                color: "#fff",
                                border: "none",
                                borderRadius: "4px",
                                fontWeight: 500,
                            }}
                        >
                            {saving ? "Saving…" : "Save"}
                        </button>
                        <button
                            onClick={handleCancel}
                            disabled={saving}
                            style={{
                                padding: "0.3rem 0.75rem",
                                fontSize: "0.85rem",
                                cursor: saving ? "not-allowed" : "pointer",
                                backgroundColor: "#f5f5f5",
                                color: "#333",
                                border: "1px solid #ccc",
                                borderRadius: "4px",
                            }}
                        >
                            Cancel
                        </button>
                    </>
                ) : isEditable ? (
                    <button
                        onClick={handleEdit}
                        style={{
                            padding: "0.3rem 0.75rem",
                            fontSize: "0.85rem",
                            cursor: "pointer",
                            backgroundColor: "#f5f5f5",
                            color: "#333",
                            border: "1px solid #ccc",
                            borderRadius: "4px",
                        }}
                        aria-label="Edit"
                    >
                        Edit
                    </button>
                ) : null}
            </div>

            {error && (
                <span
                    role="alert"
                    style={{
                        fontSize: "0.8rem",
                        color: "#c62828",
                        minWidth: "120px",
                    }}
                >
                    {error}
                </span>
            )}
        </div>
    );
}

// ── Main component ───────────────────────────────────────────────────────

export default function ReportEditor({
    reportId,
    reportName,
    data,
    fieldControls,
    onBack,
}: ReportEditorProps) {
    const [fieldData, setFieldData] = useState<ReportData>(data);

    const handleSave = async (
        fieldName: string,
        newValue: string,
    ): Promise<void> => {
        const updatedData = { ...fieldData, [fieldName]: newValue };

        const res = await fetch(`/api/reports/${reportId}`, {
            method: "PUT",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(updatedData),
        });

        if (!res.ok) {
            throw new Error(`Save failed: HTTP ${res.status}`);
        }

        const json = (await res.json()) as ReportData;
        setFieldData(json);
    };

    const fields = Object.keys(data);

    return (
        <div>
            <button
                onClick={onBack}
                style={{
                    background: "none",
                    border: "none",
                    color: "#1a73e8",
                    cursor: "pointer",
                    fontSize: "0.9rem",
                    padding: 0,
                    marginBottom: "1rem",
                    fontWeight: 500,
                }}
            >
                ← Back to reports
            </button>

            <h3 style={{ margin: "0 0 1rem 0" }}>{reportName}</h3>

            <div
                style={{
                    border: "1px solid #e0e0e0",
                    borderRadius: "8px",
                    padding: "1rem 1.25rem",
                }}
            >
                {fields.map((fieldName) => (
                    <FieldRow
                        key={fieldName}
                        fieldName={fieldName}
                        value={fieldData[fieldName] ?? ""}
                        permission={fieldControls[fieldName] ?? "read"}
                        onSave={handleSave}
                    />
                ))}
            </div>
        </div>
    );
}
