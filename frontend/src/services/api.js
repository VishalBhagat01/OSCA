import axios from "axios";

const baseURL =
    import.meta.env.VITE_API_URL ||
    import.meta.env.VITE_API_BASE_URL ||
    "http://localhost:5000/api";

const apiKey =
    import.meta.env.VITE_API_KEY ||
    import.meta.env.VITE_AGENT_API_KEY ||
    "";

const SESSION_STORAGE_KEY = "osa_auth_session";

export function getStoredSession() {
    try {
        const raw = localStorage.getItem(SESSION_STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch {
        return null;
    }
}

export function setStoredSession(session, user = null) {
    try {
        if (!session) {
            localStorage.removeItem(SESSION_STORAGE_KEY);
            return;
        }
        localStorage.setItem(
            SESSION_STORAGE_KEY,
            JSON.stringify({ session, user })
        );
    } catch {
        // Ignore storage quota errors
    }
}

const api = axios.create({
    baseURL,
    headers: apiKey ? { "x-api-key": apiKey } : {},
});

api.interceptors.request.use((reqConfig) => {
    const stored = getStoredSession();
    const accessToken = stored?.session?.accessToken;
    if (accessToken) {
        reqConfig.headers = reqConfig.headers || {};
        reqConfig.headers.Authorization = `Bearer ${accessToken}`;
    }
    return reqConfig;
});

let refreshPromise = null;

api.interceptors.response.use(
    (response) => response,
    async (error) => {
        const originalRequest = error.config;
        const status = error.response?.status;
        const isAuthEndpoint = originalRequest?.url?.startsWith("/auth/");

        if (status === 401 && !originalRequest?._retry && !isAuthEndpoint) {
            const stored = getStoredSession();
            const refreshToken = stored?.session?.refreshToken;
            if (refreshToken) {
                originalRequest._retry = true;
                try {
                    if (!refreshPromise) {
                        refreshPromise = axios
                            .post(`${baseURL}/auth/refresh`, { refreshToken })
                            .then((res) => {
                                setStoredSession(res.data.session, res.data.user);
                                return res.data.session;
                            })
                            .finally(() => {
                                refreshPromise = null;
                            });
                    }
                    const nextSession = await refreshPromise;
                    if (nextSession?.accessToken) {
                        originalRequest.headers.Authorization = `Bearer ${nextSession.accessToken}`;
                        return api(originalRequest);
                    }
                } catch {
                    setStoredSession(null);
                    window.dispatchEvent(new Event("osa:auth-expired"));
                }
            } else {
                setStoredSession(null);
                window.dispatchEvent(new Event("osa:auth-expired"));
            }
        }
        return Promise.reject(error);
    }
);

export default api;
