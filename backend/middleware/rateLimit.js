"use strict";

const { rateLimit } = require("express-rate-limit");
const config = require("../config/env");

/**
 * Builds an Express rate limiter, using Redis when an active client is supplied
 * and falling back to the in-memory store for single-instance/test usage.
 */
function createRateLimiter({ windowMs, max, message, store }) {
    return rateLimit({
        windowMs,
        limit: max,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        ...(store ? { store } : {}),
        handler: (_req, res) => {
            res.status(429).json({
                success: false,
                message,
            });
        },
    });
}

function buildRateLimiters(redisClient = null) {
    let readStore;
    let mutationStore;

    if (redisClient) {
        const { RedisStore } = require("rate-limit-redis");
        readStore = new RedisStore({
            sendCommand: (...args) => redisClient.call(...args),
            prefix: "osa:rl:read:",
        });
        mutationStore = new RedisStore({
            sendCommand: (...args) => redisClient.call(...args),
            prefix: "osa:rl:mut:",
        });
    }

    const readLimiter = createRateLimiter({
        windowMs: config.rateLimit.windowMs,
        max: config.rateLimit.maxReads,
        message: "Too many read requests. Please slow down.",
        store: readStore,
    });

    const mutationLimiter = createRateLimiter({
        windowMs: config.rateLimit.windowMs,
        max: config.rateLimit.maxMutations,
        message: "Rate limit exceeded for LLM/GitHub run operations. Please try again shortly.",
        store: mutationStore,
    });

    return { readLimiter, mutationLimiter };
}

module.exports = {
    createRateLimiter,
    buildRateLimiters,
};
