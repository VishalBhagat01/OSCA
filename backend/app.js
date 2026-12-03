"use strict";

const express = require("express");
const cors = require("cors");
const compression = require("compression");
const helmet = require("helmet");

const config = require("./config/env");
const { createRunRouter } = require("./routes/run.route");
const { createAuthRouter } = require("./routes/auth.route");
const { requireApiKey } = require("./middleware/auth");
const { buildRateLimiters } = require("./middleware/rateLimit");
const { expressCorsOptions } = require("./config/cors");

function createApp({ redisClient = null } = {}) {
    const app = express();

    if (config.trustProxy) {
        app.set("trust proxy", 1);
    }

    app.use(helmet());
    app.use(compression());
    app.use(cors(expressCorsOptions));
    app.use(express.json({ limit: "2mb" }));

    app.get("/", (_req, res) => {
        res.json({
            message: "OSA Backend Running",
        });
    });

    app.get("/health", (_req, res) => {
        res.json({
            status: "ok",
        });
    });

    const { readLimiter, mutationLimiter } = buildRateLimiters(redisClient);
    app.use("/api/auth", createAuthRouter({ readLimiter, mutationLimiter }));
    app.use("/api/runs", requireApiKey, createRunRouter({ readLimiter, mutationLimiter }));

    // Centralized error handler
    app.use((err, _req, res, _next) => {
        console.error("Unhandled error:", err);
        res.status(err.status || err.statusCode || 500).json({
            success: false,
            message: err.message || "Internal Server Error",
        });
    });

    return app;
}

const app = createApp();
module.exports = app;
module.exports.createApp = createApp;
