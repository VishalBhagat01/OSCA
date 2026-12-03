import { useEffect, useState, useCallback } from "react";
import authService from "../services/authService";
import { getStoredSession, setStoredSession } from "../services/api";
import { AuthContext } from "./useAuth";

export const AuthProvider = ({ children }) => {
  const [authEnabled, setAuthEnabled] = useState(false);
  const [allowedDomains, setAllowedDomains] = useState(["gmail.com"]);
  const [user, setUser] = useState(() => getStoredSession()?.user || null);
  const [session, setSession] = useState(() => getStoredSession()?.session || null);
  const [initializing, setInitializing] = useState(true);

  const applySession = useCallback((nextSession, nextUser) => {
    setSession(nextSession || null);
    setUser(nextUser || null);
    setStoredSession(nextSession || null, nextUser || null);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await authService.logout();
    } catch {
      // Stateless cleanup always succeeds locally
    }
    applySession(null, null);
  }, [applySession]);

  useEffect(() => {
    let active = true;

    async function bootstrapAuth() {
      try {
        const status = await authService.getStatus();
        if (!active) return;

        setAuthEnabled(Boolean(status.enabled));
        if (Array.isArray(status.allowedDomains) && status.allowedDomains.length > 0) {
          setAllowedDomains(status.allowedDomains);
        }

        const stored = getStoredSession();
        if (status.enabled && stored?.session?.accessToken) {
          try {
            const me = await authService.getMe(stored.session.accessToken);
            if (active && me?.user) {
              applySession(stored.session, me.user);
            }
          } catch {
            if (active) applySession(null, null);
          }
        }
      } catch {
        // Fallback silently if backend status probe fails transiently
      } finally {
        if (active) setInitializing(false);
      }
    }

    bootstrapAuth();

    const handleExpired = () => {
      applySession(null, null);
      bootstrapAuth();
    };
    window.addEventListener("osa:auth-expired", handleExpired);
    return () => {
      active = false;
      window.removeEventListener("osa:auth-expired", handleExpired);
    };
  }, [applySession]);

  return (
    <AuthContext.Provider
      value={{
        authEnabled,
        allowedDomains,
        user,
        session,
        initializing,
        isAuthenticated: Boolean(user && session?.accessToken),
        applySession,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export default AuthProvider;
