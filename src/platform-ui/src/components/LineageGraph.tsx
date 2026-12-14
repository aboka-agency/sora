import type { LineageNode } from "../pages/Catalogue";

interface LineageGraphProps {
    upstream: LineageNode[];
    downstream: LineageNode[];
}

function NodeCard({ node, direction }: { node: LineageNode; direction: "up" | "down" }) {
    return (
        <div
            style={{
                border: `2px solid ${direction === "up" ? "#e67e22" : "#27ae60"}`,
                borderRadius: "6px",
                padding: "0.5rem 0.75rem",
                backgroundColor: "#fff",
                display: "inline-flex",
                flexDirection: "column",
                alignItems: "center",
                minWidth: "120px",
            }}
        >
            <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>
                {node.name}
            </span>
            <span
                style={{
                    fontSize: "0.7rem",
                    color: "#888",
                    textTransform: "uppercase",
                    marginTop: "0.15rem",
                }}
            >
                {node.type}
            </span>
        </div>
    );
}

function Connector({ direction }: { direction: "up" | "down" }) {
    const color = direction === "up" ? "#e67e22" : "#27ae60";
    return (
        <div
            style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: "0.25rem 0",
            }}
        >
            <div
                style={{
                    width: "2px",
                    height: "16px",
                    backgroundColor: color,
                }}
            />
            <span
                style={{
                    fontSize: "0.7rem",
                    color,
                    marginLeft: "0.25rem",
                }}
            >
                {direction === "up" ? "refs" : "used by"}
            </span>
        </div>
    );
}

export default function LineageGraph({
    upstream,
    downstream,
}: LineageGraphProps) {
    const hasUpstream = upstream.length > 0;
    const hasDownstream = downstream.length > 0;

    if (!hasUpstream && !hasDownstream) {
        return (
            <div
                style={{
                    padding: "2rem",
                    textAlign: "center",
                    color: "#888",
                    border: "1px dashed #ccc",
                    borderRadius: "4px",
                    marginTop: "1rem",
                }}
            >
                <p>No lineage data available for this model.</p>
            </div>
        );
    }

    return (
        <div style={{ marginTop: "1rem" }}>
            {/* ── Upstream (parents) ── */}
            {hasUpstream && (
                <div style={{ marginBottom: "1.5rem" }}>
                    <h4
                        style={{
                            color: "#e67e22",
                            margin: "0 0 0.5rem 0",
                            fontSize: "0.9rem",
                            textTransform: "uppercase",
                        }}
                    >
                        Upstream Dependencies
                    </h4>
                    <div
                        style={{
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            gap: "0.25rem",
                        }}
                    >
                        {upstream.map((node, i) => (
                            <div
                                key={node.id}
                                style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "center",
                                }}
                            >
                                <NodeCard node={node} direction="up" />
                                {i < upstream.length - 1 && (
                                    <div
                                        style={{
                                            width: "2px",
                                            height: "12px",
                                            backgroundColor: "#e67e22",
                                        }}
                                    />
                                )}
                            </div>
                        ))}
                        <Connector direction="up" />
                        <div
                            style={{
                                border: "1px solid #888",
                                borderRadius: "4px",
                                padding: "0.3rem 0.75rem",
                                fontSize: "0.85rem",
                                fontWeight: 600,
                                color: "#333",
                            }}
                        >
                            Current Model
                        </div>
                    </div>
                </div>
            )}

            {/* ── Downstream (children) ── */}
            {hasDownstream && (
                <div>
                    <h4
                        style={{
                            color: "#27ae60",
                            margin: "0 0 0.5rem 0",
                            fontSize: "0.9rem",
                            textTransform: "uppercase",
                        }}
                    >
                        Downstream Dependencies
                    </h4>
                    <div
                        style={{
                            display: "flex",
                            flexDirection: "column",
                            alignItems: "center",
                            gap: "0.25rem",
                        }}
                    >
                        <div
                            style={{
                                border: "1px solid #888",
                                borderRadius: "4px",
                                padding: "0.3rem 0.75rem",
                                fontSize: "0.85rem",
                                fontWeight: 600,
                                color: "#333",
                            }}
                        >
                            Current Model
                        </div>
                        <Connector direction="down" />
                        {downstream.map((node, i) => (
                            <div
                                key={node.id}
                                style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "center",
                                }}
                            >
                                {i > 0 && (
                                    <div
                                        style={{
                                            width: "2px",
                                            height: "12px",
                                            backgroundColor: "#27ae60",
                                        }}
                                    />
                                )}
                                <NodeCard node={node} direction="down" />
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
