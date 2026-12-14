import { Link, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

const NAV_TABS = [
    { label: "Home", path: "/" },
    { label: "Admin", path: "/admin" },
    { label: "Data", path: "/data" },
    { label: "Reports", path: "/reports" },
    { label: "BI", path: "/bi" },
] as const;

function userInitials(name: string): string {
    return name
        .split(" ")
        .map((part) => part[0])
        .join("")
        .toUpperCase()
        .slice(0, 2);
}

export default function Layout() {
    const { user, loading } = useAuth();
    const location = useLocation();

    return (
        <div>
            <header
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "0 1rem",
                    borderBottom: "1px solid #e0e0e0",
                    height: "56px",
                }}
            >
                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "1.5rem",
                    }}
                >
                    <Link
                        to="/"
                        style={{
                            fontWeight: 700,
                            fontSize: "1.25rem",
                            textDecoration: "none",
                            color: "inherit",
                        }}
                    >
                        Sora
                    </Link>

                    {user && !loading && (
                        <nav style={{ display: "flex", gap: "0.5rem" }}>
                            {NAV_TABS.map((tab) => {
                                const active =
                                    location.pathname === tab.path;
                                return (
                                    <Link
                                        key={tab.path}
                                        to={tab.path}
                                        style={{
                                            padding: "0.25rem 0.5rem",
                                            textDecoration: "none",
                                            fontWeight: active ? 600 : 400,
                                            color: active
                                                ? "#1a73e8"
                                                : "#555",
                                            borderBottom: active
                                                ? "2px solid #1a73e8"
                                                : "2px solid transparent",
                                        }}
                                    >
                                        {tab.label}
                                    </Link>
                                );
                            })}
                        </nav>
                    )}
                </div>

                <div style={{ display: "flex", alignItems: "center" }}>
                    {loading && (
                        <span style={{ color: "#888" }}>Loading…</span>
                    )}

                    {!loading && user && (
                        <div
                            title={user.name}
                            style={{
                                width: "34px",
                                height: "34px",
                                borderRadius: "50%",
                                backgroundColor: "#1a73e8",
                                color: "#fff",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "center",
                                fontSize: "0.85rem",
                                fontWeight: 600,
                            }}
                        >
                            {userInitials(user.name)}
                        </div>
                    )}

                    {!loading && !user && (
                        <a
                            href="/api/auth/google"
                            style={{
                                padding: "0.4rem 0.8rem",
                                backgroundColor: "#1a73e8",
                                color: "#fff",
                                borderRadius: "4px",
                                textDecoration: "none",
                                fontSize: "0.9rem",
                                fontWeight: 500,
                            }}
                        >
                            Sign in with Google
                        </a>
                    )}
                </div>
            </header>

            <main style={{ padding: "1rem" }}>
                <Outlet />
            </main>
        </div>
    );
}
