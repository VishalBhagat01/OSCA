import api from "./api";

export const authService = {
  async getStatus() {
    const { data } = await api.get("/auth/status");
    return data;
  },

  async signup({ email, password, fullName }) {
    const { data } = await api.post("/auth/signup", {
      email,
      password,
      fullName,
    });
    return data;
  },

  async verifyEmail({ email, token, tokenHash, type = "signup" }) {
    const { data } = await api.post("/auth/verify-email", {
      email,
      token,
      tokenHash,
      type,
    });
    return data;
  },

  async resendVerification({ email }) {
    const { data } = await api.post("/auth/resend-verification", { email });
    return data;
  },

  async login({ email, password }) {
    const { data } = await api.post("/auth/login", { email, password });
    return data;
  },

  async getMe(accessToken) {
    const { data } = await api.get("/auth/me", {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    });
    return data;
  },

  async logout() {
    const { data } = await api.post("/auth/logout");
    return data;
  },
};

export default authService;
