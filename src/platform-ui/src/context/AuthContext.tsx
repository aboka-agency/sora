import {
    createContext,
    useContext,
    useEffect,
    useState,
    type ReactNode,
} from "react";

export interface User {
    id: string;
    email: string;
    name: string;
    avatarUrl: string | null;
    role: "Admin" | "Data Engineer" | "Analyst" | "User";
    groups: string[];
}

interface AuthState {
    user: User | null;
    loading: boolean;
    error: string | null;
}

const AuthContext = createContext<AuthState | undefined>(undefined);

interface AuthProviderProps {
    children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
    const [state, setState] = useState<AuthState>({
        user: null,
        loading: true,
        error: null,
    });

    useEffect(() => {
        let cancelled = false;

        async function fetchSession() {
            try {
                const res = await fetch("/api/auth/session", {
                    credentials: "include",
                });
                if (!res.ok) {
                    throw new Error(`Session fetch failed: ${res.status}`);
                }
                const data = await res.json();
                if (!cancelled) {
                    setState({
                        user: data.user ?? null,
                        loading: false,
                        error: null,
                    });
                }
            } catch (err) {
                if (!cancelled) {
                    setState({
                        user: null,
                        loading: false,
                        error:
                            err instanceof Error
                                ? err.message
                                : "Failed to fetch session",
                    });
                }
            }
        }

        fetchSession();

        return () => {
            cancelled = true;
        };
    }, []);

    return (
        <AuthContext.Provider value={state}>{children}</AuthContext.Provider>
    );
}

export function useAuth(): AuthState {
    const ctx = useContext(AuthContext);
    if (ctx === undefined) {
        throw new Error("useAuth must be used within an AuthProvider");
    }
    return ctx;
}
