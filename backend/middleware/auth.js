"use strict";

const crypto = require("crypto");
const config = require("../config/env");
const authService = require("../services/auth.service");

/**
 * Constant-time string comparison using SHA-256 digests to avoid
 * length-leak timing side channels.
 */
function safeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || !a || !b) {
        return false;
    }
    const digestA = crypto.createHash("sha256").update(a).digest();
    const digestB = crypto.createHash("sha256").update(b).digest();
    return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Fail-closed authentication middleware supporting:
 * - Agent callbacks via `x-agent-callback-token` on `/events`
 * - Verified Gmail users via Supabase `Authorization: Bearer <token>`
 * - Machine `x-api-key` access when `REQUIRE_USER_AUTH` is disabled
 */
async function requireApiKey(req, res, next) {
    if (req.path.endsWith("/events")) {
        const expectedCallbackToken = config.agent.callbackToken;
        const providedCallbackToken = req.get("x-agent-callback-token");
        if (safeEqual(providedCallbackToken, expectedCallbackToken)) {
            return next();
        }
        return res.status(401).json({ success: false, message: "Unauthorized callback." });
    }

    const authHeader = req.get("authorization") || "";
    if (authHeader.toLowerCase().startsWith("bearer ")) {
        const token = authHeader.slice(7).trim();
        try {
            req.user = await authService.verifyAccessToken(token);
            return next();
        } catch (err) {
            return res.status(err.statusCode || 401).json({
                success: false,
                message: err.message || "Unauthorized.",
            });
        }
    }

    if (config.auth.requireUserAuth) {
        return res.status(401).json({
            success: false,
            message: "Authentication required. Sign in with a verified Gmail account.",
        });
    }

    const configuredKey = config.apiKey;
    const providedKey = req.get("x-api-key");

    if (!safeEqual(providedKey, configuredKey)) {
        return res.status(401).json({ success: false, message: "Unauthorized." });
    }

    return next();
}

module.exports = { requireApiKey, safeEqual };
