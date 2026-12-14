import { useState, useEffect } from "react";

// ── Types ────────────────────────────────────────────────────────────────

interface Setting {
    key: string;
    value: string;
}

interface SettingsResponse {
    settings: Setting[];
}

interface AdminUser {
    id: string;
    email: string;
    name: string;
    role: "Admin" | "Data Engineer" | "Analyst" | "User";
}

interface AccessResponse {
    users: AdminUser[];
}

interface BigQueryConfig {
    projectId: string;
    dataset: string;
}

interface GitHubConfig {
    repoUrl: string;
    branch: string;
}

interface OpenRouterConfig {
    apiKey: string;
}

interface LiteLLMConfig {
    endpoint: string;
}

interface SlackConfig {
    webhookUrl: string;
}

interface ConnectionsConfig {
    bigquery: BigQueryConfig;
    github: GitHubConfig;
    openrouter: OpenRouterConfig;
    litellm: LiteLLMConfig;
    slack: SlackConfig;
}

interface ConnectionsResponse {
    connections: ConnectionsConfig;
}

type Tab = "settings" | "access" | "connections";

const ROLES: AdminUser["role"][] = [
    "Admin",
    "Data Engineer",
    "Analyst",
    "User",
];

// ── Generic editable resource hook ───────────────────────────────────────

interface Resource<T> {
    data: T | null;
    draft: T | null;
    editing: boolean;
    loading: boolean;
    saving: boolean;
    error: string | null;
    startEdit(): void;
    cancel(): void;
    save(): Promise<void>;
    setDraft(draft: T): void;
}

function useEditableResource<T>(url: string): Resource<T> {
    const [data, setData] = useState<T | null>(null);
    const [draft, setDraft] = useState<T | null>(null);
    const [editing, setEditing] = useState(false);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;

        async function load() {
            setLoading(true);
            setError(null);
            try {
                const res = await fetch(url, { credentials: "include" });
                if (!res.ok) {
                    throw new Error(`Failed to load: HTTP ${res.status}`);
                }
                const json = (await res.json()) as T;
                if (!cancelled) {
                    setData(json);
                    setLoading(false);
                }
            } catch (err) {
                if (!cancelled) {
                    setError(
                        err instanceof Error
                            ? err.message
                            : "Failed to load data",
                    );
                    setLoading(false);
                }
            }
        }

        load();

        return () => {
            cancelled = true;
        };
    }, [url]);

    const startEdit = () => {
        setDraft(structuredClone(data));
        setEditing(true);
        setError(null);
    };

    const cancel = () => {
        setDraft(null);
        setEditing(false);
        setError(null);
    };

    const save = async () => {
        if (draft == null) return;
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(url, {
                method: "PUT",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(draft),
            });
            if (!res.ok) {
                throw new Error(`Save failed: HTTP ${res.status}`);
            }
            const json = (await res.json()) as T;
            setData(json);
            setEditing(false);
            setDraft(null);
        } catch (err) {
            setError(
                err instanceof Error ? err.message : "Save failed",
            );
        } finally {
            setSaving(false);
        }
    };

    return {
        data,
        draft,
        editing,
        loading,
        saving,
        error,
        startEdit,
        cancel,
        save,
        setDraft,
    };
}

// ── Tab-bar component ────────────────────────────────────────────────────

function TabBar({
    tabs,
    active,
    onChange,
}: {
    tabs: { id: Tab; label: string }[];
    active: Tab;
    onChange(tab: Tab): void;
}) {
    return (
        <div role="tablist" style={{ display: "flex", gap: "0.25rem", marginBottom: "1rem", borderBottom: "1px solid #e0e0e0" }}>
            {tabs.map((t) => (
                <button
                    key={t.id}
                    role="tab"
                    aria-selected={active === t.id}
                    onClick={() => onChange(t.id)}
                    style={{
                        padding: "0.5rem 1rem",
                        border: "none",
                        background: "none",
                        cursor: "pointer",
                        fontWeight: active === t.id ? 600 : 400,
                        borderBottom: active === t.id ? "2px solid #1a73e8" : "2px solid transparent",
                        color: active === t.id ? "#1a73e8" : "#555",
                    }}
                >
                    {t.label}
                </button>
            ))}
        </div>
    );
}

// ── Panel: Settings (key-value editor) ──────────────────────────────────

function SettingsPanel({ r }: { r: Resource<SettingsResponse> }) {
    const { data, draft, editing, loading, saving, error, startEdit, cancel, save, setDraft } = r;

    if (loading) return <div>Loading settings…</div>;
    if (error && !data) return <div style={{ color: "red" }}>Error: {error}</div>;

    const rows = editing ? draft?.settings ?? [] : data?.settings ?? [];

    function updateRow(index: number, field: "key" | "value", val: string) {
        if (!draft) return;
        const next = [...draft.settings];
        next[index] = { ...next[index], [field]: val };
        setDraft({ ...draft, settings: next });
    }

    function addRow() {
        if (!draft) return;
        setDraft({ ...draft, settings: [...draft.settings, { key: "", value: "" }] });
    }

    function removeRow(index: number) {
        if (!draft) return;
        const next = [...draft.settings];
        next.splice(index, 1);
        setDraft({ ...draft, settings: next });
    }

    return (
        <div>
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.75rem" }}>
                <h3 style={{ margin: 0 }}>Platform Settings</h3>
                {!editing && (
                    <button onClick={startEdit} disabled={saving}>
                        Edit
                    </button>
                )}
                {editing && (
                    <>
                        <button onClick={save} disabled={saving}>
                            {saving ? "Saving…" : "Save"}
                        </button>
                        <button onClick={cancel} disabled={saving}>
                            Cancel
                        </button>
                    </>
                )}
                {error && <span style={{ color: "red", fontSize: "0.85rem" }}>{error}</span>}
            </div>

            {rows.length === 0 && <p>No settings defined.</p>}

            <table style={{ borderCollapse: "collapse", width: "100%", maxWidth: "600px" }}>
                <thead>
                    <tr>
                        <th style={{ textAlign: "left", padding: "0.25rem 0.5rem", borderBottom: "1px solid #ccc" }}>Key</th>
                        <th style={{ textAlign: "left", padding: "0.25rem 0.5rem", borderBottom: "1px solid #ccc" }}>Value</th>
                        {editing && <th style={{ width: "1px", padding: "0.25rem 0.5rem", borderBottom: "1px solid #ccc" }} />}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row, i) => (
                        <tr key={editing ? i : row.key}>
                            <td style={{ padding: "0.25rem 0.5rem" }}>
                                {editing ? (
                                    <input
                                        aria-label={`Key ${i + 1}`}
                                        value={row.key}
                                        onChange={(e) => updateRow(i, "key", e.target.value)}
                                        style={{ width: "100%", boxSizing: "border-box" }}
                                    />
                                ) : (
                                    <code>{row.key}</code>
                                )}
                            </td>
                            <td style={{ padding: "0.25rem 0.5rem" }}>
                                {editing ? (
                                    <input
                                        aria-label={`Value ${i + 1}`}
                                        value={row.value}
                                        onChange={(e) => updateRow(i, "value", e.target.value)}
                                        style={{ width: "100%", boxSizing: "border-box" }}
                                    />
                                ) : (
                                    <code>{row.value}</code>
                                )}
                            </td>
                            {editing && (
                                <td style={{ padding: "0.25rem 0.5rem" }}>
                                    <button
                                        aria-label={`Remove row ${i + 1}`}
                                        onClick={() => removeRow(i)}
                                    >
                                        ×
                                    </button>
                                </td>
                            )}
                        </tr>
                    ))}
                </tbody>
            </table>

            {editing && (
                <button
                    onClick={addRow}
                    style={{ marginTop: "0.5rem" }}
                >
                    + Add setting
                </button>
            )}
        </div>
    );
}

// ── Panel: Access (user list with role dropdown) ────────────────────────

function AccessPanel({ r }: { r: Resource<AccessResponse> }) {
    const { data, draft, editing, loading, saving, error, startEdit, cancel, save, setDraft } = r;

    if (loading) return <div>Loading user access…</div>;
    if (error && !data) return <div style={{ color: "red" }}>Error: {error}</div>;

    const users = editing ? draft?.users ?? [] : data?.users ?? [];

    function updateRole(userId: string, role: AdminUser["role"]) {
        if (!draft) return;
        setDraft({
            ...draft,
            users: draft.users.map((u) =>
                u.id === userId ? { ...u, role } : u,
            ),
        });
    }

    return (
        <div>
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.75rem" }}>
                <h3 style={{ margin: 0 }}>User Access</h3>
                {!editing && (
                    <button onClick={startEdit} disabled={saving}>
                        Edit
                    </button>
                )}
                {editing && (
                    <>
                        <button onClick={save} disabled={saving}>
                            {saving ? "Saving…" : "Save"}
                        </button>
                        <button onClick={cancel} disabled={saving}>
                            Cancel
                        </button>
                    </>
                )}
                {error && <span style={{ color: "red", fontSize: "0.85rem" }}>{error}</span>}
            </div>

            {users.length === 0 && <p>No users found.</p>}

            <table style={{ borderCollapse: "collapse", width: "100%", maxWidth: "700px" }}>
                <thead>
                    <tr>
                        <th style={{ textAlign: "left", padding: "0.25rem 0.5rem", borderBottom: "1px solid #ccc" }}>Email</th>
                        <th style={{ textAlign: "left", padding: "0.25rem 0.5rem", borderBottom: "1px solid #ccc" }}>Name</th>
                        <th style={{ textAlign: "left", padding: "0.25rem 0.5rem", borderBottom: "1px solid #ccc" }}>Role</th>
                    </tr>
                </thead>
                <tbody>
                    {users.map((u) => (
                        <tr key={u.id}>
                            <td style={{ padding: "0.25rem 0.5rem" }}>{u.email}</td>
                            <td style={{ padding: "0.25rem 0.5rem" }}>{u.name}</td>
                            <td style={{ padding: "0.25rem 0.5rem" }}>
                                {editing ? (
                                    <select
                                        aria-label={`Role for ${u.email}`}
                                        value={u.role}
                                        onChange={(e) =>
                                            updateRole(u.id, e.target.value as AdminUser["role"])
                                        }
                                    >
                                        {ROLES.map((role) => (
                                            <option key={role} value={role}>
                                                {role}
                                            </option>
                                        ))}
                                    </select>
                                ) : (
                                    u.role
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

// ── Panel: Connections ──────────────────────────────────────────────────

function ConnectionsPanel({ r }: { r: Resource<ConnectionsResponse> }) {
    const { data, draft, editing, loading, saving, error, startEdit, cancel, save, setDraft } = r;

    if (loading) return <div>Loading connections…</div>;
    if (error && !data) return <div style={{ color: "red" }}>Error: {error}</div>;

    const conn = editing ? draft?.connections : data?.connections;

    function update(section: keyof ConnectionsConfig, field: string, val: string) {
        if (!draft) return;
        setDraft({
            ...draft,
            connections: {
                ...draft.connections,
                [section]: { ...draft.connections[section], [field]: val },
            },
        });
    }

    return (
        <div>
            <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.75rem" }}>
                <h3 style={{ margin: 0 }}>Connections</h3>
                {!editing && (
                    <button onClick={startEdit} disabled={saving}>
                        Edit
                    </button>
                )}
                {editing && (
                    <>
                        <button onClick={save} disabled={saving}>
                            {saving ? "Saving…" : "Save"}
                        </button>
                        <button onClick={cancel} disabled={saving}>
                            Cancel
                        </button>
                    </>
                )}
                {error && <span style={{ color: "red", fontSize: "0.85rem" }}>{error}</span>}
            </div>

            {!conn && <p>No connections configured.</p>}

            {conn && (
                <div style={{ display: "flex", flexDirection: "column", gap: "1rem", maxWidth: "500px" }}>
                    {(
                        [
                            ["bigquery", "BigQuery"],
                            ["github", "GitHub"],
                            ["openrouter", "OpenRouter"],
                            ["litellm", "LiteLLM"],
                            ["slack", "Slack"],
                        ] as const
                    ).map(([key, label]) => (
                        <fieldset key={key} style={{ border: "1px solid #e0e0e0", borderRadius: "4px", padding: "0.75rem" }}>
                            <legend style={{ fontWeight: 600 }}>{label}</legend>
                            {Object.entries(conn[key]).map(([field, val]) => (
                                <div
                                    key={field}
                                    style={{ display: "flex", gap: "0.5rem", marginBottom: "0.25rem" }}
                                >
                                    <label
                                        style={{ minWidth: "100px", fontSize: "0.85rem", color: "#666" }}
                                    >
                                        {field}
                                    </label>
                                    {editing ? (
                                        <input
                                            aria-label={`${label} ${field}`}
                                            value={val}
                                            onChange={(e) =>
                                                update(key, field, e.target.value)
                                            }
                                            style={{ flex: 1 }}
                                        />
                                    ) : (
                                        <code style={{ fontSize: "0.85rem" }}>
                                            {field === "apiKey" || field === "webhookUrl"
                                                ? "••••••••"
                                                : val || <em style={{ color: "#aaa" }}>unset</em>}
                                        </code>
                                    )}
                                </div>
                            ))}
                        </fieldset>
                    ))}
                </div>
            )}
        </div>
    );
}

// ── Admin page ───────────────────────────────────────────────────────────

const TABS = [
    { id: "settings" as Tab, label: "Settings" },
    { id: "access" as Tab, label: "Access" },
    { id: "connections" as Tab, label: "Connections" },
];

export default function Admin() {
    const [activeTab, setActiveTab] = useState<Tab>("settings");

    const settingsRes = useEditableResource<SettingsResponse>(
        "/api/admin/settings",
    );
    const accessRes = useEditableResource<AccessResponse>("/api/admin/access");
    const connectionsRes = useEditableResource<ConnectionsResponse>(
        "/api/admin/connections",
    );

    return (
        <div>
            <h2>Admin</h2>
            <TabBar tabs={TABS} active={activeTab} onChange={setActiveTab} />

            {activeTab === "settings" && <SettingsPanel r={settingsRes} />}
            {activeTab === "access" && <AccessPanel r={accessRes} />}
            {activeTab === "connections" && <ConnectionsPanel r={connectionsRes} />}
        </div>
    );
}