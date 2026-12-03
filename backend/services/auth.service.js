"use strict";

const { createClient } = require("@supabase/supabase-js");
const config = require("../config/env");

class AuthError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.statusCode = statusCode;
    }
}

let cachedSupabaseClient = null;

function getSupabaseClient() {
    if (!config.supabase.url || !config.supabase.anonKey) {
        throw new AuthError(
            "Supabase authentication is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY.",
            503
        );
    }

    if (!cachedSupabaseClient) {
        cachedSupabaseClient = createClient(config.supabase.url, config.supabase.anonKey, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false,
            },
        });
    }

    return cachedSupabaseClient;
}

/**
 * Validates email format and enforces configured Gmail domain(s).
 */
function validateGmailAddress(email) {
    if (!email || typeof email !== "string") {
        throw new AuthError("Email is required.", 400);
    }

    const normalized = email.trim().toLowerCase();
    const parts = normalized.split("@");
    if (parts.length !== 2 || !parts[0] || !parts[1] || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
        throw new AuthError("Please enter a valid email address.", 400);
    }

    const domain = parts[1];
    const allowed = config.auth.allowedEmailDomains;
    if (allowed.length > 0 && !allowed.includes(domain)) {
        throw new AuthError(
            `Only ${allowed.map((d) => `@${d}`).join(", ")} email addresses are supported.`,
            400
        );
    }

    return normalized;
}

function isEmailVerified(user) {
    return Boolean(user && (user.email_confirmed_at || user.confirmed_at));
}

function formatUser(user) {
    if (!user) return null;
    return {
        id: user.id,
        email: user.email,
        fullName: user.user_metadata?.full_name || "",
        emailVerified: isEmailVerified(user),
        emailConfirmedAt: user.email_confirmed_at || user.confirmed_at || null,
    };
}

function formatSession(session) {
    if (!session) return null;
    return {
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        expiresAt: session.expires_at,
        tokenType: session.token_type || "bearer",
    };
}

function mapSupabaseAuthError(err, fallbackStatus = 400) {
    const msg = err?.message || "Authentication request failed.";
    const status = err?.status && err.status >= 400 ? err.status : fallbackStatus;
    return new AuthError(msg, status);
}

/**
 * Registers a user with Gmail and triggers Supabase email verification.
 */
async function signupWithGmail({ email, password, fullName, redirectTo } = {}, clientOverride = null) {
    const normalizedEmail = validateGmailAddress(email);

    if (!password || typeof password !== "string" || password.length < 8) {
        throw new AuthError("Password must be at least 8 characters long.", 400);
    }

    const supabase = clientOverride || getSupabaseClient();
    const { data, error } = await supabase.auth.signUp({
        email: normalizedEmail,
        password,
        options: {
            emailRedirectTo: redirectTo || config.supabase.emailRedirectTo,
            ...(fullName && typeof fullName === "string" && fullName.trim()
                ? { data: { full_name: fullName.trim() } }
                : {}),
        },
    });

    if (error) {
        throw mapSupabaseAuthError(error, 400);
    }

    // Supabase returns empty identities when an account already exists and email confirmation is enabled
    if (Array.isArray(data?.user?.identities) && data.user.identities.length === 0) {
        throw new AuthError(
            "An account with this Gmail already exists. Sign in or resend the verification email.",
            409
        );
    }

    const verified = isEmailVerified(data?.user);

    return {
        requiresEmailVerification: !verified,
        message: verified
            ? "Account created and verified."
            : "Verification email sent to your Gmail via Supabase. Please verify your email before signing in.",
        user: formatUser(data?.user),
        session: verified ? formatSession(data?.session) : null,
    };
}

/**
 * Verifies a Gmail address using Supabase OTP code or email confirmation token_hash.
 */
async function verifyGmailOtp({ email, token, tokenHash, type = "signup" } = {}, clientOverride = null) {
    const supabase = clientOverride || getSupabaseClient();
    let result;

    if (tokenHash && typeof tokenHash === "string") {
        result = await supabase.auth.verifyOtp({
            token_hash: tokenHash.trim(),
            type,
        });
    } else {
        const normalizedEmail = validateGmailAddress(email);
        if (!token || typeof token !== "string" || !token.trim()) {
            throw new AuthError("Verification token or OTP code is required.", 400);
        }
        result = await supabase.auth.verifyOtp({
            email: normalizedEmail,
            token: token.trim(),
            type,
        });
    }

    const { data, error } = result;
    if (error) {
        throw mapSupabaseAuthError(error, 400);
    }

    if (!data?.user || !isEmailVerified(data.user)) {
        throw new AuthError("Email verification could not be confirmed.", 400);
    }

    validateGmailAddress(data.user.email);

    return {
        message: "Gmail verified successfully.",
        user: formatUser(data.user),
        session: formatSession(data.session),
    };
}

/**
 * Resends the Supabase Gmail verification email.
 */
async function resendVerificationEmail({ email, redirectTo } = {}, clientOverride = null) {
    const normalizedEmail = validateGmailAddress(email);
    const supabase = clientOverride || getSupabaseClient();

    const { error } = await supabase.auth.resend({
        type: "signup",
        email: normalizedEmail,
        options: {
            emailRedirectTo: redirectTo || config.supabase.emailRedirectTo,
        },
    });

    if (error) {
        throw mapSupabaseAuthError(error, 400);
    }

    return {
        message: "Verification email resent to your Gmail inbox.",
    };
}

/**
 * Authenticates a user with Gmail + password, blocking unverified accounts.
 */
async function loginWithGmail({ email, password } = {}, clientOverride = null) {
    const normalizedEmail = validateGmailAddress(email);

    if (!password || typeof password !== "string") {
        throw new AuthError("Password is required.", 400);
    }

    const supabase = clientOverride || getSupabaseClient();
    const { data, error } = await supabase.auth.signInWithPassword({
        email: normalizedEmail,
        password,
    });

    if (error) {
        throw mapSupabaseAuthError(error, 401);
    }

    if (!isEmailVerified(data?.user)) {
        throw new AuthError(
            "Your Gmail address is not verified yet. Please click the verification link in your inbox or resend it.",
            403
        );
    }

    return {
        message: "Signed in successfully.",
        user: formatUser(data.user),
        session: formatSession(data.session),
    };
}

/**
 * Refreshes an active Supabase session.
 */
async function refreshUserSession({ refreshToken } = {}, clientOverride = null) {
    if (!refreshToken || typeof refreshToken !== "string") {
        throw new AuthError("Refresh token is required.", 400);
    }

    const supabase = clientOverride || getSupabaseClient();
    const { data, error } = await supabase.auth.refreshSession({
        refresh_token: refreshToken.trim(),
    });

    if (error || !data?.session || !data?.user) {
        throw mapSupabaseAuthError(error, 401);
    }

    if (!isEmailVerified(data.user)) {
        throw new AuthError("Gmail verification required.", 403);
    }

    validateGmailAddress(data.user.email);

    return {
        user: formatUser(data.user),
        session: formatSession(data.session),
    };
}

/**
 * Verifies a Bearer JWT with Supabase and enforces verified Gmail status.
 */
async function verifyAccessToken(accessToken, clientOverride = null) {
    if (!accessToken || typeof accessToken !== "string" || !accessToken.trim()) {
        throw new AuthError("Access token is required.", 401);
    }

    const supabase = clientOverride || getSupabaseClient();
    const { data, error } = await supabase.auth.getUser(accessToken.trim());

    if (error || !data?.user) {
        throw new AuthError("Invalid or expired authentication token.", 401);
    }

    if (!isEmailVerified(data.user)) {
        throw new AuthError("Gmail verification is required before accessing this resource.", 403);
    }

    validateGmailAddress(data.user.email);
    return formatUser(data.user);
}

function getAuthStatus() {
    return {
        enabled: config.auth.requireUserAuth,
        configured: Boolean(config.supabase.url && config.supabase.anonKey),
        allowedDomains: config.auth.allowedEmailDomains,
    };
}

module.exports = {
    AuthError,
    getSupabaseClient,
    validateGmailAddress,
    isEmailVerified,
    signupWithGmail,
    verifyGmailOtp,
    resendVerificationEmail,
    loginWithGmail,
    refreshUserSession,
    verifyAccessToken,
    getAuthStatus,
};
