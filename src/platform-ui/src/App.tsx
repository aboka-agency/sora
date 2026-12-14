import { BrowserRouter, Routes, Route } from "react-router-dom";
import { AuthProvider } from "./context/AuthContext";
import Layout from "./components/Layout";
import RequireRole from "./components/RequireRole";
import Admin from "./pages/Admin";
import Catalogue from "./pages/Catalogue";
import Dashboards from "./pages/Dashboards";
import Forbidden from "./pages/Forbidden";
import Reports from "./pages/Reports";

function PlaceholderPage({ title }: { title: string }) {
    return (
        <div>
            <h2>{title}</h2>
            <p>This page is under construction.</p>
        </div>
    );
}

export default function App() {
    return (
        <BrowserRouter>
            <AuthProvider>
                <Routes>
                    <Route element={<Layout />}>
                        <Route
                            index
                            element={<PlaceholderPage title="Home" />}
                        />
                        <Route
                            path="admin"
                            element={
                                <RequireRole roles={["Admin"]}>
                                    <Admin />
                                </RequireRole>
                            }
                        />
                        <Route
                            path="forbidden"
                            element={<Forbidden />}
                        />
                        <Route
                            path="data"
                            element={<Catalogue />}
                        />
                        <Route
                            path="reports"
                            element={<Reports />}
                        />
                        <Route
                            path="bi"
                            element={<Dashboards />}
                        />
                    </Route>
                </Routes>
            </AuthProvider>
        </BrowserRouter>
    );
}
