import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "react-hot-toast";

import Home from "./pages/Home";
import History from "./pages/History";
import RunDetails from "./pages/RunDetails";
import AuthPage from "./pages/AuthPage";
import AuthCallback from "./pages/AuthCallback";
import ErrorBoundary from "./components/ErrorBoundary";
import { AuthProvider } from "./context/AuthContext";
import { useAuth } from "./context/useAuth";

const ProtectedRoute = ({ children }) => {
  const { authEnabled, isAuthenticated, initializing } = useAuth();

  if (initializing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink text-xs text-bone-3">
        Loading session...
      </div>
    );
  }

  if (authEnabled && !isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return children;
};

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<AuthPage />} />
      <Route path="/auth/callback" element={<AuthCallback />} />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <Home />
          </ProtectedRoute>
        }
      />
      <Route
        path="/history"
        element={
          <ProtectedRoute>
            <History />
          </ProtectedRoute>
        }
      />
      <Route
        path="/runs/:id"
        element={
          <ProtectedRoute>
            <RunDetails />
          </ProtectedRoute>
        }
      />
    </Routes>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <div className="flex min-h-screen flex-col bg-ink text-bone">
          <Toaster
            position="top-right"
            toastOptions={{
              duration: 3500,
              style: {
                background: "var(--color-ink-3)",
                color: "var(--color-bone)",
                border: "1px solid var(--color-rule-strong)",
                borderRadius: "12px",
                boxShadow: "0 20px 40px -12px rgb(0 0 0 / 0.7)",
                fontSize: "13px",
                fontFamily: "var(--font-sans)",
                padding: "10px 14px",
              },
              success: { iconTheme: { primary: "var(--color-ember)", secondary: "var(--color-ink)" } },
              error: { iconTheme: { primary: "var(--color-madder)", secondary: "var(--color-ink)" } },
            }}
          />
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </div>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
