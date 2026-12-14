import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

interface RequireRoleProps {
    roles: string[];
    children: ReactNode;
}

/**
 * Route guard that restricts a subtree to users holding one of the
 * given roles. Unauthenticated or unauthorized users are redirected
 * to /forbidden. Roles are enforced again on the backend; this guard
 * is a cosmetic client-side gate only.
 */
export default function RequireRole({ roles, children }: RequireRoleProps) {
    const { user, loading } = useAuth();

    if (loading) {
        return <div>Loading…</div>;
    }

    if (!user || !roles.includes(user.role)) {
        return <Navigate to="/forbidden" replace />;
    }

    return <>{children}</>;
}